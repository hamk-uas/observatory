import type { LazyDataCube, LoadedDataChunk, NdTypedArray } from '@observatory/data/ndarray';
import type { TimeRange } from '../time-range';
import { ndarray } from './ndarray';
import { lowerBound, renderChart, type RenderLayer } from './series-render';
import type { ChartFrame, ChartLayerSpec, ChartSpec, ProbeResult, SeriesRequest, SeriesResponse, SeriesSourceSpec } from './series-protocol';

interface StoredChunk {
  start: number;
  time: Float64Array;
  /** Render copies of the cube's jax-js arrays; the cube keeps the arrays themselves. */
  values: Map<string, NdTypedArray>;
  arrays: Map<string, unknown>;
  related: Map<string, readonly string[]>;
}
interface SourceState { cube: Promise<LazyDataCube>; chunks: Map<string, StoredChunk>; sorted?: StoredChunk[]; controller?: AbortController; closed: boolean; loading: boolean; annual: boolean }
interface ChartState { spec: ChartSpec; revision: number; frame?: ChartFrame }

const THROTTLE_MS = 50;
/** Cadence for redrawing charts that already show data while more chunks arrive. */
const PROGRESS_MS = 500;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);

/** Owns jax-js cubes, loading and SVG rendering; runs in a worker or, as a fallback, in-process. */
export class SeriesEngine {
  readonly #post: (message: SeriesResponse) => void;
  readonly #sources = new Map<string, SourceState>();
  readonly #charts = new Map<string, ChartState>();
  readonly #dirty = new Set<string>();
  readonly #stale = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #progressTimer: ReturnType<typeof setTimeout> | undefined;
  #flushed = -Infinity;

  constructor(post: (message: SeriesResponse) => void) {
    this.#post = post;
  }

  handle(message: SeriesRequest): void {
    switch (message.type) {
      case 'open': this.#open(message.source, message.spec); break;
      case 'close': this.#close(message.source); break;
      case 'load': this.#load(message.source, message.generation, message.variables, message.range); break;
      case 'cancel': {
        const state = this.#sources.get(message.source);
        state?.controller?.abort();
        if (state) state.loading = false;
        this.#settle(message.source);
        break;
      }
      case 'chart':
        this.#charts.set(message.chart, { spec: message.spec, revision: message.revision, frame: this.#charts.get(message.chart)?.frame });
        this.#schedule(message.chart);
        break;
      case 'drop-chart': this.#charts.delete(message.chart); this.#dirty.delete(message.chart); this.#stale.delete(message.chart); break;
      case 'probe': this.#post({ type: 'probe', id: message.id, result: this.#probe(message.chart, message.time) }); break;
      case 'export': this.#post({ type: 'export', id: message.id, csv: this.#export(message.chart) }); break;
    }
  }

  dispose(): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#progressTimer);
    for (const source of [...this.#sources.keys()]) this.#close(source);
    this.#charts.clear(); this.#dirty.clear(); this.#stale.clear();
  }

  #open(source: string, spec: SeriesSourceSpec): void {
    this.#close(source);
    const state: SourceState = { chunks: new Map(), closed: false, loading: false, annual: spec.sampling.calendarStep === 'P1Y', cube: ndarray().then(api => api.createCSVCube(spec.plan, {
      sampling: spec.sampling, documents: new Map(Object.entries(spec.documents)),
      onWarning: message => this.#post({ type: 'warning', source, message }) })) };
    state.cube.catch(() => {});
    this.#sources.set(source, state);
  }

  #close(source: string): void {
    const state = this.#sources.get(source);
    if (!state) return;
    state.closed = true;
    state.controller?.abort();
    void state.cube.then(cube => cube.dispose(), () => {});
    this.#sources.delete(source);
    this.#invalidate(source, undefined, true);
  }

  #load(source: string, generation: number, variables: readonly string[], range: TimeRange): void {
    const state = this.#sources.get(source);
    if (!state) return;
    const previous = state.controller;
    const { signal } = state.controller = new AbortController();
    state.loading = true;
    const finish = () => { state.loading = false; this.#settle(source); };
    void (async () => {
      try {
        const cube = await state.cube;
        if (variables.length) for await (const event of cube.stream({ variables, start: range[0], end: range[1], signal })) {
          if (signal.aborted) return;
          if (event.status === 'error') { this.#post({ type: 'failed', source, generation, chunk: event.source.id, message: messageOf(event.error) }); continue; }
          const changed = await this.#store(state, event.chunk);
          if (signal.aborted || state.closed) return;
          this.#post({ type: 'loaded', source, generation, chunk: event.chunk.source.id });
          if (changed.size) this.#invalidate(source, changed);
        }
        if (!signal.aborted) { this.#post({ type: 'done', source, generation }); finish(); }
      } catch (error) {
        if (!signal.aborted && !state.closed) { this.#post({ type: 'error', source, generation, message: messageOf(error) }); finish(); }
      }
    })();
    // Aborted after the replacement stream starts, so chunks both requests need keep downloading.
    previous?.abort();
  }

  async #store(state: SourceState, chunk: LoadedDataChunk): Promise<Set<string>> {
    const time = chunk.variables.values().next().value?.coords.get('time')?.values;
    if (!time) throw new Error('The loaded variable has no time coordinate.');
    let stored = state.chunks.get(chunk.source.id);
    if (!stored) {
      stored = { start: chunk.source.start, time, values: new Map(), arrays: new Map(), related: new Map() };
      state.chunks.set(chunk.source.id, stored);
      state.sorted = undefined;
    }
    const target = stored;
    const changed = new Set<string>();
    await Promise.all([...chunk.variables].map(async ([name, array]) => {
      if (target.arrays.get(name) === array) return;
      target.arrays.set(name, array);
      target.values.set(name, await array.toTypedArray());
      changed.add(name);
    }));
    for (const [name, measurement] of chunk.measurements) target.related.set(name, measurement.related.map(relation => relation.metadata.column));
    return changed;
  }

  #invalidate(source: string, variables?: ReadonlySet<string>, immediate = false): void {
    for (const [id, chart] of this.#charts) {
      if (!chart.spec.layers.some(layer => layer.source === source && (!variables || variables.has(layer.variable)))) continue;
      if (immediate || !chart.frame?.samples) this.#schedule(id);
      else this.#defer(id);
    }
  }

  #defer(chart: string): void {
    this.#stale.add(chart);
    this.#progressTimer ??= setTimeout(() => {
      this.#progressTimer = undefined;
      for (const id of this.#stale) this.#schedule(id);
    }, PROGRESS_MS);
  }

  /** Draws deferred progress, and replaces frames drawn mid-load, once a source stops loading. */
  #settle(source: string): void {
    for (const [id, chart] of this.#charts) {
      if ((this.#stale.has(id) || chart.frame?.pending) && chart.spec.layers.some(layer => layer.source === source)) this.#schedule(id);
    }
  }

  #schedule(chart: string): void {
    this.#dirty.add(chart);
    if (this.#timer !== undefined) return;
    this.#timer = setTimeout(() => this.#flush(), Math.max(0, this.#flushed + THROTTLE_MS - performance.now()));
  }

  #flush(): void {
    this.#timer = undefined;
    this.#flushed = performance.now();
    const charts = [...this.#dirty];
    this.#dirty.clear();
    for (const id of charts) {
      this.#stale.delete(id);
      const chart = this.#charts.get(id);
      if (!chart) continue;
      const layers: RenderLayer[] = chart.spec.layers.map(layer => ({ id: layer.id, color: layer.color, scale: layer.scale,
        annual: this.#sources.get(layer.source)?.annual,
        segments: this.#chunks(layer).map(chunk => ({ time: chunk.time, values: chunk.values.get(layer.variable)! })) }));
      chart.frame = { ...renderChart(chart.spec, layers), pending: chart.spec.layers.some(layer => this.#sources.get(layer.source)?.loading) };
      this.#post({ type: 'frame', chart: id, revision: chart.revision, frame: chart.frame });
    }
    if (!this.#stale.size) { clearTimeout(this.#progressTimer); this.#progressTimer = undefined; }
  }

  #chunks(layer: ChartLayerSpec): StoredChunk[] {
    const state = this.#sources.get(layer.source);
    if (!state) return [];
    state.sorted ??= [...state.chunks.values()].sort((left, right) => left.start - right.start);
    return state.sorted.filter(chunk => chunk.values.has(layer.variable));
  }

  /** Nearest sample within one sampling step (or half a step when `strict`). */
  #nearest(layer: ChartLayerSpec, time: number, strict = false): { chunk: StoredChunk; index: number } | undefined {
    let best: { chunk: StoredChunk; index: number; distance: number } | undefined;
    for (const chunk of this.#chunks(layer)) {
      const step = chunk.time.length > 1 ? chunk.time[1]! - chunk.time[0]! : Infinity;
      const at = lowerBound(chunk.time, time);
      for (const index of [at - 1, at]) {
        if (index < 0 || index >= chunk.time.length) continue;
        const distance = Math.abs(chunk.time[index]! - time);
        if (distance <= (strict ? step / 2 : step) && (!best || distance < best.distance)) best = { chunk, index, distance };
      }
    }
    return best;
  }

  #probe(id: string, time: number): ProbeResult {
    const chart = this.#charts.get(id);
    if (!chart) return { layers: [] };
    const { spec, frame } = chart;
    let snapped: number | undefined;
    for (const layer of spec.layers) {
      const hit = this.#nearest(layer, time);
      if (hit) { snapped = hit.chunk.time[hit.index]; break; }
    }
    return { time: snapped, layers: spec.layers.map(layer => {
      const hit = snapped === undefined ? undefined : this.#nearest(layer, snapped, true);
      if (!hit) return { id: layer.id, value: null, quality: {} };
      const raw = hit.chunk.values.get(layer.variable)![hit.index]!;
      const value = Number.isFinite(raw) ? raw : null;
      const quality = Object.fromEntries((hit.chunk.related.get(layer.variable) ?? []).map(name => {
        const flag = hit.chunk.values.get(name)?.[hit.index];
        return [name, flag !== undefined && Number.isFinite(flag) ? flag : null];
      }));
      const scale = frame?.scales.find(candidate => candidate.key === layer.scale);
      const y = value === null || !frame || !scale ? undefined : frame.plot.top + frame.plot.height - (value - scale.min) / (scale.max - scale.min) * frame.plot.height;
      return { id: layer.id, value, quality, y };
    }) };
  }

  #export(id: string): string {
    const chart = this.#charts.get(id);
    if (!chart) return '';
    const { layers, range } = chart.spec;
    const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
    const tracks = layers.map(layer => {
      const samples = new Map<number, [StoredChunk, number]>();
      const names = new Set<string>();
      for (const chunk of this.#chunks(layer)) {
        for (let index = lowerBound(chunk.time, range[0]), to = lowerBound(chunk.time, range[1]); index < to; index++) samples.set(chunk.time[index]!, [chunk, index]);
        for (const name of chunk.related.get(layer.variable) ?? []) names.add(name);
      }
      return { layer, samples, names: [...names] };
    });
    const label = (layer: ChartLayerSpec, name: string) => layers.length > 1 ? `${layer.id}:${layer.title}:${name}` : name;
    const cell = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? String(value) : '';
    const times = [...new Set(tracks.flatMap(track => [...track.samples.keys()]))].sort((left, right) => left - right);
    const header = ['time', ...tracks.flatMap(({ layer, names }) => [label(layer, layer.variable), ...names.map(name => label(layer, name))])].map(quote).join(',');
    return [header, ...times.map(instant => [new Date(instant).toISOString(), ...tracks.flatMap(({ layer, samples, names }) => {
      const [chunk, index] = samples.get(instant) ?? [];
      return [layer.variable, ...names].map(name => cell(chunk?.values.get(name)?.[index!]));
    })].join(','))].join('\r\n');
  }
}

import type { LazyDataCube, LoadedDataChunk } from '@observatory/data/ndarray';
import { timeAxisCoverage, type TimeAxis } from '@observatory/data/temporal';
import type { TimeRange } from '../time-range';
import { ndarray } from './ndarray';
import { aggregateChartSeries, chartAggregationTarget, mergeAggregationSeries } from './chart-aggregation';
import { lowerBound, renderChart, type RenderLayer } from './series-render';
import type { ChartFrame, ChartLayerSpec, ChartSpec, ProbeResult, SeriesRequest, SeriesResponse, SeriesSourceSpec } from './series-protocol';

interface StoredChunk {
  start: number;
  time: Float64Array;
  axes: Map<string, TimeAxis>;
  /** Render copies of the cube's jax-js arrays; the cube keeps the arrays themselves. */
  values: Map<string, ArrayLike<number>>;
  arrays: Map<string, unknown>;
  related: Map<string, readonly string[]>;
}
interface SampleHit { chunk: StoredChunk; axis: TimeAxis; index: number }
interface SourceState { cube: Promise<LazyDataCube>; chunks: Map<string, StoredChunk>; sorted?: StoredChunk[]; controller?: AbortController; closed: boolean; loading: boolean; annual: boolean }
interface ChartState { spec: ChartSpec; revision: number; frame?: ChartFrame; display?: Map<string, StoredChunk[]> }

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
    const state: SourceState = { chunks: new Map(), closed: false, loading: false,
      annual: spec.sampling.integration !== 'instantaneous' && (spec.sampling.step ?? spec.sampling.calendarStep) === 'P1Y'
        && (spec.sampling.timestampFormat === 'yyyy' || !!spec.sampling.integration), cube: ndarray().then(api => api.createCSVCube(spec.plan, {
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
          const coverage = [...state.chunks.get(event.chunk.source.id)!.axes.values()].map(timeAxisCoverage).filter(value => value !== undefined)
            .reduce<[number, number] | undefined>((extent, value) => extent ? [Math.min(extent[0], value[0]), Math.max(extent[1], value[1])] : [...value], undefined);
          this.#post({ type: 'loaded', source, generation, chunk: event.chunk.source.id, coverage });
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
    const coordinate = chunk.variables.values().next().value?.coords.get('time');
    const time = coordinate?.values;
    if (!time) throw new Error('The loaded variable has no time coordinate.');
    let stored = state.chunks.get(chunk.source.id);
    if (!stored) {
      stored = { start: chunk.source.start, time, axes: new Map(), values: new Map(), arrays: new Map(), related: new Map() };
      state.chunks.set(chunk.source.id, stored);
      state.sorted = undefined;
    }
    const target = stored;
    const changed = new Set<string>();
    await Promise.all([...chunk.variables].map(async ([name, array]) => {
      if (target.arrays.get(name) === array) return;
      const axis = array.coords.get('time');
      if (!axis) throw new Error(`${name} has no time coordinate`);
      target.axes.set(name, axis);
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
      let availableAggregationSteps: string[] = [];
      let aggregationError: string | undefined;
      chart.display = new Map(chart.spec.layers.map(layer => [layer.id, this.#chunks(layer)]));
      try {
        if (chart.spec.aggregationSteps?.length || chart.spec.aggregationStep) {
          const sources = chart.spec.layers.map(layer => mergeAggregationSeries(this.#chunks(layer).map(chunk => ({
            axis: chunk.axes.get(layer.variable)!, values: chunk.values.get(layer.variable)!,
          }))));
          const targets = new Map((chart.spec.aggregationSteps ?? []).map(step => [step, sources.map(source => source && chartAggregationTarget(source.axis, step))]));
          availableAggregationSteps = [...targets].filter(([, axes]) => axes.length && axes.every(Boolean)).map(([step]) => step);
          if (chart.spec.aggregationStep) {
            const step = chart.spec.aggregationStep;
            if (!availableAggregationSteps.includes(step)) throw new Error('Selected aggregation is unavailable for the loaded observations. Choose Native or another level.');
            chart.spec.layers.forEach((layer, index) => {
              const result = aggregateChartSeries(sources[index]!, targets.get(step)![index]!);
              chart.display!.set(layer.id, [{
                start: result.axis.values[0]!, time: result.axis.values, axes: new Map([[layer.variable, result.axis]]),
                values: new Map<string, ArrayLike<number>>([[layer.variable, result.values], [`${layer.variable}:count`, result.counts], [`${layer.variable}:coverage`, result.coverage]]),
                arrays: new Map(), related: new Map([[layer.variable, [`${layer.variable}:count`, `${layer.variable}:coverage`]]]),
              }]);
            });
          }
        }
      } catch (error) {
        aggregationError = messageOf(error);
        if (chart.spec.aggregationStep) chart.display.clear();
      }
      const layers: RenderLayer[] = chart.spec.layers.map(layer => ({ id: layer.id, color: layer.color, scale: layer.scale,
        annual: !chart.spec.aggregationStep && this.#sources.get(layer.source)?.annual,
        segments: this.#chunks(layer, chart).map(chunk => ({ ...chunk.axes.get(layer.variable)!, time: chunk.axes.get(layer.variable)!.values,
          values: chunk.values.get(layer.variable)! })) }));
      chart.frame = { ...renderChart(chart.spec, layers), availableAggregationSteps, aggregationStep: chart.spec.aggregationStep, aggregationError,
        pending: chart.spec.layers.some(layer => this.#sources.get(layer.source)?.loading) };
      this.#post({ type: 'frame', chart: id, revision: chart.revision, frame: chart.frame });
    }
    if (!this.#stale.size) { clearTimeout(this.#progressTimer); this.#progressTimer = undefined; }
  }

  #chunks(layer: ChartLayerSpec, chart?: ChartState): StoredChunk[] {
    if (chart?.spec.aggregationStep) return chart.display?.get(layer.id) ?? [];
    const state = this.#sources.get(layer.source);
    if (!state) return [];
    state.sorted ??= [...state.chunks.values()].sort((left, right) => left.start - right.start);
    return state.sorted.filter(chunk => chunk.values.has(layer.variable));
  }

  /** Nearest sample within one sampling step (or half a step when `strict`). */
  #nearest(layer: ChartLayerSpec, time: number, chart: ChartState, strict = false): SampleHit | undefined {
    let best: (SampleHit & { distance: number }) | undefined;
    for (const chunk of this.#chunks(layer, chart)) {
      const axis = chunk.axes.get(layer.variable)!;
      const exact = lowerBound(axis.values, time);
      if (axis.values[exact] === time) return { chunk, axis, index: exact };
      if (axis.bounds) {
        for (let index = 0; index < axis.values.length; index++) {
          const distance = Math.abs(axis.values[index]! - time);
          if (axis.bounds.start[index]! <= time && time < axis.bounds.end[index]! && (!best || distance < best.distance)) best = { chunk, axis, index, distance };
        }
        continue;
      }
      const step = axis.values.length > 1 ? axis.values[1]! - axis.values[0]! : Infinity;
      const at = lowerBound(axis.values, time);
      for (const index of [at - 1, at]) {
        if (index < 0 || index >= axis.values.length) continue;
        const distance = Math.abs(axis.values[index]! - time);
        if (distance <= (strict ? step / 2 : step) && (!best || distance < best.distance)) best = { chunk, axis, index, distance };
      }
    }
    return best;
  }

  #aligned(layer: ChartLayerSpec, anchor: SampleHit, chart: ChartState): SampleHit | undefined {
    for (const chunk of this.#chunks(layer, chart)) {
      const axis = chunk.axes.get(layer.variable)!;
      if (axis === anchor.axis) return anchor;
      if (axis.bounds && anchor.axis.bounds) {
        const index = axis.bounds.start.findIndex((start, at) => start === anchor.axis.bounds!.start[anchor.index] && axis.bounds!.end[at] === anchor.axis.bounds!.end[anchor.index]);
        if (index >= 0) return { chunk, axis, index };
      }
      if (axis.nominalValues && anchor.axis.nominalValues) {
        const index = lowerBound(axis.nominalValues, anchor.axis.nominalValues[anchor.index]!);
        if (axis.nominalValues[index] === anchor.axis.nominalValues[anchor.index]) return { chunk, axis, index };
      }
    }
    if (!anchor.axis.bounds && !anchor.axis.nominalValues) return this.#nearest(layer, anchor.axis.values[anchor.index]!, chart, true);
  }

  #probe(id: string, time: number): ProbeResult {
    const chart = this.#charts.get(id);
    if (!chart) return { layers: [] };
    const { spec, frame } = chart;
    let snapped: number | undefined;
    let anchor: SampleHit | undefined;
    for (const layer of spec.layers) {
      const hit = this.#nearest(layer, time, chart);
      if (hit) { anchor = hit; snapped = hit.axis.values[hit.index]; break; }
    }
    return { time: snapped, layers: spec.layers.map(layer => {
      const hit = anchor ? this.#aligned(layer, anchor, chart) : undefined;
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
      for (const chunk of this.#chunks(layer, chart)) {
        const axis = chunk.axes.get(layer.variable)!;
        for (let index = 0; index < axis.values.length; index++) {
          if (axis.bounds ? axis.bounds.start[index]! < range[1] && axis.bounds.end[index]! > range[0]
            : axis.values[index]! >= range[0] && axis.values[index]! < range[1]) samples.set(axis.values[index]!, [chunk, index]);
        }
        for (const name of chunk.related.get(layer.variable) ?? []) names.add(name);
      }
      return { layer, samples, names: [...names] };
    });
    const label = (layer: ChartLayerSpec, name: string) => layers.length > 1 ? `${layer.id}:${layer.title}:${name}` : name;
    const cell = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? String(value) : '';
    const times = [...new Set(tracks.flatMap(track => [...track.samples.keys()]))].sort((left, right) => left - right);
    const intervals = chart.spec.aggregationStep ? ['interval_start', 'interval_end'] : [];
    const header = ['time', ...tracks.flatMap(({ layer, names }) => [label(layer, layer.variable), ...[...names, ...intervals].map(name => label(layer, name))])].map(quote).join(',');
    return [header, ...times.map(instant => [new Date(instant).toISOString(), ...tracks.flatMap(({ layer, samples, names }) => {
      const [chunk, index] = samples.get(instant) ?? [];
      const values = [layer.variable, ...names].map(name => cell(chunk?.values.get(name)?.[index!]));
      if (intervals.length) {
        const bounds = chunk?.axes.get(layer.variable)?.bounds;
        values.push(...(bounds && index !== undefined ? [bounds.start[index]!, bounds.end[index]!].map(time => new Date(time).toISOString()) : ['', '']));
      }
      return values;
    })].join(','))].join('\r\n');
  }
}

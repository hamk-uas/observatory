import type { LazyDataCube, LoadedDataChunk, NdDataArray } from '@observatory/data/ndarray';
import { timeAxisCoverage, type TimeAxis, type TimeSampling } from '@observatory/data/temporal';
import { ComputationRuntime, createMemoryComputationSource, type ComputationGraph, type ComputationSource, type TemporalSeries } from '@observatory/data/computation';
import { uncoveredRanges, type TimeRange } from '../time-range';
import { ndarray } from './ndarray';
import { chartAggregationSampling, mergeAggregationSeries } from './chart-aggregation';
import { renderChart, type RenderLayer } from './series-render';
import type { ChartFrame, ChartLayerSpec, ChartSpec, ProbeResult, SeriesRequest, SeriesResponse, SeriesSourceSpec } from './series-protocol';
import { lowerBound } from '@observatory/data/utils';

interface StoredChunk {
  start: number;
  attrs?: Readonly<Record<string, unknown>>;
  time: Float64Array;
  axes: Map<string, TimeAxis>;
  /** Render copies of the cube's jax-js arrays; the cube keeps the arrays themselves. */
  values: Map<string, ArrayLike<number>>;
  arrays: Map<string, NdDataArray>;
  related: Map<string, readonly string[]>;
}
interface SampleHit { chunk: StoredChunk; axis: TimeAxis; index: number }
interface GraphVariable { series: TemporalSeries; reader: ComputationSource; sampling: Map<string, TimeSampling | undefined> }
interface SourceState { cube?: Promise<LazyDataCube>; chunks: Map<string, StoredChunk>; graphVariables: Map<string, GraphVariable>; sorted?: StoredChunk[]; controller?: AbortController; closed: boolean; loading: boolean; annual: boolean;
  /** Computed sources only: spans whose samples are final. */
  loaded?: readonly TimeRange[] }

/** Aggregated bins whose period is not yet fully loaded are missing, so a partly loaded month or year never looks complete. */
function hideIncompleteBins(axis: TimeAxis, values: ArrayLike<number>, loaded: readonly TimeRange[]): ArrayLike<number> {
  if (!axis.bounds) return values;
  const shown = Float64Array.from(values);
  for (let index = 0; index < shown.length; index++) {
    if (uncoveredRanges([axis.bounds.start[index]!, axis.bounds.end[index]!], loaded).length) shown[index] = NaN;
  }
  return shown;
}
interface PreparedChart {
  display: Map<string, StoredChunk[]>;
  graphs: Map<string, { graph: ComputationGraph; coverage: TimeRange }>;
  availableAggregationSteps: string[];
  aggregationError?: string;
}
interface ChartState { spec: ChartSpec; revision: number; frame?: ChartFrame; prepared?: PreparedChart; controller?: AbortController }

const THROTTLE_MS = 50;
const VIEW_THROTTLE_MS = 16;
/** Cadence for redrawing charts that already show data while more chunks arrive. */
const PROGRESS_MS = 500;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const aggregationKey = (spec: ChartSpec) => JSON.stringify([
  spec.layers.map(layer => [layer.id, layer.source, layer.variable]), spec.aggregationSteps ?? [], spec.aggregationStep,
  spec.aggregationMethod, spec.aggregationPartial,
]);

/** Owns jax-js cubes, loading and SVG rendering; runs in a worker or, as a fallback, in-process. */
export class SeriesEngine {
  readonly #post: (message: SeriesResponse) => void;
  readonly #sources = new Map<string, SourceState>();
  readonly #charts = new Map<string, ChartState>();
  readonly #computation = new ComputationRuntime();
  readonly #dirty = new Set<string>();
  readonly #stale = new Set<string>();
  #timer: ReturnType<typeof setTimeout> | undefined;
  #timerDue = 0;
  #progressTimer: ReturnType<typeof setTimeout> | undefined;
  #flushed = -Infinity;

  constructor(post: (message: SeriesResponse) => void) {
    this.#post = post;
  }

  handle(message: SeriesRequest): void {
    switch (message.type) {
      case 'computed': {
        if (message.reset) this.#close(message.source);
        let state = this.#sources.get(message.source);
        if (!state) {
          state = { chunks: new Map(), graphVariables: new Map(), closed: false, loading: false, annual: false };
          this.#sources.set(message.source, state);
          this.#computation.setSource(message.source, {
            read: (variable, range, signal) => {
              const snapshot = this.#graphVariable({ source: message.source, variable });
              if (!snapshot) throw new Error(`No computed observations for ${message.source}`);
              return snapshot.reader.read(variable, range, signal);
            },
          });
        }
        state.loading = message.pending;
        if (message.loaded) state.loaded = message.loaded;
        if (message.series) {
          const { axis, values } = message.series;
          state.annual = message.series.attrs['viewer:annual'] === true;
          state.chunks.set(JSON.stringify(Array.from(axis.values)), { start: axis.values[0]!, time: axis.values, attrs: message.series.attrs,
            axes: new Map([[message.variable, axis]]), values: new Map([[message.variable, values]]), arrays: new Map(), related: new Map() });
          state.sorted = undefined;
        }
        this.#invalidate(message.source, undefined, !message.pending);
        break;
      }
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
      case 'chart': {
        const previous = this.#charts.get(message.chart);
        previous?.controller?.abort();
        const viewOnly = !!previous && aggregationKey(previous.spec) === aggregationKey(message.spec);
        this.#charts.set(message.chart, {
          spec: message.spec, revision: message.revision, frame: previous?.frame,
          prepared: viewOnly ? previous.prepared : undefined,
        });
        // Zooming and panning reuse the prepared data, so they render at display rate rather than the streaming throttle.
        this.#schedule(message.chart, viewOnly ? VIEW_THROTTLE_MS : THROTTLE_MS);
        break;
      }
      case 'drop-chart': this.#charts.get(message.chart)?.controller?.abort(); this.#charts.delete(message.chart); this.#dirty.delete(message.chart); this.#stale.delete(message.chart); break;
      case 'probe': this.#post({ type: 'probe', id: message.id, result: this.#probe(message.chart, message.time) }); break;
      case 'export': this.#post({ type: 'export', id: message.id, csv: this.#export(message.chart) }); break;
    }
  }

  dispose(): void {
    clearTimeout(this.#timer);
    clearTimeout(this.#progressTimer);
    for (const source of [...this.#sources.keys()]) this.#close(source);
    for (const chart of this.#charts.values()) chart.controller?.abort();
    this.#computation.dispose();
    this.#charts.clear(); this.#dirty.clear(); this.#stale.clear();
  }

  #open(source: string, spec: SeriesSourceSpec): void {
    this.#close(source);
    const state: SourceState = { chunks: new Map(), graphVariables: new Map(), closed: false, loading: false,
      annual: spec.sampling.integration !== 'instantaneous' && (spec.sampling.step ?? spec.sampling.calendarStep) === 'P1Y'
        && (spec.sampling.timestampFormat === 'yyyy' || !!spec.sampling.integration), cube: ndarray().then(api => api.createCSVCube(spec.plan, {
      sampling: spec.sampling, documents: new Map(Object.entries(spec.documents)),
      onWarning: message => this.#post({ type: 'warning', source, message }) })) };
    state.cube!.catch(() => {});
    this.#sources.set(source, state);
    this.#computation.setSource(source, {
      read: (variable, range, signal) => {
        const snapshot = this.#graphVariable({ source, variable });
        if (!snapshot) throw new Error(`No loaded observations for ${source}:${variable}`);
        return snapshot.reader.read(variable, range, signal);
      },
    });
  }

  #close(source: string): void {
    const state = this.#sources.get(source);
    if (!state) return;
    state.closed = true;
    state.controller?.abort();
    void state.cube?.then(cube => cube.dispose(), () => {});
    this.#sources.delete(source);
    this.#computation.removeSource(source);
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
        if (!cube) throw new Error('Computed sources are supplied by the spatial computation graph');
        if (variables.length) for await (const event of cube.stream({ variables, start: range[0], end: range[1], signal })) {
          if (signal.aborted) return;
          if (event.status === 'error') { this.#post({ type: 'failed', source, generation, chunk: event.source.id, message: messageOf(event.error) }); continue; }
          const changed = await this.#store(state, event.chunk);
          if (changed.size && !state.closed) this.#invalidate(source, changed);
          if (signal.aborted || state.closed) return;
          const coverage = [...state.chunks.get(event.chunk.source.id)!.axes.values()].map(timeAxisCoverage).filter(value => value !== undefined)
            .reduce<[number, number] | undefined>((extent, value) => extent ? [Math.min(extent[0], value[0]), Math.max(extent[1], value[1])] : [...value], undefined);
          this.#post({ type: 'loaded', source, generation, chunk: event.chunk.source.id, coverage });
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
    const snapshots = this.#sources.get(source)?.graphVariables;
    if (variables) for (const variable of variables) snapshots?.delete(variable);
    else snapshots?.clear();
    this.#computation.invalidateSource(source, variables);
    for (const [id, chart] of this.#charts) {
      if (!chart.spec.layers.some(layer => layer.source === source && (!variables || variables.has(layer.variable)))) continue;
      chart.prepared = undefined;
      chart.controller?.abort();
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

  #schedule(chart: string, throttle = THROTTLE_MS): void {
    this.#dirty.add(chart);
    const due = this.#flushed + throttle;
    if (this.#timer !== undefined) {
      if (due >= this.#timerDue) return;
      clearTimeout(this.#timer);
    }
    this.#timerDue = due;
    this.#timer = setTimeout(() => this.#flush(), Math.max(0, due - performance.now()));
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
      void this.#render(id, chart);
    }
    if (!this.#stale.size) { clearTimeout(this.#progressTimer); this.#progressTimer = undefined; }
  }

  async #render(id: string, chart: ChartState): Promise<void> {
    chart.controller?.abort();
    const controller = new AbortController();
    chart.controller = controller;
    this.#post({ type: 'working', chart: id, revision: chart.revision });
    chart.prepared ??= this.#prepare(chart.spec);
    const prepared = chart.prepared;
    let aggregationError = prepared.aggregationError;
    let failed = false;
    try {
      if (chart.spec.aggregationStep && !aggregationError) {
        const display = new Map<string, StoredChunk[]>();
        await Promise.all(chart.spec.layers.map(async layer => {
          const { graph, coverage } = prepared.graphs.get(layer.id)!;
          const range: TimeRange = [Math.max(coverage[0], chart.spec.range[0]), Math.min(coverage[1], chart.spec.range[1])];
          if (range[0] >= range[1]) { display.set(layer.id, []); return; }
          const result = await this.#computation.evaluate(graph, { range, signal: controller.signal,
            onProgress: progress => {
              if (!controller.signal.aborted) this.#post({ type: 'working', chart: id, revision: chart.revision, progress });
            },
          });
          const loaded = this.#sources.get(layer.source)?.loaded;
          const values = loaded ? hideIncompleteBins(result.axis, result.values, loaded) : result.values;
          display.set(layer.id, [{
            start: result.axis.values[0]!, time: result.axis.values, axes: new Map([[layer.variable, result.axis]]),
            values: new Map<string, ArrayLike<number>>([[layer.variable, values], [`${layer.variable}:count`, result.counts!], [`${layer.variable}:coverage`, result.coverage!]]),
            arrays: new Map(), related: new Map([[layer.variable, [`${layer.variable}:count`, `${layer.variable}:coverage`]]]),
          }]);
        }));
        if (controller.signal.aborted || this.#charts.get(id) !== chart) return;
        prepared.display = display;
      }
    } catch (error) {
      if (controller.signal.aborted || this.#charts.get(id) !== chart) return;
      aggregationError = messageOf(error);
      prepared.display.clear();
      failed = true;
      controller.abort();
    }
    if ((!failed && controller.signal.aborted) || this.#charts.get(id) !== chart) return;
    const layers: RenderLayer[] = chart.spec.layers.map(layer => ({ id: layer.id, color: layer.color, scale: layer.scale,
      annual: !chart.spec.aggregationStep && this.#sources.get(layer.source)?.annual,
      segments: this.#chunks(layer, chart).map(chunk => ({ ...chunk.axes.get(layer.variable)!, time: chunk.axes.get(layer.variable)!.nominalValues ?? chunk.axes.get(layer.variable)!.values,
        values: chunk.values.get(layer.variable)! })) }));
    chart.frame = { ...renderChart(chart.spec, layers), availableAggregationSteps: prepared.availableAggregationSteps,
      aggregationStep: chart.spec.aggregationStep, aggregationMethod: chart.spec.aggregationStep ? chart.spec.aggregationMethod ?? 'mean' : undefined,
      aggregationError, pending: chart.spec.layers.some(layer => this.#sources.get(layer.source)?.loading) };
    this.#post({ type: 'frame', chart: id, revision: chart.revision, frame: chart.frame });
  }

  #graphVariable(layer: Pick<ChartLayerSpec, 'source' | 'variable'>): GraphVariable | undefined {
    const state = this.#sources.get(layer.source);
    if (!state) return undefined;
    const cached = state.graphVariables.get(layer.variable);
    if (cached) return cached;
    const chunks = this.#chunks(layer);
    const merged = mergeAggregationSeries(chunks.map(chunk => ({
      axis: chunk.axes.get(layer.variable)!, values: chunk.values.get(layer.variable)!,
    })));
    if (!merged) return undefined;
    const series: TemporalSeries = { ...merged, values: Float64Array.from(merged.values), width: 1, attrs: chunks[0]?.arrays.get(layer.variable)?.attrs ?? chunks[0]?.attrs ?? {} };
    const snapshot = { series, reader: createMemoryComputationSource(new Map([[layer.variable, series]])), sampling: new Map<string, TimeSampling | undefined>() };
    state.graphVariables.set(layer.variable, snapshot);
    return snapshot;
  }

  #prepare(spec: ChartSpec): PreparedChart {
    const prepared: PreparedChart = {
      display: new Map(spec.layers.map(layer => [layer.id, this.#chunks(layer)])), graphs: new Map(), availableAggregationSteps: [],
    };
    try {
      if (spec.aggregationSteps?.length || spec.aggregationStep) {
        const sources = spec.layers.map(layer => this.#graphVariable(layer));
        const targets = new Map((spec.aggregationSteps ?? []).map(step => [step, sources.map(source => {
          if (!source) return undefined;
          if (!source.sampling.has(step)) source.sampling.set(step, chartAggregationSampling(source.series.axis, step));
          return source.sampling.get(step);
        })]));
        prepared.availableAggregationSteps = [...targets].filter(([, axes]) => axes.length && axes.every(Boolean)).map(([step]) => step);
        if (spec.aggregationStep) {
          const step = spec.aggregationStep;
          if (!prepared.availableAggregationSteps.includes(step)) throw new Error('Selected aggregation is unavailable for the loaded observations. Choose Native or another level.');
          spec.layers.forEach((layer, index) => {
            prepared.graphs.set(layer.id, {
              coverage: timeAxisCoverage(sources[index]!.series.axis)!,
              graph: { nodes: [
                { id: 'source', kind: 'source', source: layer.source },
                { id: 'variable', kind: 'variable', input: 'source', variable: layer.variable },
                { id: 'aggregate', kind: spec.aggregationMethod === 'sum' ? 'temporal-sum' : 'temporal-mean', input: 'variable',
                  sampling: targets.get(step)![index]!, partial: spec.aggregationPartial ?? 'allow' },
              ], output: 'aggregate' },
            });
          });
        }
      }
    } catch (error) {
      prepared.aggregationError = messageOf(error);
      if (spec.aggregationStep) prepared.display.clear();
    }
    return prepared;
  }

  #chunks(layer: Pick<ChartLayerSpec, 'source' | 'variable'> & { id?: string }, chart?: ChartState): StoredChunk[] {
    if (chart?.spec.aggregationStep) return chart.prepared?.display.get(layer.id!) ?? [];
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
      if (axis.nominalValues) {
        const nominal = lowerBound(axis.nominalValues, time);
        if (axis.nominalValues[nominal] === time) return { chunk, axis, index: nominal };
      }
      const exact = lowerBound(axis.values, time);
      if (axis.values[exact] === time) return { chunk, axis, index: exact };
      if (axis.bounds) {
        for (let index = 0; index < axis.values.length; index++) {
          const distance = Math.abs(axis.values[index]! - time);
          if (axis.bounds.start[index]! <= time && time < axis.bounds.end[index]! && (!best || distance < best.distance)) best = { chunk, axis, index, distance };
        }
        continue;
      }
      const coordinates = axis.nominalValues ?? axis.values;
      const step = coordinates.length > 1 ? coordinates[1]! - coordinates[0]! : Infinity;
      const at = lowerBound(coordinates, time);
      for (const index of [at - 1, at]) {
        if (index < 0 || index >= axis.values.length) continue;
        const distance = Math.abs(coordinates[index]! - time);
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
      if (hit) { anchor = hit; snapped = hit.axis.nominalValues?.[hit.index] ?? hit.axis.values[hit.index]; break; }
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

import type { LazyDataCube, LoadedDataChunk, NdDataArray } from '@observatory/data/ndarray';
import { timeAxisCoverage, type TimeAxis, type TimeSampling } from '@observatory/data/temporal';
import { ComputationRuntime, createMemoryComputationSource, type ComputationGraph, type ComputationSource, type TemporalSeries } from '@observatory/data/computation';
import {
  combinedStandardUncertainty, concatenateUncertaintyStates, createUncertaintySlot,
  type CorrelationAssumption, type DeclaredUncertaintyComponent, type UncertaintyInterval, type UncertaintyState,
} from '@observatory/data/uncertainty';
import { divideUnits, parseUnit } from '@observatory/data/units';
import { uncoveredRanges, type TimeRange } from '../time-range';
import { ndarray } from './ndarray';
import { chartAggregationSampling, mergeAggregationSeries } from './chart-aggregation';
import { prepareRenderLayer, renderChart, type RenderLayer } from './series-render';
import type { ChartFrame, ChartLayerSpec, ChartSpec, ChartUncertaintyMetadata, ProbeInterval, ProbeResult, SeriesRequest, SeriesResponse, SeriesSourceSpec } from './series-protocol';
import { lowerBound } from '@observatory/data/utils';

const UNCERTAINTY_RELATIONS = new Set(['standard_error', 'random_uncertainty', 'systematic_uncertainty']);
const INTERVAL_RELATIONS = new Set(['lower_bound', 'upper_bound']);

function scaleBoundArray(raw: ArrayLike<number>, dataUnit: unknown, boundUnit: unknown): Float64Array {
  const dStr = typeof dataUnit === 'string' ? dataUnit.trim() : '';
  const bStr = typeof boundUnit === 'string' ? boundUnit.trim() : '';
  let factor = 1;
  if (dStr && bStr && dStr !== bStr) {
    const ratio = divideUnits(parseUnit(bStr), parseUnit(dStr));
    if (ratio.factors.length === 0 && Number.isFinite(ratio.scale) && ratio.scale > 0) {
      factor = ratio.scale;
    }
  }
  return factor === 1 ? Float64Array.from(raw) : Float64Array.from(raw, v => v * factor);
}

interface StoredChunk {
  start: number;
  attrs?: Readonly<Record<string, unknown>>;
  time: Float64Array;
  axes: Map<string, TimeAxis>;
  /** Render copies of the cube's jax-js arrays; the cube keeps the arrays themselves. */
  values: Map<string, ArrayLike<number>>;
  uncertainties: Map<string, UncertaintyState>;
  uncertaintyIntervals: Map<string, readonly UncertaintyInterval[]>;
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
  rawDisplay: Map<string, StoredChunk[]>;
  display: Map<string, StoredChunk[]>;
  graphs: Map<string, { graph: ComputationGraph; coverage: TimeRange }>;
  availableAggregationSteps: string[];
  layerAvailableAggregationSteps: Record<string, string[]>;
  hasUncertainty: boolean;
  hasSigmaUncertainty: boolean;
  layerHasSigmaUncertainty: Record<string, boolean>;
  needsTemporalCorrelation: boolean;
  layerNeedsTemporalCorrelation: Record<string, boolean>;
  missingTemporalCorrelationLayers: string[];
  hasAnyAggregatedLayer: boolean;
  aggregationError?: string;
  renderLayers?: RenderLayer[];
  uncertaintyMetadata?: ChartUncertaintyMetadata;
}
interface ChartState { spec: ChartSpec; revision: number; frame?: ChartFrame; prepared?: PreparedChart; controller?: AbortController }

const THROTTLE_MS = 50;
const VIEW_THROTTLE_MS = 16;
/** Cadence for redrawing charts that already show data while more chunks arrive. */
const PROGRESS_MS = 500;
const messageOf = (error: unknown) => error instanceof Error ? error.message : String(error);
const effectiveLayerStep = (layer: ChartLayerSpec, spec: ChartSpec): string | undefined =>
  layer.aggregationStep !== undefined ? (layer.aggregationStep || undefined) : spec.aggregationStep;
const effectiveLayerMethod = (layer: ChartLayerSpec, spec: ChartSpec): 'mean' | 'sum' =>
  layer.aggregationMethod ?? spec.aggregationMethod ?? 'mean';
const effectiveLayerCorrelation = (layer: ChartLayerSpec, spec: ChartSpec): CorrelationAssumption | undefined =>
  layer.temporalCorrelation ?? spec.temporalCorrelation;
const aggregationKey = (spec: ChartSpec) => JSON.stringify([
  spec.layers.map(layer => [
    layer.id,
    layer.source,
    layer.variable,
    effectiveLayerStep(layer, spec) ?? null,
    effectiveLayerMethod(layer, spec),
    effectiveLayerCorrelation(layer, spec) ?? null,
  ]),
  spec.aggregationSteps ?? [],
  spec.aggregationPartial,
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
          const { axis, values, uncertainty, uncertaintyIntervals: seriesIntervals } = message.series;
          state.annual = message.series.attrs['viewer:annual'] === true;
          const uncertainties = new Map<string, UncertaintyState>();
          if (uncertainty) uncertainties.set(message.variable, uncertainty);
          const uncertaintyIntervals = new Map<string, readonly UncertaintyInterval[]>();
          if (seriesIntervals?.length) uncertaintyIntervals.set(message.variable, seriesIntervals);
          state.chunks.set(JSON.stringify(Array.from(axis.values)), { start: axis.values[0]!, time: axis.values, attrs: message.series.attrs,
            axes: new Map([[message.variable, axis]]), values: new Map([[message.variable, values]]), uncertainties, uncertaintyIntervals, arrays: new Map(), related: new Map() });
          state.sorted = undefined;
        }
        this.#invalidate(message.source, undefined, !message.pending);
        if (!message.pending) this.#coalesceComputed(message.source, message.variable);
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
      case 'export-series': {
        void this.#exportSeries(message.source, message.variable, message.range).then(
          csv => this.#post({ type: 'export', id: message.id, csv }),
          error => this.#post({ type: 'export-error', id: message.id, message: messageOf(error) }),
        );
        break;
      }
      case 'read-series': {
        const snapshot = this.#graphVariable({ source: message.source, variable: message.variable });
        this.#post({ type: 'series-data', id: message.id, ...(snapshot ? { series: snapshot.series } : {}) });
        break;
      }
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
      stored = { start: chunk.source.start, time, axes: new Map(), values: new Map(), uncertainties: new Map(), uncertaintyIntervals: new Map(), arrays: new Map(), related: new Map() };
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
    for (const [name, measurement] of chunk.measurements) {
      const qualityRels = measurement.related.filter(relation =>
        !UNCERTAINTY_RELATIONS.has(relation.metadata.relation) && !INTERVAL_RELATIONS.has(relation.metadata.relation));
      target.related.set(name, qualityRels.map(relation => relation.metadata.column));
      const uncRels = measurement.related.filter(relation => UNCERTAINTY_RELATIONS.has(relation.metadata.relation));
      if (uncRels.length) {
        const dataVals = target.values.get(name)!;
        const dataUnit = measurement.data.attrs.unit ?? measurement.data.attrs.units;
        const slots = uncRels.map(rel => {
          const role: DeclaredUncertaintyComponent['role'] = rel.metadata.relation === 'random_uncertainty' ? 'random'
            : rel.metadata.relation === 'systematic_uncertainty' ? 'systematic' : 'standard_error';
          const uncValues = target.values.get(rel.metadata.column)!;
          const uncUnit = rel.data.attrs.unit ?? rel.data.attrs.units;
          const representation: DeclaredUncertaintyComponent['representation'] = rel.metadata.uncertainty_type === 'relative'
            ? (String(uncUnit ?? '').trim() === '%' ? 'percent' : 'relative') : 'absolute';
          const coverageFactor = typeof rel.metadata.multiplier === 'number' && rel.metadata.multiplier > 0 ? rel.metadata.multiplier : 1;
          const correlation: DeclaredUncertaintyComponent['correlation'] = role === 'random' ? { time: 'independent' }
            : role === 'systematic' ? { time: 'correlated' } : {};
          return createUncertaintySlot({
            source: String(measurement.data.attrs.source_href ?? chunk.source.href),
            variable: name,
            component: {
              variable: rel.metadata.column,
              role,
              representation,
              coverageFactor,
              correlation,
              provenance: rel.metadata.provenance === 'selected' ? 'selected' : 'declared',
            },
            rawValues: uncValues,
            dataValues: dataVals,
            dataUnit,
            uncertaintyUnit: uncUnit,
          });
        });
        target.uncertainties.set(name, { characterisation: 'characterised', slots });
      } else {
        target.uncertainties.delete(name);
      }

      const lowerRels = measurement.related.filter(relation => relation.metadata.relation === 'lower_bound');
      const upperRels = measurement.related.filter(relation => relation.metadata.relation === 'upper_bound');
      if (lowerRels.length && upperRels.length) {
        const dataUnit = measurement.data.attrs.unit ?? measurement.data.attrs.units;
        const intervals: UncertaintyInterval[] = [];
        for (const lowerRel of lowerRels) {
          const intervalId = String(lowerRel.metadata.intervalId ?? 'bounds');
          const upperRel = upperRels.find(r => String(r.metadata.intervalId ?? 'bounds') === intervalId);
          if (!upperRel) continue;
          const loVals = target.values.get(lowerRel.metadata.column);
          const hiVals = target.values.get(upperRel.metadata.column);
          if (!loVals || !hiVals) continue;
          const loUnit = lowerRel.data.attrs.unit ?? lowerRel.data.attrs.units;
          const hiUnit = upperRel.data.attrs.unit ?? upperRel.data.attrs.units;
          const coverage = typeof lowerRel.metadata.coverage === 'number' && Number.isFinite(lowerRel.metadata.coverage)
            ? lowerRel.metadata.coverage : undefined;
          const label = typeof lowerRel.metadata.label === 'string' && lowerRel.metadata.label
            ? lowerRel.metadata.label : undefined;
          intervals.push({
            id: intervalId,
            ...(label ? { label } : {}),
            ...(coverage !== undefined ? { coverage } : {}),
            lower: scaleBoundArray(loVals, dataUnit, loUnit),
            upper: scaleBoundArray(hiVals, dataUnit, hiUnit),
            columns: [lowerRel.metadata.column, upperRel.metadata.column],
          });
        }
        if (intervals.length) target.uncertaintyIntervals.set(name, intervals);
        else target.uncertaintyIntervals.delete(name);
      } else {
        target.uncertaintyIntervals.delete(name);
      }
    }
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
    const needsTemporalCorrelationPrompt = prepared.missingTemporalCorrelationLayers.length > 0;
    let failed = false;
    try {
      if (prepared.hasAnyAggregatedLayer && !aggregationError) {
        const display = new Map<string, StoredChunk[]>();
        await Promise.all(chart.spec.layers.map(async layer => {
          const step = effectiveLayerStep(layer, chart.spec);
          if (!step) {
            display.set(layer.id, prepared.rawDisplay.get(layer.id) ?? []);
            return;
          }
          if (prepared.missingTemporalCorrelationLayers.includes(layer.id)) {
            display.set(layer.id, []);
            return;
          }
          const entry = prepared.graphs.get(layer.id);
          if (!entry) { display.set(layer.id, []); return; }
          const { graph, coverage } = entry;
          const range: TimeRange = [Math.max(coverage[0], chart.spec.range[0]), Math.min(coverage[1], chart.spec.range[1])];
          if (range[0] >= range[1]) { display.set(layer.id, []); return; }
          const result = await this.#computation.evaluate(graph, { range, signal: controller.signal,
            onProgress: progress => {
              if (!controller.signal.aborted) this.#post({ type: 'working', chart: id, revision: chart.revision, progress });
            },
          });
          const loaded = this.#sources.get(layer.source)?.loaded;
          const values = loaded ? hideIncompleteBins(result.axis, result.values, loaded) : result.values;
          const uncertainties = new Map<string, UncertaintyState>();
          if (result.uncertainty) {
            uncertainties.set(layer.variable, loaded ? {
              ...result.uncertainty,
              slots: result.uncertainty.slots.map(slot => ({
                ...slot,
                values: Float64Array.from(hideIncompleteBins(result.axis, slot.values, loaded)),
                signedValues: slot.signedValues && Float64Array.from(hideIncompleteBins(result.axis, slot.signedValues, loaded)),
              })),
            } : result.uncertainty);
          }
          display.set(layer.id, [{
            start: result.axis.values[0]!, time: result.axis.values, axes: new Map([[layer.variable, result.axis]]),
            values: new Map<string, ArrayLike<number>>([[layer.variable, values], [`${layer.variable}:count`, result.counts!], [`${layer.variable}:coverage`, result.coverage!]]),
            uncertainties,
            uncertaintyIntervals: new Map(),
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
    let layers: RenderLayer[];
    let uncertaintyMetadata: ChartUncertaintyMetadata | undefined;
    if (!prepared.hasAnyAggregatedLayer) {
      if (!prepared.renderLayers) {
        const built = this.#buildRenderLayers(chart.spec, chart);
        prepared.renderLayers = built.layers;
        prepared.uncertaintyMetadata = built.uncertaintyMetadata;
      }
      layers = prepared.renderLayers.map((layer, index) => {
        const specLayer = chart.spec.layers[index]!;
        return layer.color === specLayer.color && layer.scale === specLayer.scale
          ? layer
          : { ...layer, color: specLayer.color, scale: specLayer.scale };
      });
      uncertaintyMetadata = prepared.uncertaintyMetadata;
    } else {
      const built = this.#buildRenderLayers(chart.spec, chart);
      layers = built.layers;
      uncertaintyMetadata = built.uncertaintyMetadata;
    }
    chart.frame = { ...renderChart(chart.spec, layers), availableAggregationSteps: prepared.availableAggregationSteps,
      layerAvailableAggregationSteps: prepared.layerAvailableAggregationSteps,
      aggregationStep: chart.spec.aggregationStep, aggregationMethod: chart.spec.aggregationStep ? chart.spec.aggregationMethod ?? 'mean' : undefined,
      hasUncertainty: prepared.hasUncertainty,
      hasSigmaUncertainty: prepared.hasSigmaUncertainty,
      layerHasSigmaUncertainty: prepared.layerHasSigmaUncertainty,
      needsTemporalCorrelation: prepared.needsTemporalCorrelation,
      layerNeedsTemporalCorrelation: prepared.layerNeedsTemporalCorrelation,
      ...(prepared.missingTemporalCorrelationLayers.length ? { missingTemporalCorrelationLayers: prepared.missingTemporalCorrelationLayers } : {}),
      ...(needsTemporalCorrelationPrompt ? { needsTemporalCorrelationPrompt: true } : {}),
      ...(uncertaintyMetadata ? { uncertaintyMetadata } : {}),
      aggregationError, pending: chart.spec.layers.some(layer => this.#sources.get(layer.source)?.loading) };
    this.#post({ type: 'frame', chart: id, revision: chart.revision, frame: chart.frame });
  }

  #coalesceComputed(source: string, variable: string): void {
    const state = this.#sources.get(source);
    if (!state || state.chunks.size <= 1) return;
    for (const chunk of state.chunks.values()) {
      if (chunk.values.size !== 1 || !chunk.values.has(variable) || chunk.arrays.size || chunk.related.size) return;
    }
    try {
      const snapshot = this.#graphVariable({ source, variable });
      if (!snapshot) return;
      const { axis, values, uncertainty, uncertaintyIntervals: seriesIntervals, attrs } = snapshot.series;
      if (!axis.values.length) return;
      for (let i = 1; i < axis.values.length; i++) {
        if (axis.values[i]! <= axis.values[i - 1]!) return;
      }
      const uncertainties = new Map<string, UncertaintyState>();
      if (uncertainty) uncertainties.set(variable, uncertainty);
      const uncertaintyIntervals = new Map<string, readonly UncertaintyInterval[]>();
      if (seriesIntervals?.length) uncertaintyIntervals.set(variable, seriesIntervals);
      state.chunks.clear();
      state.chunks.set('coalesced', {
        start: axis.values[0]!,
        time: axis.values,
        attrs,
        axes: new Map([[variable, axis]]),
        values: new Map([[variable, values]]),
        uncertainties,
        uncertaintyIntervals,
        arrays: new Map(),
        related: new Map(),
      });
      state.sorted = undefined;
    } catch {
      // Incompatible chunk integration/timezone metadata: keep separate chunks.
    }
  }

  #buildRenderLayers(spec: ChartSpec, chart: ChartState): { layers: RenderLayer[]; uncertaintyMetadata?: ChartUncertaintyMetadata } {
    const spaceAssumptions = new Set<CorrelationAssumption>();
    const timeAssumptions = new Set<CorrelationAssumption>();
    const uncharacterised = new Set<string>();
    const layers: RenderLayer[] = spec.layers.map(layer => {
      const isAggregated = Boolean(effectiveLayerStep(layer, spec));
      return prepareRenderLayer({
        id: layer.id,
        color: layer.color,
        scale: layer.scale,
        annual: !isAggregated && this.#sources.get(layer.source)?.annual,
        segments: this.#chunks(layer, chart).map(chunk => {
          const values = chunk.values.get(layer.variable)!;
          const uncState = chunk.uncertainties.get(layer.variable);
          if (uncState) {
            for (const slot of uncState.slots) {
              if (slot.assumptions?.space) spaceAssumptions.add(slot.assumptions.space);
              if (slot.assumptions?.time) timeAssumptions.add(slot.assumptions.time);
            }
            for (const name of uncState.uncharacterised ?? []) uncharacterised.add(name);
          }
          const combined = combinedStandardUncertainty(uncState, values.length, values);
          const intervals = !isAggregated ? chunk.uncertaintyIntervals.get(layer.variable) : undefined;
          return {
            ...chunk.axes.get(layer.variable)!,
            time: chunk.axes.get(layer.variable)!.nominalValues ?? chunk.axes.get(layer.variable)!.values,
            values,
            ...(combined ? { uncertainty: combined } : {}),
            ...(intervals?.length ? { uncertaintyIntervals: intervals } : {}),
          };
        }),
      });
    });
    const uncertaintyMetadata: ChartUncertaintyMetadata | undefined = (spaceAssumptions.size || timeAssumptions.size || uncharacterised.size)
      ? {
        ...(spaceAssumptions.size ? { spaceAssumptions: [...spaceAssumptions] } : {}),
        ...(timeAssumptions.size ? { timeAssumptions: [...timeAssumptions] } : {}),
        ...(uncharacterised.size ? { uncharacterised: [...uncharacterised] } : {}),
      } : undefined;
    return { layers, uncertaintyMetadata };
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
    // Merge non-overlapping chunk uncertainties in the same order as mergeAggregationSeries (latest chunk wins per timestamp).
    let uncertainty: UncertaintyState | undefined;
    if (chunks.some(chunk => chunk.uncertainties.has(layer.variable))) {
      // Align chunk uncertainties onto merged.axis.values timestamps.
      const timeIndex = new Map<number, number>();
      merged.axis.values.forEach((t, idx) => timeIndex.set(t, idx));
      const allUncs = chunks.map(c => c.uncertainties.get(layer.variable)).filter((u): u is UncertaintyState => !!u);
      const effectIds = [...new Set(allUncs.flatMap(u => u.slots.map(s => s.effectId)))];
      const len = merged.values.length;
      const slots = effectIds.map(effectId => {
        const template = allUncs.flatMap(u => u.slots).find(s => s.effectId === effectId)!;
        const values = new Float64Array(len).fill(NaN);
        const signedValues = new Float64Array(len).fill(NaN);
        const assumptions: Record<string, CorrelationAssumption> = {};
        for (const chunk of chunks) {
          const axis = chunk.axes.get(layer.variable)!;
          const slot = chunk.uncertainties.get(layer.variable)?.slots.find(s => s.effectId === effectId);
          if (!slot) continue;
          Object.assign(assumptions, slot.assumptions);
          for (let i = 0; i < axis.values.length; i++) {
            const targetIdx = timeIndex.get(axis.values[i]!);
            if (targetIdx !== undefined) {
              values[targetIdx] = slot.values[i]!;
              signedValues[targetIdx] = (slot.signedValues ?? slot.values)[i]!;
            }
          }
        }
        return {
          ...template,
          values,
          signedValues,
          ...(Object.keys(assumptions).length ? { assumptions } : {}),
        };
      });
      const baseMeta = concatenateUncertaintyStates(allUncs, allUncs.map(u => u.slots[0]?.values.length ?? 0));
      uncertainty = {
        characterisation: baseMeta?.characterisation ?? 'characterised',
        slots,
        ...(baseMeta?.neglected ? { neglected: baseMeta.neglected } : {}),
        ...(baseMeta?.uncharacterised ? { uncharacterised: baseMeta.uncharacterised } : {}),
      };
    }
    let uncertaintyIntervals: UncertaintyInterval[] | undefined;
    if (chunks.some(chunk => chunk.uncertaintyIntervals.has(layer.variable))) {
      const timeIndex = new Map<number, number>();
      merged.axis.values.forEach((t, idx) => timeIndex.set(t, idx));
      const allInts = chunks.flatMap(c => c.uncertaintyIntervals.get(layer.variable) ?? []);
      const ids = [...new Set(allInts.map(i => i.id))];
      const len = merged.values.length;
      uncertaintyIntervals = ids.map(intervalId => {
        const template = allInts.find(i => i.id === intervalId)!;
        const lower = new Float64Array(len).fill(NaN);
        const upper = new Float64Array(len).fill(NaN);
        for (const chunk of chunks) {
          const axis = chunk.axes.get(layer.variable)!;
          const found = chunk.uncertaintyIntervals.get(layer.variable)?.find(i => i.id === intervalId);
          if (!found) continue;
          for (let i = 0; i < axis.values.length; i++) {
            const targetIdx = timeIndex.get(axis.values[i]!);
            if (targetIdx !== undefined) {
              lower[targetIdx] = found.lower[i]!;
              upper[targetIdx] = found.upper[i]!;
            }
          }
        }
        return { ...template, lower, upper };
      });
    }
    const series: TemporalSeries = { ...merged, values: Float64Array.from(merged.values), width: 1,
      ...(uncertainty ? { uncertainty } : {}),
      ...(uncertaintyIntervals?.length ? { uncertaintyIntervals } : {}),
      attrs: chunks[0]?.arrays.get(layer.variable)?.attrs ?? chunks[0]?.attrs ?? {} };
    const snapshot = { series, reader: createMemoryComputationSource(new Map([[layer.variable, series]])), sampling: new Map<string, TimeSampling | undefined>() };
    state.graphVariables.set(layer.variable, snapshot);
    return snapshot;
  }

  #prepare(spec: ChartSpec): PreparedChart {
    const rawChunksByLayer = spec.layers.map(layer => this.#chunks(layer));
    const layerHasSigmaUncertainty: Record<string, boolean> = {};
    spec.layers.forEach((layer, idx) => {
      layerHasSigmaUncertainty[layer.id] = rawChunksByLayer[idx]!.some(c =>
        (c.uncertainties.get(layer.variable)?.slots.length ?? 0) > 0);
    });
    const hasSigmaUncertainty = Object.values(layerHasSigmaUncertainty).some(Boolean);
    const hasIntervalUncertainty = spec.layers.some((layer, idx) =>
      !effectiveLayerStep(layer, spec)
      && rawChunksByLayer[idx]!.some(c => (c.uncertaintyIntervals.get(layer.variable)?.length ?? 0) > 0));
    const hasUncertainty = hasSigmaUncertainty || hasIntervalUncertainty;
    const layerNeedsTemporalCorrelation: Record<string, boolean> = {};
    spec.layers.forEach((layer, idx) => {
      layerNeedsTemporalCorrelation[layer.id] = rawChunksByLayer[idx]!.some(c =>
        (c.uncertainties.get(layer.variable)?.slots ?? []).some(slot => slot.correlation.time === undefined));
    });
    const needsTemporalCorrelation = Object.values(layerNeedsTemporalCorrelation).some(Boolean);
    const rawDisplay = new Map(spec.layers.map((layer, idx) => [layer.id, rawChunksByLayer[idx]!]));
    const hasAnyAggregatedLayer = spec.layers.some(layer => Boolean(effectiveLayerStep(layer, spec)));
    const prepared: PreparedChart = {
      rawDisplay,
      display: new Map(rawDisplay),
      graphs: new Map(),
      availableAggregationSteps: [],
      layerAvailableAggregationSteps: {},
      hasUncertainty,
      hasSigmaUncertainty,
      layerHasSigmaUncertainty,
      needsTemporalCorrelation,
      layerNeedsTemporalCorrelation,
      missingTemporalCorrelationLayers: [],
      hasAnyAggregatedLayer,
    };
    try {
      const candidateSteps = [...new Set([
        ...(spec.aggregationSteps ?? []),
        ...(spec.aggregationStep ? [spec.aggregationStep] : []),
        ...spec.layers.map(layer => effectiveLayerStep(layer, spec)).filter((s): s is string => !!s),
      ])];
      if (candidateSteps.length) {
        const sources = spec.layers.map(layer => this.#graphVariable(layer));
        const samplingFor = (index: number, step: string): TimeSampling | undefined => {
          const source = sources[index];
          if (!source) return undefined;
          if (!source.sampling.has(step)) source.sampling.set(step, chartAggregationSampling(source.series.axis, step));
          return source.sampling.get(step);
        };
        const orderedSteps = spec.aggregationSteps ?? candidateSteps;
        prepared.availableAggregationSteps = orderedSteps.filter(step =>
          spec.layers.length > 0 && spec.layers.every((_, idx) => Boolean(samplingFor(idx, step))));
        spec.layers.forEach((layer, idx) => {
          prepared.layerAvailableAggregationSteps[layer.id] = orderedSteps.filter(step => Boolean(samplingFor(idx, step)));
        });
        spec.layers.forEach((layer, index) => {
          const step = effectiveLayerStep(layer, spec);
          if (!step) return;
          const sampling = samplingFor(index, step);
          if (!sampling) {
            throw new Error('Selected aggregation is unavailable for the loaded observations. Choose Native or another level.');
          }
          const corr = effectiveLayerCorrelation(layer, spec);
          if (layerNeedsTemporalCorrelation[layer.id] && corr === undefined) {
            prepared.missingTemporalCorrelationLayers.push(layer.id);
            return;
          }
          prepared.graphs.set(layer.id, {
            coverage: timeAxisCoverage(sources[index]!.series.axis)!,
            graph: { nodes: [
              { id: 'source', kind: 'source', source: layer.source },
              { id: 'variable', kind: 'variable', input: 'source', variable: layer.variable },
              { id: 'aggregate', kind: effectiveLayerMethod(layer, spec) === 'sum' ? 'temporal-sum' : 'temporal-mean', input: 'variable',
                sampling, partial: spec.aggregationPartial ?? 'allow',
                ...(corr ? { temporalCorrelation: corr } : {}) },
            ], output: 'aggregate' },
          });
        });
      }
    } catch (error) {
      prepared.aggregationError = messageOf(error);
      if (hasAnyAggregatedLayer) prepared.display.clear();
    }
    return prepared;
  }

  #chunks(layer: Pick<ChartLayerSpec, 'source' | 'variable'> & { id?: string }, chart?: ChartState): StoredChunk[] {
    if (chart?.prepared?.hasAnyAggregatedLayer) return chart.prepared.display.get(layer.id!) ?? [];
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
      const uncState = hit.chunk.uncertainties.get(layer.variable);
      const combinedArr = uncState ? combinedStandardUncertainty(uncState, hit.chunk.values.get(layer.variable)!.length, hit.chunk.values.get(layer.variable)) : undefined;
      const rawUnc = combinedArr?.[hit.index];
      const uncertainty = rawUnc !== undefined ? (Number.isFinite(rawUnc) ? rawUnc : null) : undefined;
      const uncertaintyComponents = uncState && uncState.slots.length > 1
        ? Object.fromEntries(uncState.slots.map(slot => {
          const sv = slot.values[hit.index];
          return [slot.name, sv !== undefined && Number.isFinite(sv) ? sv : null];
        })) : undefined;
      const rawIntervals = !effectiveLayerStep(layer, spec) ? hit.chunk.uncertaintyIntervals.get(layer.variable) : undefined;
      const uncertaintyIntervals: ProbeInterval[] | undefined = rawIntervals?.length
        ? rawIntervals.map(interval => {
          const lo = interval.lower[hit.index];
          const hi = interval.upper[hit.index];
          return {
            id: interval.id,
            ...(interval.label ? { label: interval.label } : {}),
            ...(interval.coverage !== undefined ? { coverage: interval.coverage } : {}),
            lower: lo !== undefined && Number.isFinite(lo) ? lo : null,
            upper: hi !== undefined && Number.isFinite(hi) ? hi : null,
          };
        }) : undefined;
      const quality = Object.fromEntries((hit.chunk.related.get(layer.variable) ?? []).map(name => {
        const flag = hit.chunk.values.get(name)?.[hit.index];
        return [name, flag !== undefined && Number.isFinite(flag) ? flag : null];
      }));
      const scale = frame?.scales.find(candidate => candidate.key === layer.scale);
      const y = value === null || !frame || !scale ? undefined : frame.plot.top + frame.plot.height - (value - scale.min) / (scale.max - scale.min) * frame.plot.height;
      return {
        id: layer.id,
        value,
        ...(uncertainty !== undefined ? { uncertainty } : {}),
        ...(uncertaintyComponents ? { uncertaintyComponents } : {}),
        ...(uncertaintyIntervals ? { uncertaintyIntervals } : {}),
        quality,
        y,
      };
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
      const intervalDefs = new Map<string, { lowerCol: string; upperCol: string }>();
      let hasUnc = false;
      const isAggregated = Boolean(effectiveLayerStep(layer, chart.spec));
      for (const chunk of this.#chunks(layer, chart)) {
        const axis = chunk.axes.get(layer.variable)!;
        for (let index = 0; index < axis.values.length; index++) {
          if (axis.bounds ? axis.bounds.start[index]! < range[1] && axis.bounds.end[index]! > range[0]
            : axis.values[index]! >= range[0] && axis.values[index]! < range[1]) samples.set(axis.values[index]!, [chunk, index]);
        }
        for (const name of chunk.related.get(layer.variable) ?? []) names.add(name);
        if ((chunk.uncertainties.get(layer.variable)?.slots.length ?? 0) > 0) hasUnc = true;
        if (!isAggregated) {
          for (const interval of chunk.uncertaintyIntervals.get(layer.variable) ?? []) {
            if (!intervalDefs.has(interval.id)) {
              intervalDefs.set(interval.id, {
                lowerCol: interval.columns?.[0] ?? `${layer.variable}_${interval.id}_lower`,
                upperCol: interval.columns?.[1] ?? `${layer.variable}_${interval.id}_upper`,
              });
            }
          }
        }
      }
      return { layer, samples, names: [...names], intervalDefs: [...intervalDefs.entries()], hasUnc };
    });
    const label = (layer: ChartLayerSpec, name: string) => layers.length > 1 ? `${layer.id}:${layer.title}:${name}` : name;
    const cell = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? String(value) : '';
    const times = [...new Set(tracks.flatMap(track => [...track.samples.keys()]))].sort((left, right) => left - right);
    const intervals = chart.prepared?.hasAnyAggregatedLayer ? ['interval_start', 'interval_end'] : [];
    const header = ['time', ...tracks.flatMap(({ layer, names, intervalDefs, hasUnc }) => [
      label(layer, layer.variable),
      ...(hasUnc ? [label(layer, `${layer.variable}_uncertainty`)] : []),
      ...intervalDefs.flatMap(([, def]) => [label(layer, def.lowerCol), label(layer, def.upperCol)]),
      ...[...names, ...intervals].map(name => label(layer, name)),
    ])].map(quote).join(',');
    return [header, ...times.map(instant => [new Date(instant).toISOString(), ...tracks.flatMap(({ layer, samples, names, intervalDefs, hasUnc }) => {
      const [chunk, index] = samples.get(instant) ?? [];
      const values = [cell(chunk?.values.get(layer.variable)?.[index!])];
      if (hasUnc) {
        const uncState = chunk?.uncertainties.get(layer.variable);
        const rawVals = chunk?.values.get(layer.variable);
        const combined = uncState && rawVals ? combinedStandardUncertainty(uncState, rawVals.length, rawVals) : undefined;
        values.push(cell(combined?.[index!]));
      }
      if (intervalDefs.length) {
        const chunkInts = chunk?.uncertaintyIntervals.get(layer.variable);
        for (const [intId] of intervalDefs) {
          const found = chunkInts?.find(i => i.id === intId);
          values.push(cell(found?.lower[index!]), cell(found?.upper[index!]));
        }
      }
      values.push(...names.map(name => cell(chunk?.values.get(name)?.[index!])));
      if (intervals.length) {
        const bounds = chunk?.axes.get(layer.variable)?.bounds;
        values.push(...(bounds && index !== undefined ? [bounds.start[index]!, bounds.end[index]!].map(time => new Date(time).toISOString()) : ['', '']));
      }
      return values;
    })].join(','))].join('\r\n');
  }

  async #exportSeries(source: string, variable: string, range: TimeRange): Promise<string> {
    const state = this.#sources.get(source);
    if (!state) return '';
    if (state.cube) {
      const cube = await state.cube;
      const controller = new AbortController();
      for await (const event of cube.stream({ variables: [variable], start: range[0], end: range[1], signal: controller.signal })) {
        if (state.closed) throw new Error('Source closed during export.');
        if (event.status === 'error') throw new Error(messageOf(event.error));
        const changed = await this.#store(state, event.chunk);
        if (changed.size && !state.closed) this.#invalidate(source, changed);
      }
    }
    const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
    const cell = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? String(value) : '';
    const samples = new Map<number, [StoredChunk, number]>();
    const names = new Set<string>();
    const intervalDefs = new Map<string, { lowerCol: string; upperCol: string }>();
    let hasUnc = false;
    for (const chunk of this.#chunks({ source, variable })) {
      const axis = chunk.axes.get(variable)!;
      for (let index = 0; index < axis.values.length; index++) {
        if (axis.bounds ? axis.bounds.start[index]! < range[1] && axis.bounds.end[index]! > range[0]
          : axis.values[index]! >= range[0] && axis.values[index]! < range[1]) samples.set(axis.values[index]!, [chunk, index]);
      }
      for (const name of chunk.related.get(variable) ?? []) names.add(name);
      if ((chunk.uncertainties.get(variable)?.slots.length ?? 0) > 0) hasUnc = true;
      for (const interval of chunk.uncertaintyIntervals.get(variable) ?? []) {
        if (!intervalDefs.has(interval.id)) {
          intervalDefs.set(interval.id, {
            lowerCol: interval.columns?.[0] ?? `${variable}_${interval.id}_lower`,
            upperCol: interval.columns?.[1] ?? `${variable}_${interval.id}_upper`,
          });
        }
      }
    }
    const relatedNames = [...names];
    const intervalEntries = [...intervalDefs.entries()];
    const times = [...samples.keys()].sort((left, right) => left - right);
    const header = [
      'time',
      variable,
      ...(hasUnc ? [`${variable}_uncertainty`] : []),
      ...intervalEntries.flatMap(([, def]) => [def.lowerCol, def.upperCol]),
      ...relatedNames,
    ].map(quote).join(',');
    return [header, ...times.map(instant => {
      const [chunk, index] = samples.get(instant)!;
      const row = [new Date(instant).toISOString(), cell(chunk.values.get(variable)?.[index])];
      if (hasUnc) {
        const uncState = chunk.uncertainties.get(variable);
        const rawVals = chunk.values.get(variable);
        const combined = uncState && rawVals ? combinedStandardUncertainty(uncState, rawVals.length, rawVals) : undefined;
        row.push(cell(combined?.[index]));
      }
      if (intervalEntries.length) {
        const chunkInts = chunk.uncertaintyIntervals.get(variable);
        for (const [intId] of intervalEntries) {
          const found = chunkInts?.find(i => i.id === intId);
          row.push(cell(found?.lower[index]), cell(found?.upper[index]));
        }
      }
      row.push(...relatedNames.map(name => cell(chunk.values.get(name)?.[index])));
      return row.join(',');
    })].join('\r\n');
  }
}

/** Formats a single univariate `TemporalSeries` over optional `range` as RFC 4180 CSV (`time`, `<name>`, optional `<name>_uncertainty` and interval bounds). */
export function formatTemporalSeriesCSV(series: TemporalSeries, variableName: string, range?: TimeRange): string {
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const cell = (value: number | undefined) => value !== undefined && Number.isFinite(value) ? String(value) : '';
  const { axis, values, uncertainty, uncertaintyIntervals } = series;
  const hasUnc = (uncertainty?.slots.length ?? 0) > 0;
  const combined = hasUnc ? combinedStandardUncertainty(uncertainty, values.length, values) : undefined;
  const intervals = uncertaintyIntervals ?? [];
  const indices: number[] = [];
  for (let i = 0; i < axis.values.length; i++) {
    if (!range || (axis.bounds ? axis.bounds.start[i]! < range[1] && axis.bounds.end[i]! > range[0]
      : axis.values[i]! >= range[0] && axis.values[i]! < range[1])) {
      indices.push(i);
    }
  }
  const header = [
    'time',
    variableName,
    ...(hasUnc ? [`${variableName}_uncertainty`] : []),
    ...intervals.flatMap(int => [
      int.columns?.[0] ?? `${variableName}_${int.id}_lower`,
      int.columns?.[1] ?? `${variableName}_${int.id}_upper`,
    ]),
  ].map(quote).join(',');
  return [header, ...indices.map(i => {
    const row = [new Date(axis.values[i]!).toISOString(), cell(values[i])];
    if (hasUnc) row.push(cell(combined?.[i]));
    for (const int of intervals) {
      row.push(cell(int.lower[i]), cell(int.upper[i]));
    }
    return row.join(',');
  })].join('\r\n');
}


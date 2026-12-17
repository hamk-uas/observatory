import { normalizeCRSCode, type DataFeature } from '@observatory/data';
import type { TemporalSeries } from '@observatory/data/computation';
import { scaleUncertaintyState } from '@observatory/data/uncertainty';
import { spatialGeometries } from '../catalog/spatial';
import { addCoverage, clampRange, spreadInstants, uncoveredRanges, type TimeRange } from '../time-range';
import { computedUnit } from './computed-unit';
import {
  computeInputs, isComputeLayer, isDataLayer, isGeometryLayer, isLinearTrendOperation,
  isPluginSeriesLayer, isSeriesLayer, isTrendOperation, parseLinearTrendBounds,
  type ComputeLayer, type DataLayer, type ViewerLayer,
} from './layers';
import type { SeriesClient } from './series-client';
import { findSeriesPlugin, mergeTemporalSeriesParts, type TimeSeriesComputationPlugin } from './series-plugins';
import type { SpatialComputation } from './spatial-computation';
import { conversionFactor, type UnitConversion } from './unit-conversion';

export type SeriesTransform = (range: TimeRange, read: (range: TimeRange) => AsyncIterable<TemporalSeries>) => AsyncIterable<TemporalSeries>;

export interface SeriesPreviewConfig {
  threshold: number;
  points: number;
  concurrency: number;
  fillConcurrency: number;
}

export interface TabularSessionView {
  readonly sourceId: string;
  readonly status: 'idle' | 'preparing' | 'loading' | 'paused' | 'ready' | 'error';
  readonly error?: string;
  readonly raster?: unknown;
  readonly feature?: DataFeature;
  readonly timeBounds: TimeRange;
  timeRange: TimeRange;
  readonly variables: readonly { readonly name: string }[];
  readonly uncertainty: Readonly<Record<string, unknown>>;
  load(): Promise<void>;
}

/** Time span represented by an emitted series part: its cell bounds, or its first to last sample. */
export function seriesSupport(part: TemporalSeries): TimeRange {
  const { values, bounds } = part.axis;
  if (!values.length) return [0, 0];
  if (bounds) {
    let start = Infinity, end = -Infinity;
    for (let index = 0; index < bounds.start.length; index++) {
      start = Math.min(start, bounds.start[index]!);
      end = Math.max(end, bounds.end[index]!);
    }
    return [start, end];
  }
  return [values[0]!, values.at(-1)! + 1];
}

/** Applies a 1D unit conversion to a `TemporalSeries` (both values and propagated uncertainty slots). */
export function applySeriesUnitConversion(
  series: TemporalSeries,
  operation: UnitConversion,
  explicitUnit: string | undefined,
  options: { readonly includeShape?: boolean } = {},
): TemporalSeries {
  const factor = conversionFactor(operation, series.attrs.units ?? series.attrs.unit);
  const units = computedUnit(explicitUnit, operation.toUnit);
  const attrs: Record<string, unknown> = {
    ...series.attrs,
    'viewer:dtype': 'float64',
  };
  if (options.includeShape) {
    attrs['viewer:dims'] = Array.isArray(series.attrs['viewer:dims']) ? series.attrs['viewer:dims'] : ['time'];
    attrs['viewer:shape'] = [series.values.length];
  }
  delete attrs['viewer:storage-dtype'];
  delete attrs.standard_name;
  delete attrs['cf:standard_name'];
  delete attrs['viewer:color-scale'];
  delete attrs['viewer:color-range'];
  if (units === undefined) {
    delete attrs.units;
    delete attrs.unit;
  } else {
    attrs.units = units;
    if ('unit' in series.attrs || options.includeShape) attrs.unit = units;
  }
  const uncertainty = scaleUncertaintyState(series.uncertainty, factor);
  return {
    ...series,
    attrs,
    values: Float64Array.from(series.values, value => value * factor),
    ...(uncertainty ? { uncertainty } : {}),
  };
}

const transformIds = new WeakMap<SeriesTransform, number>();
let nextTransformId = 0;
function transformIdentity(fn: SeriesTransform | undefined): number {
  if (!fn) return 0;
  let id = transformIds.get(fn);
  if (id === undefined) transformIds.set(fn, id = ++nextTransformId);
  return id;
}

function chunkKey(part: TemporalSeries): string {
  const vals = part.axis.values;
  if (vals.length <= 4) return JSON.stringify(Array.from(vals));
  return `${vals.length}:${vals[0]}:${vals[1]}:${vals[vals.length - 2]}:${vals[vals.length - 1]}`;
}

function partOverlaps(part: TemporalSeries, span: TimeRange): boolean {
  const { values, bounds } = part.axis;
  for (let i = 0; i < values.length; i++) {
    const hit = bounds ? bounds.start[i]! < span[1] && bounds.end[i]! > span[0] : values[i]! >= span[0] && values[i]! < span[1];
    if (hit) return true;
  }
  return false;
}

function matchingChunks(chunks: ReadonlyMap<string, TemporalSeries>, span: TimeRange): TemporalSeries[] {
  const out: TemporalSeries[] = [];
  for (const part of chunks.values()) {
    if (partOverlaps(part, span)) out.push(part);
  }
  return out;
}

function patchRenamedAttrs(attrs: Readonly<Record<string, unknown>>, previousName: string, nextName: string): Readonly<Record<string, unknown>> {
  if (attrs.long_name !== previousName && attrs.description !== previousName) return attrs;
  return {
    ...attrs,
    ...(attrs.long_name === previousName ? { long_name: nextName } : {}),
    ...(attrs.description === previousName ? { description: nextName } : {}),
  };
}

interface RangeWaiter {
  readonly range: TimeRange;
  resolve(parts: TemporalSeries[]): void;
  reject(error: Error): void;
  cleanup(): void;
}

interface StreamNodeState {
  readonly kind: 'stream';
  readonly id: string;
  structuralKey: string;
  displayName: string;
  publishedName?: string;
  coverage: TimeRange[];
  readonly chunks: Map<string, TemporalSeries>;
  lastAttrs?: Readonly<Record<string, unknown>>;
  lastAttrsJson: string;
  error?: string;
  readonly waiters: Set<RangeWaiter>;
  runController?: AbortController;
  runningTargetsJson: string;
}

interface DerivedNodeState {
  readonly kind: 'derived';
  readonly id: string;
  structuralKey: string;
  displayName: string;
  publishedName?: string;
  status: 'idle' | 'waiting' | 'running' | 'ready' | 'error';
  result?: TemporalSeries;
  error?: string;
  controller?: AbortController;
  promise?: Promise<TemporalSeries | 'waiting'>;
  readonly subRangeMemo: Map<string, Promise<TemporalSeries | 'waiting'>>;
}

type SeriesNodeState = StreamNodeState | DerivedNodeState;

type ParkedNodeSnapshot =
  | {
      readonly kind: 'stream';
      readonly displayName: string;
      readonly coverage: TimeRange[];
      readonly chunks: Map<string, TemporalSeries>;
      readonly lastAttrs?: Readonly<Record<string, unknown>>;
      readonly lastAttrsJson: string;
      readonly bytes: number;
    }
  | {
      readonly kind: 'derived';
      readonly displayName: string;
      readonly result: TemporalSeries;
      readonly bytes: number;
    };

const MAX_PARKED_NODES = 64;
const MAX_PARKED_BYTES = 16 * 1024 * 1024;

function temporalSeriesBytes(series: TemporalSeries): number {
  let total = series.values.byteLength
    + series.axis.values.byteLength
    + (series.axis.nominalValues?.byteLength ?? 0)
    + (series.axis.bounds ? series.axis.bounds.start.byteLength + series.axis.bounds.end.byteLength : 0)
    + (series.axis.cellBounds ? series.axis.cellBounds.start.byteLength + series.axis.cellBounds.end.byteLength : 0);
  if (series.uncertainty) {
    for (const slot of series.uncertainty.slots) {
      total += slot.values.byteLength + (slot.signedValues?.byteLength ?? 0);
    }
  }
  return total + 256;
}

export interface SeriesGraphHost {
  readonly series: SeriesClient;
  readonly seriesPlugins: readonly TimeSeriesComputationPlugin[];
  readonly preview: SeriesPreviewConfig;
  getLayers(): readonly ViewerLayer[];
  getHidden(): readonly string[];
  getSpatialComputation(): SpatialComputation | undefined;
  getTransforms(): Readonly<Record<string, SeriesTransform | undefined>>;
  getAggregationStepRange(layerId: string, range: TimeRange): TimeRange;
  getSeriesLayerBounds(layerId: string): TimeRange[];
  getTabularSession(layer: DataLayer): TabularSessionView | undefined;
  onLoadingChange(loadingIds: string[]): void;
  onMetadata(layerId: string, attrs: Readonly<Record<string, unknown>> | undefined): void;
  onError(layerId: string, message: string | undefined): void;
}

const abortedError = () => new DOMException('Computation cancelled', 'AbortError');

/**
 * Incremental, single-producer coordinator for 1D time-series nodes in the viewer computation DAG.
 *
 * Keeps per-node state keyed by structural signature so adding, removing, hiding, or renaming layers never aborts or
 * recomputes unaffected upstream or sibling series, and downstream plugin/trend nodes share the single progressive
 * producer of any spatial reduction input rather than launching competing streams.
 */
export function createSeriesGraphRunner(host: SeriesGraphHost) {
  const nodes = new Map<string, SeriesNodeState>();
  const parkedNodes = new Map<string, ParkedNodeSnapshot>();
  let parkedBytes = 0;
  const loading = new Set<string>();
  let settledTimeRange: TimeRange = [0, 1];
  let latestTimeRange: TimeRange = [0, 1];
  let rangeInitialized = false;
  let rangeTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;

  const parkSnapshot = (key: string, snapshot: ParkedNodeSnapshot) => {
    if (snapshot.bytes > MAX_PARKED_BYTES || key.includes('"unready"')) return;
    const prev = parkedNodes.get(key);
    if (prev) {
      parkedNodes.delete(key);
      parkedBytes -= prev.bytes;
    }
    parkedNodes.set(key, snapshot);
    parkedBytes += snapshot.bytes;
    for (const [oldestKey, oldest] of parkedNodes) {
      if (parkedNodes.size <= MAX_PARKED_NODES && parkedBytes <= MAX_PARKED_BYTES) break;
      parkedNodes.delete(oldestKey);
      parkedBytes -= oldest.bytes;
    }
  };

  const setLoading = (sourceId: string, active: boolean) => {
    const changed = active ? (!loading.has(sourceId) && (loading.add(sourceId), true)) : loading.delete(sourceId);
    if (changed) host.onLoadingChange([...loading]);
  };

  const displayNameOf = (layer: ComputeLayer): string =>
    layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})`;

  const computeStructuralKeys = (layers: readonly ViewerLayer[]): Map<string, string> => {
    const byId = new Map(layers.map(l => [l.id, l]));
    const runtime = host.getSpatialComputation();
    const transforms = host.getTransforms();
    const keys = new Map<string, string>();
    const visiting = new Set<string>();

    const keyOf = (id: string): string => {
      const cached = keys.get(id);
      if (cached !== undefined) return cached;
      if (visiting.has(id)) return 'cycle';
      const layer = byId.get(id);
      if (!layer) return 'missing';
      visiting.add(id);
      let key: string;
      if (isGeometryLayer(layer)) {
        key = runtime?.nodeSignature(id) ?? JSON.stringify(['geometry', layer.geometry]);
      } else if (isDataLayer(layer)) {
        const spatialSig = runtime?.nodeSignature(id);
        const tab = host.getTabularSession(layer);
        if (tab && !tab.raster) {
          // Tabular readiness/bounds/uncertainty determine the data snapshot; transient loading -> ready transitions
          // share the session identity until ready or errored.
          const readyTag = tab.status === 'error' ? ['error', tab.error ?? '']
            : tab.timeBounds[1] > 1 && tab.status !== 'idle' && tab.status !== 'preparing' && tab.status !== 'loading'
              ? ['ready', tab.sourceId, tab.timeBounds, tab.uncertainty[layer.variable] ?? null]
              : ['waiting', tab.sourceId];
          key = JSON.stringify(['tabular', layer.id, layer.featureId, layer.variable, layer.uncertainty ?? null, readyTag]);
        } else {
          key = spatialSig ?? JSON.stringify(['data', layer.id, layer.featureId, layer.variable, layer.uncertainty ?? null]);
        }
      } else if (isSeriesLayer(layer, layers)) {
        const inputKeys = computeInputs(layer.compute).map(keyOf);
        const tfId = !isPluginSeriesLayer(layer, layers) ? transformIdentity(transforms[layer.id]) : 0;
        const spatialSig = !isPluginSeriesLayer(layer, layers) ? (runtime?.nodeSignature(id) ?? 'unready') : '';
        key = JSON.stringify(['series', layer.compute, layer.unit ?? null, tfId, spatialSig, inputKeys]);
      } else {
        key = runtime?.nodeSignature(id) ?? JSON.stringify(['spatial-compute', layer.compute, layer.unit ?? null, computeInputs(layer.compute).map(keyOf)]);
      }
      visiting.delete(id);
      keys.set(id, key);
      return key;
    };

    for (const layer of layers) keyOf(layer.id);
    return keys;
  };

  const dropNode = (id: string, clearMeta = true) => {
    const existing = nodes.get(id);
    if (!existing) return;
    nodes.delete(id);
    if (!disposed) {
      if (existing.kind === 'stream' && !existing.error && existing.chunks.size > 0) {
        let bytes = 0;
        for (const part of existing.chunks.values()) bytes += temporalSeriesBytes(part);
        parkSnapshot(existing.structuralKey, {
          kind: 'stream',
          displayName: existing.displayName,
          coverage: existing.coverage.map(r => [r[0], r[1]] as TimeRange),
          chunks: new Map(existing.chunks),
          lastAttrs: existing.lastAttrs,
          lastAttrsJson: existing.lastAttrsJson,
          bytes,
        });
      } else if (existing.kind === 'derived' && existing.status === 'ready' && existing.result) {
        parkSnapshot(existing.structuralKey, {
          kind: 'derived',
          displayName: existing.displayName,
          result: existing.result,
          bytes: temporalSeriesBytes(existing.result),
        });
      }
    }
    if (existing.kind === 'stream') {
      existing.runController?.abort();
      for (const w of [...existing.waiters]) {
        existing.waiters.delete(w);
        w.cleanup();
        w.reject(abortedError());
      }
    } else {
      existing.controller?.abort();
      existing.subRangeMemo.clear();
    }
    if (existing.publishedName !== undefined) {
      host.series.close(`compute:${id}`);
    }
    setLoading(`compute:${id}`, false);
    if (clearMeta) {
      host.onMetadata(id, undefined);
      host.onError(id, undefined);
    }
  };

  const settleStreamWaiters = (state: StreamNodeState) => {
    for (const w of [...state.waiters]) {
      if (uncoveredRanges(w.range, state.coverage).length === 0) {
        state.waiters.delete(w);
        w.cleanup();
        w.resolve(matchingChunks(state.chunks, w.range));
      }
    }
  };

  const ensureStreamNode = (layer: ComputeLayer, state: StreamNodeState, visibleSet: ReadonlySet<string>) => {
    if (disposed) return;
    const runtime = host.getSpatialComputation();
    const transforms = host.getTransforms();
    const sourceId = `compute:${layer.id}`;
    const isVisible = visibleSet.has(layer.id);

    let targetRanges: TimeRange[] = [];
    if (isVisible && settledTimeRange[1] > 1) {
      targetRanges = addCoverage(targetRanges, host.getAggregationStepRange(layer.id, settledTimeRange));
    }
    for (const w of state.waiters) {
      targetRanges = addCoverage(targetRanges, w.range);
    }

    if (!isVisible) {
      if (state.publishedName !== undefined) {
        host.series.close(sourceId);
        state.publishedName = undefined;
        setLoading(sourceId, false);
      }
    } else if (state.error !== undefined) {
      host.onError(layer.id, `${state.displayName}: ${state.error}`);
      if (state.publishedName !== state.displayName) {
        state.publishedName = state.displayName;
        host.series.computed(sourceId, state.displayName, undefined, false, true, []);
      }
      setLoading(sourceId, false);
      return;
    } else if (state.publishedName !== state.displayName) {
      const previousName = state.publishedName;
      state.publishedName = state.displayName;
      host.onError(layer.id, undefined);
      if (state.chunks.size > 0) {
        host.series.computed(sourceId, state.displayName, undefined, true, true, state.coverage);
        for (const [k, part] of state.chunks) {
          const patchedAttrs = previousName ? patchRenamedAttrs(part.attrs, previousName, state.displayName) : part.attrs;
          const patched = patchedAttrs === part.attrs ? part : { ...part, attrs: patchedAttrs };
          if (patched !== part) state.chunks.set(k, patched);
          host.series.computed(sourceId, state.displayName, patched, true, undefined, state.coverage);
        }
        if (state.lastAttrs) {
          const nextMeta = previousName ? patchRenamedAttrs(state.lastAttrs, previousName, state.displayName) : state.lastAttrs;
          state.lastAttrs = nextMeta;
          state.lastAttrsJson = JSON.stringify(nextMeta);
          host.onMetadata(layer.id, nextMeta);
        }
      } else if (runtime?.dependenciesReady(layer.id)) {
        host.series.computed(sourceId, state.displayName, undefined, true, true, []);
      }
    }

    if (state.error !== undefined) {
      for (const w of [...state.waiters]) {
        state.waiters.delete(w);
        w.cleanup();
        w.reject(new Error(state.error));
      }
      return;
    }

    settleStreamWaiters(state);

    if (!runtime || !runtime.dependenciesReady(layer.id)) {
      return;
    }

    // Recompute targetRanges after settling any already-satisfied waiters.
    targetRanges = [];
    if (isVisible && settledTimeRange[1] > 1) {
      targetRanges = addCoverage(targetRanges, host.getAggregationStepRange(layer.id, settledTimeRange));
    }
    for (const w of state.waiters) {
      targetRanges = addCoverage(targetRanges, w.range);
    }

    const neededGaps = targetRanges.flatMap(r => uncoveredRanges(r, state.coverage));
    if (!neededGaps.length) {
      if (state.runController) {
        state.runController.abort();
        state.runController = undefined;
        state.runningTargetsJson = '';
      }
      if (isVisible && state.publishedName !== undefined && settledTimeRange[1] > 1) {
        setLoading(sourceId, false);
        host.series.computed(sourceId, state.publishedName, undefined, false, undefined, state.coverage);
      }
      return;
    }

    const targetsJson = JSON.stringify(targetRanges);
    if (state.runController && state.runningTargetsJson === targetsJson) {
      if (isVisible && state.publishedName !== undefined) {
        setLoading(sourceId, true);
      }
      return;
    }

    state.runController?.abort();
    const controller = new AbortController();
    state.runController = controller;
    state.runningTargetsJson = targetsJson;
    const { signal } = controller;

    if (isVisible && state.publishedName !== undefined) {
      setLoading(sourceId, true);
      host.series.computed(sourceId, state.publishedName, undefined, true, undefined, state.coverage);
    }

    void (async () => {
      try {
        const read = (span: TimeRange) => runtime.series(layer.id, span, signal);
        const transform = transforms[layer.id];
        const fill = async (span: TimeRange) => {
          let reached = span[0];
          for await (const result of transform?.(span, read) ?? read(span)) {
            if (signal.aborted || disposed) return;
            const attrsJson = JSON.stringify(result.attrs);
            if (attrsJson !== state.lastAttrsJson) {
              state.lastAttrsJson = attrsJson;
              state.lastAttrs = result.attrs;
              host.onMetadata(layer.id, result.attrs);
            }
            const key = chunkKey(result);
            state.chunks.delete(key);
            state.chunks.set(key, result);
            const support = seriesSupport(result);
            reached = Math.max(reached, Math.min(support[1], span[1]));
            state.coverage = addCoverage(addCoverage(state.coverage, support), [span[0], reached]);
            if (state.publishedName !== undefined) {
              host.series.computed(sourceId, state.publishedName, result, true, undefined, state.coverage);
            }
            settleStreamWaiters(state);
          }
          if (!signal.aborted && !disposed) {
            state.coverage = addCoverage(state.coverage, span);
            settleStreamWaiters(state);
          }
        };

        for (const range of targetRanges) {
          if (signal.aborted || disposed) return;
          if (!uncoveredRanges(range, state.coverage).length) continue;
          const currentlyVisible = state.publishedName !== undefined;
          const hasSamplesInRange = [...state.chunks.values()].some(part => partOverlaps(part, range));
          const estimate = currentlyVisible && !hasSamplesInRange ? (runtime.estimateSamples(layer.id, range) ?? 0) : 0;
          const preview = estimate > host.preview.threshold;
          const each = async (spans: readonly TimeRange[], concurrency: number) => {
            let next = 0;
            await Promise.all(Array.from({ length: Math.min(concurrency, spans.length) }, async () => {
              while (next < spans.length && !signal.aborted && !disposed) {
                const span = spans[next++]!;
                if (uncoveredRanges(span, state.coverage).length) await fill(span);
              }
            }));
          };
          if (preview) {
            const width = Math.max(1, Math.ceil(2 * (range[1] - range[0]) / estimate));
            const instants = spreadInstants([range[0], Math.max(range[0] + 1, range[1] - width)], host.preview.points);
            await each(instants.map(instant => [instant, instant + width]), host.preview.concurrency);
          }
          await each(uncoveredRanges(range, state.coverage), preview ? host.preview.fillConcurrency : 1);
        }

        if (signal.aborted || disposed) return;
        if (state.runController === controller) {
          state.runController = undefined;
          state.runningTargetsJson = '';
        }
        settleStreamWaiters(state);
        if (state.publishedName !== undefined) {
          host.series.computed(sourceId, state.publishedName, undefined, false, undefined, state.coverage);
          setLoading(sourceId, false);
        }
      } catch (error) {
        if (signal.aborted || disposed || (error instanceof DOMException && error.name === 'AbortError')) return;
        if (state.runController === controller) {
          state.runController = undefined;
          state.runningTargetsJson = '';
        }
        state.coverage = [];
        state.chunks.clear();
        const rawMsg = error instanceof Error ? error.message : String(error);
        state.error = rawMsg;
        host.onError(layer.id, `${state.displayName}: ${rawMsg}`);
        if (state.publishedName !== undefined) {
          host.series.computed(sourceId, state.publishedName, undefined, false, true, []);
          setLoading(sourceId, false);
        }
        for (const w of [...state.waiters]) {
          state.waiters.delete(w);
          w.cleanup();
          w.reject(error instanceof Error ? error : new Error(rawMsg));
        }
      }
    })();
  };

  const waitForStreamSpan = (
    layer: ComputeLayer,
    state: StreamNodeState,
    span: TimeRange,
    signal: AbortSignal,
    visibleSet: ReadonlySet<string>,
  ): Promise<TemporalSeries | 'waiting'> => {
    const runtime = host.getSpatialComputation();
    if (!runtime || !runtime.dependenciesReady(layer.id)) return Promise.resolve('waiting');
    if (state.error !== undefined) return Promise.reject(new Error(state.error));
    if (uncoveredRanges(span, state.coverage).length === 0) {
      const merged = mergeTemporalSeriesParts(matchingChunks(state.chunks, span));
      if (!merged) return Promise.reject(new Error('No observations available in the selected range.'));
      return Promise.resolve(merged);
    }
    return new Promise<TemporalSeries | 'waiting'>((resolve, reject) => {
      if (signal.aborted) {
        resolve('waiting');
        return;
      }
      const waiter: RangeWaiter = {
        range: span,
        resolve: parts => {
          const merged = mergeTemporalSeriesParts(parts);
          if (!merged) reject(new Error('No observations available in the selected range.'));
          else resolve(merged);
        },
        reject: err => {
          if (signal.aborted || (err instanceof DOMException && err.name === 'AbortError')) resolve('waiting');
          else reject(err);
        },
        cleanup: () => signal.removeEventListener('abort', onAbort),
      };
      const onAbort = () => {
        if (!state.waiters.delete(waiter)) return;
        ensureStreamNode(layer, state, visibleSet);
        resolve('waiting');
      };
      signal.addEventListener('abort', onAbort, { once: true });
      state.waiters.add(waiter);
      ensureStreamNode(layer, state, visibleSet);
    });
  };

  const prewarmTrendNode = (layer: ComputeLayer) => {
    const op = layer.compute;
    if (!isTrendOperation(op)) return;
    const plugin = findSeriesPlugin(host.seriesPlugins, op.kind);
    if (isLinearTrendOperation(op)) {
      plugin?.warmup?.({ operation: 'linear-trend', obsNoise: op.obsNoise });
    } else {
      plugin?.warmup?.({
        operation: 'dlm-trend',
        harmonics: op.harmonics,
        arOrder: op.arOrder,
        obsNoise: op.obsNoise,
      });
    }
  };

  const evaluateNodeSeries = (
    layerId: string,
    requiredRange: TimeRange | undefined,
    callerSignal: AbortSignal,
    layers: readonly ViewerLayer[],
    visibleSet: ReadonlySet<string>,
  ): Promise<TemporalSeries | 'waiting'> => {
    const node = layers.find(candidate => candidate.id === layerId);
    if (!node) return Promise.reject(new Error(`Unknown layer: ${layerId}`));

    if (isDataLayer(node)) {
      return (async () => {
        const tab = host.getTabularSession(node);
        if (!tab) return 'waiting';
        const getStatus = () => tab.status;
        if (getStatus() === 'idle' || getStatus() === 'preparing') return 'waiting';
        if (tab.raster) throw new Error(`Computation input ${node.id} is a raster, not a 1D time series; reduce it spatially first.`);
        if (getStatus() === 'error') throw new Error(tab.error || `Failed to load ${node.variable}.`);
        const bounds = tab.timeBounds;
        if (bounds[1] <= 1) return 'waiting';
        const targetSpan = clampRange(requiredRange ?? bounds, bounds);
        if (tab.timeRange[0] > targetSpan[0] || tab.timeRange[1] < targetSpan[1]) {
          tab.timeRange = [Math.min(tab.timeRange[0], targetSpan[0]), Math.max(tab.timeRange[1], targetSpan[1])];
          await tab.load();
          if (callerSignal.aborted || disposed) return 'waiting';
        }
        if (getStatus() === 'loading') return 'waiting';
        if (getStatus() === 'error') throw new Error(tab.error || `Failed to load ${node.variable}.`);
        const loaded = await host.series.readSeries(tab.sourceId, node.variable);
        if (!loaded || !loaded.axis.values.length) {
          if (getStatus() !== 'ready') return 'waiting';
          throw new Error(`No observations available for ${node.variable}.`);
        }
        const featureCrs = tab.feature
          ? (normalizeCRSCode(tab.feature.effectiveProperties['proj:code'] ?? tab.feature.effectiveProperties['proj:epsg'])
            ?? (spatialGeometries(tab.feature.stac.raw).length ? 'EPSG:4326' : undefined))
          : undefined;
        return {
          ...loaded,
          attrs: {
            ...loaded.attrs,
            ...(featureCrs ? { crs: featureCrs, 'viewer:crs': featureCrs } : {}),
            'viewer:dims': ['time'],
            'viewer:shape': [loaded.values.length],
            'viewer:dtype': 'float64',
          },
        };
      })();
    }

    if (!isComputeLayer(node)) return Promise.reject(new Error(`Invalid input layer: ${layerId}`));

    const state = nodes.get(node.id);
    if (!isPluginSeriesLayer(node, layers)) {
      if (!state || state.kind !== 'stream') return Promise.resolve('waiting');
      const runtime = host.getSpatialComputation();
      if (!runtime || !runtime.dependenciesReady(node.id)) return Promise.resolve('waiting');
      const boundsList = host.getSeriesLayerBounds(node.id);
      if (!boundsList.length) return Promise.reject(new Error(`No temporal coverage available for ${node.id}.`));
      const union: TimeRange = [Math.min(...boundsList.map(b => b[0])), Math.max(...boundsList.map(b => b[1]))];
      const from = requiredRange ? Math.max(union[0], requiredRange[0]) : union[0];
      const until = requiredRange ? Math.min(union[1], requiredRange[1]) : union[1];
      if (!(until > from)) return Promise.reject(new Error('Selected trend date range does not overlap the input series.'));
      return waitForStreamSpan(node, state, [from, until], callerSignal, visibleSet);
    }

    if (!state || state.kind !== 'derived') return Promise.resolve('waiting');
    const op = node.compute;

    // `convert` over a plugin/tabular series with a caller-specific sub-range (e.g. a downstream windowed trend)
    if (op.kind === 'convert' && requiredRange !== undefined) {
      if (state.status === 'ready' && state.result) return Promise.resolve(state.result);
      const subKey = `${requiredRange[0]}:${requiredRange[1]}`;
      let subPromise = state.subRangeMemo.get(subKey);
      if (!subPromise) {
        subPromise = (async (): Promise<TemporalSeries | 'waiting'> => {
          const inner = await evaluateNodeSeries(op.input, requiredRange, callerSignal, layers, visibleSet);
          if (inner === 'waiting') return 'waiting';
          return applySeriesUnitConversion(inner, op, node.unit, { includeShape: true });
        })();
        subPromise.then(res => { if (res === 'waiting') state.subRangeMemo.delete(subKey); }, () => state.subRangeMemo.delete(subKey));
        state.subRangeMemo.set(subKey, subPromise);
      }
      return subPromise;
    }

    if (state.status === 'ready' && state.result) return Promise.resolve(state.result);
    if (state.status === 'error' && state.error !== undefined) return Promise.reject(new Error(state.error));

    if (!state.promise) {
      const controller = new AbortController();
      state.controller = controller;
      state.status = 'running';
      const nodeSignal = controller.signal;
      prewarmTrendNode(node);

      const runPromise = (async (): Promise<TemporalSeries | 'waiting'> => {
        if (op.kind === 'convert') {
          const inner = await evaluateNodeSeries(op.input, undefined, nodeSignal, layers, visibleSet);
          if (inner === 'waiting' || nodeSignal.aborted || disposed) return 'waiting';
          return applySeriesUnitConversion(inner, op, node.unit, { includeShape: true });
        }

        if (!isTrendOperation(op)) throw new Error(`Unsupported series operation: ${op.kind}`);
        const { start, end } = parseLinearTrendBounds(op);
        const inputBoundsList = host.getSeriesLayerBounds(op.input);
        let fitRange: TimeRange | undefined;
        if (start !== undefined || end !== undefined) {
          if (inputBoundsList.length) {
            const union: TimeRange = [Math.min(...inputBoundsList.map(b => b[0])), Math.max(...inputBoundsList.map(b => b[1]))];
            const from = start ?? union[0];
            const until = end ?? union[1];
            if (!(until > from)) throw new Error('Selected trend date range does not overlap the input series.');
            fitRange = [from, until];
          } else if (start !== undefined && end !== undefined) {
            fitRange = [start, end];
          }
        }
        const inputSeries = await evaluateNodeSeries(op.input, fitRange, nodeSignal, layers, visibleSet);
        if (inputSeries === 'waiting' || nodeSignal.aborted || disposed) return 'waiting';

        let fitted: TemporalSeries;
        if (isLinearTrendOperation(op)) {
          const plugin = findSeriesPlugin(host.seriesPlugins, 'linear-trend');
          if (!plugin?.runLinearTrend) throw new Error('Linear trend computation is not enabled in this viewer.');
          fitted = await plugin.runLinearTrend({
            series: inputSeries,
            ...(fitRange ? { range: fitRange } : {}),
            ...(op.obsNoise ? { obsNoise: op.obsNoise } : {}),
            ...(op.fixedObsStd !== undefined ? { fixedObsStd: op.fixedObsStd } : {}),
            ...(op.forecastDays !== undefined ? { forecastDays: op.forecastDays } : {}),
            signal: nodeSignal,
          });
        } else {
          const plugin = findSeriesPlugin(host.seriesPlugins, 'dlm-trend');
          if (!plugin?.runDlmTrend) throw new Error('DLM trend computation is not enabled in this viewer.');
          fitted = await plugin.runDlmTrend({
            series: inputSeries,
            ...(fitRange ? { range: fitRange } : {}),
            ...(op.component ? { component: op.component } : {}),
            ...(op.harmonics !== undefined ? { harmonics: op.harmonics } : {}),
            ...(op.arOrder !== undefined ? { arOrder: op.arOrder } : {}),
            ...(op.obsNoise ? { obsNoise: op.obsNoise } : {}),
            ...(op.fixedObsStd !== undefined ? { fixedObsStd: op.fixedObsStd } : {}),
            ...(op.periodDays !== undefined ? { periodDays: op.periodDays } : {}),
            ...(op.forecastDays !== undefined ? { forecastDays: op.forecastDays } : {}),
            ...(op.seasonalProcessGrouping ? { seasonalProcessGrouping: op.seasonalProcessGrouping } : {}),
            ...(op.processStdGroups ? { processStdGroups: op.processStdGroups } : {}),
            ...(op.fixedProcessStd !== undefined ? { fixedProcessStd: op.fixedProcessStd } : {}),
            ...(op.fixedArCoefficients !== undefined ? { fixedArCoefficients: op.fixedArCoefficients } : {}),
            signal: nodeSignal,
          });
        }

        const inputCrs = inputSeries.attrs['viewer:crs'] ?? inputSeries.attrs.crs;
        const trendAttrs: Record<string, unknown> = {
          ...fitted.attrs,
          ...(typeof inputCrs === 'string' ? { crs: inputCrs, 'viewer:crs': inputCrs } : {}),
          'viewer:dims': ['time'],
          'viewer:shape': [fitted.values.length],
          'viewer:dtype': 'float64',
        };
        delete trendAttrs['viewer:storage-dtype'];
        if (node.unit !== undefined) {
          const units = computedUnit(node.unit, fitted.attrs.units ?? fitted.attrs.unit);
          if (units === undefined) { delete trendAttrs.units; delete trendAttrs.unit; }
          else { trendAttrs.units = units; trendAttrs.unit = units; }
        }
        return { ...fitted, attrs: trendAttrs };
      })();

      state.promise = runPromise;
      void runPromise.then(
        result => {
          if (state.promise !== runPromise || disposed) return;
          if (result === 'waiting') {
            state.promise = undefined;
            state.controller = undefined;
            state.status = 'waiting';
            return;
          }
          state.result = result;
          state.status = 'ready';
          state.controller = undefined;
          host.onMetadata(node.id, result.attrs);
          host.onError(node.id, undefined);
          if (state.publishedName !== undefined) {
            const support = seriesSupport(result);
            host.series.computed(`compute:${node.id}`, state.publishedName, result, false, true, support[1] > support[0] ? [support] : []);
            setLoading(`compute:${node.id}`, false);
          }
        },
        error => {
          if (state.promise !== runPromise || disposed) return;
          if (nodeSignal.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
            state.promise = undefined;
            state.controller = undefined;
            state.status = 'idle';
            return;
          }
          const rawMsg = error instanceof Error ? error.message : String(error);
          state.error = rawMsg;
          state.status = 'error';
          state.controller = undefined;
          host.onError(node.id, `${state.displayName}: ${rawMsg}`);
          if (state.publishedName !== undefined) {
            host.series.computed(`compute:${node.id}`, state.publishedName, undefined, false, true, []);
            setLoading(`compute:${node.id}`, false);
          }
        },
      );
    }

    return new Promise<TemporalSeries | 'waiting'>((resolve, reject) => {
      if (callerSignal.aborted) {
        resolve('waiting');
        return;
      }
      const onAbort = () => resolve('waiting');
      callerSignal.addEventListener('abort', onAbort, { once: true });
      state.promise!.then(
        res => { callerSignal.removeEventListener('abort', onAbort); resolve(res); },
        err => { callerSignal.removeEventListener('abort', onAbort); reject(err); },
      );
    });
  };

  const ensureDerivedNode = (
    layer: ComputeLayer,
    state: DerivedNodeState,
    layers: readonly ViewerLayer[],
    visibleSet: ReadonlySet<string>,
    neededSet: ReadonlySet<string>,
  ) => {
    if (disposed) return;
    const sourceId = `compute:${layer.id}`;
    const isVisible = visibleSet.has(layer.id);
    const isNeeded = neededSet.has(layer.id);

    if (!isVisible && state.publishedName !== undefined) {
      host.series.close(sourceId);
      state.publishedName = undefined;
      setLoading(sourceId, false);
    }

    if (!isNeeded) {
      if (state.status === 'running' || state.status === 'waiting') {
        state.controller?.abort();
        state.controller = undefined;
        state.promise = undefined;
        state.status = 'idle';
      }
      return;
    }

    if (state.status === 'ready' && state.result) {
      if (isVisible && state.publishedName !== state.displayName) {
        state.publishedName = state.displayName;
        host.onMetadata(layer.id, state.result.attrs);
        host.onError(layer.id, undefined);
        const support = seriesSupport(state.result);
        host.series.computed(sourceId, state.displayName, state.result, false, true, support[1] > support[0] ? [support] : []);
        setLoading(sourceId, false);
      }
      return;
    }

    if (state.status === 'error' && state.error !== undefined) {
      if (isVisible) {
        host.onError(layer.id, `${state.displayName}: ${state.error}`);
        if (state.publishedName !== state.displayName) {
          state.publishedName = state.displayName;
          host.series.computed(sourceId, state.displayName, undefined, false, true, []);
        }
        setLoading(sourceId, false);
      }
      return;
    }

    if (isVisible && state.publishedName !== state.displayName) {
      state.publishedName = state.displayName;
      host.onError(layer.id, undefined);
      setLoading(sourceId, true);
      host.series.computed(sourceId, state.displayName, undefined, true, true, []);
    } else if (isVisible && (state.status === 'running' || state.status === 'waiting')) {
      setLoading(sourceId, true);
    }

    if (state.status === 'idle' || state.status === 'waiting') {
      void evaluateNodeSeries(layer.id, undefined, new AbortController().signal, layers, visibleSet).catch(() => {});
    }
  };

  const sync = () => {
    if (disposed) return;
    const layers = host.getLayers();
    const hidden = new Set(host.getHidden());
    const byId = new Map(layers.map(l => [l.id, l]));
    const seriesLayers = layers.filter((l): l is ComputeLayer => isSeriesLayer(l, layers));
    const keys = computeStructuralKeys(layers);

    // Drop removed or structurally invalidated series nodes before starting updated ones.
    const seriesIdSet = new Set(seriesLayers.map(l => l.id));
    for (const [id, existing] of [...nodes]) {
      if (!seriesIdSet.has(id)) {
        dropNode(id, true);
        continue;
      }
      const nextKey = keys.get(id)!;
      if (nextKey !== existing.structuralKey) {
        if (existing.kind === 'derived' && (existing.status === 'waiting' || existing.status === 'idle')) {
          existing.structuralKey = nextKey;
          existing.subRangeMemo.clear();
          existing.status = 'idle';
        } else {
          dropNode(id, true);
        }
      }
    }

    // Determine visible series layers and all upstream series layers they transitively require.
    const visibleSet = new Set<string>();
    const neededSet = new Set<string>();
    const markNeeded = (id: string, visited = new Set<string>()) => {
      if (visited.has(id)) return;
      visited.add(id);
      const layer = byId.get(id);
      if (!layer || !isComputeLayer(layer) || !isSeriesLayer(layer, layers)) return;
      neededSet.add(id);
      for (const dep of computeInputs(layer.compute)) markNeeded(dep, visited);
    };
    for (const layer of seriesLayers) {
      if (!hidden.has(layer.id)) {
        visibleSet.add(layer.id);
        markNeeded(layer.id);
      }
    }

    // Ensure state entries exist for every series layer in the graph, updating display names without resetting data.
    for (const layer of seriesLayers) {
      const key = keys.get(layer.id)!;
      const name = displayNameOf(layer);
      const existing = nodes.get(layer.id);
      if (existing) {
        existing.displayName = name;
        continue;
      }
      if (isPluginSeriesLayer(layer, layers)) {
        const parked = parkedNodes.get(key);
        if (parked?.kind === 'derived') {
          parkedNodes.delete(key);
          parkedNodes.set(key, parked);
          const patchedAttrs = parked.displayName !== name
            ? patchRenamedAttrs(parked.result.attrs, parked.displayName, name)
            : parked.result.attrs;
          const result = patchedAttrs === parked.result.attrs ? parked.result : { ...parked.result, attrs: patchedAttrs };
          host.onMetadata(layer.id, result.attrs);
          nodes.set(layer.id, {
            kind: 'derived',
            id: layer.id,
            structuralKey: key,
            displayName: name,
            status: 'ready',
            result,
            subRangeMemo: new Map(),
          });
          continue;
        }
        nodes.set(layer.id, {
          kind: 'derived',
          id: layer.id,
          structuralKey: key,
          displayName: name,
          status: 'idle',
          subRangeMemo: new Map(),
        });
      } else {
        const parked = parkedNodes.get(key);
        if (parked?.kind === 'stream') {
          parkedNodes.delete(key);
          parkedNodes.set(key, parked);
          const chunks = new Map<string, TemporalSeries>();
          for (const [chunkId, part] of parked.chunks) {
            const patchedAttrs = parked.displayName !== name
              ? patchRenamedAttrs(part.attrs, parked.displayName, name)
              : part.attrs;
            chunks.set(chunkId, patchedAttrs === part.attrs ? part : { ...part, attrs: patchedAttrs });
          }
          const lastAttrs = parked.lastAttrs
            ? (parked.displayName !== name ? patchRenamedAttrs(parked.lastAttrs, parked.displayName, name) : parked.lastAttrs)
            : undefined;
          const lastAttrsJson = lastAttrs ? JSON.stringify(lastAttrs) : parked.lastAttrsJson;
          if (lastAttrs) host.onMetadata(layer.id, lastAttrs);
          nodes.set(layer.id, {
            kind: 'stream',
            id: layer.id,
            structuralKey: key,
            displayName: name,
            coverage: parked.coverage.map(r => [r[0], r[1]] as TimeRange),
            chunks,
            ...(lastAttrs ? { lastAttrs } : {}),
            lastAttrsJson,
            waiters: new Set(),
            runningTargetsJson: '',
          });
          continue;
        }
        nodes.set(layer.id, {
          kind: 'stream',
          id: layer.id,
          structuralKey: key,
          displayName: name,
          coverage: [],
          chunks: new Map(),
          lastAttrsJson: '',
          waiters: new Set(),
          runningTargetsJson: '',
        });
      }
    }

    // Start/reconcile derived nodes first so their upstream range waiters register before stream nodes schedule ranges,
    // and prewarm any needed trend workers immediately.
    for (const layer of seriesLayers) {
      if (neededSet.has(layer.id)) prewarmTrendNode(layer);
    }
    for (const layer of seriesLayers) {
      const state = nodes.get(layer.id)!;
      if (state.kind === 'derived') ensureDerivedNode(layer, state, layers, visibleSet, neededSet);
    }
    for (const layer of seriesLayers) {
      const state = nodes.get(layer.id)!;
      if (state.kind === 'stream') ensureStreamNode(layer, state, visibleSet);
    }
  };

  const updateViewRange = (range: TimeRange) => {
    if (disposed) return;
    latestTimeRange = range;
    clearTimeout(rangeTimer);
    if (range[1] <= 1) return;
    if (!rangeInitialized) {
      rangeInitialized = true;
      settledTimeRange = range;
      sync();
      return;
    }
    const layers = host.getLayers();
    const hidden = new Set(host.getHidden());
    const allCovered = layers.every(layer => {
      if (!isComputeLayer(layer) || !isSeriesLayer(layer, layers) || isPluginSeriesLayer(layer, layers) || hidden.has(layer.id)) {
        return true;
      }
      const state = nodes.get(layer.id);
      if (!state || state.kind !== 'stream') return false;
      const requested = host.getAggregationStepRange(layer.id, range);
      return uncoveredRanges(requested, state.coverage).length === 0;
    });
    if (allCovered) return;
    rangeTimer = setTimeout(() => {
      if (disposed) return;
      settledTimeRange = latestTimeRange;
      sync();
    }, 150);
  };

  /** Reads or evaluates `layerId` over `range` (reusing cached chunks or fitted results when already computed). */
  const readSeries = async (layerId: string, range: TimeRange, signal: AbortSignal): Promise<TemporalSeries> => {
    sync();
    const layers = host.getLayers();
    const hidden = new Set(host.getHidden());
    const visibleSet = new Set(layers.filter(l => isSeriesLayer(l, layers) && !hidden.has(l.id)).map(l => l.id));
    const layer = layers.find(l => l.id === layerId);
    if (!layer || !isComputeLayer(layer) || !isSeriesLayer(layer, layers)) {
      throw new Error('Layer is not a 1D time series.');
    }
    const evaluated = await evaluateNodeSeries(
      layerId,
      isPluginSeriesLayer(layer, layers) ? undefined : range,
      signal,
      layers,
      visibleSet,
    );
    if (evaluated === 'waiting') throw new Error('Time series dependencies are not ready.');
    return evaluated;
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    clearTimeout(rangeTimer);
    for (const id of [...nodes.keys()]) dropNode(id, false);
    parkedNodes.clear();
    parkedBytes = 0;
    loading.clear();
  };

  return { sync, updateViewRange, readSeries, dispose };
}

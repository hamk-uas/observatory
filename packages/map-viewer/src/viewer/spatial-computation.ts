import GeoJSON from 'ol/format/GeoJSON';
import type Geometry from 'ol/geom/Geometry';
import { transformExtent } from 'ol/proj';
import { normalizeCRSCode } from '@observatory/data';
import { createTimeAxis, type TimeAxis } from '@observatory/data/temporal';
import type { TemporalSeries } from '@observatory/data/computation';
import {
  createUncertaintySlot, discoverVariableUncertainties, maskUncertaintyState, multiplyUncertaintyStates,
  resolveAxisCorrelation, scaleUncertaintyState, type CorrelationAssumption, type DeclaredUncertaintyComponent,
  type UncertaintyCharacterisation, type UncertaintyComponentRole, type UncertaintyProvenance, type UncertaintySlot, type UncertaintyState,
} from '@observatory/data/uncertainty';
import type { NdDataArray } from '@observatory/data/ndarray';
import type { GeometryLibrary } from './geometry';
import { defaultViewerContext } from './context';
import { computeInputs, isComputeLayer, isDataLayer, isGeometryLayer, isSpatialReduction, isSpatialReductionOperation, validateLayerGraph, type ComputeLayer, type DataLayer, type ViewerLayer, type SpatialReductionKind } from './layers';
import { isAnnualRasterGroup, sourceAssetHref, type NetCDFFrame, type NetCDFSource } from './netcdf-source';
import { rasterLayout, rasterOverviewFrame, rasterVariableLabel } from './raster-tiles';
import { computedUnit } from './computed-unit';
import { rasterCellAreas } from './raster-cell-area';
import { rasterizePolygonMask } from './mask-raster';
import { conversionFactor } from './unit-conversion';
import { applySeriesUnitConversion } from './series-graph';
import { ndarray } from './ndarray';
import { projectGeometry } from '../catalog/spatial';

type Chunk = Awaited<ReturnType<NetCDFFrame['client']['chunk']>>;
/** Cell-centre selection for one spatial block, with a summary that lets readers skip empty or fully selected blocks. */
interface MaskBlock { values: Uint8Array; fill: 'empty' | 'full' | 'partial' }
/** A grid-only factor of a fused reduction: a geometry selection, or cell areas retaining the given selections. */
interface FusedStatic { kind: 'mask' | 'area'; masks: readonly string[] }
function staticFactors(statics: readonly FusedStatic[]) {
  return { areas: statics.filter(item => item.kind === 'area').length, masks: [...new Set(statics.flatMap(item => item.masks))].sort() };
}
function staticFactorKey(statics: readonly FusedStatic[], geometries: GeometryLibrary) {
  const factors = staticFactors(statics);
  return [factors.areas, factors.masks.map(mask => [mask, geometries.revision(mask)])];
}
export interface ComputationRaster { source: NetCDFSource; variable: string; sourceTitle: string; bbox?: number[] }
const product = (shape: readonly number[]) => shape.reduce((a, b) => a * b, 1);
const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const MiB = 1024 * 1024;
// Reductions keep this many native time chunks in flight ahead of the consumer, sharing this many concurrent tile reads.
// Where the source declares batch groups (`readGroup`: small chunks of a Zarr shard, fetched several per request), both
// limits count groups instead: the reads of a group start together and hold one slot.
const seriesWindow = 8;
const seriesConcurrency = 8;
const limitSlack = 1e-9;
const areaTileSize = 256;
// Computed frame hrefs are structural descriptions, not layer ids, so equivalent graphs share results.
const computedHrefPrefix = '["compute"';
const allMissing = (values: ArrayLike<number>) => { for (let index = 0; index < values.length; index++) if (!Number.isNaN(values[index])) return false; return true; };

function allSelectedMissing(
  dataValues: ArrayLike<number>,
  spatialFactors: ArrayLike<number> | undefined,
  axes: { x: number; y: number },
  chunkShape: readonly number[],
): boolean {
  if (!spatialFactors) return allMissing(dataValues);
  const width = chunkShape[axes.x]!, height = chunkShape[axes.y]!;
  const chunkStrides = chunkShape.map((_, axis) => product(chunkShape.slice(axis + 1)));
  const nonSpatialAxes = chunkShape.map((_, axis) => axis).filter(axis => axis !== axes.x && axis !== axes.y);
  const reducedShape = chunkShape.filter((_, axis) => axis !== axes.x && axis !== axes.y);
  const reducedLen = product(reducedShape);
  const reducedStrides = reducedShape.map((_, i) => product(reducedShape.slice(i + 1)));
  const xFirst = axes.x < axes.y;
  const sx = chunkStrides[axes.x]!, sy = chunkStrides[axes.y]!;
  for (let rIdx = 0; rIdx < reducedLen; rIdx++) {
    let baseOffset = 0;
    for (let k = 0; k < nonSpatialAxes.length; k++) {
      const coord = Math.floor(rIdx / reducedStrides[k]!) % reducedShape[k]!;
      baseOffset += coord * chunkStrides[nonSpatialAxes[k]!]!;
    }
    for (let iy = 0; iy < height; iy++) {
      const yOffset = baseOffset + iy * sy;
      for (let ix = 0; ix < width; ix++) {
        const factorIdx = xFirst ? ix * height + iy : iy * width + ix;
        if (!Number.isNaN(spatialFactors[factorIdx]!) && !Number.isNaN(dataValues[yOffset + ix * sx]!)) {
          return false;
        }
      }
    }
  }
  return true;
}

const sourceIds = new WeakMap<object, number>();
let nextSourceId = 0;
function rasterSourceId(source: NetCDFSource): number {
  let id = sourceIds.get(source);
  if (id === undefined) sourceIds.set(source, id = ++nextSourceId);
  return id;
}

interface ReducedSlotTile {
  readonly effectId: string;
  readonly name: string;
  readonly role: UncertaintyComponentRole;
  readonly provenance: UncertaintyProvenance;
  readonly mode: 'independent' | 'correlated';
  readonly assumed: boolean;
  readonly timeCorrelation?: UncertaintySlot['correlation'][string];
  readonly existingAssumptions?: Readonly<Record<string, CorrelationAssumption>>;
  /** Per reduced element: sum of `(factor * u)^2` for independent, or sum of `factor * signed_u` for correlated. */
  readonly accum: Float64Array;
}
interface ReducedUncertaintyTile {
  readonly characterisation: UncertaintyCharacterisation;
  readonly slots: readonly ReducedSlotTile[];
  readonly neglected?: readonly string[];
  readonly uncharacterised?: readonly string[];
}

function expandToShape(values: ArrayLike<number>, shape: readonly number[], targetShape: readonly number[]): Float64Array {
  if (shape.length === targetShape.length && shape.every((size, axis) => size === targetShape[axis])) {
    return values instanceof Float64Array ? values : Float64Array.from(values);
  }
  const total = product(targetShape);
  const out = new Float64Array(total);
  const targetStrides = targetShape.map((_, axis) => product(targetShape.slice(axis + 1)));
  const srcStrides = shape.map((_, axis) => product(shape.slice(axis + 1)));
  for (let idx = 0; idx < total; idx++) {
    let srcIdx = 0;
    for (let axis = 0; axis < targetShape.length; axis++) {
      const coord = Math.floor(idx / targetStrides[axis]!) % targetShape[axis]!;
      srcIdx += (shape[axis] === 1 ? 0 : coord) * srcStrides[axis]!;
    }
    out[idx] = values[srcIdx]!;
  }
  return out;
}

function expandUncertaintyToShape(state: UncertaintyState | undefined, shape: readonly number[], targetShape: readonly number[]): UncertaintyState | undefined {
  if (!state || (shape.length === targetShape.length && shape.every((size, axis) => size === targetShape[axis]))) return state;
  return {
    ...state,
    slots: state.slots.map(slot => ({
      ...slot,
      values: expandToShape(slot.values, shape, targetShape),
      signedValues: slot.signedValues && expandToShape(slot.signedValues, shape, targetShape),
    })),
    omittedProductTerm: state.omittedProductTerm && expandToShape(state.omittedProductTerm, shape, targetShape),
  };
}

function reduceSpatialUncertaintyTile(
  dataValues: ArrayLike<number>,
  uncertainty: UncertaintyState | undefined,
  dims: readonly string[],
  axes: { x: number; y: number; time: number },
  chunkShape: readonly number[],
  spatialCorrelation: CorrelationAssumption | undefined,
  spatialFactors?: ArrayLike<number>,
): ReducedUncertaintyTile | undefined {
  if (!uncertainty || (uncertainty.characterisation === 'unknown' && !uncertainty.slots.length)) return undefined;
  const reducedShape = chunkShape.filter((_, axis) => axis !== axes.x && axis !== axes.y);
  const reducedLen = product(reducedShape);
  const spatialDims = [dims[axes.y]!, dims[axes.x]!];
  const timeDim = axes.time >= 0 ? dims[axes.time] : undefined;
  const width = chunkShape[axes.x]!, height = chunkShape[axes.y]!;
  const factorAt = axes.x < axes.y ? (ix: number, iy: number) => ix * height + iy : (ix: number, iy: number) => iy * width + ix;
  const chunkStrides = chunkShape.map((_, axis) => product(chunkShape.slice(axis + 1)));
  const nonSpatialAxes = chunkShape.map((_, axis) => axis).filter(axis => axis !== axes.x && axis !== axes.y);
  const reducedStrides = reducedShape.map((_, i) => product(reducedShape.slice(i + 1)));

  const slots: ReducedSlotTile[] = uncertainty.slots.map(slot => {
    const resolved = resolveAxisCorrelation(slot, spatialDims, spatialCorrelation, 'Spatial reduction');
    if (resolved.correlation !== 'independent' && resolved.correlation !== 'correlated') {
      throw new Error(`Unsupported spatial correlation structure on "${slot.name}"`);
    }
    const mode = resolved.correlation;
    const accum = new Float64Array(reducedLen);
    const srcSigned = slot.signedValues ?? slot.values;
    for (let rIdx = 0; rIdx < reducedLen; rIdx++) {
      let baseOffset = 0;
      for (let k = 0; k < nonSpatialAxes.length; k++) {
        const coord = Math.floor(rIdx / reducedStrides[k]!) % reducedShape[k]!;
        baseOffset += coord * chunkStrides[nonSpatialAxes[k]!]!;
      }
      let sum = 0, corr = 0;
      for (let iy = 0; iy < height; iy++) {
        const yOffset = baseOffset + iy * chunkStrides[axes.y]!;
        for (let ix = 0; ix < width; ix++) {
          const cellOffset = yOffset + ix * chunkStrides[axes.x]!;
          const dv = dataValues[cellOffset]!;
          if (Number.isNaN(dv)) continue;
          const factor = spatialFactors ? spatialFactors[factorAt(ix, iy)]! : 1;
          if (Number.isNaN(factor)) continue;
          const u = mode === 'independent' ? slot.values[cellOffset]! : srcSigned[cellOffset]!;
          if (Number.isNaN(u)) continue;
          const term = mode === 'independent' ? (factor * u) * (factor * u) : factor * u;
          const adj = term - corr;
          const next = sum + adj;
          corr = Number.isFinite(next) ? next - sum - adj : 0;
          sum = next;
        }
      }
      accum[rIdx] = sum;
    }
    return {
      effectId: slot.effectId,
      name: slot.name,
      role: slot.role,
      provenance: slot.provenance,
      mode,
      assumed: resolved.assumed,
      ...(timeDim && slot.correlation[timeDim] !== undefined ? { timeCorrelation: slot.correlation[timeDim] } : {}),
      ...(slot.assumptions ? { existingAssumptions: slot.assumptions } : {}),
      accum,
    };
  });

  return {
    characterisation: uncertainty.characterisation,
    slots,
    ...(uncertainty.neglected?.length ? { neglected: uncertainty.neglected } : {}),
    ...(uncertainty.uncharacterised?.length ? { uncharacterised: uncertainty.uncharacterised } : {}),
  };
}

interface CacheCounters { hits: number; misses: number; retries: number }
const emptyCounters = (): CacheCounters => ({ hits: 0, misses: 0, retries: 0 });

/**
 * A byte-bounded LRU of completed results that also shares in-flight work. Work started by a graph that is
 * later cancelled is retried for other callers instead of propagating that graph's cancellation.
 */
export class BlockCache {
  readonly #entries = new Map<string, { promise: Promise<unknown>; bytes: number; signal: AbortSignal }>();
  #bytes = 0;
  constructor(readonly maxBytes: number, readonly counters: CacheCounters = emptyCounters()) {}
  get bytes(): number { return this.#bytes; }
  get size(): number { return this.#entries.size; }
  get<T>(key: string, run: () => Promise<T>, signal: AbortSignal, bytes: (value: T) => number): Promise<T> {
    signal.throwIfAborted();
    const existing = this.#entries.get(key);
    if (existing) {
      this.counters.hits++;
      this.#entries.delete(key); this.#entries.set(key, existing);
      if (existing.signal === signal) return existing.promise as Promise<T>;
      return (existing.promise as Promise<T>).catch(error => {
        if (!existing.signal.aborted || signal.aborted) throw error;
        this.counters.retries++;
        return this.get(key, run, signal, bytes);
      });
    }
    this.counters.misses++;
    const entry = { promise: Promise.resolve().then(run) as Promise<unknown>, bytes: 0, signal };
    this.#entries.set(key, entry);
    entry.promise.then(value => {
      if (this.#entries.get(key) !== entry) return;
      entry.bytes = bytes(value as T); this.#bytes += entry.bytes;
      for (const [oldKey, old] of this.#entries) {
        if (this.#bytes <= this.maxBytes) break;
        if (old.bytes) { this.#entries.delete(oldKey); this.#bytes -= old.bytes; }
      }
    }, () => { if (this.#entries.get(key) === entry) this.#entries.delete(key); });
    return entry.promise as Promise<T>;
  }
  clear(): void { this.#entries.clear(); this.#bytes = 0; }
}

/**
 * Results that depend only on graph structure, grid and geometry outlive individual graphs, so revisiting a
 * region or rebuilding an equivalent graph reuses them. Keys include asset URLs and geometry revisions.
 */
export const sharedComputationCaches = { grid: new BlockCache(64 * MiB), reductions: new BlockCache(32 * MiB) };
export function clearSharedComputationCaches(): void { sharedComputationCaches.grid.clear(); sharedComputationCaches.reductions.clear(); }

const displayCounters = emptyCounters();
const work = { sourceReads: 0, sourceBytes: 0, kernels: 0, kernelMs: 0 };
/** Development counters: cache hits per tier, source chunk reads and array-kernel time since the last reset. */
export function computationStats() {
  const tier = (cache: BlockCache) => ({ ...cache.counters, entries: cache.size, bytes: cache.bytes });
  return { display: { ...displayCounters }, grid: tier(sharedComputationCaches.grid), reductions: tier(sharedComputationCaches.reductions), ...work };
}
export function resetComputationStats(): void {
  for (const value of [displayCounters, sharedComputationCaches.grid.counters, sharedComputationCaches.reductions.counters]) Object.assign(value, emptyCounters());
  Object.assign(work, { sourceReads: 0, sourceBytes: 0, kernels: 0, kernelMs: 0 });
}
async function timed<T>(run: () => Promise<T>): Promise<T> {
  const start = performance.now();
  try { return await run(); } finally { work.kernels++; work.kernelMs += performance.now() - start; }
}

export function frameProjection(frame: Pick<NetCDFFrame, 'info' | 'variable'>): string {
  const raw = frame.info.projection ?? frame.variable.crs ?? (typeof frame.variable.attrs.crs === 'string' ? frame.variable.attrs.crs : undefined);
  return (raw ? normalizeCRSCode(raw) ?? raw : undefined) ?? 'EPSG:4326';
}

// V8 hashes strings longer than 16383 characters by length only, so cache keys embedding whole coordinate arrays
// collide and every lookup compares their long shared prefixes. Each distinct grid is interned once as a short id.
const gridIdsByContent = new Map<string, string>();
const gridIdsByArrays = new WeakMap<object, WeakMap<object, Map<string, string>>>();
/** Exact identity of CRS and x/y coordinates (including orientation); equal grids share an id across assets and graphs. */
function spatialGridKey(frame: NetCDFFrame): string {
  const projection = frameProjection(frame);
  const [x, y] = [frame.axes.x, frame.axes.y].map(axis => frame.info.coords.find(coord => coord.dim === frame.variable.dims[axis])!.values);
  let byY = gridIdsByArrays.get(x!);
  if (!byY) gridIdsByArrays.set(x!, byY = new WeakMap());
  let byProjection = byY.get(y!);
  if (!byProjection) byY.set(y!, byProjection = new Map());
  let id = byProjection.get(projection);
  if (id === undefined) {
    const content = JSON.stringify([projection, Array.from(x!), Array.from(y!)]);
    id = gridIdsByContent.get(content);
    if (id === undefined) gridIdsByContent.set(content, id = `grid:${gridIdsByContent.size}`);
    byProjection.set(projection, id);
  }
  return id;
}

/** Spatial axes match exactly; singleton non-spatial axes may broadcast without coordinate alignment. */
export function assertMatchingGrids(left: NetCDFFrame, right: NetCDFFrame): void {
  rasterLayout(left); rasterLayout(right);
  if (frameProjection(left) !== frameProjection(right)
    || left.variable.dims.length !== right.variable.dims.length
    || left.axes.x !== right.axes.x || left.axes.y !== right.axes.y || left.axes.time !== right.axes.time
    || left.variable.dims.some((dim, axis) => dim !== right.variable.dims[axis] || (left.variable.shape[axis] !== right.variable.shape[axis]
      && (axis === left.axes.x || axis === left.axes.y || (left.variable.shape[axis] !== 1 && right.variable.shape[axis] !== 1))))) {
    throw new Error('Computation requires identical grid projections, dimensions and shapes');
  }
  for (const dim of left.variable.dims) {
    const axis = left.variable.dims.indexOf(dim);
    if (left.variable.shape[axis] !== right.variable.shape[axis]) continue;
    const a = left.info.coords.find(coord => coord.dim === dim), b = right.info.coords.find(coord => coord.dim === dim);
    if (!!a !== !!b || (a && b && (a.values.length !== b.values.length || a.values.some((value, index) => value !== b.values[index])))) {
      throw new Error(`Computation requires identical coordinates: ${dim}`);
    }
  }
  const broadcastTime = left.axes.time >= 0 && left.variable.shape[left.axes.time] !== right.variable.shape[right.axes.time];
  if (!broadcastTime && (JSON.stringify(left.times) !== JSON.stringify(right.times) || left.timeIndex !== right.timeIndex
    || JSON.stringify(left.timeAxis?.bounds) !== JSON.stringify(right.timeAxis?.bounds)
    || JSON.stringify(left.timeAxis?.integration) !== JSON.stringify(right.timeAxis?.integration))) throw new Error('Computation requires identical time coordinates and support');
}

/** Reads a rectangular block without assuming the two inputs share a storage chunk layout. */
async function readBlock(frame: NetCDFFrame, origin: readonly number[], shape: readonly number[], signal: AbortSignal): Promise<Omit<Chunk, 'values'> & { values: Float64Array<ArrayBuffer> }> {
  origin = origin.map((value, axis) => frame.variable.shape[axis] === 1 ? 0 : value);
  shape = shape.map((value, axis) => frame.variable.shape[axis] === 1 ? 1 : value);
  const chunks = frame.variable.chunks;
  const first = origin.map((start, axis) => Math.floor(start / chunks[axis]!));
  const last = origin.map((start, axis) => Math.floor((start + shape[axis]! - 1) / chunks[axis]!));
  if (first.every((f, axis) => f === last[axis])) {
    signal.throwIfAborted();
    const chunk = await frame.client.chunk(frame.asset.href, frame.variable.name, first);
    signal.throwIfAborted();
    if (origin.every((start, axis) => start === chunk.origin[axis]) && shape.every((size, axis) => size === chunk.shape[axis])) {
      const values = chunk.values instanceof Float64Array ? chunk.values : new Float64Array(chunk.values);
      return { values, shape, origin };
    }
  }
  const indices = [...first];
  const values = new Float64Array(product(shape));
  const strides = shape.map((_, axis) => product(shape.slice(axis + 1)));
  const visit = async (axis: number): Promise<void> => {
    if (axis < indices.length) {
      for (let index = first[axis]!; index <= last[axis]!; index++) { indices[axis] = index; await visit(axis + 1); }
      return;
    }
    signal.throwIfAborted();
    const chunk = await frame.client.chunk(frame.asset.href, frame.variable.name, [...indices]);
    signal.throwIfAborted();
    // Copy the chunk/block intersection in contiguous runs along the last axis.
    const low = origin.map((start, dim) => Math.max(start, chunk.origin[dim]!));
    const high = origin.map((start, dim) => Math.min(start + shape[dim]!, chunk.origin[dim]! + chunk.shape[dim]!));
    if (low.some((value, dim) => value >= high[dim]!)) return;
    const chunkStrides = chunk.shape.map((_, dim) => product(chunk.shape.slice(dim + 1)));
    const lastAxis = shape.length - 1, run = high[lastAxis]! - low[lastAxis]!;
    const cell = [...low];
    for (;;) {
      let target = 0, source = 0;
      for (let dim = 0; dim <= lastAxis; dim++) {
        target += (cell[dim]! - origin[dim]!) * strides[dim]!;
        source += (cell[dim]! - chunk.origin[dim]!) * chunkStrides[dim]!;
      }
      values.set(chunk.values.subarray(source, source + run), target);
      let dim = lastAxis - 1;
      while (dim >= 0 && ++cell[dim]! >= high[dim]!) { cell[dim] = low[dim]!; dim--; }
      if (dim < 0) break;
    }
  };
  await visit(0);
  return { values, shape, origin };
}

/** A lazy DAG over native raster chunks. Graph-local display buffers use a bounded LRU; grid products and reductions use shared tiers. */
export class SpatialComputation {
  readonly #layers = new Map<string, ViewerLayer>();
  readonly #rasters = new Map<string, ComputationRaster>();
  readonly #signatures = new Map<string, string>();
  readonly #nodeControllers = new Map<string, AbortController>();
  readonly #controller = new AbortController();
  readonly #display: BlockCache;
  readonly #geometries: GeometryLibrary;
  readonly #geometry = new Map<string, Promise<Geometry[]>>();
  readonly #frames = new Map<string, Promise<NetCDFFrame | undefined>>();
  readonly #footprints = new Map<string, Promise<number[] | null>>();
  readonly #slots = new Map<string, number>();
  #slot = 0;
  #waiting: { key: string; start: () => void }[] = [];
  readonly shared: typeof sharedComputationCaches;
  /**
   * @param options.geometries The viewer context's geometries that `builtin(...)` masks name; those of `defaultViewerContext` by default.
   * @param options.maxBytes Bound of the graph-local display buffers.
   * @param options.shared Grid and reduction tiers shared across computations.
   */
  constructor(layers: readonly ViewerLayer[], rasters: ReadonlyMap<string, ComputationRaster>,
    options: { geometries?: GeometryLibrary; maxBytes?: number; shared?: typeof sharedComputationCaches } = {}) {
    this.#geometries = options.geometries ?? defaultViewerContext.geometries;
    this.#display = new BlockCache(options.maxBytes ?? 128 * MiB, displayCounters);
    this.shared = options.shared ?? sharedComputationCaches;
    this.update(layers, rasters);
  }
  /**
   * Updates layer and raster definitions in place, aborting and evicting only nodes whose structural definition or
   * upstream inputs changed while leaving unaffected subgraphs, cached frames and in-flight streams running.
   */
  update(layers: readonly ViewerLayer[], rasters: ReadonlyMap<string, ComputationRaster>): { invalidated: ReadonlySet<string>; changed: boolean } {
    validateLayerGraph(layers);
    const nextLayers = new Map(layers.map(layer => [layer.id, layer]));
    const nextSignatures = new Map<string, string>();
    const signatureOf = (id: string): string => {
      const existing = nextSignatures.get(id);
      if (existing !== undefined) return existing;
      const layer = nextLayers.get(id);
      if (!layer) return 'missing';
      let sig: string;
      if (isGeometryLayer(layer)) {
        sig = JSON.stringify(['geometry', layer.geometry, this.#geometries.revision(layer.geometry)]);
      } else if (isDataLayer(layer)) {
        const raster = rasters.get(id);
        sig = JSON.stringify([
          'data',
          layer.featureId,
          layer.variable,
          layer.uncertainty ?? null,
          raster ? [rasterSourceId(raster.source), raster.variable, raster.bbox ?? null] : null,
        ]);
      } else {
        sig = JSON.stringify([
          'compute',
          layer.compute,
          layer.unit ?? null,
          computeInputs(layer.compute).map(signatureOf),
        ]);
      }
      nextSignatures.set(id, sig);
      return sig;
    };
    for (const layer of layers) signatureOf(layer.id);

    let added = false;
    const invalidated = new Set<string>();
    for (const [id, oldSig] of this.#signatures) {
      if (nextSignatures.get(id) !== oldSig) invalidated.add(id);
    }
    for (const [id] of nextSignatures) {
      if (!this.#signatures.has(id)) {
        added = true;
        for (const frameKey of [...this.#frames.keys()]) {
          if ((JSON.parse(frameKey) as [string, number])[0] === id) this.#frames.delete(frameKey);
        }
      }
    }
    for (const id of invalidated) {
      this.#nodeControllers.get(id)?.abort();
      this.#nodeControllers.delete(id);
      for (const frameKey of [...this.#frames.keys()]) {
        if ((JSON.parse(frameKey) as [string, number])[0] === id) this.#frames.delete(frameKey);
      }
    }

    const changed = added || invalidated.size > 0;
    this.#layers.clear();
    for (const [id, layer] of nextLayers) this.#layers.set(id, layer);
    this.#rasters.clear();
    for (const [id, raster] of rasters) this.#rasters.set(id, raster);
    this.#signatures.clear();
    for (const [id, sig] of nextSignatures) this.#signatures.set(id, sig);
    return { invalidated, changed };
  }
  /** Canonical structural signature of `id` and all of its spatial dependencies, independent of display labels/visibility. */
  nodeSignature(id: string): string | undefined {
    return this.#signatures.get(id);
  }
  #nodeSignal(id: string): AbortSignal {
    let controller = this.#nodeControllers.get(id);
    if (!controller) {
      controller = new AbortController();
      this.#nodeControllers.set(id, controller);
    }
    return controller.signal;
  }
  dispose(): void {
    this.#controller.abort();
    for (const controller of this.#nodeControllers.values()) controller.abort();
    this.#nodeControllers.clear();
    this.#display.clear(); this.#frames.clear(); this.#geometry.clear(); this.#footprints.clear();
  }
  source(id: string): ComputationRaster {
    const layer = this.#layers.get(id);
    if (!layer) throw new Error(`Unknown layer: ${id}`);
    if (isComputeLayer(layer)) return this.source(computeInputs(layer.compute)[0]!);
    const raster = this.#rasters.get(id);
    if (!raster) throw new Error(`Layer ${id} is not an available raster`);
    return raster;
  }
  dependenciesReady(id: string): boolean {
    const layer = this.#layers.get(id);
    if (!layer) return false;
    if (isComputeLayer(layer)) return computeInputs(layer.compute).every(input => this.dependenciesReady(input));
    return isGeometryLayer(layer) || this.#rasters.has(id);
  }
  /**
   * Native time samples a series of `id` would visit in `range`, from asset time metadata without opening
   * files; `undefined` when an overlapping asset declares no sample times.
   */
  estimateSamples(id: string, range: readonly [number, number]): number | undefined {
    if (!this.dependenciesReady(id)) return undefined;
    const { source, variable } = this.source(id);
    let total = 0;
    for (const asset of source.groups.filter(group => group.variables.some(value => value.name === variable)).flatMap(group => group.assets)) {
      if (Number.isFinite(asset.start) && Number.isFinite(asset.end) && (asset.end <= range[0] || asset.start >= range[1])) continue;
      const axis = asset.timeAxes?.get(variable.slice(variable.indexOf('::') + 2)) ?? asset.timeAxis;
      const times = axis?.values ?? asset.times;
      if (!times) return undefined;
      for (let index = 0; index < times.length; index++) {
        if (axis?.bounds ? axis.bounds.start[index]! < range[1] && axis.bounds.end[index]! > range[0] : times[index]! >= range[0] && times[index]! < range[1]) total++;
      }
    }
    return total;
  }
  #masks(id: string): string[] {
    const layer = this.#layers.get(id);
    if (!layer || !isComputeLayer(layer)) return [];
    if (layer.compute.kind === 'mask') {
      const geometry = this.#layers.get(layer.compute.geometry);
      return [...this.#masks(layer.compute.input), ...(geometry && isGeometryLayer(geometry) ? [geometry.geometry] : [])];
    }
    return computeInputs(layer.compute).flatMap(input => this.#masks(input));
  }
  /**
   * Factors a reduction input into one data layer times grid-only weights (masks and cell areas), or
   * `undefined` when it is not of that form. Such inputs are reduced without materialising intermediates.
   */
  #fusion(id: string): { data?: string; dataLevel?: number; statics: FusedStatic[] } | undefined {
    const layer = this.#layers.get(id);
    if (!layer) return undefined;
    if (isDataLayer(layer)) return { data: id, statics: [] };
    if (!isComputeLayer(layer)) return undefined;
    const op = layer.compute;
    if (op.kind === 'mask') {
      const inner = this.#fusion(op.input), geometry = this.#layers.get(op.geometry);
      if (!inner || !geometry || !isGeometryLayer(geometry)) return undefined;
      if (op.multiscaleLevel !== undefined && inner.dataLevel !== undefined) return undefined;
      const dataLevel = op.multiscaleLevel ?? inner.dataLevel;
      return {
        data: inner.data,
        ...(dataLevel !== undefined ? { dataLevel } : {}),
        statics: [...inner.statics, { kind: 'mask', masks: [geometry.geometry] }],
      };
    }
    if (op.kind === 'area') return { statics: [{ kind: 'area', masks: [...new Set(this.#masks(id))].sort() }] };
    if (op.kind === 'multiply') {
      const left = this.#fusion(op.left), right = this.#fusion(op.right);
      if (!left || !right || (left.data && right.data)) return undefined;
      const dataSide = left.data ? left : right.data ? right : undefined;
      const sideOverride = left.data ? op.leftMultiscaleLevel : right.data ? op.rightMultiscaleLevel : undefined;
      if (sideOverride !== undefined && dataSide?.dataLevel !== undefined) return undefined;
      const dataLevel = sideOverride ?? dataSide?.dataLevel;
      return {
        data: dataSide?.data,
        ...(dataLevel !== undefined ? { dataLevel } : {}),
        statics: [...left.statics, ...right.statics],
      };
    }
    return undefined;
  }
  #areaGrid(frame: NetCDFFrame) {
    const coords = [frame.axes.x, frame.axes.y].map(axis => frame.info.coords.find(coord => coord.dim === frame.variable.dims[axis])!);
    return this.shared.grid.get(JSON.stringify(['area-grid', spatialGridKey(frame)]), async () => rasterCellAreas(frame),
      this.#controller.signal, () => coords.reduce((bytes, coord) => bytes + coord.values.byteLength, 0));
  }
  /** Canonical grid tiles retain lazily filled cell areas across masks, axes, assets and native chunk layouts. */
  async #areaBlock(frame: NetCDFFrame, mask: MaskBlock | undefined, column: number, row: number, width: number, height: number, signal: AbortSignal) {
    const grid = spatialGridKey(frame), areas = await this.#areaGrid(frame);
    const layout = rasterLayout(frame);
    const values = new Float64Array(width * height).fill(NaN);
    for (let tileRow = Math.floor(row / areaTileSize); tileRow * areaTileSize < row + height; tileRow++) {
      for (let tileColumn = Math.floor(column / areaTileSize); tileColumn * areaTileSize < column + width; tileColumn++) {
        signal.throwIfAborted();
        const left = tileColumn * areaTileSize, top = tileRow * areaTileSize;
        const tileWidth = Math.min(areaTileSize, layout.width - left), tileHeight = Math.min(areaTileSize, layout.height - top);
        const tile = await this.#shared(this.shared.grid, JSON.stringify(['cell-areas', grid, tileColumn, tileRow]),
          async () => ({ values: new Float64Array(tileWidth * tileHeight).fill(NaN) }), signal);
        for (let y = Math.max(row, top); y < Math.min(row + height, top + tileHeight); y++) {
          for (let x = Math.max(column, left); x < Math.min(column + width, left + tileWidth); x++) {
            const index = (y - row) * width + x - column;
            if (mask && !mask.values[index]) continue;
            const cell = (y - top) * tileWidth + x - left;
            // Computation and publication are synchronous; concurrent readers never calculate the same cell twice.
            if (Number.isNaN(tile.values[cell])) tile.values[cell] = areas.area(x, y);
            values[index] = tile.values[cell]!;
          }
          if ((y - row) % 32 === 0) { await yieldTask(); signal.throwIfAborted(); }
        }
      }
    }
    return values;
  }
  /** Grid-only weights in the frame's x/y axis order, with equivalent factor graphs sharing one entry. */
  #weights(frame: NetCDFFrame, statics: readonly FusedStatic[], column: number, row: number, width: number, height: number, signal = this.#controller.signal) {
    const key = JSON.stringify(['weights', spatialGridKey(frame), frame.axes.x < frame.axes.y,
      staticFactorKey(statics, this.#geometries), column, row, width, height]);
    return this.#shared(this.shared.grid, key, async () => {
      const factors = staticFactors(statics);
      const mask = factors.masks.length ? await this.#mask(frame, factors.masks, column, row, width, height) : undefined;
      const values = new Float64Array(width * height).fill(1);
      if (mask?.fill === 'empty') return { values: values.fill(NaN), fill: 'empty' as const };
      const at = frame.axes.x < frame.axes.y ? (ix: number, iy: number) => ix * height + iy : (ix: number, iy: number) => iy * width + ix;
      const areas = factors.areas ? await this.#areaBlock(frame, mask, column, row, width, height, signal) : undefined;
      for (let iy = 0; iy < height; iy++) {
        for (let ix = 0; ix < width; ix++) {
          const index = at(ix, iy);
          if (mask && !mask.values[iy * width + ix]) values[index] = NaN;
          else if (areas) for (let count = 0; count < factors.areas; count++) values[index]! *= areas[iy * width + ix]!;
        }
        if (iy % 32 === 0) { await yieldTask(); signal.throwIfAborted(); }
      }
      return { values, fill: allMissing(values) ? 'empty' as const : 'partial' as const };
    }, signal);
  }
  async footprint(id: string, frame: NetCDFFrame): Promise<number[] | null> {
    const masks = [...new Set(this.#masks(id))].sort();
    if (!masks.length && frame.footprint !== undefined) return frame.footprint;
    const { extent, dx, dy, width, height, tileWidth, tileHeight } = rasterLayout(frame);
    const projection = frame.info.projection ?? 'EPSG:4326';
    const key = JSON.stringify([masks, spatialGridKey(frame)]);
    let pending = this.#footprints.get(key);
    if (!pending) {
      pending = (async () => {
        if (!masks.length) return transformExtent(extent, projection, 'EPSG:4326', 32);
        const x = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.x])!.values;
        const y = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.y])!.values;
        const selected = [Infinity, Infinity, -Infinity, -Infinity];
        for (let row = 0; row < height; row += tileHeight) for (let column = 0; column < width; column += tileWidth) {
          this.#controller.signal.throwIfAborted();
          const blockWidth = Math.min(tileWidth, width - column), blockHeight = Math.min(tileHeight, height - row);
          const mask = await this.#mask(frame, masks, column, row, blockWidth, blockHeight);
          if (mask.fill === 'empty') continue;
          for (let iy = 0; iy < blockHeight; iy++) for (let ix = 0; ix < blockWidth; ix++) {
            if (!mask.values[iy * blockWidth + ix]) continue;
            const px = x[column + ix]!, py = y[row + iy]!;
            selected[0] = Math.min(selected[0]!, px); selected[1] = Math.min(selected[1]!, py);
            selected[2] = Math.max(selected[2]!, px); selected[3] = Math.max(selected[3]!, py);
          }
        }
        if (!Number.isFinite(selected[0])) return null;
        const edges = [selected[0]! - Math.abs(dx) / 2, selected[1]! - Math.abs(dy) / 2,
          selected[2]! + Math.abs(dx) / 2, selected[3]! + Math.abs(dy) / 2];
        return transformExtent(edges, projection, 'EPSG:4326', 32);
      })();
      this.#footprints.set(key, pending);
      pending.catch(() => this.#footprints.delete(key));
    }
    return pending;
  }
  #cached(key: string, run: () => Promise<Chunk>): Promise<Chunk> {
    return this.#display.get(key, run, this.#controller.signal, chunk => chunk.values.byteLength);
  }
  /** `signal` defaults to the graph's; work that also observes a request signal must pass a signal that aborts with it. */
  #shared<T extends { values: { byteLength: number }; weights?: { byteLength: number }; uncertainty?: ReducedUncertaintyTile }>(tier: BlockCache, key: string, run: () => Promise<T>, signal = this.#controller.signal): Promise<T> {
    return tier.get(key, run, signal, value => value.values.byteLength + (value.weights?.byteLength ?? 0)
      + (value.uncertainty?.slots.reduce((sum, s) => sum + s.accum.byteLength, 0) ?? 0));
  }
  async #polygons(definition: string, projection: string, resolution: number): Promise<Geometry[]> {
    const key = JSON.stringify([definition, projection, projection === 'EPSG:4326' ? 0 : resolution]);
    let pending = this.#geometry.get(key);
    if (!pending) {
      pending = this.#geometries.load(definition).then(result => new GeoJSON().readFeatures({ type: 'FeatureCollection', features: result.features },
        { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:4326' }).map(feature => {
          const geometry = feature.getGeometry();
          if (!geometry || !['Polygon', 'MultiPolygon'].includes(geometry.getType())) throw new Error('Binary masking requires polygon or multipolygon geometry');
          return projection === 'EPSG:4326' ? geometry : projectGeometry(geometry, projection, resolution, 'EPSG:4326');
        }));
      this.#geometry.set(key, pending);
      pending.catch(() => this.#geometry.delete(key));
    }
    return pending;
  }
  #mask(frame: NetCDFFrame, definitions: readonly string[], column: number, row: number, width: number, height: number): Promise<MaskBlock> {
    const masks = [...new Set(definitions)].sort();
    const key = JSON.stringify(['mask', spatialGridKey(frame), masks.map(mask => [mask, this.#geometries.revision(mask)]), column, row, width, height]);
    return this.#shared(this.shared.grid, key, async () => {
      const { dx, dy } = rasterLayout(frame);
      const resolution = Math.min(Math.abs(dx), Math.abs(dy)) * 0.25;
      const groups = await Promise.all(masks.map(mask => this.#polygons(mask, frame.info.projection ?? 'EPSG:4326', resolution)));
      this.#controller.signal.throwIfAborted();
      const x = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.x])!.values;
      const y = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.y])!.values;
      const values = rasterizePolygonMask(groups, x.slice(column, column + width), y.slice(row, row + height));
      let selected = 0;
      for (const value of values) selected += value;
      return { values, fill: !selected ? 'empty' : selected === values.length ? 'full' : 'partial' } satisfies MaskBlock;
    });
  }
  /** The raster of `id` at `instant`, or `undefined` when an input has no frame covering it (no data, like a plain layer). */
  frame(id: string, instant: number): Promise<NetCDFFrame | undefined> {
    const key = JSON.stringify([id, instant]);
    let pending = this.#frames.get(key);
    if (!pending) {
      pending = this.#frame(id, instant);
      this.#frames.set(key, pending);
      if (this.#frames.size > 64) this.#frames.delete(this.#frames.keys().next().value!);
      pending.catch(() => { if (this.#frames.get(key) === pending) this.#frames.delete(key); });
    }
    return pending;
  }

  async #frame(id: string, instant: number): Promise<NetCDFFrame | undefined> {
    this.#controller.signal.throwIfAborted();
    const layer = this.#layers.get(id);
    if (!layer) throw new Error(`Unknown layer: ${id}`);
    if (isDataLayer(layer)) {
      const { source, variable, bbox } = this.source(id);
      const frames = source.frames ? await source.frames(variable, instant) : [await source.frame(variable, instant)].filter((candidate): candidate is NetCDFFrame => !!candidate);
      if (frames.length > 1) throw new Error(`Layer ${id}: computation requires one grid covering the requested time (mosaics are not supported)`);
      if (!frames[0]) return undefined;
      const frame: NetCDFFrame = frames[0];
      rasterLayout(frame);
      const metadata = source.variables.find(value => value.name === variable)?.metadata;
      const attrs = { ...frame.variable.attrs };
      const colorScale = metadata?.['viewer:color-scale'], colorRange = metadata?.['viewer:color-range'];
      if (colorScale !== undefined) {
        if (typeof colorScale !== 'string') throw new Error('Invalid stored viewer:color-scale');
        attrs['viewer:color-scale'] = colorScale;
      }
      if (colorRange !== undefined) {
        if (!Array.isArray(colorRange) || colorRange.length !== 2 || !colorRange.every(value => typeof value === 'number' && Number.isFinite(value)) || colorRange[0] >= colorRange[1]) {
          throw new Error('Invalid stored viewer:color-range: expected ordered finite bounds.');
        }
        attrs['viewer:color-range'] = colorRange;
      }
      const cachedClient = { ...frame.client, chunk: (href: string, name: string, indices: number[], level?: number) =>
        this.#cached(JSON.stringify(['source', href, name, level ?? 0, indices]), async () => {
          const chunk = await frame.client.chunk(href, name, indices, level);
          work.sourceReads++; work.sourceBytes += chunk.values.byteLength;
          return chunk;
        }) };
      return attachDataFrameUncertainty(
        { ...frame, variable: { ...frame.variable, attrs }, footprint: bbox ?? frame.footprint, client: cachedClient },
        layer,
        source,
        { memoizeChunk: false },
      );
    }
    if (!isComputeLayer(layer) || isSpatialReduction(layer.compute.kind)) throw new Error(`Layer ${id} is not a raster`);
    const op = layer.compute;
    const baseLeft = await this.frame(op.kind === 'multiply' ? op.left : op.input, instant);
    if (!baseLeft) return undefined;
    const baseRight = op.kind === 'multiply' ? await this.frame(op.right, instant) : undefined;
    if (op.kind === 'multiply' && !baseRight) return undefined;

    const leftLevels = 1 + (baseLeft.info.overviews?.length ?? 0);
    if (op.kind === 'convert') {
      if (leftLevels === 1) return this.#computeSingleScaleFrame(id, layer, baseLeft, undefined);
      const baseComputed = await this.#computeSingleScaleFrame(id, layer, { ...baseLeft, info: { ...baseLeft.info, overviews: undefined }, uncertaintyChunkAtLevel: undefined }, undefined);
      const overviewFrames = await Promise.all(Array.from({ length: leftLevels - 1 }, (_, idx) => {
        const ov = rasterOverviewFrame(baseLeft, idx + 1);
        return this.#computeSingleScaleFrame(id, layer, { ...ov, info: { ...ov.info, overviews: undefined }, uncertaintyChunkAtLevel: undefined }, undefined);
      }));
      return this.#composeMultiscaleFrame(baseComputed, overviewFrames);
    }

    if (op.kind === 'multiply') {
      const rightLevels = 1 + (baseRight!.info.overviews?.length ?? 0);
      if (op.leftMultiscaleLevel === undefined && op.rightMultiscaleLevel === undefined && leftLevels > 1 && rightLevels > 1 && leftLevels === rightLevels) {
        const levelPairs = Array.from({ length: leftLevels }, (_, lvl) => {
          const l = lvl === 0 ? baseLeft : rasterOverviewFrame(baseLeft, lvl);
          const r = lvl === 0 ? baseRight! : rasterOverviewFrame(baseRight!, lvl);
          return [
            { ...l, info: { ...l.info, overviews: undefined }, uncertaintyChunkAtLevel: undefined },
            { ...r, info: { ...r.info, overviews: undefined }, uncertaintyChunkAtLevel: undefined },
          ] as const;
        });
        let gridsMatch = true;
        for (const [l, r] of levelPairs) {
          try { assertMatchingGrids(l, r); }
          catch { gridsMatch = false; break; }
        }
        if (gridsMatch) {
          const computedLevels = await Promise.all(levelPairs.map(([l, r]) => this.#computeSingleScaleFrame(id, layer, l, r)));
          return this.#composeMultiscaleFrame(computedLevels[0]!, computedLevels.slice(1));
        }
      }
      const left = selectFixedScaleFrame(baseLeft, op.left, op.leftMultiscaleLevel, 'Element-wise multiplication');
      const right = selectFixedScaleFrame(baseRight!, op.right, op.rightMultiscaleLevel, 'Element-wise multiplication');
      return this.#computeSingleScaleFrame(id, layer, left, right);
    }

    if (op.kind !== 'mask' && op.kind !== 'area') throw new Error(`Layer ${id} is not a raster`);
    const opLabel = op.kind === 'mask' ? 'Polygon masking' : 'Cell area computation';
    const left = selectFixedScaleFrame(baseLeft, op.input, op.multiscaleLevel, opLabel);
    return this.#computeSingleScaleFrame(id, layer, left, undefined);
  }

  #composeMultiscaleFrame(baseComputed: NetCDFFrame, overviewFrames: readonly NetCDFFrame[]): NetCDFFrame {
    return {
      ...baseComputed,
      info: {
        ...baseComputed.info,
        overviews: overviewFrames.map(ov => ov.info),
      },
      ...(baseComputed.uncertaintyChunk ? {
        uncertaintyChunkAtLevel: (lvl, indices, signal, preloaded) => {
          const target = lvl === 0 ? baseComputed : overviewFrames[lvl - 1];
          if (!target) return Promise.reject(new Error(`Unknown raster overview: ${lvl}`));
          return target.uncertaintyChunk ? target.uncertaintyChunk(indices, signal, preloaded) : Promise.resolve(undefined);
        },
      } : {}),
      client: {
        ...baseComputed.client,
        chunk: (h, n, indices, lvl = 0) => {
          const target = lvl === 0 ? baseComputed : overviewFrames[lvl - 1];
          if (!target) return Promise.reject(new Error(`Unknown raster overview: ${lvl}`));
          return target.client.chunk(h, n, indices);
        },
      },
    };
  }

  async #computeSingleScaleFrame(id: string, layer: ComputeLayer, left: NetCDFFrame, right: NetCDFFrame | undefined): Promise<NetCDFFrame> {
    const op = layer.compute;
    if (right) assertMatchingGrids(left, right);
    const geometry = op.kind === 'mask' ? this.#layers.get(op.geometry) : undefined;
    const cellAreas = op.kind === 'area' ? await this.#areaGrid(left) : undefined;
    const factor = op.kind === 'convert' ? conversionFactor(op, left.variable.attrs.units) : undefined;
    const areaMasks = cellAreas ? [...new Set(this.#masks(id))].sort() : [];
    const attrs = { ...left.variable.attrs };
    for (const key of ['_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'standard_name', 'valid_min', 'valid_max', 'valid_range']) delete attrs[key];
    const units = computedUnit(layer.unit, op.kind === 'convert' ? op.toUnit : cellAreas ? 'm2' : left.variable.attrs.units, right?.variable.attrs.units, !!right);
    if (units === undefined) delete attrs.units; else attrs.units = units;
    if (right || cellAreas) {
      delete attrs.cell_methods;
      delete attrs['viewer:color-scale'];
      delete attrs['viewer:color-range'];
    }
    if (factor !== undefined) {
      delete attrs.standard_name;
      delete attrs['cf:standard_name'];
      const range = attrs['viewer:color-range'];
      if (Array.isArray(range) && range.every(value => typeof value === 'number')) attrs['viewer:color-range'] = range.map(value => value * factor);
    }
    attrs.long_name = cellAreas ? 'Cell area' : right ? `${rasterVariableLabel(left)} * ${rasterVariableLabel(right)}` : rasterVariableLabel(left);
    attrs.description = attrs.long_name;
    if (cellAreas) {
      attrs.standard_name = 'cell_area';
      attrs['viewer:color-scale'] = 'sequential';
      attrs['viewer:color-range'] = [0, cellAreas.maximum];
      const { ellipsoid } = cellAreas;
      const surface = ellipsoid.name ?? (ellipsoid.inverseFlattening
        ? `a=${ellipsoid.semiMajorAxis} m, 1/f=${ellipsoid.inverseFlattening}`
        : ellipsoid.semiMinorAxis && ellipsoid.semiMinorAxis !== ellipsoid.semiMajorAxis
          ? `a=${ellipsoid.semiMajorAxis} m, b=${ellipsoid.semiMinorAxis} m`
          : `sphere R=${ellipsoid.semiMajorAxis} m`);
      attrs.description = `Ellipsoidal cell area (${surface}); geometry masks retained, source missing values ignored. No terrain correction.`;
    }
    const projection = frameProjection(left);
    const computedDtype: 'float32' | 'float64' = cellAreas || right || factor !== undefined ? 'float64' : (left.variable.dtype ?? 'float64');
    attrs.crs = projection;
    const { storageDtype: _storageDtype, ...leftVariable } = left.variable;
    const variable = { ...leftVariable, name: id, dtype: computedDtype, crs: projection, attrs,
      shape: left.variable.shape.map((size, axis) => cellAreas && axis !== left.axes.x && axis !== left.axes.y ? 1 : Math.max(size, right?.variable.shape[axis] ?? size)),
      chunks: left.variable.chunks.map((size, axis) => cellAreas && axis !== left.axes.x && axis !== left.axes.y ? 1
        : left.variable.shape[axis] === 1 && right ? right.variable.chunks[axis]! : size) };
    const temporal = right && left.axes.time >= 0 && left.variable.shape[left.axes.time] === 1 ? right : left;
    const timeAxis = cellAreas && left.timeAxis ? { ...left.timeAxis, values: left.timeAxis.values.slice(0, 1),
      nominalValues: left.timeAxis.nominalValues?.slice(0, 1),
      bounds: left.timeAxis.bounds && { start: left.timeAxis.bounds.start.slice(0, 1), end: left.timeAxis.bounds.end.slice(-1) },
      cellBounds: left.timeAxis.cellBounds && { start: left.timeAxis.cellBounds.start.slice(0, 1), end: left.timeAxis.cellBounds.end.slice(-1) } } : temporal.timeAxis;
    const coords = left.info.coords.map(coord => {
      const axis = variable.dims.indexOf(coord.dim);
      if (cellAreas && axis >= 0 && axis !== left.axes.x && axis !== left.axes.y) return { ...coord, values: coord.values.slice(0, 1),
        nominalValues: coord.nominalValues?.slice(0, 1),
        bounds: coord.bounds && { start: coord.bounds.start.slice(0, 1), end: coord.bounds.end.slice(-1) },
        cellBounds: coord.cellBounds && { start: coord.cellBounds.start.slice(0, 1), end: coord.cellBounds.end.slice(-1) } };
      return right && axis >= 0 && left.variable.shape[axis] === 1 ? right.info.coords.find(other => other.dim === coord.dim) ?? coord : coord;
    });
    const identity = (frame: NetCDFFrame) => frame.asset.href.startsWith(computedHrefPrefix) ? [frame.asset.href]
      : frame.uncertaintyKey !== undefined ? [frame.asset.href, frame.variable.name, spatialGridKey(frame), frame.uncertaintyKey]
      : [frame.asset.href, frame.variable.name, spatialGridKey(frame)];
    const geometryDefinition = geometry && isGeometryLayer(geometry) ? geometry.geometry : undefined;
    const href = JSON.stringify(['compute', op.kind, op.kind === 'convert' ? [op.fromUnit, op.toValue, op.toUnit] : [], layer.unit ?? null,
      geometryDefinition ? [geometryDefinition, this.#geometries.revision(geometryDefinition)] : null, identity(left), right ? identity(right) : null]);
    const footprint = await this.footprint(id, left);
    const hasDerivedUnc = !!(cellAreas || left.uncertaintyChunk || right?.uncertaintyChunk);
    const uncertaintyDescriptors = cellAreas ? []
      : !right ? left.uncertaintyDescriptors
      : ((!left.uncertaintyChunk || left.uncertaintyDescriptors) && (!right.uncertaintyChunk || right.uncertaintyDescriptors)
        ? [...(left.uncertaintyDescriptors ?? []), ...(right.uncertaintyDescriptors ?? [])]
        : undefined);
    const uncertaintyChunk = hasDerivedUnc ? async (indices: readonly number[], signal: AbortSignal): Promise<UncertaintyState | undefined> => {
      const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
      const shape = variable.shape.map((size, axis) => Math.min(variable.chunks[axis]!, size - origin[axis]!));
      if (cellAreas) return { characterisation: 'neglected', slots: [], neglected: ['cell_area'] };
      if (factor !== undefined) {
        const inner = await left.uncertaintyChunk?.(indices, signal);
        return scaleUncertaintyState(inner, factor);
      }
      if (!right) {
        if (!left.uncertaintyChunk) return undefined;
        if (!geometry || !isGeometryLayer(geometry)) throw new Error('Binary masking requires a geometry layer');
        const mask = await this.#mask(left, [geometry.geometry], origin[left.axes.x]!, origin[left.axes.y]!, shape[left.axes.x]!, shape[left.axes.y]!);
        const inner = await left.uncertaintyChunk(indices, signal);
        if (!inner) return undefined;
        if (mask.fill === 'full') return inner;
        if (mask.fill === 'empty') return maskUncertaintyState(inner, new Float64Array(product(shape)));
        const width = shape[left.axes.x]!, height = shape[left.axes.y]!;
        const strides = shape.map((_, axis) => product(shape.slice(axis + 1)));
        const selection = Float64Array.from({ length: product(shape) }, (_, offset) =>
          mask.values[Math.floor(offset / strides[left.axes.y]!) % height * width + Math.floor(offset / strides[left.axes.x]!) % width]!);
        return maskUncertaintyState(inner, selection);
      }
      const readUncAligned = async (target: NetCDFFrame): Promise<{ values: Float64Array; unc?: UncertaintyState }> => {
        const block = await readBlock(target, origin, shape, signal);
        const expandedValues = expandToShape(block.values, block.shape, shape);
        if (!target.uncertaintyChunk) return { values: expandedValues };
        const sameChunking = target.variable.shape.every((size, axis) => size === 1 || target.variable.chunks[axis] === variable.chunks[axis]);
        if (!sameChunking) throw new Error('Product uncertainty requires matching chunk layouts on uncertain inputs');
        const targetIndices = indices.map((idx, axis) => target.variable.shape[axis] === 1 ? 0 : idx);
        const rawUnc = await target.uncertaintyChunk(targetIndices, signal, block);
        return { values: expandedValues, unc: expandUncertaintyToShape(rawUnc, block.shape, shape) };
      };
      const [leftAligned, rightAligned] = await Promise.all([readUncAligned(left), readUncAligned(right)]);
      return multiplyUncertaintyStates(leftAligned.values, leftAligned.unc, rightAligned.values, rightAligned.unc, {
        leftLabel: rasterVariableLabel(left),
        rightLabel: rasterVariableLabel(right),
      });
    } : undefined;
    return { ...temporal, variable, selection: id, footprint, sourceAssetHref: sourceAssetHref(temporal), asset: { ...temporal.asset, href },
      times: cellAreas ? left.times.slice(0, 1) : temporal.times, timeAxis, timeIndex: cellAreas ? 0 : temporal.timeIndex,
      info: { ...left.info, projection, coords, variables: [variable], overviews: undefined },
      ...(uncertaintyChunk ? { uncertaintyChunk } : {}),
      ...(uncertaintyDescriptors ? { uncertaintyDescriptors } : {}),
      client: { ...left.client, chunk: (_href, _name, indices, level) => {
        if (level) return Promise.reject(new Error('Computed rasters use native resolution only'));
        return this.#cached(JSON.stringify([href, indices]), async () => {
          const signal = this.#controller.signal;
          if (cellAreas) {
            const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
            const shape = variable.shape.map((size, axis) => Math.min(variable.chunks[axis]!, size - origin[axis]!));
            if (indices.length !== variable.shape.length || indices.some((index, axis) => !Number.isInteger(index) || index < 0 || shape[axis]! <= 0)) {
              throw new Error('Cell area: invalid chunk indices');
            }
            const width = shape[left.axes.x]!, height = shape[left.axes.y]!;
            const spatial = await this.#weights(left, [{ kind: 'area', masks: areaMasks }], origin[left.axes.x]!, origin[left.axes.y]!, width, height);
            signal.throwIfAborted();
            return { values: spatial.values, origin, shape };
          }
          const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
          const shape = variable.shape.map((size, axis) => Math.min(variable.chunks[axis]!, size - origin[axis]!));
          const missing = () => ({ origin, shape, values: (computedDtype === 'float32' ? new Float32Array(product(shape)) : new Float64Array(product(shape))).fill(NaN) });
          let mask: MaskBlock | undefined;
          if (!right && factor === undefined) {
            if (!geometry || !isGeometryLayer(geometry)) throw new Error('Binary masking requires a geometry layer');
            // Selection is known before any data is read: unselected blocks need no source chunk at all.
            mask = await this.#mask(left, [geometry.geometry], origin[left.axes.x]!, origin[left.axes.y]!, shape[left.axes.x]!, shape[left.axes.y]!);
            if (mask.fill === 'empty') return missing();
          }
          const chunk = right ? await readBlock(left, origin, shape, signal) : await left.client.chunk(left.asset.href, left.variable.name, indices);
          signal.throwIfAborted();
          if (mask?.fill === 'full') return { origin, shape: chunk.shape, values: chunk.values };
          // Missing times anything is missing, so the right operand need not be read.
          if (right && allMissing(chunk.values)) return missing();
          const api = await ndarray();
          const arrays: NdDataArray[] = [];
          try {
            const input = await api.createDataArray({ name: id, values: Float64Array.from(chunk.values), shape: chunk.shape, dims: variable.dims });
            arrays.push(input);
            let operand: Float64Array;
            let operandShape = chunk.shape;
            if (right) {
              const block = await readBlock(right, origin, shape, signal);
              operand = block.values; operandShape = block.shape;
            }
            else if (factor !== undefined) { operand = Float64Array.of(factor); operandShape = variable.dims.map(() => 1); }
            else {
              const width = chunk.shape[left.axes.x]!, height = chunk.shape[left.axes.y]!;
              const selection = mask!.values;
              const strides = chunk.shape.map((_, axis) => product(chunk.shape.slice(axis + 1)));
              operand = Float64Array.from({ length: chunk.values.length }, (_, offset) =>
                selection[Math.floor(offset / strides[left.axes.y]!) % height * width + Math.floor(offset / strides[left.axes.x]!) % width]!);
            }
            const other = await api.createDataArray({ name: 'operand', values: Float64Array.from(operand), shape: operandShape, dims: variable.dims });
            arrays.push(other);
            return await timed(async () => {
              const result = right || factor !== undefined ? await api.multiplyArrays(input, other, true) : await api.maskArray(input, other);
              arrays.push(result);
              const typed = await result.toTypedArray();
              return { origin, shape: result.shape, values: computedDtype === 'float32' ? Float32Array.from(typed) : Float64Array.from(typed) };
            });
          } finally { arrays.forEach(array => array.dispose()); }
        });
      } } };
  }

  /** Reduces x/y only, one native time chunk at a time; never materializes the full raster cube. */
  async *series(id: string, range: readonly [number, number], signal: AbortSignal): AsyncGenerator<TemporalSeries> {
    const layer = this.#layers.get(id);
    if (layer && isComputeLayer(layer) && layer.compute.kind === 'convert') {
      const nodeSignal = this.#nodeSignal(id);
      for await (const part of this.series(layer.compute.input, range, AbortSignal.any([signal, nodeSignal, this.#controller.signal]))) {
        signal.throwIfAborted(); nodeSignal.throwIfAborted(); this.#controller.signal.throwIfAborted();
        yield applySeriesUnitConversion(part, layer.compute, layer.unit);
      }
      return;
    }
    if (!layer || !isComputeLayer(layer) || !isSpatialReduction(layer.compute.kind) || !('input' in layer.compute)) throw new Error(`${id} is not a spatial reduction`);
    // Up to `seriesWindow` time chunks (or batch groups of them) are computed ahead of the consumer; parts are still emitted in order.
    type Job = { run: () => Promise<TemporalSeries>; weight: number; group?: string; started?: Promise<TemporalSeries> };
    const pending: Job[] = [];
    // The time chunks of one batch group are started together, once all of them are known, so their reads leave together.
    let held: Job[] = [], heldWeight = 0;
    const start = (jobs: Job[]) => {
      for (const job of jobs) {
        job.started = job.run();
        job.started.catch(() => {}); // Surfaced in order below; prevents unhandled rejections of look-ahead work.
      }
    };
    const startHeld = () => { start(held); held = []; heldWeight = 0; };
    let ahead = 0;
    for await (const job of this.#reductionJobs(id, layer, layer.compute.input, layer.compute.kind, range, signal)) {
      if (held.length && held[0]!.group !== job.group) startHeld();
      if (job.group === undefined) start([job]);
      else {
        held.push(job);
        // A complete group starts at once; a partial one (at an edge of the range) when the next group or the end follows.
        if ((heldWeight += job.weight) >= 1 - limitSlack) startHeld();
      }
      pending.push(job);
      ahead += job.weight;
      while (pending.length && ahead >= seriesWindow - limitSlack) {
        const first = pending.shift()!;
        if (!first.started) startHeld();
        ahead = pending.length ? ahead - first.weight : 0;
        yield await first.started!;
      }
    }
    startHeld();
    while (pending.length) yield await pending.shift()!.started!;
  }

  async #limited<T>(run: () => Promise<T>, group?: string): Promise<T> {
    // One slot per read, or per batch group: the reads of a group start together, so their source can fetch them together.
    const key = group ?? `#${this.#slot++}`;
    const users = this.#slots.get(key);
    if (users !== undefined) this.#slots.set(key, users + 1);
    else if (this.#slots.size < seriesConcurrency && !this.#waiting.length) this.#slots.set(key, 1);
    else await new Promise<void>(start => this.#waiting.push({ key, start }));
    try { return await run(); }
    finally {
      const left = this.#slots.get(key)! - 1;
      if (left) this.#slots.set(key, left);
      else {
        this.#slots.delete(key);
        while (this.#slots.size < seriesConcurrency && this.#waiting.length) {
          const next = this.#waiting[0]!.key;
          const starting = this.#waiting.filter(waiter => waiter.key === next);
          this.#waiting = this.#waiting.filter(waiter => waiter.key !== next);
          this.#slots.set(next, starting.length);
          for (const waiter of starting) waiter.start();
        }
      }
    }
  }

  /** Sum or mean statistics of factored data, without materialising intermediate raster chunks. */
  async #fusedReduction(id: string, frame: NetCDFFrame, data: NetCDFFrame, statics: readonly FusedStatic[], mean: boolean, weighted: boolean, spatialCorrelation: CorrelationAssumption | undefined, indices: readonly number[], signal: AbortSignal): Promise<Chunk & { weights?: Float64Array; uncertainty?: ReducedUncertaintyTile }> {
    const { x, y } = frame.axes;
    const origin = indices.map((index, axis) => index * frame.variable.chunks[axis]!);
    const shape = frame.variable.shape.map((size, axis) => Math.min(frame.variable.chunks[axis]!, size - origin[axis]!));
    const reducedShape = shape.filter((_, axis) => axis !== x && axis !== y);
    const missing = () => ({ values: new Float64Array(product(reducedShape)).fill(NaN), shape: reducedShape, origin: [] });
    const computationSignal = AbortSignal.any([signal, this.#nodeSignal(id), this.#controller.signal]);
    const weights = !mean || statics.length ? await this.#weights(frame, statics, origin[x]!, origin[y]!, shape[x]!, shape[y]!, computationSignal) : undefined;
    if (weights?.fill === 'empty') return missing();
    if (data.uncertaintyChunk) {
      const sameChunking = data.variable.chunks.every((size, axis) => size === frame.variable.chunks[axis]);
      if (!sameChunking) throw new Error('Fused spatial uncertainty requires matching chunk layout');
    }
    const areaWeights = mean && weighted
      ? await this.#weights(frame, [{ kind: 'area', masks: staticFactors(statics).masks }],
        origin[x]!, origin[y]!, shape[x]!, shape[y]!, computationSignal)
      : undefined;
    // On sharded Zarr, empty inner chunks resolve from the cached shard index without network I/O, so starting data and
    // companion uncertainty reads together halves serial RTTs and batches ranges; on unsharded/NetCDF/GeoTIFF sources,
    // checking `allSelectedMissing` first avoids fetching separate companion chunks on all-missing masked blocks.
    const coScheduleUnc = Boolean(data.uncertaintyChunk && data.variable.shards);
    const blockPromise = readBlock(data, origin, shape, computationSignal);
    const uncPromise = coScheduleUnc ? data.uncertaintyChunk!(indices, computationSignal, blockPromise) : undefined;
    uncPromise?.catch(() => {});
    const block = await blockPromise;
    computationSignal.throwIfAborted();
    if (allSelectedMissing(block.values, weights?.values, frame.axes, block.shape)) return missing();
    let uncertaintyTile: ReducedUncertaintyTile | undefined;
    if (data.uncertaintyChunk) {
      const rawUnc = await (uncPromise ?? data.uncertaintyChunk(indices, computationSignal, block));
      const numeratorFactors = areaWeights
        ? Float64Array.from(areaWeights.values, (area, idx) => (weights ? weights.values[idx]! : 1) * area)
        : weights?.values;
      uncertaintyTile = reduceSpatialUncertaintyTile(block.values, rawUnc, frame.variable.dims, frame.axes, block.shape, spatialCorrelation, numeratorFactors);
      if (uncertaintyTile && (statics.some(s => s.kind === 'area') || weighted)) {
        uncertaintyTile = { ...uncertaintyTile, neglected: [...new Set([...(uncertaintyTile.neglected ?? []), 'cell_area'])] };
      }
    }
    const api = await ndarray();
    const arrays: NdDataArray[] = [];
    try {
      const values = await api.createDataArray({ name: id, values: block.values, shape: block.shape, dims: frame.variable.dims });
      arrays.push(values);
      const factorShape = frame.variable.dims.map((_, axis) => axis === x ? shape[x]! : axis === y ? shape[y]! : 1);
      const factors = weights && await api.createDataArray({ name: 'weights', values: weights.values, dims: frame.variable.dims, shape: factorShape });
      if (factors) arrays.push(factors);
      let denominator: NdDataArray | undefined;
      if (areaWeights) {
        denominator = await api.createDataArray({ name: 'cell_area', values: areaWeights.values, dims: frame.variable.dims, shape: factorShape, attrs: { units: 'm2' } });
        arrays.push(denominator);
      }
      return await timed(async () => {
        if (mean) {
          const stats = await api.spatialMeanStatistics(values, [x, y], denominator, factors);
          arrays.push(stats.sums, stats.weights);
          return { values: Float64Array.from(await stats.sums.toTypedArray()), weights: Float64Array.from(await stats.weights.toTypedArray()),
            shape: stats.sums.shape, origin: [], ...(uncertaintyTile ? { uncertainty: uncertaintyTile } : {}) };
        }
        // One compiled program (multiply, missing-aware sum and count); bit-identical to multiply-then-sum.
        const result = await api.weightedSumSpatial(values, factors!, [x, y]);
        arrays.push(result);
        return { values: Float64Array.from(await result.toTypedArray()), shape: result.shape, origin: [], ...(uncertaintyTile ? { uncertainty: uncertaintyTile } : {}) };
      });
    } finally { arrays.forEach(array => array.dispose()); }
  }

  /** Native time chunks of a reduction in time order, each as deferred work with its share of a read batch as weight. */
  async *#reductionJobs(id: string, layer: ComputeLayer, input: string, kind: SpatialReductionKind, range: readonly [number, number], signal: AbortSignal): AsyncGenerator<{ run: () => Promise<TemporalSeries>; weight: number; group?: string }> {
    const mean = kind === 'mean' || kind === 'weighted-mean';
    const weighted = kind === 'weighted-sum' || kind === 'weighted-mean';
    const { source, variable } = this.source(input);
    const groups = source.groups.filter(group => group.variables.some(value => value.name === variable));
    const seen = new Set<string>();
    const requestedLevel = isSpatialReductionOperation(layer.compute) ? layer.compute.multiscaleLevel : undefined;
    let fused = this.#fusion(input);
    if (fused && requestedLevel !== undefined && fused.dataLevel !== undefined) fused = undefined;
    if (fused && weighted && !mean) fused.statics.push({ kind: 'area', masks: [] });
    for (const asset of groups.flatMap(group => group.assets)) {
      signal.throwIfAborted();
      if (Number.isFinite(asset.start) && Number.isFinite(asset.end) && (asset.end <= range[0] || asset.start >= range[1])) continue;
      await source.open(asset);
      signal.throwIfAborted();
      const native = asset.timeAxes?.get(variable.slice(variable.indexOf('::') + 2)) ?? asset.timeAxis;
      const times = native?.values ?? asset.times;
      const first = times && Array.from(times).findIndex((time, i) => native?.bounds
        ? native.bounds.start[i]! < range[1] && native.bounds.end[i]! > range[0] : time >= range[0] && time < range[1]);
      if (first === -1) continue;
      const instant = times && first !== undefined ? times[first]! : Math.max(range[0], Number.isFinite(asset.start) ? asset.start : range[0]);
      const baseFrame = await this.frame(input, instant);
      const rawDataFrame = fused?.data ? await this.frame(fused.data, instant) : undefined;
      // The instant lies inside this asset's coverage, so a missing frame means the input disagrees with its own metadata.
      if (!baseFrame || (fused?.data && !rawDataFrame)) throw new Error(`${id}: no raster frame covers ${new Date(instant).toISOString()} although the asset declares it`);
      const frame = selectFixedScaleFrame(baseFrame, input, requestedLevel, 'Spatial reduction');
      const fusedDataLevel = requestedLevel ?? fused?.dataLevel;
      const dataFrame = fused?.data && rawDataFrame
        ? ((rawDataFrame.info.overviews?.length ?? 0) > 0
          ? selectFixedScaleFrame(rawDataFrame, fused.data, fusedDataLevel, 'Spatial reduction')
          : rawDataFrame)
        : undefined;
      const axis = frame.timeAxis ?? createTimeAxis(
        [frame.asset.start],
        Number.isFinite(frame.asset.start) && Number.isFinite(frame.asset.end) && frame.asset.end > frame.asset.start
          ? { cellBounds: { start: Float64Array.of(frame.asset.start), end: Float64Array.of(frame.asset.end) } }
          : undefined,
      );
      const annual = groups.some(group => isAnnualRasterGroup(group) && group.assets.some(asset => asset.href === sourceAssetHref(frame)));
      const nominal = annual ? Float64Array.from(axis.values, time => Date.UTC(new Date(time).getUTCFullYear(), 0, 1)) : axis.nominalValues;
      const footprint = frame.footprint === undefined ? await this.footprint(input, frame) : frame.footprint;
      if (!axis.values.length) throw new Error(`${id}: a spatial time series requires time coordinates or a dated asset`);
      const timeAxis = frame.axes.time;
      const size = timeAxis < 0 ? 1 : frame.variable.chunks[timeAxis]!;
      const { columns, rows } = rasterLayout(frame);
      // Chunks the source fetches several per request are scheduled by batch group, like the worker pool routes them.
      const reader = dataFrame ?? frame;
      const batch = reader.variable.readGroup;
      const groupKey = (indices: readonly number[]) => batch && JSON.stringify([reader.asset.href, reader.variable.name, indices.map((index, axis) => Math.floor(index / (batch[axis] ?? 1)))]);
      const span = batch?.[timeAxis] ?? 1;
      const spatialCorrelation = isSpatialReductionOperation(layer.compute) ? layer.compute.spatialCorrelation : undefined;
      const uncSourceFrame = dataFrame ?? frame;
      const spatialDims = [frame.variable.dims[frame.axes.y]!, frame.variable.dims[frame.axes.x]!];
      let correlationValidated = false;
      if (uncSourceFrame.uncertaintyDescriptors) {
        for (const desc of uncSourceFrame.uncertaintyDescriptors) {
          resolveAxisCorrelation(desc, spatialDims, spatialCorrelation, 'Spatial reduction');
        }
        correlationValidated = true;
      }
      let fallbackValidationPromise: Promise<void> | undefined;
      const identity = frame.asset.href.startsWith(computedHrefPrefix) ? [frame.asset.href, spatialGridKey(frame)]
        : frame.uncertaintyKey !== undefined ? [frame.asset.href, frame.variable.name, spatialGridKey(frame), frame.uncertaintyKey]
        : [frame.asset.href, frame.variable.name, spatialGridKey(frame)];
      const reductionIdentity = dataFrame ? [mean ? 'mean' : 'sum', dataFrame.asset.href, dataFrame.variable.name,
        spatialGridKey(frame), frame.variable.dims, frame.variable.shape, frame.variable.chunks, staticFactorKey(fused!.statics, this.#geometries), mean && weighted,
        ...(dataFrame.uncertaintyChunk ? [[dataFrame.uncertaintyKey, spatialCorrelation ?? null]] : [])]
        : [kind, ...identity, ...(frame.uncertaintyChunk ? [spatialCorrelation ?? null] : [])];
      for (let start = 0; start < axis.values.length; start += size) {
        const end = Math.min(start + size, axis.values.length);
        // Whole native time chunks are emitted even when the range covers only part of one: their
        // stable identity lets incremental chart ranges replace, never duplicate, earlier samples.
        const picks = Array.from({ length: end - start }, (_, i) => start + i);
        if (!picks.some(i => axis.bounds ? axis.bounds.start[i]! < range[1] && axis.bounds.end[i]! > range[0] : axis.values[i]! >= range[0] && axis.values[i]! < range[1])) continue;
        const key = JSON.stringify([frame.asset.href, start]);
        if (seen.has(key)) continue;
        seen.add(key);
        const tiles = Array.from({ length: rows * columns }, (_, tile) => frame.variable.dims.map((_, dim) =>
          dim === frame.axes.x ? tile % columns : dim === frame.axes.y ? Math.floor(tile / columns) : dim === timeAxis ? start / size : 0));
        const nodeSignal = this.#nodeSignal(id);
        const activeSignal = AbortSignal.any([signal, nodeSignal, this.#controller.signal]);
        const reduce = (indices: number[]) => this.#limited(() => {
          activeSignal.throwIfAborted();
          // Fused reads observe the request and node signals: an entry left by an aborted request is retried by other requests.
          return this.#shared(this.shared.reductions, JSON.stringify([...reductionIdentity, indices]), async (): Promise<Chunk & { weights?: Float64Array; uncertainty?: ReducedUncertaintyTile }> => {
            if (dataFrame) return this.#fusedReduction(id, frame, dataFrame, fused!.statics, mean, weighted, spatialCorrelation, indices, activeSignal);
            const chunk = await frame.client.chunk(frame.asset.href, frame.variable.name, indices);
            activeSignal.throwIfAborted();
            const shape = chunk.shape.filter((_, axis) => axis !== frame.axes.x && axis !== frame.axes.y);
            if (allMissing(chunk.values)) return { values: new Float64Array(product(shape)).fill(NaN), shape, origin: [] };
            let areaValues: Float64Array<ArrayBuffer> | undefined;
            if (weighted) {
              const areas = await this.#weights(frame, [{ kind: 'area', masks: [] }],
                chunk.origin[frame.axes.x]!, chunk.origin[frame.axes.y]!, chunk.shape[frame.axes.x]!, chunk.shape[frame.axes.y]!, activeSignal);
              areaValues = areas.values;
            }
            let uncertaintyTile: ReducedUncertaintyTile | undefined;
            if (frame.uncertaintyChunk) {
              const rawUnc = await frame.uncertaintyChunk(indices, activeSignal, chunk);
              uncertaintyTile = reduceSpatialUncertaintyTile(chunk.values, rawUnc, frame.variable.dims, frame.axes, chunk.shape, spatialCorrelation, areaValues);
              if (uncertaintyTile && weighted) {
                uncertaintyTile = { ...uncertaintyTile, neglected: [...new Set([...(uncertaintyTile.neglected ?? []), 'cell_area'])] };
              }
            }
            const api = await ndarray();
            const array = await api.createDataArray({ name: id, values: Float64Array.from(chunk.values), shape: chunk.shape, dims: frame.variable.dims });
            const arrays: NdDataArray[] = [array];
            try {
              let factors: NdDataArray | undefined;
              if (areaValues) {
                factors = await api.createDataArray({ name: 'cell_area', values: areaValues, dims: frame.variable.dims,
                  shape: frame.variable.dims.map((_, axis) => axis === frame.axes.x || axis === frame.axes.y ? chunk.shape[axis]! : 1),
                  attrs: { units: 'm2' } });
                arrays.push(factors);
              }
              return await timed(async () => {
                if (mean) {
                  const stats = await api.spatialMeanStatistics(array, [frame.axes.x, frame.axes.y], factors);
                  arrays.push(stats.sums, stats.weights);
                  return { values: Float64Array.from(await stats.sums.toTypedArray()), weights: Float64Array.from(await stats.weights.toTypedArray()),
                    shape: stats.sums.shape, origin: [], ...(uncertaintyTile ? { uncertainty: uncertaintyTile } : {}) };
                }
                const result = factors ? await api.weightedSumSpatial(array, factors, [frame.axes.x, frame.axes.y])
                  : await api.sumSpatial(array, [frame.axes.x, frame.axes.y]);
                arrays.push(result);
                return { values: Float64Array.from(await result.toTypedArray()), shape: result.shape, origin: [], ...(uncertaintyTile ? { uncertainty: uncertaintyTile } : {}) };
              });
            } finally { arrays.forEach(array => array.dispose()); }
          }, activeSignal);
        }, groupKey(indices));
        yield { weight: 1 / span, ...(span > 1 ? { group: JSON.stringify([reader.asset.href, Math.floor(start / size / span)]) } : {}), run: async () => {
          const reduced = await Promise.all(tiles.map(reduce));
          activeSignal.throwIfAborted();
          if (reduced.some(tile => tile.uncertainty)) {
            correlationValidated = true;
          } else if (!correlationValidated && uncSourceFrame.uncertaintyChunk) {
            fallbackValidationPromise ??= uncSourceFrame.uncertaintyChunk(tiles[0]!, activeSignal).then(probeUnc => {
              if (probeUnc?.slots.length) {
                for (const slot of probeUnc.slots) resolveAxisCorrelation(slot, spatialDims, spatialCorrelation, 'Spatial reduction');
              }
              correlationValidated = true;
            });
            await fallbackValidationPromise;
          }
          // Tiles are added in row-major order whatever order their reads finished in, so totals are deterministic.
          const countT = end - start;
          const sums = new Float64Array(countT), correction = new Float64Array(countT), valid = new Uint8Array(countT);
          const weights = new Float64Array(countT), weightCorrection = new Float64Array(countT);
          const firstUncTile = reduced.find(tile => tile.uncertainty)?.uncertainty;
          const slotTotals = firstUncTile?.slots.map(slot => ({
            meta: slot,
            sums: new Float64Array(countT),
            correction: new Float64Array(countT),
          }));
          for (const tile of reduced) {
            for (let i = 0; i < sums.length; i++) {
              const value = tile.values[i]!;
              if (Number.isNaN(value)) continue;
              const adjusted = value - correction[i]!, total = sums[i]! + adjusted;
              correction[i] = Number.isFinite(total) ? total - sums[i]! - adjusted : 0;
              sums[i] = total; valid[i] = 1;
              if (tile.weights) {
                const adjustedWeight = tile.weights[i]! - weightCorrection[i]!, totalWeight = weights[i]! + adjustedWeight;
                weightCorrection[i] = totalWeight - weights[i]! - adjustedWeight;
                weights[i] = totalWeight;
              }
            }
            if (tile.uncertainty && slotTotals) {
              for (let s = 0; s < slotTotals.length; s++) {
                const target = slotTotals[s]!;
                const srcAccum = tile.uncertainty.slots[s]!.accum;
                for (let i = 0; i < countT; i++) {
                  if (Number.isNaN(tile.values[i]!)) continue;
                  const term = srcAccum[i]!;
                  const adj = term - target.correction[i]!;
                  const next = target.sums[i]! + adj;
                  target.correction[i] = Number.isFinite(next) ? next - target.sums[i]! - adj : 0;
                  target.sums[i] = next;
                }
              }
            }
          }
          const pick = (values: Float64Array) => Float64Array.from(picks, i => values[i]!);
          const outValues = Float64Array.from(picks, i => valid[i - start] && (!mean || weights[i - start]! > 0)
            ? sums[i - start]! / (mean ? weights[i - start]! : 1) : NaN);
          let uncertainty: UncertaintyState | undefined;
          if (firstUncTile && slotTotals) {
            const slots: UncertaintySlot[] = slotTotals.map(({ meta, sums: slotSums }) => {
              const values = new Float64Array(picks.length).fill(NaN);
              const signedValues = new Float64Array(picks.length).fill(NaN);
              for (let p = 0; p < picks.length; p++) {
                const idx = picks[p]! - start;
                if (!valid[idx] || (mean && !(weights[idx]! > 0))) continue;
                const denom = mean ? weights[idx]! : 1;
                if (meta.mode === 'independent') {
                  const std = Math.sqrt(Math.max(0, slotSums[idx]!)) / denom;
                  values[p] = std;
                  signedValues[p] = std;
                } else {
                  const signed = slotSums[idx]! / denom;
                  signedValues[p] = signed;
                  values[p] = Math.abs(signed);
                }
              }
              const assumptions: Record<string, CorrelationAssumption> = {
                ...meta.existingAssumptions,
                ...(meta.assumed && spatialCorrelation ? { space: spatialCorrelation } : {}),
              };
              const correlation: Record<string, UncertaintySlot['correlation'][string]> = {};
              if (meta.timeCorrelation !== undefined) correlation.time = meta.timeCorrelation;
              return {
                effectId: meta.effectId,
                name: meta.name,
                role: meta.role,
                values,
                signedValues,
                correlation,
                provenance: meta.provenance,
                ...(Object.keys(assumptions).length ? { assumptions } : {}),
              };
            });
            uncertainty = {
              characterisation: firstUncTile.characterisation,
              slots,
              ...(firstUncTile.neglected?.length ? { neglected: firstUncTile.neglected } : {}),
              ...(firstUncTile.uncharacterised?.length ? { uncharacterised: firstUncTile.uncharacterised } : {}),
            };
          }
          const name = layer.name ?? `${kind}(${input})`;
          const gridCrs = frameProjection(frame);
          const reducedDims = frame.variable.dims.filter((_, axis) => axis !== frame.axes.x && axis !== frame.axes.y);
          const attrs: Record<string, unknown> = { ...frame.variable.attrs, long_name: name, description: name,
            crs: gridCrs, 'viewer:crs': gridCrs,
            'viewer:dims': reducedDims.length ? reducedDims : ['time'],
            'viewer:dtype': 'float64',
            bbox: footprint, 'viewer:annual': annual,
            cell_methods: `${String(frame.variable.attrs.cell_methods ?? '').replace(/\barea:\s*\w+/g, '').trim()} area: ${mean ? 'mean' : 'sum'}`.trim(),
            spatial_weighting: weighted ? 'cell-area' : 'uniform' };
          delete attrs['viewer:storage-dtype'];
          const units = computedUnit(layer.unit, frame.variable.attrs.units, 'm2', kind === 'weighted-sum');
          if (units === undefined) delete attrs.units; else attrs.units = units;
          for (const key of ['_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'valid_min', 'valid_max', 'valid_range']) delete attrs[key];
          return { width: 1, axis: { ...axis, values: pick(axis.values), nominalValues: nominal && pick(nominal),
            bounds: axis.bounds && { start: pick(axis.bounds.start), end: pick(axis.bounds.end) },
            cellBounds: axis.cellBounds && { start: pick(axis.cellBounds.start), end: pick(axis.cellBounds.end) } },
            values: outValues,
            ...(uncertainty ? { uncertainty } : {}),
            attrs };
        } };
      }
    }
  }
}

export function resolveDataUncertaintyComponents(layer: DataLayer, frame: NetCDFFrame, source: NetCDFSource): DeclaredUncertaintyComponent[] {
  const cubeVars = typeof frame.asset.metadata['cube:variables'] === 'object' && frame.asset.metadata['cube:variables'] !== null
    ? frame.asset.metadata['cube:variables'] as Record<string, Record<string, unknown>> : {};
  const discovered = discoverVariableUncertainties(frame.info.variables.map(v => ({
    name: v.name,
    dims: v.dims,
    attrs: { ...(cubeVars[v.name] ?? {}), ...v.attrs },
  })));
  if (layer.uncertainty !== undefined) {
    if (!layer.uncertainty.length) return [];
    return layer.uncertainty.map(binding => {
      const resolved = source.resolveSelection(binding.variable);
      const varName = resolved.includes('::') ? resolved.slice(resolved.indexOf('::') + 2) : resolved;
      const matched = (discovered.get(frame.variable.name) ?? []).find(c => c.variable === varName);
      if (binding.role === 'random' || binding.role === 'systematic') {
        const corrVal = binding.role === 'random' ? 'independent' as const : 'correlated' as const;
        return {
          variable: varName,
          role: binding.role,
          representation: matched?.representation ?? 'absolute',
          coverageFactor: matched?.coverageFactor ?? 1,
          correlation: Object.fromEntries(frame.variable.dims.map(dim => [dim, corrVal])),
          provenance: 'selected',
          convention: 'selected',
        };
      }
      return matched ? { ...matched } : {
        variable: varName,
        role: 'standard_error',
        representation: 'absolute',
        coverageFactor: 1,
        correlation: {},
        provenance: 'selected',
        convention: 'selected',
      };
    });
  }
  return discovered.get(frame.variable.name) ?? [];
}

function selectFixedScaleFrame(
  base: NetCDFFrame,
  inputId: string,
  selectedLevel: number | undefined,
  operationLabel: string,
): NetCDFFrame {
  const totalLevels = 1 + (base.info.overviews?.length ?? 0);
  if (totalLevels > 1) {
    if (selectedLevel === undefined) {
      throw new Error(`${operationLabel} requires selecting a multiscale level (0–${totalLevels - 1}) for multiscale raster "${inputId}".`);
    }
    if (!Number.isSafeInteger(selectedLevel) || selectedLevel < 0 || selectedLevel >= totalLevels) {
      throw new Error(`Multiscale level ${selectedLevel} is out of range for "${inputId}" (available levels: 0–${totalLevels - 1}).`);
    }
    const levelFrame = selectedLevel === 0 ? base : rasterOverviewFrame(base, selectedLevel);
    return {
      ...levelFrame,
      info: { ...levelFrame.info, overviews: undefined },
      uncertaintyChunkAtLevel: undefined,
    };
  }
  if (selectedLevel !== undefined) {
    throw new Error(`Layer "${inputId}" is not a multiscale raster; omit multiscaleLevel.`);
  }
  return base;
}

/**
 * Attaches `uncertaintyChunk` and `uncertaintyKey` to a data layer's `NetCDFFrame` when uncertainty components are
 * declared in metadata or explicitly bound on `layer`. Returns `frame` unchanged when no uncertainty applies.
 */
export function attachDataFrameUncertainty(
  frame: NetCDFFrame,
  layer: DataLayer,
  source: NetCDFSource,
  options: { readonly memoizeChunk?: boolean } = {},
): NetCDFFrame {
  const uncComps = resolveDataUncertaintyComponents(layer, frame, source);
  if (!uncComps.length) return frame;
  let lastKey = '';
  let lastChunk: ReturnType<typeof frame.client.chunk> | undefined;
  const client = options.memoizeChunk === false ? frame.client : {
    ...frame.client,
    chunk: (href: string, name: string, indices: number[], level?: number) => {
      const key = JSON.stringify([href, name, indices, level ?? 0]);
      if (!lastChunk || lastKey !== key) {
        lastKey = key;
        const req = frame.client.chunk(href, name, indices, level);
        lastChunk = req;
        req.catch(() => { if (lastChunk === req) lastChunk = undefined; });
      }
      return lastChunk;
    },
  };
  const uncertaintyDescriptors = uncComps.map(c => ({
    name: c.label ?? c.variable,
    correlation: { ...c.correlation },
  }));
  const computeAtLevel = async (
    level: number,
    indices: readonly number[],
    signal: AbortSignal,
    preloadedData?: { readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }
      | Promise<{ readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }>,
  ): Promise<UncertaintyState> => {
    const targetInfo = level === 0 ? frame.info : frame.info.overviews?.[level - 1];
    const targetDataVar = level === 0 ? frame.variable : targetInfo?.variables.find(v => v.name === frame.variable.name);
    if (!targetInfo || !targetDataVar) throw new Error(`Unknown raster overview: ${level}`);
    const levelClient = level === 0 ? client : {
      ...client,
      chunk: (href: string, name: string, idx: number[]) => client.chunk(href, name, idx, level),
    };
    const origin = indices.map((index, axis) => index * targetDataVar.chunks[axis]!);
    const shape = targetDataVar.shape.map((size, axis) => Math.min(targetDataVar.chunks[axis]!, size - origin[axis]!));
    const compVars = uncComps.map(comp => {
      const compVar = targetInfo.variables.find(v => v.name === comp.variable);
      if (!compVar) throw new Error(`${frame.asset.key} lacks uncertainty variable ${comp.variable}`);
      return compVar;
    });
    const dataPromise = preloadedData !== undefined
      ? Promise.resolve(preloadedData)
      : levelClient.chunk(frame.asset.href, targetDataVar.name, [...indices]);
    const [dataChunk, ...compBlocks] = await Promise.all([
      dataPromise,
      ...compVars.map(compVar => readBlock({ ...frame, info: targetInfo, variable: compVar, client: levelClient }, origin, shape, signal)),
    ]);
    signal.throwIfAborted();
    const slots = uncComps.map((comp, idx) => createUncertaintySlot({
      source: sourceAssetHref(frame),
      variable: frame.variable.name,
      component: comp,
      rawValues: compBlocks[idx]!.values,
      dataValues: dataChunk.values,
      dataUnit: frame.variable.attrs.units,
      uncertaintyUnit: compVars[idx]!.attrs.units ?? frame.info.variables.find(v => v.name === comp.variable)?.attrs.units,
    }));
    return { characterisation: 'characterised', slots };
  };
  const uncertaintyChunk = (
    indices: readonly number[],
    signal: AbortSignal,
    preloadedData?: { readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }
      | Promise<{ readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }>,
  ): Promise<UncertaintyState> => computeAtLevel(0, indices, signal, preloadedData);
  const uncertaintyKey = uncComps.map(c => [c.variable, c.role, c.representation, c.coverageFactor, c.correlation]);
  return {
    ...frame,
    client,
    uncertaintyChunk,
    ...(frame.info.overviews?.length ? { uncertaintyChunkAtLevel: computeAtLevel } : {}),
    uncertaintyDescriptors,
    uncertaintyKey,
  };
}

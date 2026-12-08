import GeoJSON from 'ol/format/GeoJSON';
import type Geometry from 'ol/geom/Geometry';
import { transformExtent } from 'ol/proj';
import { createTimeAxis, type TimeAxis } from '@observatory/data/temporal';
import type { TemporalSeries } from '@observatory/data/computation';
import type { NdDataArray } from '@observatory/data/ndarray';
import type { GeometryLibrary } from './geometry';
import { defaultViewerContext } from './context';
import { computeInputs, isComputeLayer, isDataLayer, isGeometryLayer, isSpatialReduction, validateLayerGraph, type ComputeLayer, type ViewerLayer, type SpatialReductionKind } from './layers';
import { isAnnualRasterGroup, sourceAssetHref, type NetCDFFrame, type NetCDFSource } from './netcdf-source';
import { rasterLayout, rasterVariableLabel } from './raster-tiles';
import { computedUnit } from './computed-unit';
import { rasterCellAreas } from './raster-cell-area';
import { rasterizePolygonMask } from './mask-raster';
import { conversionFactor } from './unit-conversion';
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

// V8 hashes strings longer than 16383 characters by length only, so cache keys embedding whole coordinate arrays
// collide and every lookup compares their long shared prefixes. Each distinct grid is interned once as a short id.
const gridIdsByContent = new Map<string, string>();
const gridIdsByArrays = new WeakMap<object, WeakMap<object, Map<string, string>>>();
/** Exact identity of CRS and x/y coordinates (including orientation); equal grids share an id across assets and graphs. */
function spatialGridKey(frame: NetCDFFrame): string {
  const projection = frame.info.projection ?? 'EPSG:4326';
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
  if ((left.info.projection ?? 'EPSG:4326') !== (right.info.projection ?? 'EPSG:4326')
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
  readonly #layers: Map<string, ViewerLayer>;
  readonly #rasters: ReadonlyMap<string, ComputationRaster>;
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
    validateLayerGraph(layers);
    this.#layers = new Map(layers.map(layer => [layer.id, layer]));
    this.#rasters = rasters;
    this.#geometries = options.geometries ?? defaultViewerContext.geometries;
    this.#display = new BlockCache(options.maxBytes ?? 128 * MiB, displayCounters);
    this.shared = options.shared ?? sharedComputationCaches;
  }
  dispose(): void {
    this.#controller.abort(); this.#display.clear(); this.#frames.clear(); this.#geometry.clear(); this.#footprints.clear();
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
  #fusion(id: string): { data?: string; statics: FusedStatic[] } | undefined {
    const layer = this.#layers.get(id);
    if (!layer) return undefined;
    if (isDataLayer(layer)) return { data: id, statics: [] };
    if (!isComputeLayer(layer)) return undefined;
    const op = layer.compute;
    if (op.kind === 'mask') {
      const inner = this.#fusion(op.input), geometry = this.#layers.get(op.geometry);
      return inner && geometry && isGeometryLayer(geometry) ? { data: inner.data, statics: [...inner.statics, { kind: 'mask', masks: [geometry.geometry] }] } : undefined;
    }
    if (op.kind === 'area') return { statics: [{ kind: 'area', masks: [...new Set(this.#masks(id))].sort() }] };
    if (op.kind === 'multiply') {
      const left = this.#fusion(op.left), right = this.#fusion(op.right);
      return left && right && !(left.data && right.data) ? { data: left.data ?? right.data, statics: [...left.statics, ...right.statics] } : undefined;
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
  #shared<T extends { values: { byteLength: number }; weights?: { byteLength: number } }>(tier: BlockCache, key: string, run: () => Promise<T>, signal = this.#controller.signal): Promise<T> {
    return tier.get(key, run, signal, value => value.values.byteLength + (value.weights?.byteLength ?? 0));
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
      return { ...frame, variable: { ...frame.variable, attrs }, footprint: bbox ?? frame.footprint, client: { ...frame.client, chunk: (href, name, indices) =>
        this.#cached(JSON.stringify(['source', id, href, name, indices]), async () => {
          const chunk = await frame.client.chunk(href, name, indices);
          work.sourceReads++; work.sourceBytes += chunk.values.byteLength;
          return chunk;
        }) } };
    }
    if (!isComputeLayer(layer) || isSpatialReduction(layer.compute.kind)) throw new Error(`Layer ${id} is not a raster`);
    const op = layer.compute;
    const left = await this.frame(op.kind === 'multiply' ? op.left : op.input, instant);
    if (!left) return undefined;
    const right = op.kind === 'multiply' ? await this.frame(op.right, instant) : undefined;
    if (op.kind === 'multiply' && !right) return undefined;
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
    const variable = { ...left.variable, name: id, attrs,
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
    const identity = (frame: NetCDFFrame) => frame.asset.href.startsWith(computedHrefPrefix) ? [frame.asset.href] : [frame.asset.href, frame.variable.name];
    const geometryDefinition = geometry && isGeometryLayer(geometry) ? geometry.geometry : undefined;
    const href = JSON.stringify(['compute', op.kind, op.kind === 'convert' ? [op.fromUnit, op.toValue, op.toUnit] : [], layer.unit ?? null,
      geometryDefinition ? [geometryDefinition, this.#geometries.revision(geometryDefinition)] : null, identity(left), right ? identity(right) : null]);
    const footprint = await this.footprint(id, left);
    return { ...temporal, variable, selection: id, footprint, sourceAssetHref: sourceAssetHref(temporal), asset: { ...temporal.asset, href },
      times: cellAreas ? left.times.slice(0, 1) : temporal.times, timeAxis, timeIndex: cellAreas ? 0 : temporal.timeIndex,
      info: { ...left.info, coords, variables: [variable], overviews: undefined },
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
          const missing = () => ({ origin, shape, values: new Float64Array(product(shape)).fill(NaN) });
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
              return { origin, shape: result.shape, values: Float64Array.from(await result.toTypedArray()) };
            });
          } finally { arrays.forEach(array => array.dispose()); }
        });
      } } };
  }

  /** Reduces x/y only, one native time chunk at a time; never materializes the full raster cube. */
  async *series(id: string, range: readonly [number, number], signal: AbortSignal): AsyncGenerator<TemporalSeries> {
    const layer = this.#layers.get(id);
    if (layer && isComputeLayer(layer) && layer.compute.kind === 'convert') {
      for await (const part of this.series(layer.compute.input, range, signal)) {
        signal.throwIfAborted(); this.#controller.signal.throwIfAborted();
        const factor = conversionFactor(layer.compute, part.attrs.units);
        const attrs: Record<string, unknown> = { ...part.attrs, units: computedUnit(layer.unit, layer.compute.toUnit) };
        delete attrs.standard_name;
        delete attrs['cf:standard_name'];
        delete attrs['viewer:color-scale'];
        delete attrs['viewer:color-range'];
        yield { ...part, attrs, values: Float64Array.from(part.values, value => value * factor) };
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
  async #fusedReduction(id: string, frame: NetCDFFrame, data: NetCDFFrame, statics: readonly FusedStatic[], mean: boolean, weighted: boolean, indices: readonly number[], signal: AbortSignal): Promise<Chunk & { weights?: Float64Array }> {
    const { x, y } = frame.axes;
    const origin = indices.map((index, axis) => index * frame.variable.chunks[axis]!);
    const shape = frame.variable.shape.map((size, axis) => Math.min(frame.variable.chunks[axis]!, size - origin[axis]!));
    const reducedShape = shape.filter((_, axis) => axis !== x && axis !== y);
    const missing = () => ({ values: new Float64Array(product(reducedShape)).fill(NaN), shape: reducedShape, origin: [] });
    const computationSignal = AbortSignal.any([signal, this.#controller.signal]);
    const weights = !mean || statics.length ? await this.#weights(frame, statics, origin[x]!, origin[y]!, shape[x]!, shape[y]!, computationSignal) : undefined;
    if (weights?.fill === 'empty') return missing();
    const block = await readBlock(data, origin, shape, signal);
    signal.throwIfAborted();
    if (allMissing(block.values)) return missing();
    const api = await ndarray();
    const arrays: NdDataArray[] = [];
    try {
      const values = await api.createDataArray({ name: id, values: block.values, shape: block.shape, dims: frame.variable.dims });
      arrays.push(values);
      const factorShape = frame.variable.dims.map((_, axis) => axis === x ? shape[x]! : axis === y ? shape[y]! : 1);
      const factors = weights && await api.createDataArray({ name: 'weights', values: weights.values, dims: frame.variable.dims, shape: factorShape });
      if (factors) arrays.push(factors);
      let denominator: NdDataArray | undefined;
      if (mean && weighted) {
        const areaWeights = await this.#weights(frame, [{ kind: 'area', masks: staticFactors(statics).masks }],
          origin[x]!, origin[y]!, shape[x]!, shape[y]!, computationSignal);
        denominator = await api.createDataArray({ name: 'cell_area', values: areaWeights.values, dims: frame.variable.dims, shape: factorShape, attrs: { units: 'm2' } });
        arrays.push(denominator);
      }
      return await timed(async () => {
        if (mean) {
          const stats = await api.spatialMeanStatistics(values, [x, y], denominator, factors);
          arrays.push(stats.sums, stats.weights);
          return { values: Float64Array.from(await stats.sums.toTypedArray()), weights: Float64Array.from(await stats.weights.toTypedArray()),
            shape: stats.sums.shape, origin: [] };
        }
        // One compiled program (multiply, missing-aware sum and count); bit-identical to multiply-then-sum.
        const result = await api.weightedSumSpatial(values, factors!, [x, y]);
        arrays.push(result);
        return { values: Float64Array.from(await result.toTypedArray()), shape: result.shape, origin: [] };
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
    const fused = this.#fusion(input);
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
      const frame = await this.frame(input, instant);
      const dataFrame = fused?.data ? await this.frame(fused.data, instant) : undefined;
      // The instant lies inside this asset's coverage, so a missing frame means the input disagrees with its own metadata.
      if (!frame || (fused?.data && !dataFrame)) throw new Error(`${id}: no raster frame covers ${new Date(instant).toISOString()} although the asset declares it`);
      const axis = frame.timeAxis ?? createTimeAxis([frame.asset.start]);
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
      const identity = frame.asset.href.startsWith(computedHrefPrefix) ? [frame.asset.href] : [frame.asset.href, frame.variable.name];
      const reductionIdentity = dataFrame ? [mean ? 'mean' : 'sum', dataFrame.asset.href, dataFrame.variable.name,
        spatialGridKey(frame), frame.variable.dims, frame.variable.shape, frame.variable.chunks, staticFactorKey(fused!.statics, this.#geometries), mean && weighted]
        : [kind, ...identity];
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
        const reduce = (indices: number[]) => this.#limited(() => {
          signal.throwIfAborted(); this.#controller.signal.throwIfAborted();
          // Fused reads observe the request signal: an entry left by an aborted request is retried by other requests.
          return this.#shared(this.shared.reductions, JSON.stringify([...reductionIdentity, indices]), async (): Promise<Chunk & { weights?: Float64Array }> => {
            if (dataFrame) return this.#fusedReduction(id, frame, dataFrame, fused!.statics, mean, weighted, indices, signal);
            const chunk = await frame.client.chunk(frame.asset.href, frame.variable.name, indices);
            const shape = chunk.shape.filter((_, axis) => axis !== frame.axes.x && axis !== frame.axes.y);
            if (allMissing(chunk.values)) return { values: new Float64Array(product(shape)).fill(NaN), shape, origin: [] };
            const api = await ndarray();
            const array = await api.createDataArray({ name: id, values: Float64Array.from(chunk.values), shape: chunk.shape, dims: frame.variable.dims });
            const arrays: NdDataArray[] = [array];
            try {
              let factors: NdDataArray | undefined;
              if (weighted) {
                const areas = await this.#weights(frame, [{ kind: 'area', masks: [] }],
                  chunk.origin[frame.axes.x]!, chunk.origin[frame.axes.y]!, chunk.shape[frame.axes.x]!, chunk.shape[frame.axes.y]!);
                factors = await api.createDataArray({ name: 'cell_area', values: areas.values, dims: frame.variable.dims,
                  shape: frame.variable.dims.map((_, axis) => axis === frame.axes.x || axis === frame.axes.y ? chunk.shape[axis]! : 1),
                  attrs: { units: 'm2' } });
                arrays.push(factors);
              }
              return await timed(async () => {
                if (mean) {
                  const stats = await api.spatialMeanStatistics(array, [frame.axes.x, frame.axes.y], factors);
                  arrays.push(stats.sums, stats.weights);
                  return { values: Float64Array.from(await stats.sums.toTypedArray()), weights: Float64Array.from(await stats.weights.toTypedArray()),
                    shape: stats.sums.shape, origin: [] };
                }
                const result = factors ? await api.weightedSumSpatial(array, factors, [frame.axes.x, frame.axes.y])
                  : await api.sumSpatial(array, [frame.axes.x, frame.axes.y]);
                arrays.push(result);
                return { values: Float64Array.from(await result.toTypedArray()), shape: result.shape, origin: [] };
              });
            } finally { arrays.forEach(array => array.dispose()); }
          }, AbortSignal.any([signal, this.#controller.signal]));
        }, groupKey(indices));
        yield { weight: 1 / span, ...(span > 1 ? { group: JSON.stringify([reader.asset.href, Math.floor(start / size / span)]) } : {}), run: async () => {
          const reduced = await Promise.all(tiles.map(reduce));
          signal.throwIfAborted();
          // Tiles are added in row-major order whatever order their reads finished in, so totals are deterministic.
          const sums = new Float64Array(end - start), correction = new Float64Array(end - start), valid = new Uint8Array(end - start);
          const weights = new Float64Array(end - start), weightCorrection = new Float64Array(end - start);
          for (const tile of reduced) for (let i = 0; i < sums.length; i++) {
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
          const pick = (values: Float64Array) => Float64Array.from(picks, i => values[i]!);
          const name = layer.name ?? `${kind}(${input})`;
          const attrs: Record<string, unknown> = { ...frame.variable.attrs, long_name: name, description: name,
            bbox: footprint, 'viewer:annual': annual,
            cell_methods: `${String(frame.variable.attrs.cell_methods ?? '').replace(/\barea:\s*\w+/g, '').trim()} area: ${mean ? 'mean' : 'sum'}`.trim(),
            spatial_weighting: weighted ? 'cell-area' : 'uniform' };
          const units = computedUnit(layer.unit, frame.variable.attrs.units, 'm2', kind === 'weighted-sum');
          if (units === undefined) delete attrs.units; else attrs.units = units;
          for (const key of ['_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'valid_min', 'valid_max', 'valid_range']) delete attrs[key];
          return { width: 1, axis: { ...axis, values: pick(axis.values), nominalValues: nominal && pick(nominal),
            bounds: axis.bounds && { start: pick(axis.bounds.start), end: pick(axis.bounds.end) },
            cellBounds: axis.cellBounds && { start: pick(axis.cellBounds.start), end: pick(axis.cellBounds.end) } },
            values: Float64Array.from(picks, i => valid[i - start] && (!mean || weights[i - start]! > 0)
              ? sums[i - start]! / (mean ? weights[i - start]! : 1) : NaN),
            attrs };
        } };
      }
    }
  }
}

import type { NdCoordinate, NetCDFVariable } from '@observatory/data/ndarray';
import { ensureProjection, registerProj4Definitions } from '../catalog/spatial';

export interface RasterMetadataRewrite {
  asset: string; message: string; diff: string;
  /** Metadata being rewritten; legacy rewrites without a target describe STAC. */
  target?: 'STAC' | 'Zarr';
}
export interface RasterMultiscaleLevel {
  /** Zero-based pyramid level index from finest (`0`) to coarsest (`levels.length - 1`). */
  readonly level: number;
  /** Source level identifier when present (for example Zarr multiscales `asset` path `"0"`..`"3"`). */
  readonly id?: string;
  /** Spatial grid shape `[height, width]` (`[y, x]`). */
  readonly shape: readonly [number, number];
  /** Cell size `[dy, dx]` in CRS units (positive finite numbers). */
  readonly resolution: readonly [number, number];
  /** Relative aggregation/decimation factor `[scaleY, scaleX]` against level `0` when known. */
  readonly scale?: readonly [number, number];
  /** CRS code of the grid (e.g. `'EPSG:4326'`, `'EPSG:3067'`). */
  readonly crs?: string;
  /** Resampling or aggregation method declared in metadata (e.g. `'average'`). */
  readonly resamplingMethod?: string;
}

export interface NetCDFInfo {
  variables: NetCDFVariable[];
  coords: NdCoordinate[];
  projection?: string;
  /** Custom PROJ.4 / WKT1 definitions keyed by CRS identifier (e.g. from CF `grid_mapping` variables). */
  proj4Defs?: Readonly<Record<string, string>>;
  /** Signed `[dx, dy]` cell step in CRS units when known from affine grid metadata (allows single-cell overview axes). */
  gridStep?: readonly [number, number];
  /** Source multiscale level identifier (e.g. Zarr group path `"0"`..`"3"`). */
  levelId?: string;
  /** Relative `[scaleY, scaleX]` factor of this level relative to level `0`. */
  scale?: readonly [number, number];
  /** Declared multiscale resampling/aggregation method of this level. */
  resamplingMethod?: string;
  overviews?: NetCDFInfo[];
  rewrites?: RasterMetadataRewrite[];
}
/**
 * A verified, session-only repair of a Zarr store's metadata. Native values that conflict with it are rejected, so the
 * repair cannot silently override corrected stores. It must stay structured-clone serializable (it reaches the workers).
 */
export interface ZarrMetadataRewrite {
  /** Attributes merged over the root group's attributes, for example `spatial:` and `proj:` convention fields. */
  attributes?: Record<string, unknown>;
  /** Dimension names of every opened data array, replacing missing native names. */
  dimensions?: string[];
  /** Why the repair is correct; shown in the viewer's metadata-fix notice. */
  reason: string;
}
export interface RasterOpenOptions { format?: 'zarr' | 'geotiff'; variables?: string[];
  /** GeoTIFF values that are missing besides the native nodata (declared as `missing_value` in STAC `cube:variables`). */
  missing?: number[];
  /** Zarr: metadata repair applied before georeferencing. */
  zarrRewrite?: ZarrMetadataRewrite;
  /** Zarr: dimension names of data arrays that declare none (neither `dimension_names` nor `_ARRAY_DIMENSIONS`). */
  defaultDimensions?: string[];
  /** Zarr: the time coordinate is this array of `[year, month, day]` rows (one per frame) instead of a CF time array. */
  dateRows?: string;
  /** Zarr: without spatial conventions, latitude/longitude are rectilinear `(1, y, x)` meshes rather than 1-D arrays. */
  meshCoordinates?: boolean }
export type NetCDFRequest = { id: number; type: 'open'; href: string; options?: RasterOpenOptions }
  /** `configure` carries the asset's open options to pool workers that have not opened it themselves. */
  | { id: number; type: 'chunk'; href: string; variable: string; indices: number[]; level?: number; configure?: { options?: RasterOpenOptions } };
export type RasterValues = Float32Array<ArrayBuffer> | Float64Array<ArrayBuffer>;
export type NetCDFResponse = { id: number; value?: NetCDFInfo | { values: RasterValues; shape: readonly number[]; origin: readonly number[] }; error?: string };

/** Unpacked float32 and small-integer sources arrive as `Float32Array` (half the memory and transfer), others as `Float64Array`. */
type ChunkValue = { values: RasterValues; shape: readonly number[]; origin: readonly number[] };

/**
 * Raster workers per client. HDF5 range reads are synchronous inside a worker, so one worker serialises a
 * feature's chunk reads; a pool lets independent chunks decode and download in parallel.
 */
export function defaultRasterWorkers(): number {
  const cores = globalThis.navigator?.hardwareConcurrency || 4;
  const coarse = globalThis.matchMedia?.('(pointer: coarse)').matches ?? false;
  return Math.max(1, Math.min(coarse ? 2 : 4, cores - 1));
}

function hash(text: string): number {
  let value = 0x811c9dc5;
  for (let index = 0; index < text.length; index++) value = Math.imul(value ^ text.charCodeAt(index), 0x01000193);
  return value >>> 0;
}

export function createNetCDFClient(options: { workers?: number } = {}) {
  const size = Math.max(1, Math.floor(options.workers ?? defaultRasterWorkers()));
  // Workers start on first use; the same chunk always goes to the same worker, so its decoded-chunk cache stays useful.
  const workers: Worker[] = [];
  const configured: Set<string>[] = [];
  const openOptions = new Map<string, RasterOpenOptions | undefined>();
  const infos = new Map<string, NetCDFInfo>();
  /**
   * The routing key of a chunk: its outer Zarr shard when sharded (so one worker owns the shard's index cache and
   * range batcher across all inner chunks of that shard), else its batch group (`readGroup`), else its chunk indices.
   */
  const routed = (href: string, variable: string, indices: number[], level: number) => {
    const info = infos.get(href);
    const v = (level ? info?.overviews?.[level - 1] : info)?.variables.find(candidate => candidate.name === variable);
    if (v?.shards && v.shards.length === indices.length && v.chunks.length === indices.length) {
      return indices.map((index, axis) => Math.floor((index * v.chunks[axis]!) / v.shards![axis]!));
    }
    const group = v?.readGroup;
    return group ? indices.map((index, axis) => Math.floor(index / (group[axis] ?? 1))) : indices;
  };
  let nextId = 0;
  let disposed = false;
  let failure: Error | undefined;
  const pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  const fail = (error: Error) => { pending.forEach(request => request.reject(error)); pending.clear(); };
  // Requests made together (in one run of microtasks) are posted to a worker as one message, so the worker starts them
  // together and a Zarr store can fetch the byte ranges of neighbouring chunks in one request.
  const outbox: NetCDFRequest[][] = [];
  let flushing = false;
  const flush = () => {
    flushing = false;
    if (disposed) return;
    outbox.forEach((messages, index) => {
      if (!messages?.length) return;
      outbox[index] = [];
      worker(index).postMessage(messages.length === 1 ? messages[0] : messages);
    });
  };
  const worker = (index: number) => {
    if (workers[index]) return workers[index];
    const created = new Worker(new URL('./netcdf.worker.ts', import.meta.url), { type: 'module', name: `observatory-netcdf-${index + 1}` });
    created.addEventListener('error', event => { failure = new Error(event.message || 'NetCDF worker failed'); fail(failure); });
    created.addEventListener('message', (event: MessageEvent<NetCDFResponse | NetCDFResponse[]>) => {
      const batch = Array.isArray(event.data) ? event.data : [event.data];
      for (const item of batch) {
        const request = pending.get(item.id);
        if (!request) continue;
        pending.delete(item.id);
        if (item.error) request.reject(new Error(item.error));
        else request.resolve(item.value as never);
      }
    });
    workers[index] = created;
    configured[index] = new Set();
    return created;
  };
  function request<T>(index: number, message: Omit<Extract<NetCDFRequest, { type: 'open' }>, 'id'> | Omit<Extract<NetCDFRequest, { type: 'chunk' }>, 'id'>): Promise<T> {
    if (disposed) return Promise.reject(new Error('NetCDF client disposed'));
    if (failure) return Promise.reject(failure);
    const id = ++nextId;
    return new Promise((resolve, reject) => {
      pending.set(id, { resolve: resolve as (value: never) => void, reject });
      worker(index);
      (outbox[index] ??= []).push({ ...message, id } as NetCDFRequest);
      if (!flushing) { flushing = true; queueMicrotask(flush); }
    });
  }
  return {
    open: (href: string, options?: RasterOpenOptions) => {
      openOptions.set(href, options);
      // Projected rasters (for example UTM zones from Zarr proj:code) need their projection known to OpenLayers before use.
      const opened = request<NetCDFInfo>(0, { type: 'open', href, options }).then(async info => {
        infos.set(href, info);
        if (info.proj4Defs) registerProj4Definitions(info.proj4Defs);
        if (info.projection) await ensureProjection(info.projection, info.proj4Defs);
        return info;
      });
      configured[0]?.add(href);
      return opened;
    },
    chunk: (href: string, variable: string, indices: number[], level?: number) => {
      if (disposed || failure) return request<ChunkValue>(0, { type: 'chunk', href, variable, indices });
      const index = size === 1 ? 0 : hash(JSON.stringify([href, variable, routed(href, variable, indices, level ?? 0), level ?? 0])) % size;
      worker(index);
      const configure = configured[index]!.has(href) ? undefined : { options: openOptions.get(href) };
      configured[index]!.add(href);
      return request<ChunkValue>(index, { type: 'chunk', href, variable, indices, ...(level === undefined ? {} : { level }), ...(configure ? { configure } : {}) });
    },
    dispose() { disposed = true; workers.forEach(worker => worker.terminate()); fail(new Error('NetCDF client disposed')); },
  };
}
export type NetCDFClient = ReturnType<typeof createNetCDFClient>;
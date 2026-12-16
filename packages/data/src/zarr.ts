/**
 * Zarr v3 stores over HTTP, built on zarrita. This layer has no jax dependency: it opens stores, caches arrays and
 * downloaded bytes, and parses the geospatial Zarr conventions. Renderers read native chunks with
 * `array.getChunk(...)` or regions spanning several chunks with {@link readZarrRegion}; a lazy labelled-array session can
 * build on the same store.
 *
 * @module
 */
import { unreachableError } from './utils.js';
import { extractProjJsonCRS, extractWktEpsgCode } from './crs.js';
import { FetchStore, get, isZarritaError, open, registry, root, slice, withMaybeConsolidatedMetadata, type AbsolutePath, type Array as ZarrArray, type AsyncReadable, type DataType, type Group, type RangeQuery, type Readable } from 'zarrita';

export type { ZarrArray };

const itemSizes: Record<string, number> = {
  bool: 1, int8: 1, uint8: 1, int16: 2, uint16: 2, float16: 2, int32: 4, uint32: 4, float32: 4, int64: 8, uint64: 8, float64: 8,
};

interface BytesCodec { decode(bytes: Uint8Array): Uint8Array | Promise<Uint8Array>; encode(bytes: Uint8Array): Uint8Array | Promise<Uint8Array> }
type CodecConstructor = { fromConfig(config: unknown, meta: { dataType: string; shape: number[] }): BytesCodec };

let zstdRegistered = false;

/**
 * zarrita's default zstd codec (numcodecs) bundles an Emscripten build that includes the compressor, about 250 kB
 * gzipped. Reading needs only a decoder, so zstd is served by zstddec (about 30 kB gzipped, also used by geotiff) when the
 * decoded size follows from the chunk's data type and shape. Other cases, and encoding, use the original codec.
 */
function registerZstdDecoder() {
  if (zstdRegistered) return;
  zstdRegistered = true;
  const original = registry.get('zstd');
  if (!original) return;
  const load = async () => {
    const { ZSTDDecoder } = await import('zstddec');
    const decoder = new ZSTDDecoder();
    await decoder.init();
    return {
      fromConfig(config: unknown, meta: { dataType: string; shape: number[] }): BytesCodec & { kind: 'bytes_to_bytes' } {
        const itemSize = itemSizes[meta.dataType];
        const size = itemSize === undefined ? 0 : meta.shape.reduce((total, length) => total * length, itemSize);
        let fallback: Promise<BytesCodec> | undefined;
        const originalCodec = () => fallback ??= original().then(Codec => (Codec as unknown as CodecConstructor).fromConfig(config, meta));
        return {
          kind: 'bytes_to_bytes',
          async decode(bytes) {
            if (size) {
              const decoded = decoder.decode(bytes, size);
              if (decoded.byteLength === size) return decoded;
            }
            return (await originalCodec()).decode(bytes);
          },
          async encode(bytes) { return (await originalCodec()).encode(bytes); },
        };
      },
    };
  };
  registry.set('zstd', load as unknown as typeof original);
  if (registry.has('numcodecs.zstd')) registry.set('numcodecs.zstd', load as unknown as typeof original);
}

/** Interleaved 8-bit image samples, `channels` per pixel, rows top to bottom. */
export interface DecodedImage { width: number; height: number; data: Uint8Array }

/** Decodes one JPEG to `channels` (1 or 3) interleaved 8-bit samples per pixel. */
export type JpegDecoder = (bytes: Uint8Array, channels: 1 | 3) => Promise<DecodedImage>;

/** Browser-native JPEG decoding: `createImageBitmap`, then pixel readback from a canvas (also works in workers). */
const decodeJpegNatively: JpegDecoder = async (bytes, channels) => {
  if (typeof createImageBitmap !== 'function') throw new Error('Decoding JPEG Zarr chunks needs a browser (createImageBitmap); pass a decoder as openZarrStore(url, { jpegDecoder })');
  // No colour conversion and no alpha premultiplication, so samples stay as stored.
  const bitmap = await createImageBitmap(new Blob([bytes as BlobPart], { type: 'image/jpeg' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  try {
    const { width, height } = bitmap;
    const canvas = typeof OffscreenCanvas === 'function' ? new OffscreenCanvas(width, height) : Object.assign(document.createElement('canvas'), { width, height });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as OffscreenCanvasRenderingContext2D | CanvasRenderingContext2D | null;
    if (!context) throw new Error('Canvas rendering is unavailable for JPEG decoding');
    context.drawImage(bitmap, 0, 0);
    const rgba = context.getImageData(0, 0, width, height).data;
    const data = new Uint8Array(width * height * channels);
    if (channels === 3) for (let source = 0, target = 0; source < rgba.length; source += 4, target += 3) {
      data[target] = rgba[source]!; data[target + 1] = rgba[source + 1]!; data[target + 2] = rgba[source + 2]!;
    } else for (let source = 0; source < rgba.length; source += 4) data[source / 4] = rgba[source]!;
    return { width, height, data };
  } finally {
    bitmap.close();
  }
};

// zarrita builds codecs from array metadata alone, through its global codec registry. A store opened with its own JPEG
// decoder therefore tags the `jpeg` codec configuration in its metadata with the decoder's ID, which the codec looks up.
const jpegDecoderKey = 'observatory:decoder';
const jpegDecoders = new Map<string, JpegDecoder>();
const jpegDecoderIds = new Map<JpegDecoder, string>();

function jpegDecoderId(decoder: JpegDecoder): string {
  let id = jpegDecoderIds.get(decoder);
  if (id === undefined) {
    id = String(jpegDecoderIds.size + 1);
    jpegDecoderIds.set(decoder, id);
    jpegDecoders.set(id, decoder);
  }
  return id;
}

function tagJpegCodecs(value: unknown, id: string): boolean {
  if (Array.isArray(value)) return value.map(item => tagJpegCodecs(item, id)).some(Boolean);
  if (typeof value !== 'object' || value === null) return false;
  const node = value as Record<string, unknown>;
  let tagged = false;
  if (node.name === 'jpeg' && (node.configuration === undefined || (typeof node.configuration === 'object' && node.configuration !== null && !Array.isArray(node.configuration)))) {
    node.configuration = { ...node.configuration as Record<string, unknown> | undefined, [jpegDecoderKey]: id };
    tagged = true;
  }
  for (const child of Object.values(node)) tagged = tagJpegCodecs(child, id) || tagged;
  return tagged;
}

/** A reader whose `zarr.json` documents (consolidated metadata included) name `decoder` for their `jpeg` codecs. */
function withJpegDecoder(reader: Required<AsyncReadable>, decoder: JpegDecoder): Required<AsyncReadable> {
  const id = jpegDecoderId(decoder);
  return {
    async get(key) {
      const bytes = await reader.get(key);
      if (!bytes || !key.endsWith('zarr.json')) return bytes;
      let metadata: unknown;
      try { metadata = JSON.parse(new TextDecoder().decode(bytes)); } catch { return bytes; }
      return tagJpegCodecs(metadata, id) ? new TextEncoder().encode(JSON.stringify(metadata)) : bytes;
    },
    getRange: (key, range) => reader.getRange(key, range),
  };
}

const sortedNumbers = (values: readonly number[]) => [...values].sort((a, b) => a - b).join();

/**
 * The `jpeg` codec (array to bytes, decode only) of the Blue Marble stores: one lossy JPEG per chunk, with `quality`
 * and `subsampling` in the configuration, which only the encoder needs. It is not part of the Zarr specification.
 * The JPEG holds rows, columns and channels, so the array needs a preceding `transpose` codec that moves the band
 * axis last (for `[band, y, x]` chunks: `order: [1, 2, 0]`); the pipeline then yields strides for the decoded samples.
 * Only uint8 chunks with 1 or 3 channels are supported.
 */
const jpegCodec = {
  fromConfig(configuration: unknown, meta: { dataType: string; shape: number[] }) {
    const { dataType, shape } = meta;
    const channels = Math.min(...shape);
    if (dataType !== 'uint8' || shape.length !== 3 || (channels !== 1 && channels !== 3)) {
      throw new Error(`The jpeg codec supports uint8 chunks with 3 axes and 1 or 3 channels, not ${dataType} ${JSON.stringify(shape)}`);
    }
    const id = typeof configuration === 'object' && configuration !== null ? (configuration as Record<string, unknown>)[jpegDecoderKey] : undefined;
    const jpegDecoder = (typeof id === 'string' ? jpegDecoders.get(id) : undefined) ?? decodeJpegNatively;
    return {
      kind: 'array_to_bytes' as const,
      async decode(bytes: Uint8Array) {
        const image = await jpegDecoder(bytes, channels);
        if (image.data.byteLength !== image.width * image.height * channels || sortedNumbers([image.height, image.width, channels]) !== sortedNumbers(shape)) {
          throw new Error(`JPEG chunk is ${image.width} x ${image.height} with ${channels} channels, expected a chunk of shape ${JSON.stringify(shape)}`);
        }
        const strides = [shape[1]! * shape[2]!, shape[2]!, 1];
        return { data: image.data, shape, stride: strides };
      },
      encode(): never { throw new Error('Encoding jpeg chunks is not supported'); },
    };
  },
};

let jpegRegistered = false;

function registerJpegCodec() {
  if (jpegRegistered) return;
  jpegRegistered = true;
  registry.set('jpeg', (async () => jpegCodec) as unknown as NonNullable<ReturnType<typeof registry.get>>);
}

const lpcodecNames = ['lpcodec', 'https://github.com/OlliNiemitalo/LPCodec#lpcodec-v1', 'numcodecs.lpcodec'] as const;
let lpcodecRegistered = false;

/**
 * Registers the `LPCodec1` (`lpcodec`) array-to-bytes codec and its URI/`numcodecs` aliases in zarrita's codec
 * registry. `lpcodec-wasm` and its WebAssembly module are loaded only when an array with that codec is decoded.
 */
function registerLpcodecCodec() {
  if (lpcodecRegistered) return;
  lpcodecRegistered = true;
  let loaded: Promise<unknown> | undefined;
  const load = () => loaded ??= (async () => {
    const { registerLpcodec } = await import('lpcodec-wasm/zarrita');
    const codecs = registerLpcodec(new Map<string, () => unknown>());
    return codecs.get('lpcodec')!();
  })().catch(error => {
    loaded = undefined;
    throw error;
  });
  const entry = load as unknown as NonNullable<ReturnType<typeof registry.get>>;
  for (const name of lpcodecNames) registry.set(name, entry);
}

/** Bounds of the per-store byte cache. */
export interface ZarrByteCacheOptions {
  /** Maximum cached responses (whole objects and byte ranges). Default 96. */
  maxEntries?: number;
  /** Maximum cached bytes. Default 12 MiB. */
  maxBytes?: number;
}

/** Bounds of the per-store scheduling of byte-range requests (inner chunks of shards). */
export interface ZarrRangeOptions {
  /** Maximum concurrent range requests. Default 6, the usual per-host connection limit of browsers over HTTP/1.1. */
  maxRequests?: number;
  /** Waiting ranges of one object that are this close (in bytes) can share a request. Default 32 KiB. */
  maxGap?: number;
  /** Largest request made by merging ranges, in bytes. Default 2 MiB. A longer single range is requested alone. */
  maxBytes?: number;
}

export interface ZarrStoreOptions {
  /**
   * Byte cache shared by every reader of the store: concurrent requests for the same object or range share one
   * download, and completed responses are kept up to the bounds. Failures are not cached. `false` disables it.
   */
  cache?: ZarrByteCacheOptions | false;
  /** Scheduling of range requests; see {@link ZarrRangeOptions}. */
  ranges?: ZarrRangeOptions;
  /**
   * Fetch implementation, e.g. for signed URLs. Receives a `Request` with any `Range` header already set. Network
   * failures (rejections with a `TypeError`) are retried up to twice, with `cache: 'no-store'` on the retries; chunk
   * or shard-index decode failures refresh the object's browser cache entry (`cache: 'reload'`, then `'no-store'`) and
   * retry the chunk once.
   */
  fetch?: (request: Request) => Promise<Response>;
  /** Aborts every request of the store, including metadata reads while opening; later reads reject. */
  signal?: AbortSignal;
  /**
   * Decoder of the store's `jpeg` chunks, for example in Node, which has no native JPEG decoding; browser-native
   * decoding by default.
   */
  jpegDecoder?: JpegDecoder;
}

/** A node listed in the store's consolidated metadata. */
export interface ZarrNode {
  /** Path relative to the store root, without a leading slash. */
  path: string;
  kind: 'array' | 'group';
}

export interface ZarrStore {
  /** Store root URL without a trailing slash. */
  readonly url: string;
  /** Root group attributes. */
  readonly attributes: Record<string, unknown>;
  /** Nodes from consolidated metadata; `undefined` when the store has none. */
  readonly nodes: readonly ZarrNode[] | undefined;
  /** Opens a group; `''` is the root. Cached. */
  group(path?: string): Promise<Group<Readable>>;
  /** Opens an array. Cached, so concurrent readers share one array and its shard index cache. */
  array(path: string): Promise<ZarrArray<DataType, Readable>>;
  /** Shard shape (in elements) of an array stored with the `sharding_indexed` codec; `undefined` for unsharded arrays. Cached. */
  shards(path: string): Promise<number[] | undefined>;
}

const defaultCache = { maxEntries: 48, maxBytes: 12 * 1024 * 1024 } satisfies Required<ZarrByteCacheOptions>;
const defaultRanges = { maxRequests: 6, maxGap: 32 * 1024, maxBytes: 2 * 1024 * 1024 } satisfies Required<ZarrRangeOptions>;

class RangeReadError extends Error {}

interface WaitingRange {
  key: AbsolutePath; epoch: number; offset: number; length: number; signal?: AbortSignal;
  resolve(bytes: Uint8Array | undefined): void; reject(error: unknown): void;
}

/**
 * Schedules range requests so that both few large and many small ranges load efficiently. At most `maxRequests` are in
 * flight; further ranges wait, and when a request can start it takes the oldest waiting range together with the waiting
 * ranges of the same object around it, while they are within `maxGap` of each other and the request stays within
 * `maxBytes`. Large ranges therefore keep their own parallel requests (one connection delivers only so many bytes per
 * second), and small neighbouring ranges, for which the cost is per request, share one. Nothing is delayed to wait for
 * neighbours: requests start in the microtask after they are made, so ranges requested together are merged from the start.
 * Suffix ranges (file size unknown) and whole objects pass through.
 */
function withRangeBatching(
  store: Required<AsyncReadable>,
  bounds: Required<ZarrRangeOptions>,
  epochOf?: (key: AbsolutePath) => number,
): Required<AsyncReadable> {
  const waiting = new Set<WaitingRange>();
  let active = 0, scheduled = false;
  const fetchGroup = async (group: readonly WaitingRange[], offset: number, length: number) => {
    // The request is aborted only once every range in it has been abandoned.
    const controller = new AbortController();
    let wanted = group.length;
    const abandon = (range: WaitingRange) => () => { range.reject(range.signal!.reason); if (!--wanted) controller.abort(range.signal!.reason); };
    const listeners = group.map(range => range.signal ? abandon(range) : undefined);
    group.forEach((range, index) => range.signal?.addEventListener('abort', listeners[index]!, { once: true }));
    try {
      const bytes = await store.getRange(group[0]!.key, { offset, length }, { signal: controller.signal });
      if (bytes && bytes.length < length) throw new RangeReadError(`Short read of ${group[0]!.key}: expected ${length} bytes, received ${bytes.length}`);
      if (bytes && bytes.length > length) throw new RangeReadError(`Unexpected range length for ${group[0]!.key}: expected ${length} bytes, received ${bytes.length}`);
      for (const range of group) range.resolve(bytes && (group.length === 1 ? bytes : bytes.slice(range.offset - offset, range.offset - offset + range.length)));
    } catch (error) {
      for (const range of group) range.reject(error);
    } finally {
      group.forEach((range, index) => range.signal?.removeEventListener('abort', listeners[index]!));
    }
  };
  const drain = () => {
    scheduled = false;
    while (active < bounds.maxRequests && waiting.size) {
      const oldest: WaitingRange = waiting.values().next().value!;
      waiting.delete(oldest);
      if (oldest.signal?.aborted) { oldest.reject(oldest.signal.reason); continue; }
      const before: WaitingRange[] = [], after: WaitingRange[] = [];
      for (const range of waiting) {
        if (range.key === oldest.key && range.epoch === oldest.epoch && !range.signal?.aborted) {
          (range.offset < oldest.offset ? before : after).push(range);
        }
      }
      after.sort((first, second) => first.offset - second.offset);
      before.sort((first, second) => second.offset + second.length - first.offset - first.length);
      const group = [oldest];
      let start = oldest.offset, end = oldest.offset + oldest.length;
      for (const range of after) {
        if (range.offset > end + bounds.maxGap || Math.max(end, range.offset + range.length) - start > bounds.maxBytes) break;
        end = Math.max(end, range.offset + range.length);
        group.push(range);
      }
      for (const range of before) {
        if (range.offset + range.length < start - bounds.maxGap || end - range.offset > bounds.maxBytes) break;
        start = Math.min(start, range.offset);
        end = Math.max(end, range.offset + range.length);
        group.push(range);
      }
      for (const range of group) waiting.delete(range);
      active++;
      void fetchGroup(group, start, end - start).finally(() => { active--; drain(); });
    }
  };
  return {
    get: (key, options) => store.get(key, options),
    getRange(key, range, options) {
      if ('suffixLength' in range) return store.getRange(key, range, options);
      return new Promise((resolve, reject) => {
        waiting.add({ key, epoch: epochOf?.(key) ?? 0, offset: range.offset, length: range.length, signal: options?.signal, resolve, reject });
        if (!scheduled) { scheduled = true; queueMicrotask(drain); }
      });
    },
  };
}

const rangeKey = (range: RangeQuery) => 'suffixLength' in range ? `-${range.suffixLength}` : `${range.offset}+${range.length}`;

interface ByteCachedStore extends Required<AsyncReadable> {
  evict(key: AbsolutePath): void;
}

/** LRU byte cache that also shares in-flight requests. Request options (abort signals) are not forwarded to shared downloads. */
function withByteCache(store: Required<AsyncReadable>, bounds: Required<ZarrByteCacheOptions>): ByteCachedStore {
  const entries = new Map<string, Promise<Uint8Array | undefined>>();
  const sizes = new Map<string, number>();
  let bytes = 0;
  const trim = () => {
    while (entries.size > bounds.maxEntries || bytes > bounds.maxBytes) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      entries.delete(oldest);
      bytes -= sizes.get(oldest) ?? 0;
      sizes.delete(oldest);
    }
  };
  const cached = (key: string, load: () => Promise<Uint8Array | undefined>) => {
    const existing = entries.get(key);
    if (existing) {
      entries.delete(key);
      entries.set(key, existing);
      return existing;
    }
    const pending: Promise<Uint8Array | undefined> = load().then(data => {
      if (entries.get(key) === pending) {
        sizes.set(key, data?.byteLength ?? 0);
        bytes += data?.byteLength ?? 0;
        trim();
      }
      return data;
    }, error => {
      if (entries.get(key) === pending) entries.delete(key);
      throw error;
    });
    entries.set(key, pending);
    trim();
    return pending;
  };
  return {
    get: key => cached(key, () => store.get(key)),
    getRange: (key, range) => cached(`${key}#${rangeKey(range)}`, () => store.getRange(key, range)),
    evict(prefix) {
      for (const key of [...entries.keys()]) {
        if (key === prefix || key.startsWith(`${prefix}#`)) {
          entries.delete(key);
          bytes -= sizes.get(key) ?? 0;
          sizes.delete(key);
        }
      }
    },
  };
}

const fetchRetries = 2;
type ObjectCacheMode = 'reload' | 'no-store';

function resolveStoreUrl(base: string, key: AbsolutePath): string {
  const rootUrl = new URL(base);
  if (!rootUrl.pathname.endsWith('/')) rootUrl.pathname += '/';
  const resolved = new URL(key.slice(1), rootUrl);
  resolved.search = rootUrl.search;
  return resolved.href;
}

function sliceRangeResponse(bytes: Uint8Array<ArrayBuffer>, start: number, end: number): Response {
  const sliced = start < bytes.byteLength ? bytes.slice(start, Math.min(end + 1, bytes.byteLength)) : new Uint8Array(0);
  return new Response(sliced, { status: 206 });
}

/**
 * Retries requests that fail before any response arrives, and refreshes per-object browser cache state when asked.
 * Chrome intermittently fails concurrent range requests to one object with `net::ERR_CACHE_OPERATION_NOT_SUPPORTED`
 * when its HTTP cache holds a partial (sparse) entry for it, which is the usual state of shard files served without
 * `Cache-Control`, and can also serve stale or stitched byte ranges after a shard is updated in place (for example when
 * Azure Blob Storage's default `2009-09-19` version ignores `If-Range`, or when a cached shard index outlives an
 * uncached inner chunk). Network-failure retries skip the HTTP cache (`no-store`); objects marked in `cacheMode` after
 * a decode failure doom and refresh their browser cache entry (`reload`) on the next `GET`, then use `no-store`.
 * When a `Range` request receives `200 OK` (mismatched `If-Range` validator or a server ignoring `Range`), it cancels
 * any cached-validator stream to re-request the range with `reload`, and slices full-object `200 OK` responses to the
 * requested byte range instead of handing byte 0 to the caller.
 */
function withRetry(
  fetchImpl: (request: Request) => Promise<Response>,
  cacheMode?: Map<string, ObjectCacheMode>,
): (request: Request) => Promise<Response> {
  const send = async (request: Request, initialCache?: ObjectCacheMode): Promise<Response> => {
    for (let attempt = 0; ; attempt++) {
      const mode = attempt === 0 ? initialCache : 'no-store';
      try {
        return await fetchImpl(mode ? new Request(request, { cache: mode }) : request);
      } catch (error) {
        if (request.signal.aborted || !(error instanceof TypeError)) throw error;
        if (attempt >= fetchRetries) throw unreachableError(request.url, error);
        await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
      }
    }
  };
  return async request => {
    const current = cacheMode?.get(request.url);
    const initialCache: ObjectCacheMode | undefined = current === 'reload'
      ? (request.method === 'GET' ? (cacheMode!.set(request.url, 'no-store'), 'reload') : 'no-store')
      : current;
    const rangeHeader = request.headers.get('Range');
    const rangeMatch = rangeHeader ? /^bytes=(\d+)-(\d+)$/.exec(rangeHeader) : null;
    let response = await send(request, initialCache);
    if (rangeMatch && response.status === 200 && !initialCache) {
      await response.body?.cancel().catch(() => undefined);
      cacheMode?.set(request.url, 'no-store');
      response = await send(request, 'reload');
    }
    if (rangeMatch && response.status === 200) {
      const bytes = new Uint8Array(await response.arrayBuffer());
      return sliceRangeResponse(bytes, Number(rangeMatch[1]), Number(rangeMatch[2]));
    }
    if (rangeMatch && response.status === 416) {
      await response.body?.cancel().catch(() => undefined);
      throw new RangeReadError(`Unexpected response status ${response.status} ${response.statusText}`);
    }
    return response;
  };
}

const isRecoverableChunkError = (error: unknown) =>
  isZarritaError(error, 'CodecPipelineError') || error instanceof RangeReadError;

const absolute = (path: string): AbsolutePath => `/${path.replace(/^\/+|\/+$/g, '')}` as AbsolutePath;

interface ArrayLayout {
  shardShape: number[] | undefined;
  objectKey(chunkCoords: readonly number[]): AbsolutePath;
}

/**
 * Opens a Zarr v3 store. Consolidated metadata in the root `zarr.json` is used when present, so opening groups and
 * arrays then needs no further requests; Zarr v2 metadata is not probed. The first call also registers the zstddec
 * based zstd decoder, the lpcodec decoder (loaded on demand from `lpcodec-wasm`) and the jpeg codec in zarrita's codec
 * registry (see above).
 */
export async function openZarrStore(url: string, options: ZarrStoreOptions = {}): Promise<ZarrStore> {
  registerZstdDecoder();
  registerJpegCodec();
  registerLpcodecCodec();
  const { signal } = options;
  signal?.throwIfAborted();
  const base = url.replace(/\/+$/, '');
  const cacheMode = new Map<string, ObjectCacheMode>();
  const refreshEpoch = new Map<AbsolutePath, number>();
  const retrying = withRetry(options.fetch ?? (request => fetch(request)), cacheMode);
  const fetchImpl = signal
    ? (request: Request) => retrying(new Request(request, { signal: AbortSignal.any([request.signal, signal]) }))
    : retrying;
  // Range reads (inner chunks of shards) are scheduled per store: large ones in parallel, small neighbours together.
  const fetchStore: Required<AsyncReadable> = withRangeBatching(
    new FetchStore(base, { fetch: fetchImpl }) as Required<AsyncReadable>,
    { ...defaultRanges, ...options.ranges },
    key => refreshEpoch.get(key) ?? 0,
  );
  const byteCache = options.cache === false ? undefined : withByteCache(fetchStore, { ...defaultCache, ...options.cache });
  const cached: Required<AsyncReadable> = byteCache ?? fetchStore;
  const reader = options.jpegDecoder ? withJpegDecoder(cached, options.jpegDecoder) : cached;
  const store = await withMaybeConsolidatedMetadata(reader, { format: 'v3' });
  const invalidateObject = (key: AbsolutePath) => {
    refreshEpoch.set(key, (refreshEpoch.get(key) ?? 0) + 1);
    byteCache?.evict(key);
    cacheMode.set(resolveStoreUrl(base, key), 'reload');
  };
  const nodes = 'contents' in store
    ? store.contents().map(({ path, kind }) => ({ path: path.replace(/^\//, ''), kind })).filter(node => node.path !== '')
    : undefined;
  const location = root(store);
  const groups = new Map<string, Promise<Group<Readable>>>();
  const arrays = new Map<string, Promise<ZarrArray<DataType, Readable>>>();
  const memo = <T>(cache: Map<string, Promise<T>>, path: string, load: () => Promise<T>) => {
    let pending = cache.get(path);
    if (!pending) {
      const current = load();
      cache.set(path, pending = current);
      current.catch(() => { if (cache.get(path) === current) cache.delete(path); });
    }
    return pending;
  };
  const group = (path = '') => memo(groups, absolute(path), () => open.v3(location.resolve(absolute(path)), { kind: 'group' }));
  const layouts = new Map<string, Promise<ArrayLayout>>();
  const arrayLayout = (key: AbsolutePath) => memo(layouts, key, async (): Promise<ArrayLayout> => {
    const metaPath = (key === '/' ? '/zarr.json' : `${key}/zarr.json`) as AbsolutePath;
    const bytes = await store.get(metaPath);
    const metadata = bytes ? JSON.parse(new TextDecoder().decode(bytes)) as {
      codecs?: { name?: unknown; configuration?: { chunk_shape?: unknown } }[];
      chunk_grid?: { configuration?: { chunk_shape?: unknown } };
      chunk_key_encoding?: { name?: unknown; configuration?: { separator?: unknown } };
    } : undefined;
    const outerShape = metadata?.chunk_grid?.configuration?.chunk_shape;
    const shardingCodec = Array.isArray(metadata?.codecs) ? metadata.codecs.find(codec => codec?.name === 'sharding_indexed') : undefined;
    const innerShape = shardingCodec?.configuration?.chunk_shape;
    const isPositiveInts = (value: unknown): value is number[] =>
      Array.isArray(value) && value.every(size => Number.isSafeInteger(size) && size > 0);
    const sharded = Boolean(shardingCodec) && isPositiveInts(outerShape) && isPositiveInts(innerShape) && outerShape.length === innerShape.length;
    const encodingName = metadata?.chunk_key_encoding?.name === 'v2' ? 'v2' : 'default';
    const rawSeparator = metadata?.chunk_key_encoding?.configuration?.separator;
    const separator = typeof rawSeparator === 'string' ? rawSeparator : (encodingName === 'v2' ? '.' : '/');
    return {
      shardShape: sharded && outerShape.length > 0 ? outerShape : undefined,
      objectKey(chunkCoords) {
        const coords = sharded
          ? chunkCoords.map((coord, axis) => Math.floor(coord / (outerShape[axis]! / innerShape[axis]!)))
          : chunkCoords;
        const rel = encodingName === 'v2' ? (coords.join(separator) || '0') : ['c', ...coords].join(separator);
        return (key === '/' ? `/${rel}` : `${key}/${rel}`) as AbsolutePath;
      },
    };
  });
  const openArray = async (key: AbsolutePath) => {
    const [array, layout] = await Promise.all([
      open.v3(location.resolve(key), { kind: 'array' }),
      arrayLayout(key),
    ]);
    let rawGetChunk = array.getChunk.bind(array);
    let reopenPromise: Promise<typeof rawGetChunk> | undefined;
    array.getChunk = async (chunkCoords, getOptions, chunkOpts) => {
      const objectKey = layout.objectKey(chunkCoords);
      const startEpoch = refreshEpoch.get(objectKey) ?? 0;
      try {
        const getter = reopenPromise ? await reopenPromise : rawGetChunk;
        return await getter(chunkCoords, getOptions, chunkOpts);
      } catch (error) {
        if (signal?.aborted || getOptions?.signal?.aborted || !isRecoverableChunkError(error) || startEpoch > 0) {
          throw error;
        }
        if ((refreshEpoch.get(objectKey) ?? 0) === 0) {
          invalidateObject(objectKey);
          if (layout.shardShape) {
            const next = open.v3(location.resolve(key), { kind: 'array' }).then(fresh => {
              const bound = fresh.getChunk.bind(fresh);
              if (reopenPromise === next) {
                rawGetChunk = bound;
                reopenPromise = undefined;
              }
              return bound;
            }, reopenError => {
              if (reopenPromise === next) reopenPromise = undefined;
              throw reopenError;
            });
            reopenPromise = next;
          }
        }
        const retryGetter = reopenPromise ? await reopenPromise : rawGetChunk;
        return await retryGetter(chunkCoords, getOptions, chunkOpts);
      }
    };
    return array;
  };
  const rootGroup = await group();
  return {
    url: base,
    attributes: rootGroup.attrs as Record<string, unknown>,
    nodes,
    group,
    array: path => memo(arrays, absolute(path), () => openArray(absolute(path))),
    shards: path => arrayLayout(absolute(path)).then(layout => layout.shardShape),
  };
}

/** Bytes per element of a numeric Zarr data type, or `undefined` for others. */
export function zarrItemSize(dtype: string): number | undefined { return itemSizes[dtype]; }

/** A decoded region in C order of its own shape. */
export interface ZarrRegion { data: ArrayLike<number | bigint | boolean>; shape: number[]; stride: number[] }

/**
 * Reads a region of an array: per axis a `[start, stop)` range, or a single index that drops the axis. Only the storage
 * chunks (inner chunks of sharded arrays) overlapping the region are fetched and decoded, all at once, so neighbouring
 * byte ranges in one shard share requests.
 */
export async function readZarrRegion(array: ZarrArray<DataType, Readable>, selection: readonly (number | readonly [number, number])[], options: { signal?: AbortSignal } = {}): Promise<ZarrRegion> {
  if (selection.length !== array.shape.length) throw new Error('Zarr region selection must cover every axis');
  const region = await get(array, selection.map(axis => typeof axis === 'number' ? axis : slice(axis[0], axis[1])), options);
  if (typeof region !== 'object' || region === null || !('data' in region)) throw new Error('Zarr region selection must keep at least one axis');
  return region as unknown as ZarrRegion;
}

/** One resolution level of a multiscales pyramid. */
export interface ZarrGridLevel {
  /** Group path of the level relative to the store root. */
  path: string;
  /** Affine `spatial:transform` `[a, b, c, d, e, f]`: `x = a * col + b * row + c`, `y = d * col + e * row + f`. */
  transform: [number, number, number, number, number, number];
  /** `spatial:shape` `[height, width]`. */
  shape: [number, number];
  /** Relative `[scaleY, scaleX]` from `multiscales.layout[].transform.scale` when declared. */
  scale?: [number, number];
  /** Resampling or aggregation method declared on the layout entry or `multiscales` object. */
  resamplingMethod?: string;
}

export interface ZarrMultiscales {
  /** `proj:code`, e.g. `EPSG:4326`, from the multiscales group (or a level group). */
  crs: string | undefined;
  /** `spatial:dimensions`, the names of the `[y, x]` array dimensions. Defaults to `['y', 'x']`. */
  dimensions: [string, string];
  /** `spatial:registration` when explicitly `'node'`; `'pixel'` by default. */
  registration?: 'pixel' | 'node';
  /** Levels from coarsest to finest. */
  levels: ZarrGridLevel[];
}

const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const numbers = (value: unknown, length: number) =>
  Array.isArray(value) && value.length === length && value.every(item => typeof item === 'number' && Number.isFinite(item)) ? value as number[] : undefined;

/** A regular grid described by the zarr-conventions `spatial` and `proj` attributes of one group or array. */
export interface ZarrGrid {
  /** `proj:code`, e.g. `EPSG:32635`. */
  crs: string | undefined;
  /** `spatial:dimensions`, the names of the `[y, x]` array dimensions. Defaults to `['y', 'x']`. */
  dimensions: [string, string];
  /** Affine `spatial:transform` `[a, b, c, d, e, f]`: `x = a * col + b * row + c`, `y = d * col + e * row + f`. */
  transform: [number, number, number, number, number, number];
  /** `spatial:shape` `[height, width]`. */
  shape: [number, number];
  /** `spatial:registration`: whether the transform maps pixel corners (`pixel`, the default) or centers (`node`). */
  registration: 'pixel' | 'node';
}

function zarrProjCRS(attributes: Readonly<Record<string, unknown>>): string | undefined {
  return string(attributes['proj:code'])
    ?? extractProjJsonCRS(attributes['proj:projjson'])
    ?? (typeof attributes['proj:wkt2'] === 'string' ? extractWktEpsgCode(attributes['proj:wkt2']) : undefined);
}

/**
 * Reads the `spatial:`/`proj:` convention fields of a group's or array's attributes
 * (https://github.com/zarr-conventions/spatial, https://github.com/zarr-conventions/proj). Returns `undefined` when
 * there is no affine `spatial:transform` with a `spatial:shape`; throws on contradictory or unsupported values.
 */
export function readZarrGrid(attributes: Readonly<Record<string, unknown>>): ZarrGrid | undefined {
  const transform = numbers(attributes['spatial:transform'], 6);
  const shape = numbers(attributes['spatial:shape'], 2);
  if (!transform || !shape) return undefined;
  const type = attributes['spatial:transform_type'];
  if (type !== undefined && type !== 'affine') throw new Error(`Unsupported spatial:transform_type ${String(type)}`);
  const dimensions = attributes['spatial:dimensions'] ?? ['y', 'x'];
  if (!Array.isArray(dimensions) || dimensions.length !== 2 || dimensions.some(name => typeof name !== 'string' || !name)) throw new Error('spatial:dimensions must name two dimensions');
  const registration = attributes['spatial:registration'] ?? 'pixel';
  if (registration !== 'pixel' && registration !== 'node') throw new Error(`Unsupported spatial:registration ${String(registration)}`);
  if (!shape.every(size => Number.isSafeInteger(size) && size > 0)) throw new Error('spatial:shape must contain positive integers');
  return { crs: zarrProjCRS(attributes), dimensions: dimensions as [string, string], transform: transform as ZarrGrid['transform'], shape: shape as [number, number], registration };
}

/**
 * Reads a pyramid described by the zarr-conventions `multiscales`, `proj` and `spatial` attributes
 * (https://github.com/zarr-conventions). Each `multiscales.layout` entry names a level group (`asset`); its grid comes
 * from the entry's `spatial:transform`/`spatial:shape`, or from the level group's attributes.
 */
export async function readZarrMultiscales(store: ZarrStore, path = ''): Promise<ZarrMultiscales> {
  const attributes = path ? (await store.group(path)).attrs as Record<string, unknown> : store.attributes;
  const multiscalesObj = attributes.multiscales && typeof attributes.multiscales === 'object' ? attributes.multiscales as Record<string, unknown> : undefined;
  const layout = multiscalesObj?.layout;
  if (!Array.isArray(layout) || !layout.length) throw new Error(`Zarr group "${path}" has no multiscales layout`);
  let crs = zarrProjCRS(attributes);
  const parseDims = (raw: unknown): [string, string] | undefined => {
    if (raw === undefined) return undefined;
    if (!Array.isArray(raw) || raw.length !== 2 || raw.some(name => typeof name !== 'string' || !name)) {
      throw new Error('spatial:dimensions must name two dimensions');
    }
    return raw as [string, string];
  };
  const parseRegistration = (raw: unknown): 'pixel' | 'node' | undefined => {
    if (raw === undefined) return undefined;
    if (raw !== 'pixel' && raw !== 'node') throw new Error(`Unsupported spatial:registration ${String(raw)}`);
    return raw;
  };
  let dimensions = parseDims(attributes['spatial:dimensions']);
  let registration = parseRegistration(attributes['spatial:registration']);
  const groupResampling = string(multiscalesObj?.resampling_method);
  const levels = await Promise.all(layout.map(async (entry: Record<string, unknown>) => {
    const asset = string(entry?.asset);
    if (!asset) throw new Error('multiscales layout entry without an asset');
    const levelPath = path ? `${path.replace(/\/+$/, '')}/${asset}` : asset;
    const levelAttributes = (await store.group(levelPath)).attrs as Record<string, unknown>;
    crs ??= zarrProjCRS(levelAttributes);
    dimensions ??= parseDims(entry['spatial:dimensions']) ?? parseDims(levelAttributes['spatial:dimensions']);
    registration ??= parseRegistration(entry['spatial:registration']) ?? parseRegistration(levelAttributes['spatial:registration']);
    const transform = numbers(entry['spatial:transform'], 6) ?? numbers(levelAttributes['spatial:transform'], 6);
    const shape = numbers(entry['spatial:shape'], 2) ?? numbers(levelAttributes['spatial:shape'], 2);
    if (!transform || !shape) throw new Error(`multiscales level "${asset}" has no spatial:transform and spatial:shape`);
    const relTransform = entry.transform && typeof entry.transform === 'object' ? entry.transform as Record<string, unknown> : undefined;
    const scale = (numbers(relTransform?.scale, 2) ?? numbers(levelAttributes.aggregation_factor, 2)) as [number, number] | undefined;
    const resamplingMethod = string(entry.resampling_method) ?? groupResampling;
    return {
      path: levelPath,
      transform: transform as [number, number, number, number, number, number],
      shape: shape as [number, number],
      ...(scale && scale.every(s => s > 0) ? { scale } : {}),
      ...(resamplingMethod ? { resamplingMethod } : {}),
    } satisfies ZarrGridLevel;
  }));
  const pixel = (level: ZarrGridLevel) => Math.hypot(level.transform[0], level.transform[3]);
  levels.sort((first, second) => pixel(second) - pixel(first));
  return {
    crs,
    dimensions: dimensions ?? ['y', 'x'],
    ...(registration ? { registration } : {}),
    levels,
  };
}

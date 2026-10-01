/**
 * Zarr v3 stores over HTTP, built on zarrita. This layer has no jax dependency: it opens stores, caches arrays and
 * downloaded bytes, and parses the geospatial Zarr conventions. Renderers read native chunks with
 * `array.getChunk(...)`; a lazy labelled-array session can build on the same store.
 *
 * @module
 */
import { FetchStore, open, registry, root, withMaybeConsolidatedMetadata, type AbsolutePath, type Array as ZarrArray, type AsyncReadable, type DataType, type Group, type RangeQuery, type Readable } from 'zarrita';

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

/** Bounds of the per-store byte cache. */
export interface ZarrByteCacheOptions {
  /** Maximum cached responses (whole objects and byte ranges). Default 96. */
  maxEntries?: number;
  /** Maximum cached bytes. Default 24 MiB. */
  maxBytes?: number;
}

export interface ZarrStoreOptions {
  /**
   * Byte cache shared by every reader of the store: concurrent requests for the same object or range share one
   * download, and completed responses are kept up to the bounds. Failures are not cached. `false` disables it.
   */
  cache?: ZarrByteCacheOptions | false;
  /** Fetch implementation, e.g. for signed URLs. Receives a `Request` with any `Range` header already set. */
  fetch?: (request: Request) => Promise<Response>;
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
}

const defaultCache = { maxEntries: 96, maxBytes: 24 * 1024 * 1024 } satisfies Required<ZarrByteCacheOptions>;

const rangeKey = (range: RangeQuery) => 'suffixLength' in range ? `-${range.suffixLength}` : `${range.offset}+${range.length}`;

/** LRU byte cache that also shares in-flight requests. Request options (abort signals) are not forwarded to shared downloads. */
function withByteCache(store: Required<AsyncReadable>, bounds: Required<ZarrByteCacheOptions>): Required<AsyncReadable> {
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
  };
}

const absolute = (path: string): AbsolutePath => `/${path.replace(/^\/+|\/+$/g, '')}` as AbsolutePath;

/**
 * Opens a Zarr v3 store. Consolidated metadata in the root `zarr.json` is used when present, so opening groups and
 * arrays then needs no further requests; Zarr v2 metadata is not probed. The first call also registers the zstddec
 * based zstd decoder in zarrita's codec registry (see above).
 */
export async function openZarrStore(url: string, options: ZarrStoreOptions = {}): Promise<ZarrStore> {
  registerZstdDecoder();
  const base = url.replace(/\/+$/, '');
  const fetchStore: Required<AsyncReadable> = new FetchStore(base, options.fetch ? { fetch: options.fetch } : {});
  const reader = options.cache === false ? fetchStore : withByteCache(fetchStore, { ...defaultCache, ...options.cache });
  const store = await withMaybeConsolidatedMetadata(reader, { format: 'v3' });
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
  const rootGroup = await group();
  return {
    url: base,
    attributes: rootGroup.attrs as Record<string, unknown>,
    nodes,
    group,
    array: path => memo(arrays, absolute(path), () => open.v3(location.resolve(absolute(path)), { kind: 'array' })),
  };
}

/** One resolution level of a multiscales pyramid. */
export interface ZarrGridLevel {
  /** Group path of the level relative to the store root. */
  path: string;
  /** Affine `spatial:transform` `[a, b, c, d, e, f]`: `x = a * col + b * row + c`, `y = d * col + e * row + f`. */
  transform: [number, number, number, number, number, number];
  /** `spatial:shape` `[height, width]`. */
  shape: [number, number];
}

export interface ZarrMultiscales {
  /** `proj:code`, e.g. `EPSG:4326`, from the multiscales group (or a level group). */
  crs: string | undefined;
  /** `spatial:dimensions`, the names of the `[y, x]` array dimensions. Defaults to `['y', 'x']`. */
  dimensions: [string, string];
  /** Levels from coarsest to finest. */
  levels: ZarrGridLevel[];
}

const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;
const numbers = (value: unknown, length: number) =>
  Array.isArray(value) && value.length === length && value.every(item => typeof item === 'number' && Number.isFinite(item)) ? value as number[] : undefined;

/**
 * Reads a pyramid described by the zarr-conventions `multiscales`, `proj` and `spatial` attributes
 * (https://github.com/zarr-conventions). Each `multiscales.layout` entry names a level group (`asset`); its grid comes
 * from the entry's `spatial:transform`/`spatial:shape`, or from the level group's attributes.
 */
export async function readZarrMultiscales(store: ZarrStore, path = ''): Promise<ZarrMultiscales> {
  const attributes = path ? (await store.group(path)).attrs as Record<string, unknown> : store.attributes;
  const layout = (attributes.multiscales as { layout?: unknown } | undefined)?.layout;
  if (!Array.isArray(layout) || !layout.length) throw new Error(`Zarr group "${path}" has no multiscales layout`);
  let crs = string(attributes['proj:code']);
  const dimensions = Array.isArray(attributes['spatial:dimensions']) ? attributes['spatial:dimensions'] as string[] : ['y', 'x'];
  if (dimensions.length !== 2 || dimensions.some(name => typeof name !== 'string')) throw new Error('spatial:dimensions must name two dimensions');
  const levels = await Promise.all(layout.map(async (entry: Record<string, unknown>) => {
    const asset = string(entry?.asset);
    if (!asset) throw new Error('multiscales layout entry without an asset');
    const levelPath = path ? `${path.replace(/\/+$/, '')}/${asset}` : asset;
    const levelAttributes = (await store.group(levelPath)).attrs as Record<string, unknown>;
    crs ??= string(levelAttributes['proj:code']);
    const transform = numbers(entry['spatial:transform'], 6) ?? numbers(levelAttributes['spatial:transform'], 6);
    const shape = numbers(entry['spatial:shape'], 2) ?? numbers(levelAttributes['spatial:shape'], 2);
    if (!transform || !shape) throw new Error(`multiscales level "${asset}" has no spatial:transform and spatial:shape`);
    return { path: levelPath, transform, shape } as ZarrGridLevel;
  }));
  const pixel = (level: ZarrGridLevel) => Math.hypot(level.transform[0], level.transform[3]);
  levels.sort((first, second) => pixel(second) - pixel(first));
  return { crs, dimensions: dimensions as [string, string], levels };
}

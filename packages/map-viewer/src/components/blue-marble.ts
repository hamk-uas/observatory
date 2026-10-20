import { openZarrStore, readZarrMultiscales, type JpegDecoder, type ZarrArray, type ZarrStore } from '@observatory/data/zarr';
import { get as getProjection } from 'ol/proj';
import DataTileSource from 'ol/source/DataTile';
import TileGrid from 'ol/tilegrid/TileGrid';
import { escapeMarkup as escapeHtml } from '../markup';

export const finlandTileGrid = new TileGrid({
  origin: [-548576, 8388608],
  resolutions: Array.from({ length: 21 }, (_, zoom) => 8192 / 2 ** zoom),
});

/**
 * STAC Collection of the NASA Blue Marble: Next Generation (July 2004) multiscale Zarr v3 pyramids on Azure Blob
 * Storage, one Item per projection (`proj:code`). The store, its levels and the attribution are read from the chosen
 * Item and its store's consolidated `zarr.json`.
 */
export const blueMarbleCollection = 'https://cardsmirror.blob.core.windows.net/blue-marble/stac/collection.json';

/** Pyramid used when no Item matches the view projection; OpenLayers reprojects it. */
const fallbackProjection = 'EPSG:4326';

// Downloaded chunks are shared by every map through the memoized pyramid's store.
const byteCache = { maxEntries: 48, maxBytes: 12 * 1024 * 1024 };

interface StacLink { rel?: string; href?: string; title?: string }
interface StacAsset { href?: string; type?: string; roles?: string[]; bands?: { name?: string; 'eo:common_name'?: string }[] }
interface StacItem {
  links?: StacLink[];
  assets?: Record<string, StacAsset>;
  properties?: { title?: string; 'proj:code'?: unknown; 'cube:variables'?: Record<string, { type?: string }> };
}

interface Level {
  array: ZarrArray<'uint8'>;
  width: number;
  height: number;
  resolution: number;
  origin: [number, number];
  /** Chunk (= tile) size in pixels; for sharded arrays the inner chunk. */
  tileWidth: number;
  tileHeight: number;
  /** Axis positions of band, y and x in the array dimensions. */
  axes: [band: number, y: number, x: number];
}

export interface BlueMarblePyramid {
  store: ZarrStore;
  /** CRS of the pyramid (`proj:code`), registered with OpenLayers. */
  projection: string;
  /** Indices of the red, green and blue bands. */
  bands: [number, number, number];
  /** Coarsest first, matching the tile grid zoom levels. */
  levels: Level[];
  tileGrid: TileGrid;
  /** HTML attribution, escaped. */
  attributions: string;
}

/** Memoizes by key; failures are not kept, so the next call retries. */
function memo<T>(cache: Map<string, Promise<T>>, key: string, load: () => Promise<T>): Promise<T> {
  let pending = cache.get(key);
  if (!pending) {
    const current = load();
    cache.set(key, pending = current);
    current.catch(() => { if (cache.get(key) === current) cache.delete(key); });
  }
  return pending;
}

const documents = new Map<string, Promise<unknown>>();

function readJson<T>(url: string): Promise<T> {
  return memo(documents, url, async () => {
    const response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) throw new Error(`Blue Marble: ${response.status}`);
    return await response.json();
  }) as Promise<T>;
}

const itemChoices = new Map<string, Promise<{ url: string; projection: unknown }[]>>();

/**
 * The Collection's Item for a view projection: the Item whose `proj:code` is the projection, else the EPSG:4326 Item.
 * Only Items with a Zarr asset and a projection registered with OpenLayers are considered.
 */
export async function findBlueMarbleItem(projection: string, collectionUrl = blueMarbleCollection): Promise<string> {
  const items = await memo(itemChoices, collectionUrl, async () => {
    const collection = await readJson<{ links?: StacLink[] }>(collectionUrl);
    const urls = (collection.links ?? []).filter(link => link.rel === 'item' && link.href).map(link => new URL(link.href!, collectionUrl).href);
    return Promise.all(urls.map(async url => {
      const item = await readJson<StacItem>(url);
      const usable = Object.values(item.assets ?? {}).some(asset => isZarr(asset) && asset.href);
      return { url, projection: usable ? item.properties?.['proj:code'] : undefined };
    }));
  });
  const registered = items.filter(item => typeof item.projection === 'string' && getProjection(item.projection));
  const choice = registered.find(item => item.projection === projection) ?? registered.find(item => item.projection === fallbackProjection);
  if (!choice) throw new Error(`Blue Marble: no Item for ${projection} or ${fallbackProjection}`);
  return choice.url;
}

const isZarr = (asset: StacAsset) => /^application\/vnd[+.]zarr\b/.test(asset.type ?? '');

function zarrAsset(item: StacItem): StacAsset {
  const assets = Object.values(item.assets ?? {}).filter(asset => isZarr(asset) && asset.href);
  const asset = assets.find(candidate => candidate.roles?.includes('visual')) ?? assets.find(candidate => candidate.roles?.includes('data'));
  if (!asset) throw new Error('Blue Marble: STAC Item has no Zarr asset');
  return asset;
}

const string = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : undefined;

function anchor(label: string, href: string | undefined, base: string) {
  let url: URL | undefined;
  try { url = href ? new URL(href, base) : undefined; } catch { url = undefined; }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) return escapeHtml(label);
  return `<a href="${escapeHtml(url.href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(label)}</a>`;
}

/** Credit from the Zarr `acknowledgement`, linked to the source (`via`/`about`), then the licence link. */
function attribution(item: StacItem, itemUrl: string, root: Record<string, unknown>): string {
  const link = (rel: string) => item.links?.find(candidate => candidate.rel === rel && candidate.href);
  const credit = string(root.acknowledgement) ?? string(item.properties?.title) ?? 'NASA Blue Marble';
  const source = link('via') ?? link('about');
  const license = link('license');
  return [anchor(credit, source?.href, itemUrl), license && anchor(string(license.title) ?? 'License', license.href, itemUrl)]
    .filter(Boolean).join(' · ');
}

function bandOrder(asset: StacAsset, array: ZarrArray<'uint8'>, count: number): [number, number, number] {
  const fromStac = asset.bands?.map(band => band['eo:common_name'] ?? band.name);
  const bandNames = array.attrs.band_names;
  const names = fromStac ?? (Array.isArray(bandNames) ? bandNames as unknown[] : undefined);
  if (!names && count === 3) return [0, 1, 2];
  const order = (['red', 'green', 'blue'] as const).map(name => names?.indexOf(name) ?? -1);
  if (order.some(index => index < 0 || index >= count)) throw new Error('Blue Marble: red, green and blue bands not found');
  return order as [number, number, number];
}

/** The data array of a level: the Item's `cube:variables` data variable, else the only 3-D array in the level group. */
async function levelArray(store: ZarrStore, item: StacItem, group: string) {
  const fail: (reason: string) => never = reason => { throw new Error(`Blue Marble: unsupported Zarr level ${group} (${reason})`); };
  const variables = Object.entries(item.properties?.['cube:variables'] ?? {}).filter(([, variable]) => variable.type === 'data').map(([name]) => `${group}/${name}`);
  const listed = store.nodes?.filter(node => node.kind === 'array' && node.path.startsWith(`${group}/`) && !node.path.slice(group.length + 1).includes('/')).map(node => node.path);
  const candidates = variables.length ? variables.filter(path => !listed || listed.includes(path)) : listed ?? [];
  const arrays = (await Promise.all(candidates.map(path => store.array(path)))).filter(array => array.shape.length === 3);
  if (variables.length ? !arrays.length : arrays.length !== 1) fail('no single 3-D data array');
  const array = arrays[0]!;
  if (!array.is('uint8')) fail(`data type ${array.dtype}, expected uint8`);
  return array as ZarrArray<'uint8'>;
}

function parseLevel(array: ZarrArray<'uint8'>, group: string, transform: number[], shape: number[], [yName, xName]: [string, string]): Level {
  const fail: (reason: string) => never = reason => { throw new Error(`Blue Marble: unsupported Zarr level ${group} (${reason})`); };
  const [a, b, c, d, e, f] = transform as [number, number, number, number, number, number];
  if (b !== 0 || d !== 0 || !(a > 0) || !(e < 0) || Math.abs(a + e) > 1e-9 * a) fail('grid is not north-up with square pixels');
  const names = array.dimensionNames;
  const y = names?.indexOf(yName) ?? -1;
  const x = names?.indexOf(xName) ?? -1;
  const band = [0, 1, 2].find(axis => axis !== y && axis !== x);
  if (y < 0 || x < 0 || band === undefined || array.shape[y] !== shape[0] || array.shape[x] !== shape[1]) fail('dimensions do not match the spatial metadata');
  if (array.chunks[band!] !== array.shape[band!]) fail('chunks do not hold all bands');
  return {
    array, width: array.shape[x]!, height: array.shape[y]!, resolution: a, origin: [c, f],
    tileWidth: array.chunks[x]!, tileHeight: array.chunks[y]!, axes: [band!, y, x],
  };
}

async function openPyramid(itemUrl: string, jpegDecoder?: JpegDecoder): Promise<BlueMarblePyramid> {
  const item = await readJson<StacItem>(itemUrl);
  const asset = zarrAsset(item);
  const store = await openZarrStore(new URL(asset.href!, itemUrl).href, { cache: byteCache, ...(jpegDecoder ? { jpegDecoder } : {}) });
  const multiscales = await readZarrMultiscales(store);
  const projection = multiscales.crs;
  if (!projection || !getProjection(projection)) throw new Error(`Blue Marble: unsupported CRS ${projection ?? '(missing)'}, not registered with OpenLayers`);
  const levels = await Promise.all(multiscales.levels.map(async ({ path, transform, shape }) =>
    parseLevel(await levelArray(store, item, path), path, transform, shape, multiscales.dimensions)));
  const finest = levels.at(-1)!;
  const tileGrid = new TileGrid({
    extent: [finest.origin[0], finest.origin[1] - finest.height * finest.resolution, finest.origin[0] + finest.width * finest.resolution, finest.origin[1]],
    origins: levels.map(level => level.origin),
    resolutions: levels.map(level => level.resolution),
    tileSizes: levels.map(level => [level.tileWidth, level.tileHeight]),
  });
  const first = levels[0]!;
  return {
    store, projection, levels, tileGrid,
    bands: bandOrder(asset, first.array, first.array.shape[first.axes[0]]!),
    attributions: attribution(item, itemUrl, store.attributes),
  };
}

const pyramids = new Map<JpegDecoder | undefined, Map<string, Promise<BlueMarblePyramid>>>();

/**
 * Opens the pyramid described by a STAC Item; failures are not cached. `jpegDecoder` decodes its chunks instead of the
 * browser (for example in Node).
 */
export function loadBlueMarble(itemUrl: string, options: { jpegDecoder?: JpegDecoder } = {}): Promise<BlueMarblePyramid> {
  let opened = pyramids.get(options.jpegDecoder);
  if (!opened) pyramids.set(options.jpegDecoder, opened = new Map());
  return memo(opened, itemUrl, () => openPyramid(itemUrl, options.jpegDecoder));
}

/**
 * RGBA pixels of one tile of the pyramid's tile grid. Pixels outside the level, and pixels equal to the array's
 * `fill_value` in every band (no data, e.g. outside the projection's domain or in a missing chunk), are transparent.
 */
export async function blueMarbleTilePixels(pyramid: BlueMarblePyramid, zoom: number, column: number, row: number): Promise<Uint8ClampedArray<ArrayBuffer>> {
  const level = pyramid.levels[zoom];
  if (!level) throw new Error(`Blue Marble: no pyramid level for zoom ${zoom}`);
  const { tileWidth, tileHeight, axes: [bandAxis, yAxis, xAxis] } = level;
  const pixels = new Uint8ClampedArray(tileWidth * tileHeight * 4);
  const width = Math.min(tileWidth, level.width - column * tileWidth);
  const height = Math.min(tileHeight, level.height - row * tileHeight);
  if (column < 0 || row < 0 || width <= 0 || height <= 0) return pixels;
  const coordinates = [0, 0, 0];
  coordinates[yAxis] = row;
  coordinates[xAxis] = column;
  const { data, stride } = await level.array.getChunk(coordinates);
  const [red, green, blue] = pyramid.bands.map(band => band * stride[bandAxis]!) as [number, number, number];
  const fill = level.array.fillValue;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const source = y * stride[yAxis]! + x * stride[xAxis]!;
    const r = data[source + red]!, g = data[source + green]!, b = data[source + blue]!;
    if (r === fill && g === fill && b === fill) continue;
    const target = (y * tileWidth + x) * 4;
    pixels[target] = r;
    pixels[target + 1] = g;
    pixels[target + 2] = b;
    pixels[target + 3] = 255;
  }
  return pixels;
}

async function tileCanvas(pyramid: BlueMarblePyramid, zoom: number, column: number, row: number) {
  const pixels = await blueMarbleTilePixels(pyramid, zoom, column, row);
  const { tileWidth, tileHeight } = pyramid.levels[zoom]!;
  const canvas = document.createElement('canvas');
  canvas.width = tileWidth;
  canvas.height = tileHeight;
  const context = canvas.getContext('2d');
  if (!context) throw new Error('Canvas rendering is unavailable');
  context.putImageData(new ImageData(pixels, tileWidth, tileHeight), 0, 0);
  return canvas;
}

/**
 * The projection, tile grid and attribution come from the chosen pyramid's metadata, so the source stays `loading`
 * until it is read.
 */
class BlueMarbleSource extends DataTileSource {
  constructor(projection: string, collectionUrl: string) {
    const pyramid = findBlueMarbleItem(projection, collectionUrl).then(loadBlueMarble);
    super({
      projection,
      state: 'loading',
      interpolate: true,
      loader: async (zoom, column, row) => tileCanvas(await pyramid, zoom, column, row),
    });
    pyramid.then(({ projection, tileGrid, attributions }) => {
      this.projection = getProjection(projection);
      this.tileGrid = tileGrid;
      this.setAttributions(attributions);
      this.setState('ready');
    }, () => this.setState('error'));
  }
}

/**
 * Basemap for a view projection. It uses the Collection's pyramid in that projection, so EPSG:3067 maps get native
 * ETRS-TM35FIN tiles; otherwise OpenLayers reprojects the EPSG:4326 pyramid.
 */
export function createBlueMarbleSource(projection = fallbackProjection, collectionUrl = blueMarbleCollection): DataTileSource {
  return new BlueMarbleSource(projection, collectionUrl);
}

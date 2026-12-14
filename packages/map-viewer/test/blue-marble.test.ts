import { register } from 'ol/proj/proj4';
import proj4 from 'proj4';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

const collectionUrl = 'https://example.test/stac/collection.json';
const itemUrl = 'https://example.test/stac/item/item.json';
const item3067Url = 'https://example.test/stac/item-3067/item.json';
const storeUrl = 'https://example.test/pyramid.zarr';
const store3067Url = 'https://example.test/pyramid-3067.zarr';

/** Sharded uint8 (band, y, x) array: 8 x 8 shards of 4 x 4 inner chunks, index first with a crc32c checksum. */
function array(shape: number[], dataType = 'uint8') {
  return {
    zarr_format: 3, node_type: 'array', shape, data_type: dataType, fill_value: 0, dimension_names: ['band', 'y', 'x'],
    attributes: { band_names: ['red', 'green', 'blue'] },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
    chunk_grid: { name: 'regular', configuration: { chunk_shape: [3, 8, 8] } },
    codecs: [{ name: 'sharding_indexed', configuration: { chunk_shape: [3, 4, 4], index_location: 'start',
      codecs: [{ name: 'bytes' }], index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'crc32c' }] } }],
  };
}

interface Options { acknowledgement?: string; license?: string; crs?: string; dataType?: string; items?: { url: string; crs?: string }[] }

/**
 * A Collection with an EPSG:4326 Item and an EPSG:3067 Item. Both stores are two-level pyramids; level 1 (6 x 3 pixels)
 * stores only chunk (0, 0, 1). `crs` overrides the EPSG:4326 store's and Item's code.
 */
function fixture({ acknowledgement = 'NASA images by Reto Stöckli', license = 'https://www.nasa.gov/usage/', crs = 'EPSG:4326', dataType = 'uint8', items }: Options = {}) {
  const item = (code: string, store: string) => ({
    type: 'Feature',
    properties: { title: 'Blue Marble', 'proj:code': code, 'cube:variables': { rgb: { type: 'data', dimensions: ['band', 'y', 'x'] } } },
    links: [
      { rel: 'via', href: 'https://science.nasa.gov/base-map/#july', title: 'Source' },
      { rel: 'license', href: license, title: 'NASA Images and Media Usage Guidelines' },
    ],
    assets: {
      thumbnail: { href: '../thumb.png', type: 'image/png', roles: ['thumbnail'] },
      // Relative href and a band order that differs from the array's band_names.
      zarr: { href: `../../${store.split('/').pop()}`, type: 'application/vnd.zarr; version=3; profile=multiscales', roles: ['data', 'visual'],
        bands: [{ name: 'rgb[band=1]', 'eo:common_name': 'blue' }, { name: 'rgb[band=2]', 'eo:common_name': 'green' }, { name: 'rgb[band=3]', 'eo:common_name': 'red' }] },
    },
  });
  const root = (code: string, origin: [number, number], unit: number) => {
    const transform = (scale: number) => [scale * unit, 0, origin[0], 0, -scale * unit, origin[1]];
    const group = (scale: number, height: number, width: number) => ({ zarr_format: 3, node_type: 'group',
      attributes: { 'spatial:transform': transform(scale), 'spatial:shape': [height, width] } });
    return {
      zarr_format: 3, node_type: 'group',
      attributes: {
        acknowledgement, 'proj:code': code, 'spatial:dimensions': ['y', 'x'],
        multiscales: { layout: [
          { asset: '0', 'spatial:transform': transform(1), 'spatial:shape': [6, 12] },
          { asset: '1', derived_from: '0', 'spatial:transform': transform(2), 'spatial:shape': [3, 6] },
        ] },
      },
      consolidated_metadata: { kind: 'inline', must_understand: false, metadata: {
        0: group(1, 6, 12), '0/rgb': array([3, 6, 12], dataType),
        1: group(2, 3, 6), '1/rgb': array([3, 3, 6], dataType),
      } },
    };
  };
  const documents: Record<string, unknown> = {
    [collectionUrl]: { type: 'Collection', links: (items ?? [{ url: itemUrl }, { url: item3067Url }]).map(({ url }) => ({ rel: 'item', href: url })) },
    [itemUrl]: item(crs, storeUrl),
    [item3067Url]: item('EPSG:3067', store3067Url),
    [`${storeUrl}/zarr.json`]: root(crs, [-180, 90], 30),
    [`${store3067Url}/zarr.json`]: root('EPSG:3067', [-548576, 8388608], 131072),
  };
  // Level 1 shard (0, 0, 0) holds 1 x 2 x 2 inner chunks; only chunk (0, 0, 1) is stored, right after the 68-byte index.
  const index = new DataView(new ArrayBuffer(4 * 16 + 4));
  for (let entry = 0; entry < 4; entry++) { index.setBigUint64(entry * 16, 2n ** 64n - 1n, true); index.setBigUint64(entry * 16 + 8, 2n ** 64n - 1n, true); }
  index.setBigUint64(16, 68n, true); index.setBigUint64(24, 48n, true);
  // Array band 0 is blue, 1 green and 2 red according to the STAC asset bands. Pixel (1, 0) is the fill value (no data).
  const chunk = new Uint8Array(48); chunk.fill(30, 0, 16); chunk.fill(20, 16, 32); chunk.fill(10, 32);
  for (const band of [0, 1, 2]) chunk[band * 16 + 1] = 0;
  const shard = new Uint8Array(68 + 48); shard.set(new Uint8Array(index.buffer)); shard.set(chunk, 68);
  return vi.fn(async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input);
    if (request.url in documents) return new Response(JSON.stringify(documents[request.url]));
    expect([`${storeUrl}/1/rgb/c/0/0/0`, `${store3067Url}/1/rgb/c/0/0/0`]).toContain(request.url);
    const [start, end] = request.headers.get('range')!.slice(6).split('-').map(Number);
    return new Response(shard.slice(start, end! + 1), { status: 206 });
  });
}

it('discovers the store and tile grid from the STAC Item and the multiscales layout', async () => {
  vi.stubGlobal('fetch', fixture());
  const { loadBlueMarble } = await import('../src/components/blue-marble');
  const pyramid = await loadBlueMarble(itemUrl);
  expect(pyramid.store.url).toBe(storeUrl);
  expect(pyramid.projection).toBe('EPSG:4326');
  expect(pyramid.bands).toEqual([2, 1, 0]);
  expect(pyramid.tileGrid.getResolutions()).toEqual([60, 30]);
  expect(pyramid.tileGrid.getTileSize(0)).toEqual([4, 4]);
  expect(pyramid.tileGrid.getFullTileRange(0)).toMatchObject({ minX: 0, maxX: 1, minY: 0, maxY: 0 });
  expect(pyramid.tileGrid.getFullTileRange(1)).toMatchObject({ minX: 0, maxX: 2, minY: 0, maxY: 1 });
  expect(pyramid.attributions).toBe('<a href="https://science.nasa.gov/base-map/#july" target="_blank" rel="noopener noreferrer">NASA images by Reto Stöckli</a>'
    + ' · <a href="https://www.nasa.gov/usage/" target="_blank" rel="noopener noreferrer">NASA Images and Media Usage Guidelines</a>');
});

it('decodes a tile in STAC band order; no-data and pixels outside the level are transparent', async () => {
  const fetcher = fixture();
  vi.stubGlobal('fetch', fetcher);
  const { blueMarbleTilePixels, loadBlueMarble } = await import('../src/components/blue-marble');
  const pyramid = await loadBlueMarble(itemUrl);
  const pixels = await blueMarbleTilePixels(pyramid, 0, 1, 0);
  const pixel = (x: number, y: number) => Array.from(pixels.slice((y * 4 + x) * 4, (y * 4 + x) * 4 + 4));
  expect(pixel(0, 0)).toEqual([10, 20, 30, 255]);
  // RGB equal to the array fill value marks no data, e.g. outside the domain of a projection.
  expect(pixel(1, 0)).toEqual([0, 0, 0, 0]);
  // Level 1 is 6 x 3 pixels, so tile column 1 holds 2 columns and 3 rows.
  expect(pixel(1, 2)).toEqual([10, 20, 30, 255]);
  expect(pixel(2, 0)).toEqual([0, 0, 0, 0]);
  expect(pixel(0, 3)).toEqual([0, 0, 0, 0]);
  // The shard index and chunk are explicit ranges; Azure ignores suffix ranges.
  const ranges = fetcher.mock.calls.map(([input]) => (input as Request).headers?.get('range')).filter(Boolean);
  expect(ranges).toEqual(['bytes=0-67', 'bytes=68-115']);
});

it('retries range requests that fail in the browser cache, skipping the cache on retry', async () => {
  const inner = fixture();
  let failures = 0;
  const caches: (string | undefined)[] = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const request = input instanceof Request ? input : new Request(input);
    caches.push(request.cache);
    if (request.headers.has('range') && failures++ < 2) throw new TypeError('Failed to fetch');
    return inner(request);
  }));
  const { blueMarbleTilePixels, loadBlueMarble } = await import('../src/components/blue-marble');
  const pixels = await blueMarbleTilePixels(await loadBlueMarble(itemUrl), 0, 1, 0);
  expect(Array.from(pixels.slice(0, 4))).toEqual([10, 20, 30, 255]);
  expect(caches.filter(cache => cache === 'no-store')).toHaveLength(2);
});

it('leaves chunks missing from a shard transparent', async () => {
  vi.stubGlobal('fetch', fixture());
  const { blueMarbleTilePixels, loadBlueMarble } = await import('../src/components/blue-marble');
  const pixels = await blueMarbleTilePixels(await loadBlueMarble(itemUrl), 0, 0, 0);
  expect(pixels.every(value => value === 0)).toBe(true);
});

it('escapes metadata in the attribution and links only http(s) URLs', async () => {
  vi.stubGlobal('fetch', fixture({ acknowledgement: 'NASA <img src=x onerror=alert(1)> & "co"', license: 'javascript:alert(1)' }));
  const { loadBlueMarble } = await import('../src/components/blue-marble');
  const { attributions } = await loadBlueMarble(itemUrl);
  expect(attributions).toContain('NASA &#60;img src=x onerror=alert(1)&#62; &#38; &#34;co&#34;</a>');
  expect(attributions).not.toContain('javascript:');
  expect(attributions.endsWith(' · NASA Images and Media Usage Guidelines')).toBe(true);
});

it.each([
  [{ crs: 'EPSG:9999' }, 'unsupported CRS EPSG:9999'],
  [{ dataType: 'float32' }, 'data type float32, expected uint8'],
])('rejects stores the basemap cannot render (%j) and retries later', async (options, message) => {
  vi.stubGlobal('fetch', fixture(options));
  const { loadBlueMarble } = await import('../src/components/blue-marble');
  await expect(loadBlueMarble(itemUrl)).rejects.toThrow(message);
  vi.stubGlobal('fetch', fixture());
  await expect(loadBlueMarble(itemUrl)).resolves.toBeDefined();
});

it('chooses the Item in the view projection, else the EPSG:4326 Item', async () => {
  vi.stubGlobal('fetch', fixture());
  const { findBlueMarbleItem } = await import('../src/components/blue-marble');
  expect(await findBlueMarbleItem('EPSG:3067', collectionUrl)).toBe(item3067Url);
  expect(await findBlueMarbleItem('EPSG:4326', collectionUrl)).toBe(itemUrl);
  expect(await findBlueMarbleItem('EPSG:3857', collectionUrl)).toBe(itemUrl);
});

it('ignores Items whose projection OpenLayers does not know', async () => {
  vi.stubGlobal('fetch', fixture({ crs: 'EPSG:9999', items: [{ url: itemUrl }] }));
  const { findBlueMarbleItem } = await import('../src/components/blue-marble');
  await expect(findBlueMarbleItem('EPSG:9999', collectionUrl)).rejects.toThrow('no Item for EPSG:9999 or EPSG:4326');
});

it('serves EPSG:3067 maps from the native pyramid without reprojection', async () => {
  vi.stubGlobal('fetch', fixture());
  const { createBlueMarbleSource, findBlueMarbleItem, loadBlueMarble } = await import('../src/components/blue-marble');
  const source = createBlueMarbleSource('EPSG:3067', collectionUrl);
  expect(source.getState()).toBe('loading');
  const pyramid = await loadBlueMarble(await findBlueMarbleItem('EPSG:3067', collectionUrl));
  await vi.waitFor(() => expect(source.getState()).toBe('ready'));
  expect(source.getProjection()?.getCode()).toBe('EPSG:3067');
  expect(source.getTileGrid()).toBe(pyramid.tileGrid);
  expect(pyramid.tileGrid.getResolutions()).toEqual([262144, 131072]);
  expect(source.getAttributions()?.({} as never)).toEqual([pyramid.attributions]);
});

it('takes the EPSG:4326 pyramid for other view projections and reprojects on CPU when WebGL is unavailable', async () => {
  vi.stubGlobal('fetch', fixture());
  const painted = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
    if (contextId === 'webgl') return null;
    if (contextId !== '2d') return null;
    return {
      canvas: this,
      imageSmoothingEnabled: true,
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (imageData: { data: Uint8ClampedArray }) => { painted.set(this, new Uint8ClampedArray(imageData.data)); },
    } as unknown as RenderingContext;
  });
  const [{ createBlueMarbleSource }, { get, transform }, { default: TileState }, { default: TileGrid }] = await Promise.all([
    import('../src/components/blue-marble'),
    import('ol/proj'),
    import('ol/TileState'),
    import('ol/tilegrid/TileGrid'),
  ]);
  const source = createBlueMarbleSource('EPSG:3857', collectionUrl);
  await vi.waitFor(() => expect(source.getState()).toBe('ready'));
  expect(source.getProjection()?.getCode()).toBe('EPSG:4326');

  const mercator = get('EPSG:3857')!;
  const world = mercator.getExtent()!;
  // Use a coarse 6×6 Web Mercator target grid (60°/px) so reprojection reads level 0 (`1/rgb/c/0/0/0`) of the fixture.
  const grid = new TileGrid({
    extent: world,
    origin: [world[0]!, world[3]!],
    resolutions: [(world[2]! - world[0]!) / 6],
    tileSize: 6,
  });
  source.setTileGridForProjection(mercator, grid);
  const tc: [number, number, number] = [0, 0, 0];
  const tile = source.getTile(tc[0], tc[1], tc[2], 1, mercator)!;
  tile.load();
  await vi.waitFor(() => expect(tile.getState()).toBe(TileState.LOADED));
  const canvas = tile.getData() as HTMLCanvasElement;
  const rgba = painted.get(canvas)!;
  const extent = grid.getTileCoordExtent(tc);
  const pixelAt = (lon: number, lat: number) => {
    const [x, y] = transform([lon, lat], 'EPSG:4326', 'EPSG:3857');
    const col = Math.floor((x! - extent[0]!) / (extent[2]! - extent[0]!) * canvas.width);
    const row = Math.floor((extent[3]! - y!) / (extent[3]! - extent[1]!) * canvas.height);
    const idx = (row * canvas.width + col) * 4;
    return Array.from(rgba.slice(idx, idx + 4));
  };
  // Premultiplied-alpha bilinear interpolation keeps RGB at [10, 20, 30] even adjacent to transparent fill pixels.
  const sampled = pixelAt(90, 45);
  expect(sampled.slice(0, 3)).toEqual([10, 20, 30]);
  expect(sampled[3]).toBeGreaterThan(0);
  // Missing chunk (0, 0, 0) covering lon [-180..60] stays transparent.
  expect(pixelAt(-90, 45)).toEqual([0, 0, 0, 0]);
  source.dispose();
});

it('marks the source as failed when the metadata cannot be read', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 404 })));
  const { createBlueMarbleSource } = await import('../src/components/blue-marble');
  const source = createBlueMarbleSource('EPSG:4326', collectionUrl);
  await vi.waitFor(() => expect(source.getState()).toBe('error'));
});
import { afterEach, expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { fromUrl } from 'geotiff';
import { openCOGRaster } from '../src/viewer/cog-source';
import { inspectNetCDFFeature, rasterAssets, rasterAxes } from '../src/viewer/netcdf-source';
import { createRasterProbe, createRasterTileSource, rasterOverviewFrame } from '../src/viewer/raster-tiles';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import '../src/catalog/spatial';

vi.mock('geotiff', () => ({ fromUrl: vi.fn() }));
afterEach(() => vi.restoreAllMocks());

function image(size: number, overview = false) {
  return {
    isTiled: true, getGeoKeys: () => ({ ProjectedCSTypeGeoKey: 3067 }),
    getOrigin: () => [500000, 7000000], getResolution: () => [16, -16],
    getFileDirectory: () => ({ hasTag: () => false, getValue: () => overview ? 1 : 0 }),
    getGDALMetadata: async () => ({ SCALE: '2', OFFSET: '1', UNITTYPE: 'kg' }),
    getWidth: () => size, getHeight: () => size, getTileWidth: () => 2, getTileHeight: () => 2,
    getSamplesPerPixel: () => 1, getGDALNoData: () => -9999,
    readRasters: vi.fn(async () => new Int16Array([0, 10, -9999, 20])),
  };
}

it('reads only a requested overview tile, applies native packing and nodata, and disables full downloads', async () => {
  const images = [image(4), image(2, true)];
  vi.mocked(fromUrl).mockResolvedValue({ getImage: async (index = 0) => images[index], getImageCount: async () => 2 } as unknown as Awaited<ReturnType<typeof fromUrl>>);
  const file = await openCOGRaster('https://example.org/data.tif');
  expect(fromUrl).toHaveBeenCalledWith('https://example.org/data.tif', expect.objectContaining({ allowFullFile: false, cacheSize: 128 }), expect.any(AbortSignal));
  expect(images[0]!.readRasters).not.toHaveBeenCalled();
  expect(file.info.projection).toBe('EPSG:3067');
  expect(file.info.overviews?.[0]?.coords[0]?.values).toEqual(new Float64Array([500016, 500048]));
  const tile = await file.readChunk('band_1', [0, 0], 1);
  expect(tile).toEqual({ values: new Float64Array([1, 21, NaN, 41]), shape: [2, 2], origin: [0, 0] });
  expect(images[1]!.readRasters).toHaveBeenCalledWith(expect.objectContaining({ window: [0, 0, 2, 2], interleave: true }));
  expect(images[0]!.readRasters).not.toHaveBeenCalled();
  await expect(file.readChunk('band_1', [1, 0], 1)).rejects.toThrow('outside raster');
  file.dispose();
  expect(vi.mocked(fromUrl).mock.calls.at(-1)?.[2]?.aborted).toBe(true);
  // Declared missing values (CF-style missing_value in cube:variables) are masked like the native nodata, before scaling.
  const declared = await openCOGRaster('https://example.org/data.tif', [10]);
  expect((await declared.readChunk('band_1', [0, 0], 1)).values).toEqual(new Float64Array([1, NaN, NaN, 41]));
  declared.dispose();
  // An overview without GDAL metadata inherits the full-resolution packing; one declaring its own uses it.
  images[1] = { ...image(2, true), getGDALMetadata: async () => null } as typeof images[1];
  const inherited = await openCOGRaster('https://example.org/data.tif');
  expect((await inherited.readChunk('band_1', [0, 0], 1)).values).toEqual(new Float64Array([1, 21, NaN, 41]));
  inherited.dispose();
  images[1] = { ...image(2, true), getGDALMetadata: async () => ({ SCALE: '3' }) } as typeof images[1];
  const own = await openCOGRaster('https://example.org/data.tif');
  expect((await own.readChunk('band_1', [0, 0], 1)).values).toEqual(new Float64Array([1, 31, NaN, 61]));
  own.dispose();
  // Float32 nodata values follow GDAL's GDALAdjustNoDataCloseToFloatMax + static_cast<float> round-trip.
  const float32Image = {
    ...image(2),
    getGDALMetadata: async () => null,
    getGDALNoData: () => -3.4028235e+38,
    readRasters: vi.fn(async () => new Float32Array([-3.4028234663852886e+38, Math.fround(-9999.9), 1.5, 2.5])),
  };
  vi.mocked(fromUrl).mockResolvedValue({ getImage: async () => float32Image, getImageCount: async () => 1 } as unknown as Awaited<ReturnType<typeof fromUrl>>);
  const float32Cog = await openCOGRaster('https://example.org/float32.tif', [-9999.9]);
  expect((await float32Cog.readChunk('band_1', [0, 0])).values).toEqual(new Float32Array([NaN, NaN, 1.5, 2.5]));
  float32Cog.dispose();
});

it.each(['crs-user', 'crs-geocentric', 'linear-units', 'rotation', 'mask', 'bands', 'strips'])('rejects unsupported %s instead of misrepresenting data', async kind => {
  const native = image(4) as Record<string, unknown>;
  if (kind === 'crs-user') native.getGeoKeys = () => ({ ProjectedCSTypeGeoKey: 32767 });
  if (kind === 'crs-geocentric') native.getGeoKeys = () => ({ GTModelTypeGeoKey: 3, GeocentricCSTypeGeoKey: 4978 });
  if (kind === 'linear-units') native.getGeoKeys = () => ({ ProjectedCSTypeGeoKey: 3067, ProjLinearUnitsGeoKey: 9002 });
  if (kind === 'rotation') native.getFileDirectory = () => ({ hasTag: () => true, getValue: () => 0 });
  if (kind === 'mask') native.getFileDirectory = () => ({ hasTag: () => false, getValue: () => 4 });
  if (kind === 'bands') native.getSamplesPerPixel = () => 2;
  if (kind === 'strips') native.isTiled = false;
  vi.mocked(fromUrl).mockResolvedValue({ getImage: async () => native, getImageCount: async () => 1 } as unknown as Awaited<ReturnType<typeof fromUrl>>);
  await expect(openCOGRaster('https://example.org/data.tif')).rejects.toThrow(/GeoTIFF/);
  expect((native.readRasters as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
});

it('supports projected and geographic ETRS89 GeoTIFFs (EPSG:3035, EPSG:4258) and reports storage/runtime dtypes', async () => {
  const laea = {
    ...image(4),
    getGeoKeys: () => ({ ProjectedCSTypeGeoKey: 3035 }),
    getSampleFormat: () => 2,
    getBitsPerSample: () => 16,
  };
  vi.mocked(fromUrl).mockResolvedValue({ getImage: async () => laea, getImageCount: async () => 1 } as unknown as Awaited<ReturnType<typeof fromUrl>>);
  const projected = await openCOGRaster('https://example.org/laea.tif');
  expect(projected.info.projection).toBe('EPSG:3035');
  expect(projected.info.coords.map(c => c.attrs.units)).toEqual(['m', 'm']);
  expect(projected.info.variables[0]).toMatchObject({ crs: 'EPSG:3035', storageDtype: 'int16', dtype: 'float64' });
  projected.dispose();

  const geogEtrs = {
    ...image(2),
    getGeoKeys: () => ({ GTModelTypeGeoKey: 2, GeographicTypeGeoKey: 4258 }),
    getOrigin: () => [20, 65],
    getResolution: () => [0.5, -0.5],
    getGDALMetadata: async () => null,
    getSampleFormat: () => 3,
    getBitsPerSample: () => 32,
  };
  vi.mocked(fromUrl).mockResolvedValue({ getImage: async () => geogEtrs, getImageCount: async () => 1 } as unknown as Awaited<ReturnType<typeof fromUrl>>);
  const geographic = await openCOGRaster('https://example.org/etrs-geog.tif');
  expect(geographic.info.projection).toBe('EPSG:4258');
  expect(geographic.info.coords.map(c => c.attrs.units)).toEqual(['degrees_east', 'degrees_north']);
  expect(geographic.info.variables[0]).toMatchObject({ crs: 'EPSG:4258', storageDtype: 'float32', dtype: 'float32' });
  geographic.dispose();
});

const level = (size: number, step: number): NetCDFInfo => ({
  projection: 'EPSG:3067',
  coords: [
    { name: 'x', dim: 'x', values: Float64Array.from({ length: size }, (_, i) => 500000 + (i + 0.5) * step), attrs: { axis: 'X', units: 'm' } },
    { name: 'y', dim: 'y', values: Float64Array.from({ length: size }, (_, i) => 7000000 - (i + 0.5) * step), attrs: { axis: 'Y', units: 'm' } },
  ],
  variables: [{ name: 'band_1', dims: ['y', 'x'], shape: [size, size], chunks: [2, 2], nativeChunks: true, attrs: {} }],
});

it('preserves declared band semantics for computation and rejects conflicting native units', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const feature = new DataFeature(new STACFeature({ id: 'declared', sourceHref: 'https://example.org/item.json',
    properties: { datetime: '2017-01-01T00:00:00Z' },
    assets: { data: { href: 'data.tif', type: 'image/tiff', roles: ['data'],
      'cube:variables': { band_1: { type: 'data', dimensions: ['y', 'x'], unit: 'kg', description: 'Declared measurement' } } } } }));
  const info = level(4, 16);
  const client = { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() };
  const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
  expect(source.variables[0]?.metadata).toMatchObject({ unit: 'kg', description: 'Declared measurement' });
  expect((await source.frame('data::band_1', 0))?.variable.attrs.units).toBe('kg');
  info.variables = info.variables.map(variable => ({ ...variable, attrs: { units: 'g' } }));
  await expect(inspectNetCDFFeature(feature, href => href, client, vi.fn())).rejects.toThrow('Conflicting GeoTIFF units');
});

it('recovers COG metadata without mutation and builds a native pyramid', async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const raw = { id: 'stock_2017', collection: 'stock', sourceHref: 'https://example.org/item.json',
    properties: { datetime: '2017-01-01T00:00:00Z' }, assets: {
      stock_tiff: { href: 'https://data.example.org/public.tif', type: 'image/tiff; application=geotiff', roles: ['data'] },
    } };
  const before = JSON.stringify(raw);
  const feature = new DataFeature(new STACFeature(raw));
  const info = { ...level(4, 16), overviews: [level(2, 32)] };
  const client = { open: vi.fn(async () => info), chunk: vi.fn(async () => ({ values: new Float64Array([1, 2, 3, 4]), shape: [2, 2], origin: [0, 0] })), dispose: vi.fn() };
  expect(rasterAssets(feature)).toHaveLength(1);
  const source = await inspectNetCDFFeature(feature, href => href.replace('https://data.example.org', 'https://proxy.example.org'), client, vi.fn());
  expect(client.open).toHaveBeenCalledWith('https://proxy.example.org/public.tif', { format: 'geotiff' });
  expect(source.rewrites).toHaveLength(1);
  expect(source.variables.map(variable => variable.name)).toEqual(['stock_tiff::band_1']);
  expect(source.rewrittenAssets.stock_tiff).toMatchObject({ 'cube:dimensions': { x: { reference_system: 3067 }, y: { reference_system: 3067 } } });
  expect(JSON.stringify(raw)).toBe(before);
  const frame = (await source.frame(source.variables[0]!.name, Date.UTC(2017, 0, 1)))!;
  expect(rasterAxes(info, info.variables[0]!)).toEqual({ x: 1, y: 0, time: -1 });
  const tiles = createRasterTileSource({ id: 'cog', frame, maximum: 100 }, vi.fn());
  expect(tiles.getProjection()?.getCode()).toBe('EPSG:3067');
  expect(tiles.getTileGrid()?.getResolutions()).toEqual([32, 16]);
  expect(tiles.getTileGrid()?.getExtent()).toEqual([500000, 6999936, 500064, 7000000]);
  const { get, transformExtent } = await import('ol/proj');
  // Native views use the source grid; reprojected views use cached 512 px target grids limited to the source detail.
  expect(tiles.getTileGridForProjection(get('EPSG:3067')!)).toBe(tiles.getTileGrid());
  const mercator = tiles.getTileGridForProjection(get('EPSG:3857')!);
  expect(mercator.getTileSize(0)).toBe(512);
  expect(mercator.getMaxZoom()).toBe(Math.ceil(Math.log2(2 * 20037508.342789244 / 512 / 16)) + 1);
  expect(tiles.getTileGridForProjection(get('EPSG:3857')!)).toBe(mercator);
  // Read estimates: the level OpenLayers picks for the view times the tiles covering it, here 2 × 2 cells of 4 bytes each.
  const extent = [500000, 6999936, 500064, 7000000];
  expect(tiles.viewReadBytes(extent, 'EPSG:3067', 16)).toBe(4 * 16);
  expect(tiles.viewReadBytes(extent, 'EPSG:3067', 32)).toBe(16);
  expect(tiles.viewReadBytes([0, 0, 10, 10], 'EPSG:3067', 16)).toBe(0);
  expect(tiles.viewReadBytes(transformExtent(extent, 'EPSG:3067', 'EPSG:3857'), 'EPSG:3857', 32)).toBeGreaterThan(0);
  await rasterOverviewFrame(frame, 1).client.chunk(frame.asset.href, 'band_1', [0, 0]);
  expect(client.chunk).toHaveBeenLastCalledWith(frame.asset.href, 'band_1', [0, 0], 1);
  const { transform } = await import('ol/proj');
  const point = transform([500008, 6999992], 'EPSG:3067', 'EPSG:4326');
  expect(await createRasterProbe(frame)(point)).toBe(1);
  expect(client.chunk).toHaveBeenLastCalledWith(frame.asset.href, 'band_1', [0, 0]);
  tiles.dispose();
});

it('reprojects geographic rasters onto 512 px ETRS-TM35FIN target tiles at every zoom', async () => {
  const { get } = await import('ol/proj');
  const coord = (name: string, values: number[]) => ({ name, dim: name, values: Float64Array.from(values), attrs: {} });
  const frame = { info: { coords: [coord('lat', [60, 61]), coord('lon', [20, 21, 22])], variables: [] },
    variable: { name: 'flux', dims: ['lat', 'lon'], shape: [2, 3], chunks: [2, 3], attrs: {} }, axes: { x: 1, y: 0, time: -1 },
    timeIndex: 0, times: [], asset: { href: 'flux.nc' }, client: { chunk: vi.fn() } } as unknown as Parameters<typeof createRasterTileSource>[0]['frame'];
  const tiles = createRasterTileSource({ id: 'flux', frame, maximum: 1 }, vi.fn());
  const grid = tiles.getTileGridForProjection(get('EPSG:3067')!);
  expect(grid.getTileSize(0)).toBe(512);
  expect(grid.getMaxZoom()).toBe(42);
  expect(tiles.getTileGridForProjection(get('EPSG:4326')!)).toBe(tiles.getTileGrid());
  tiles.dispose();
});

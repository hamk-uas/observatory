import { afterEach, expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { fromUrl } from 'geotiff';
import { asImageLike } from 'ol/DataTile';
import TileState from 'ol/TileState';
import { openCOGRaster } from '../src/viewer/cog-source';
import { CpuFallbackDataTileSource, hasWebGLReprojection, setWebGLReprojectionForTest } from '../src/viewer/cpu-reproj';
import { inspectNetCDFFeature, rasterAssets, rasterAxes } from '../src/viewer/netcdf-source';
import { createRasterProbe, createRasterTileSource, rasterColors, rasterOverviewFrame, rasterOverviewLevelForView } from '../src/viewer/raster-tiles';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import '../src/catalog/spatial';

vi.mock('geotiff', () => ({ fromUrl: vi.fn() }));
afterEach(() => {
  setWebGLReprojectionForTest(undefined);
  vi.restoreAllMocks();
});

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

function stubSoftwareCanvas2D() {
  const painted = new WeakMap<HTMLCanvasElement, Uint8ClampedArray>();
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, contextId: string) {
    if (contextId === 'webgl') return null;
    if (contextId !== '2d') return null;
    return {
      canvas: this,
      imageSmoothingEnabled: true,
      createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
      putImageData: (imageData: { data: Uint8ClampedArray }) => { painted.set(this, new Uint8ClampedArray(imageData.data)); },
      drawImage: () => {},
    } as unknown as RenderingContext;
  });
  return painted;
}

it('falls back to CPU reprojection when WebGL is unavailable, preserving cell colours, transparency and seam-free coverage', async () => {
  const painted = stubSoftwareCanvas2D();
  expect(hasWebGLReprojection()).toBe(false);
  const { get, transform } = await import('ol/proj');
  const coord = (name: string, values: number[]) => ({ name, dim: name, values: Float64Array.from(values), attrs: {} });
  // 4×4 grid over [20..28, 60..68] split into four 2×2 chunks; NE quadrant is NaN (transparent), others clip/centre.
  const gridValues = [
    [-2, -2, NaN, NaN],
    [-2, -2, NaN, NaN],
    [0, 0, 2, 2],
    [0, 0, 2, 2],
  ];
  const chunk = vi.fn(async (_href: string, _name: string, [rowChunk, colChunk]: readonly number[]) => {
    const r0 = rowChunk! * 2, c0 = colChunk! * 2;
    return {
      origin: [r0, c0],
      shape: [2, 2],
      values: Float32Array.from([
        gridValues[r0]![c0]!, gridValues[r0]![c0 + 1]!,
        gridValues[r0 + 1]![c0]!, gridValues[r0 + 1]![c0 + 1]!,
      ]),
    };
  });
  const frame = {
    info: { coords: [coord('lat', [61, 63, 65, 67]), coord('lon', [21, 23, 25, 27])], variables: [] },
    variable: { name: 'flux', dims: ['lat', 'lon'], shape: [4, 4], chunks: [2, 2], attrs: {} },
    axes: { x: 1, y: 0, time: -1 },
    timeIndex: 0, times: [], asset: { href: 'flux.nc' }, client: { chunk },
  } as unknown as Parameters<typeof createRasterTileSource>[0]['frame'];

  const onError = vi.fn();
  const tiles = createRasterTileSource({ id: 'flux', frame, maximum: 1 }, onError);
  const proj3067 = get('EPSG:3067')!;
  const targetGrid = tiles.getTileGridForProjection(proj3067);
  const z = 3;
  const center3067 = transform([24, 64], 'EPSG:4326', 'EPSG:3067');
  const tileCoord = targetGrid.getTileCoordForCoordAndZ(center3067, z);
  const tile = tiles.getTile(tileCoord[0], tileCoord[1], tileCoord[2], 1, proj3067)!;
  tile.load();
  await vi.waitFor(() => expect(tile.getState()).toBe(TileState.LOADED));
  expect(onError).not.toHaveBeenCalled();

  const canvas = asImageLike(tile.getData()) as HTMLCanvasElement;
  expect(canvas).toBeInstanceOf(HTMLCanvasElement);
  expect(canvas.width).toBe(512);
  expect(canvas.height).toBe(512);
  const rgba = painted.get(canvas)!;
  const extent = targetGrid.getTileCoordExtent(tileCoord);
  const pixelAtLonLat = (lon: number, lat: number) => {
    const [x, y] = transform([lon, lat], 'EPSG:4326', 'EPSG:3067');
    const col = Math.floor((x! - extent[0]!) / (extent[2]! - extent[0]!) * 512);
    const row = Math.floor((extent[3]! - y!) / (extent[3]! - extent[1]!) * 512);
    const offset = (row * 512 + col) * 4;
    return Array.from(rgba.slice(offset, offset + 4));
  };

  expect(pixelAtLonLat(22, 62)).toEqual([...rasterColors.clipBelow, 255]);
  expect(pixelAtLonLat(22, 66)).toEqual([...rasterColors.centre, 255]);
  expect(pixelAtLonLat(26, 66)).toEqual([...rasterColors.clipAbove, 255]);
  expect(pixelAtLonLat(26, 62)).toEqual([0, 0, 0, 0]);
  expect(pixelAtLonLat(18, 64)).toEqual([0, 0, 0, 0]);

  // Every target pixel inside a solid finite quadrant must be opaque (no hairline gaps across triangle edges).
  for (let lat = 64.2; lat <= 67.8; lat += 0.3) {
    for (let lon = 20.2; lon <= 27.8; lon += 0.3) {
      expect(pixelAtLonLat(lon, lat)[3]).toBe(255);
    }
  }

  tile.release();
  expect(tile.getState()).toBe(TileState.EMPTY);
  expect(canvas.width).toBe(1);
  tiles.dispose();
});

it('uses WebGL reprojection when a complete WebGL framebuffer is available and CPU reprojection across the antimeridian otherwise', async () => {
  const { get, transform } = await import('ol/proj');
  const { registerProj4Definitions } = await import('../src/catalog/spatial');
  registerProj4Definitions({ 'EPSG:3832': '+proj=merc +lon_0=150 +k=1 +x_0=0 +y_0=0 +datum=WGS84 +units=m +no_defs +type=crs' });

  // Probe sees a functional WebGL framebuffer -> delegates to OpenLayers' native ReprojDataTile.
  setWebGLReprojectionForTest(undefined);
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(function (this: HTMLCanvasElement, id: string) {
    if (id !== 'webgl') return null;
    return {
      RGBA: 0x1908, UNSIGNED_BYTE: 0x1401, TEXTURE_2D: 0x0de1, FRAMEBUFFER: 0x8d40,
      COLOR_ATTACHMENT0: 0x8ce0, FRAMEBUFFER_COMPLETE: 0x8cd5, MAX_TEXTURE_SIZE: 0x0d33, NO_ERROR: 0,
      isContextLost: () => false,
      getParameter: () => 4096,
      createTexture: () => ({}),
      createFramebuffer: () => ({}),
      bindTexture: () => {},
      texImage2D: () => {},
      bindFramebuffer: () => {},
      framebufferTexture2D: () => {},
      checkFramebufferStatus: () => 0x8cd5,
      getError: () => 0,
      deleteFramebuffer: () => {},
      deleteTexture: () => {},
      getExtension: () => ({ loseContext: () => {} }),
    } as unknown as RenderingContext;
  });
  expect(hasWebGLReprojection()).toBe(true);
  const glSource = new CpuFallbackDataTileSource({
    projection: 'EPSG:4326',
    wrapX: true,
    loader: async () => new Uint8ClampedArray([10, 20, 30, 255]),
  });
  const glTile = glSource.getTile(1, 0, 0, 1, get('EPSG:3857')!)!;
  expect(glTile.constructor.name).toBe('ReprojDataTile');
  glSource.dispose();

  // Disable WebGL and reproject an antimeridian-wrapping EPSG:4326 source into Pacific-centred EPSG:3832.
  setWebGLReprojectionForTest(false);
  const TileGrid = (await import('ol/tilegrid/TileGrid')).default;
  const cpuSource = new CpuFallbackDataTileSource({
    projection: 'EPSG:4326',
    wrapX: true,
    tileSize: [2, 1],
    tileGrid: new TileGrid({ extent: [-180, -60, 180, 60], origin: [-180, 60], resolutions: [180], tileSize: [2, 1] }),
    loader: async () => new Uint8ClampedArray([
      200, 10, 20, 255, // [-180, 0] western hemisphere
      20, 180, 40, 255, // [0, 180] eastern hemisphere
    ]),
  });
  const proj3832 = get('EPSG:3832')!;
  proj3832.setExtent([-20037508.342789244, -20037508.342789244, 20037508.342789244, 20037508.342789244]);
  const targetGrid = cpuSource.getTileGridForProjection(proj3832);
  const tc: [number, number, number] = [0, 0, 0];
  const cpuTile = cpuSource.getTile(tc[0], tc[1], tc[2], 1, proj3832)!;
  cpuTile.load();
  await vi.waitFor(() => expect(cpuTile.getState()).toBe(TileState.LOADED));
  const out = cpuTile.getData() as Uint8ClampedArray;
  const outSize = cpuTile.getSize();
  const extent = targetGrid.getTileCoordExtent(tc);
  const sampleAt = (lon: number, lat: number) => {
    const [x, y] = transform([lon, lat], 'EPSG:4326', 'EPSG:3832');
    const col = Math.floor((x! - extent[0]!) / (extent[2]! - extent[0]!) * outSize[0]);
    const row = Math.floor((extent[3]! - y!) / (extent[3]! - extent[1]!) * outSize[1]);
    const idx = (row * outSize[0] + col) * 4;
    return Array.from(out.slice(idx, idx + 4));
  };
  expect(sampleAt(175, 0)).toEqual([20, 180, 40, 255]);
  expect(sampleAt(-175, 0)).toEqual([200, 10, 20, 255]);
  cpuSource.dispose();
});

it('selects the multiscale overview level matching the view zoom in both native EPSG:4326 and reprojected EPSG:3857', async () => {
  const { transform } = await import('ol/proj');
  const makeLevelInfo = (res: number, height: number, width: number): NetCDFInfo => ({
    projection: 'EPSG:4326',
    gridStep: [res, res],
    coords: [
      { name: 'latitude', dim: 'latitude', values: Float64Array.from({ length: height }, (_, i) => 50 + (i + 0.5) * res), attrs: { standard_name: 'latitude', units: 'degrees_north' } },
      { name: 'longitude', dim: 'longitude', values: Float64Array.from({ length: width }, (_, i) => -180 + (i + 0.5) * res), attrs: { standard_name: 'longitude', units: 'degrees_east' } },
    ],
    variables: [{ name: 'ch4', dims: ['latitude', 'longitude'], shape: [height, width], chunks: [Math.min(height, 400), Math.min(width, 600)], nativeChunks: true, attrs: { units: 'ppbv' } }],
  });
  const base = makeLevelInfo(0.05, 800, 7200);
  const info: NetCDFInfo = {
    ...base,
    overviews: [
      makeLevelInfo(0.1, 400, 3600),
      makeLevelInfo(0.2, 200, 1800),
      makeLevelInfo(0.4, 100, 900),
    ],
  };
  const frame = {
    info,
    variable: info.variables[0]!,
    axes: { x: 1, y: 0, time: -1 },
    timeIndex: 0,
    times: [],
    asset: { href: 'https://example.org/ms.zarr', key: 'data', start: 0, end: 1, metadata: {} },
    selection: 'data::ch4',
    client: { chunk: vi.fn(), open: vi.fn(), dispose: vi.fn() },
  } as unknown as Parameters<typeof rasterOverviewLevelForView>[0];

  // Native EPSG:4326: coarse zoom -> level 3 (0.4°), medium -> level 1 (0.1°), fine -> level 0 (0.05°).
  expect(rasterOverviewLevelForView(frame, [25, 65], 'EPSG:4326', 0.45)).toBe(3);
  expect(rasterOverviewLevelForView(frame, [25, 65], 'EPSG:4326', 0.21)).toBe(2);
  expect(rasterOverviewLevelForView(frame, [25, 65], 'EPSG:4326', 0.1)).toBe(1);
  expect(rasterOverviewLevelForView(frame, [25, 65], 'EPSG:4326', 0.03)).toBe(0);

  // Reprojected EPSG:3857 at 65°N: world zoom (z=0) uses coarsest level 3, hemisphere zoom (z=1, stretched 2.5× in Web Mercator latitude) uses level 1, zoomed-in view uses finest level 0.
  const pt3857 = transform([25, 65], 'EPSG:4326', 'EPSG:3857');
  expect(rasterOverviewLevelForView(frame, pt3857, 'EPSG:3857', 78_000)).toBe(3);
  expect(rasterOverviewLevelForView(frame, pt3857, 'EPSG:3857', 40_000)).toBe(1);
  expect(rasterOverviewLevelForView(frame, pt3857, 'EPSG:3857', 500)).toBe(0);
});



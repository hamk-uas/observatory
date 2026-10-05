// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openZarrRaster } from '../src/viewer/zarr-source';
import { tropomiDisplayDefaults, tropomiZarrRewrite } from '../src/viewer/tropomi-metadata';

afterEach(() => vi.unstubAllGlobals());

function fixture(tropomi = false, curvilinear = false, duplicateDates = false, consolidated = false, dateMismatch = false) {
  const files = new Map<string, Uint8Array>();
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const array = (name: string, shape: number[], chunks: number[], values: number[], dims?: string[], attributes = {}) => {
    files.set(`${name}/zarr.json`, json({ zarr_format: 3, node_type: 'array', shape, data_type: 'float64', fill_value: 'NaN',
      chunk_grid: { name: 'regular', configuration: { chunk_shape: chunks } }, chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      codecs: [{ name: 'bytes', configuration: { endian: 'little' } }], ...(dims ? { dimension_names: dims } : {}), attributes }));
    files.set(`${name}/c/${shape.map(() => 0).join('/')}`, new Uint8Array(new Float64Array(values).buffer));
  };
  files.set('zarr.json', json({ zarr_format: 3, node_type: 'group', attributes: {} }));
  if (tropomi) {
    array('flux', [2, 2, 3], [2, 2, 4], [1, 2, 3, 999, 4, 5, 6, 999, 7, 8, 9, 999, 10, 11, 12, 999]);
    array('date', [dateMismatch ? 3 : 2, 3], [3, 3], [2020, 2, 28, 2020, 2, duplicateDates ? 28 : 29, 2020, 3, 1]);
    array('latitude', [1, 2, 3], [1, 2, 3], [60, 60, curvilinear ? 61 : 60, 61, 61, 61]);
    array('longitude', [1, 2, 3], [1, 2, 3], [24, 25, 26, 24, 25, 26]);
  } else {
    array('flux', [2, 2, 3], [2, 2, 4], [1, 2, 3, 999, 4, -999, 6, 999, 7, 8, 9, 999, 10, 11, 12, 999], ['time', 'lat', 'lon'], { units: 'K', _FillValue: -999, scale_factor: 2, add_offset: 10 });
    array('time', [2], [2], [0, 1], ['time'], { units: 'days since 2020-02-28', bounds: 'time_bounds' });
    array('time_bounds', [2, 2], [2, 2], [0, 1, 1, 2], ['time', 'nv']);
    array('lat', [2], [2], [60, 61], ['lat'], { units: 'degrees_north' });
    array('lon', [3], [3], [24, 25, 26], ['lon'], { units: 'degrees_east' });
  }
  if (consolidated) files.set('zarr.json', json({ zarr_format: 3, node_type: 'group', attributes: {},
    consolidated_metadata: { kind: 'inline', must_understand: false, metadata: Object.fromEntries([...files].filter(([path]) => path !== 'zarr.json' && path.endsWith('/zarr.json'))
      .map(([path, bytes]) => [path.replace('/zarr.json', ''), JSON.parse(new TextDecoder().decode(bytes))])) } }));
  const fetch = vi.fn(async (input: Request) => {
    const value = files.get(new URL(input.url).pathname.replace('/store/', ''));
    return value ? new Response(value.slice().buffer) : new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const grids = [
  { product: 'ch4', variable: 'CH4_column_volume_mixing_ratio_dry_air', height: 800, width: 7200, ranges: [[1500, 2100], [0, 15]], counts: [244, 365, 366, 364, 332, 334, 366, 365, 274] },
  { product: 'co', variable: 'CO_column_number_density', height: 160, width: 1440, ranges: [[0, 5], [0, 0.5]], counts: [245, 365, 366, 365, 365, 365, 366, 365, 274] },
  { product: 'no2', variable: 'tropospheric_NO2_column_number_density', height: 800, width: 7200, ranges: [[-3, 10], [0, 3]], counts: [303, 365, 366, 365, 365, 365, 366, 365, 267] },
  { product: 'sif', variable: 'solar_induced_fluorescence', height: 800, width: 3600, ranges: [[-2, 5], [0, 1]], counts: [246, 365, 366, 365, 365, 363, 363, 365, 273] },
];
const nativeHref = (product: string, year: number) => `https://arctic-tropomi-${product}-l3.lake.fmi.fi/arctic_tropomi_${product}_l3_${year}.zarr`;

function metadataFixture(grid: typeof grids[number], frames: number, rows = frames, attributes = {}, dateRows?: number[]) {
  const files = new Map<string, unknown>();
  files.set('zarr.json', { zarr_format: 3, node_type: 'group', attributes });
  const array = (shape: number[], data_type: string) => ({
    zarr_format: 3, node_type: 'array', shape, data_type, attributes: {},
    fill_value: 0, chunk_grid: { name: 'regular', configuration: { chunk_shape: shape } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } }, codecs: [{ name: 'bytes', configuration: { endian: 'little' } }]
  });
  for (const name of [grid.variable, `${grid.variable}_uncertainty`]) files.set(`${name}/zarr.json`, array([frames, grid.height, grid.width], 'float32'));
  files.set('date/zarr.json', array([rows, 3], 'float64'));
  const fetch = vi.fn(async (request: Request) => {
    const path = new URL(request.url).pathname.split('.zarr/')[1]!;
    if (path === 'date/c/0/0') {
      const year = Number(/_(\d{4})\.zarr/.exec(request.url)![1]);
      const values = dateRows ?? Array.from({ length: rows }, (_, index) => {
        const date = new Date(Date.UTC(year, 0, index + 1));
        return [date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate()];
      }).flat();
      return new Response(new Float64Array(values).buffer);
    }
    const value = files.get(path);
    return value ? new Response(JSON.stringify(value)) : new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

describe('verified TROPOMI metadata rewrites', () => {
  it.each(grids)('generates the $product grid without spatial chunks while reading native dates for every valid year', async grid => {
    for (let year = 2018; year <= 2026; year++) {
      if (grid.product === 'no2' && year === 2018) continue;
      const frames = grid.counts[year - 2018]!;
      const fetch = metadataFixture(grid, frames);
      const file = await openZarrRaster(nativeHref(grid.product, year), { tropomi: true, variables: [grid.variable, `${grid.variable}_uncertainty`] });
      const [time, lat, lon] = file.info.coords.map(coord => coord.values);
      expect(time).toHaveLength(frames);
      expect(lat).toHaveLength(grid.height);
      expect(lon).toHaveLength(grid.width);
      expect(lat![0]).toBeCloseTo(50 + 20 / grid.height, 10);
      expect(lat!.at(-1)).toBeCloseTo(90 - 20 / grid.height, 10);
      expect(lon![0]).toBeCloseTo(-180 + 180 / grid.width, 10);
      expect(lon!.at(-1)).toBeCloseTo(180 - 180 / grid.width, 10);
      expect(file.info.rewrites?.[0]?.diff).toContain('"spatial:registration": "pixel"');
      expect(file.info.rewrites?.[0]?.target).toBe('Zarr');
      expect(fetch).toHaveBeenCalledTimes(5);
      expect(fetch.mock.calls.every(([request]) => !/\/(latitude|longitude)\//.test(request.url))).toBe(true);
      expect(fetch.mock.calls.filter(([request]) => request.url.includes('/c/')).map(([request]) => request.url)).toEqual([`${nativeHref(grid.product, year)}/date/c/0/0`]);
      file.dispose();
    }
  });

  it.each(grids)('stores independent measurement and uncertainty display defaults for $product', grid => {
    expect(tropomiDisplayDefaults(grid.variable)).toEqual({ 'viewer:color-scale': 'sequential', 'viewer:color-range': grid.ranges[0] });
    expect(tropomiDisplayDefaults(`${grid.variable}_uncertainty`)).toEqual({ 'viewer:color-scale': 'sequential', 'viewer:color-range': grid.ranges[1] });
  });

  it('does not apply a grid rewrite to unverified stores', () => {
    expect(tropomiZarrRewrite(nativeHref('ch4', 2027))).toBeUndefined();
    expect(tropomiZarrRewrite(nativeHref('ch4', 2020).replace('.lake.fmi.fi', '.example.org'))).toBeUndefined();
  });

  it('preserves native date gaps and frame indices rather than interpolating dates', async () => {
    const grid = grids[0]!;
    const fetch = metadataFixture(grid, 2, 2, {}, [2026, 10, 2, 2026, 10, 4]);
    const file = await openZarrRaster(nativeHref('ch4', 2026), { tropomi: true, variables: [grid.variable] });
    expect(Array.from(file.info.coords[0]!.values)).toEqual([Date.UTC(2026, 9, 2), Date.UTC(2026, 9, 4)]);
    expect(fetch.mock.calls.some(([request]) => request.url.endsWith('/date/c/0/0'))).toBe(true);
    expect(fetch.mock.calls.some(([request]) => /\/(latitude|longitude)\//.test(request.url))).toBe(false);
    expect(file.info.rewrites?.[0]?.message).toContain('validated native date chunks');
  });

  it('rejects NO2 2018 from its mismatched native shapes without inventing dates or fetching chunks', async () => {
    const grid = grids[2]!;
    const fetch = metadataFixture(grid, 303, 304);
    await expect(openZarrRaster(nativeHref('no2', 2018), { tropomi: true, variables: [grid.variable] })).rejects.toThrow('304 date rows but tropospheric_NO2_column_number_density has 303 frames');
    expect(fetch.mock.calls.every(([request]) => request.url.endsWith('/zarr.json'))).toBe(true);
  });

  it('rejects changed spatial shapes and conflicting published grid metadata', async () => {
    const grid = grids[0]!;
    metadataFixture({ ...grid, width: 100 }, 366);
    await expect(openZarrRaster(nativeHref('ch4', 2020), { tropomi: true, variables: [grid.variable] })).rejects.toThrow('disagree with the verified TROPOMI grid');
    metadataFixture(grid, 366, 366, { 'proj:code': 'EPSG:3067' });
    await expect(openZarrRaster(nativeHref('ch4', 2020), { tropomi: true, variables: [grid.variable] })).rejects.toThrow('Native proj:code conflicts');
  });

  it('reuses retained metadata on reopen without fetching dates, and lazily verifies the requested array', async () => {
    const grid = grids[0]!;
    const fetch = metadataFixture(grid, 366);
    const options = { tropomi: true, variables: [grid.variable] };
    const original = await openZarrRaster(nativeHref('ch4', 2020), options);
    original.dispose();
    fetch.mockClear();
    const reopened = await openZarrRaster(nativeHref('ch4', 2020), options, original.info);
    expect(reopened.info).toBe(original.info);
    expect(fetch).not.toHaveBeenCalled();
    const retryFetch = metadataFixture({ ...grid, width: 100 }, 366);
    retryFetch.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(reopened.readChunk(grid.variable, [0, 0, 0])).rejects.toThrow();
    await expect(reopened.readChunk(grid.variable, [0, 0, 0])).rejects.toThrow('layout changed since inspection');
    reopened.dispose();
  });
});
describe('Zarr raster adapter', () => {
  it('reads labelled arrays, CF packing, temporal bounds and padded edge chunks', async () => {
    fixture();
    const file = await openZarrRaster('https://example.org/store', { variables: ['flux'] });
    expect(file.info.variables[0]?.dims).toEqual(['time', 'lat', 'lon']);
    expect(Array.from(file.info.coords[0]!.cellBounds!.end)).toEqual([Date.UTC(2020, 1, 29), Date.UTC(2020, 2, 1)]);
    const part = await file.readChunk('flux', [0, 0, 0]);
    expect(part.shape).toEqual([2, 2, 3]);
    expect(Array.from(part.values)).toEqual([12, 14, 16, 18, NaN, 22, 24, 26, 28, 30, 32, 34]);
    await expect(file.readChunk('flux', [1, 0, 0])).rejects.toThrow('Invalid');
    file.dispose();
    await expect(file.readChunk('flux', [0, 0, 0])).rejects.toThrow('disposed');
  });

  it('recovers the explicit TROPOMI layout and leap-day dates without exposing padded cells', async () => {
    fixture(true);
    const file = await openZarrRaster('https://example.org/store', { variables: ['flux'], tropomi: true });
    expect(file.info.coords.map(coord => Array.from(coord.values))).toEqual([[Date.UTC(2020, 1, 28), Date.UTC(2020, 1, 29)], [60, 61], [24, 25, 26]]);
    expect(Array.from((await file.readChunk('flux', [0, 0, 0])).values)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('rejects unlabelled generic stores and non-rectilinear TROPOMI meshes', async () => {
    fixture(true, true);
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'] })).rejects.toThrow('dimension names');
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'], tropomi: true })).rejects.toThrow('not rectilinear');
    await expect(openZarrRaster('https://example.org/store')).rejects.toThrow('discovery requires');
  });

  it('rejects duplicate dates rather than selecting or dropping ambiguous frames', async () => {
    fixture(true, false, true);
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'], tropomi: true })).rejects.toThrow('duplicate date 2020-02-28 at rows 0 and 1');
  });

  it('rejects mismatched date and frame counts', async () => {
    fixture(true, false, false, false, true);
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'], tropomi: true })).rejects.toThrow('3 date rows but flux has 2 frames');
  });

  it('discovers data arrays from consolidated metadata without treating time bounds as a raster', async () => {
    fixture(false, false, false, true);
    const file = await openZarrRaster('https://example.org/store');
    expect(file.info.variables.map(variable => variable.name)).toEqual(['flux']);
    expect(file.info.coords.map(coord => coord.dim)).toEqual(['time', 'lat', 'lon']);
    expect((await file.readChunk('flux', [0, 0, 0])).shape).toEqual([2, 2, 3]);
    file.dispose();
  });
});

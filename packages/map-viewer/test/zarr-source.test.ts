// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openZarrRaster, readGroup } from '../src/viewer/zarr-source';
import type { ZarrMetadataRewrite } from '../src/viewer/netcdf-client';

// A store without dimension names whose time axis is a `date` array of [year, month, day] rows and whose coordinates are (1, y, x) meshes.
const dateRowLayout = { dateRows: 'date', meshCoordinates: true, defaultDimensions: ['time', 'latitude', 'longitude'] };

afterEach(() => vi.unstubAllGlobals());

it('groups consecutive small chunks of a shard into batches of about 2 MiB decoded, last axis first', () => {
  const group = (shape: number[], dtype: string, window: number[], shards?: number[]) => readGroup({ shape, dtype } as never, window, shards);
  // One-hour 150 x 180 float32 chunks (108 kB of cells in a padded 256 x 256 chunk): 19 per batch along time.
  expect(group([8784, 150, 180], 'float32', [1, 256, 256], [1024, 256, 256])).toEqual([19, 1, 1]);
  // Chunks larger than a batch, and unsharded arrays (each chunk its own object), are read one by one.
  expect(group([8784, 150, 180], 'float32', [32, 256, 256], [1024, 256, 256])).toBeUndefined();
  expect(group([8784, 150, 180], 'float32', [1, 256, 256])).toBeUndefined();
  // 64 kB tiles: both spatial axes of the shard first, then as many time steps as the shard and the budget allow.
  expect(group([10, 512, 512], 'uint8', [1, 256, 256], [4, 512, 512])).toEqual([4, 2, 2]);
  expect(group([10, 512, 512], 'uint8', [1, 256, 256], [64, 512, 512])).toEqual([8, 2, 2]);
});

function fixture(dateRows = false, curvilinear = false, duplicateDates = false, consolidated = false, dateMismatch = false) {
  const files = new Map<string, Uint8Array>();
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  const array = (name: string, shape: number[], chunks: number[], values: number[], dims?: string[], attributes = {}) => {
    files.set(`${name}/zarr.json`, json({ zarr_format: 3, node_type: 'array', shape, data_type: 'float64', fill_value: 'NaN',
      chunk_grid: { name: 'regular', configuration: { chunk_shape: chunks } }, chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      codecs: [{ name: 'bytes', configuration: { endian: 'little' } }], ...(dims ? { dimension_names: dims } : {}), attributes }));
    files.set(`${name}/c/${shape.map(() => 0).join('/')}`, new Uint8Array(new Float64Array(values).buffer));
  };
  files.set('zarr.json', json({ zarr_format: 3, node_type: 'group', attributes: {} }));
  if (dateRows) {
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

const gridHref = (year: number) => `https://example.org/grid_${year}.zarr`;
function gridRewrite(shape = [4, 8]): ZarrMetadataRewrite {
  return {
    attributes: {
      'proj:code': 'EPSG:4326', 'spatial:dimensions': ['latitude', 'longitude'], 'spatial:registration': 'pixel', 'spatial:shape': shape,
      'spatial:bbox': [-180, 50, 180, 90], 'spatial:transform': [360 / shape[1]!, 0, -180, 0, 40 / shape[0]!, 50],
      zarr_conventions: [
        { name: 'spatial', uuid: '689b58e2-cf7b-45e0-9fff-9cfc0883d6b4',
          schema_url: 'https://raw.githubusercontent.com/zarr-conventions/spatial/refs/tags/v0.1/schema.json',
          spec_url: 'https://github.com/zarr-conventions/spatial/blob/v0.1/README.md' },
        { name: 'proj', uuid: 'f17cb550-5864-4468-aeb7-f3180cfb622f',
          schema_url: 'https://raw.githubusercontent.com/zarr-conventions/proj/5ca5b2f92e5c7245f957d9128b289ee535f0720d/schema.json',
          spec_url: 'https://github.com/zarr-conventions/proj/blob/5ca5b2f92e5c7245f957d9128b289ee535f0720d/README.md' },
      ],
    },
    dimensions: ['time', 'latitude', 'longitude'],
    reason: 'The test grid was verified against its native meshes.',
  };
}
const gridOptions = (shape?: number[]) => ({ ...dateRowLayout, zarrRewrite: gridRewrite(shape), variables: ['flux'] });

function gridFixture(frames: number, shape = [4, 8], rows = frames, attributes = {}, dateRows?: number[]) {
  const files = new Map<string, unknown>();
  files.set('zarr.json', { zarr_format: 3, node_type: 'group', attributes });
  const array = (arrayShape: number[], data_type: string) => ({
    zarr_format: 3, node_type: 'array', shape: arrayShape, data_type, attributes: {},
    fill_value: 0, chunk_grid: { name: 'regular', configuration: { chunk_shape: arrayShape } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } }, codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
  });
  files.set('flux/zarr.json', array([frames, ...shape], 'float32'));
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

describe('verified Zarr metadata rewrites', () => {
  it('generates the rewritten grid without coordinate reads while reading native dates', async () => {
    const fetch = gridFixture(366);
    const file = await openZarrRaster(gridHref(2020), gridOptions());
    const [time, lat, lon] = file.info.coords.map(coord => coord.values);
    expect(time).toHaveLength(366);
    expect(Array.from(lat!)).toEqual([55, 65, 75, 85]);
    expect(Array.from(lon!)).toEqual([-157.5, -112.5, -67.5, -22.5, 22.5, 67.5, 112.5, 157.5]);
    expect(file.info.variables[0]?.dims).toEqual(['time', 'latitude', 'longitude']);
    expect(file.info.rewrites?.[0]?.diff).toContain('"spatial:registration": "pixel"');
    expect(file.info.rewrites?.[0]?.target).toBe('Zarr');
    expect(file.info.rewrites?.[0]?.message).toContain('The test grid was verified against its native meshes.');
    expect(fetch.mock.calls.every(([request]) => !/\/(latitude|longitude)\//.test(request.url))).toBe(true);
    expect(fetch.mock.calls.filter(([request]) => request.url.includes('/c/')).map(([request]) => request.url)).toEqual([`${gridHref(2020)}/date/c/0/0`]);
    file.dispose();
  });

  it('preserves native date gaps and frame indices rather than interpolating dates', async () => {
    gridFixture(2, [4, 8], 2, {}, [2026, 10, 2, 2026, 10, 4]);
    const file = await openZarrRaster(gridHref(2026), gridOptions());
    expect(Array.from(file.info.coords[0]!.values)).toEqual([Date.UTC(2026, 9, 2), Date.UTC(2026, 9, 4)]);
  });

  it('rejects mismatched date rows, changed spatial shapes and conflicting published grid metadata', async () => {
    const fetch = gridFixture(303, [4, 8], 304);
    await expect(openZarrRaster(gridHref(2018), gridOptions())).rejects.toThrow('304 date rows but flux has 303 frames');
    expect(fetch.mock.calls.every(([request]) => request.url.endsWith('/zarr.json'))).toBe(true);
    gridFixture(366, [4, 6]);
    await expect(openZarrRaster(gridHref(2020), gridOptions())).rejects.toThrow('disagree with the verified Zarr metadata rewrite');
    gridFixture(366, [4, 8], 366, { 'proj:code': 'EPSG:3067' });
    await expect(openZarrRaster(gridHref(2020), gridOptions())).rejects.toThrow('Native proj:code conflicts');
  });

  it('reuses retained metadata on reopen without fetching dates, and lazily verifies the requested array', async () => {
    const fetch = gridFixture(366);
    const original = await openZarrRaster(gridHref(2020), gridOptions());
    original.dispose();
    fetch.mockClear();
    const reopened = await openZarrRaster(gridHref(2020), gridOptions(), original.info);
    expect(reopened.info).toBe(original.info);
    expect(fetch).not.toHaveBeenCalled();
    const retryFetch = gridFixture(366, [4, 6]);
    retryFetch.mockResolvedValueOnce(new Response('', { status: 503 }));
    await expect(reopened.readChunk('flux', [0, 0, 0])).rejects.toThrow();
    await expect(reopened.readChunk('flux', [0, 0, 0])).rejects.toThrow('layout changed since inspection');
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

  it('recovers an explicit date-row layout and leap-day dates without exposing padded cells', async () => {
    fixture(true);
    const file = await openZarrRaster('https://example.org/store', { variables: ['flux'], ...dateRowLayout });
    expect(file.info.coords.map(coord => Array.from(coord.values))).toEqual([[Date.UTC(2020, 1, 28), Date.UTC(2020, 1, 29)], [60, 61], [24, 25, 26]]);
    expect(Array.from((await file.readChunk('flux', [0, 0, 0])).values)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  it('rejects unlabelled generic stores and non-rectilinear coordinate meshes', async () => {
    fixture(true, true);
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'] })).rejects.toThrow('dimension names');
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'], ...dateRowLayout })).rejects.toThrow('not rectilinear');
    await expect(openZarrRaster('https://example.org/store')).rejects.toThrow('discovery requires');
  });

  it('rejects duplicate dates rather than selecting or dropping ambiguous frames', async () => {
    fixture(true, false, true);
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'], ...dateRowLayout })).rejects.toThrow('duplicate date 2020-02-28 at rows 0 and 1');
  });

  it('rejects mismatched date and frame counts', async () => {
    fixture(true, false, false, false, true);
    await expect(openZarrRaster('https://example.org/store', { variables: ['flux'], ...dateRowLayout })).rejects.toThrow('3 date rows but flux has 2 frames');
  });

  it('discovers data arrays from consolidated metadata without treating time bounds as a raster', async () => {
    fixture(false, false, false, true);
    const file = await openZarrRaster('https://example.org/store');
    expect(file.info.variables.map(variable => variable.name)).toEqual(['flux']);
    expect(file.info.coords.map(coord => coord.dim)).toEqual(['time', 'lat', 'lon']);
    expect((await file.readChunk('flux', [0, 0, 0])).shape).toEqual([2, 2, 3]);
    file.dispose();
  });

  it('aborts its requests when an open fails or the session is disposed', async () => {
    const fetch = fixture();
    const opened = await openZarrRaster('https://example.org/store', { variables: ['flux'] });
    const signals: AbortSignal[] = [];
    const respond = fetch.getMockImplementation()!;
    fetch.mockImplementation(request => {
      signals.push(request.signal);
      // Chunk reads stay pending until aborted, like a slow download.
      return request.url.includes('/c/') ? new Promise((_, reject) => request.signal.addEventListener('abort', () => reject(request.signal.reason))) : respond(request);
    });
    const reading = opened.readChunk('flux', [0, 0, 0]);
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    opened.dispose();
    await expect(reading).rejects.toThrow();
    expect(signals.every(signal => signal.aborted)).toBe(true);
    signals.length = 0;
    await expect(openZarrRaster('https://example.org/store', { variables: ['missing'] })).rejects.toThrow();
    expect(signals.length).toBeGreaterThan(0);
    expect(signals.every(signal => signal.aborted)).toBe(true);
  });

  it('decodes sharded lpcodec float32 rasters with exact NaN masks as Float32Array', async () => {
    // Lossless LPCodec1 bitstream of Float32Array [1850.25, 1851.5, NaN, 1852.75, 1853.0, 1854.25, 1855.5, NaN, 1856.75, 1857.0, 1858.25, 1859.5] shaped [2, 2, 3].
    const lpcodecChunk = Uint8Array.of(
      76, 80, 67, 111, 100, 101, 99, 49, 56, 10, 0, 0, 0, 8, 0, 0, 0, 12, 0, 0, 0, 8, 0, 0, 0, 8, 0,
      0, 0, 12, 0, 0, 0, 72, 192, 68, 4, 231, 219, 89, 137, 139, 168, 51, 0, 17, 147, 115, 206, 9, 36, 101, 40, 85,
    );
    const index = new DataView(new ArrayBuffer(20));
    index.setBigUint64(0, 20n, true);
    index.setBigUint64(8, BigInt(lpcodecChunk.byteLength), true);
    const shard = new Uint8Array(20 + lpcodecChunk.byteLength);
    shard.set(new Uint8Array(index.buffer));
    shard.set(lpcodecChunk, 20);
    const root = {
      zarr_format: 3, node_type: 'group',
      attributes: { 'proj:code': 'EPSG:4326', 'spatial:dimensions': ['latitude', 'longitude'], 'spatial:registration': 'pixel',
        'spatial:shape': [2, 3], 'spatial:transform': [0.05, 0, 24, 0, 0.05, 60] },
      consolidated_metadata: { kind: 'inline', must_understand: false, metadata: {
        ch4: { zarr_format: 3, node_type: 'array', shape: [2, 2, 3], data_type: 'float32', fill_value: 'NaN',
          dimension_names: ['time', 'latitude', 'longitude'], attributes: { units: 'ppbv' },
          chunk_grid: { name: 'regular', configuration: { chunk_shape: [2, 2, 3] } },
          chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
          codecs: [{ name: 'sharding_indexed', configuration: { chunk_shape: [2, 2, 3], index_location: 'start',
            codecs: [{ name: 'lpcodec', configuration: { effort: 'default', tolerance: { mode: 'lossless' }, nodata_mode: 'fill_value' } }],
            index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'crc32c' }] } }] },
        time: { zarr_format: 3, node_type: 'array', shape: [2], data_type: 'int32', fill_value: 0,
          dimension_names: ['time'], attributes: { standard_name: 'time', units: 'days since 2024-07-01 00:00:00' },
          chunk_grid: { name: 'regular', configuration: { chunk_shape: [2] } },
          chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
          codecs: [{ name: 'bytes', configuration: { endian: 'little' } }] },
      } },
    };
    const timeBytes = new Uint8Array(new Int32Array([0, 1]).buffer);
    vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
      const path = new URL(request.url).pathname.replace('/store/', '');
      if (path === 'zarr.json') return new Response(JSON.stringify(root));
      if (path === 'time/c/0') return new Response(timeBytes.slice().buffer);
      if (path === 'ch4/c/0/0/0') {
        const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range') ?? '')!.slice(1).map(Number);
        return new Response(shard.slice(start, end + 1).buffer, { status: 206 });
      }
      return new Response('', { status: 404 });
    }));
    const file = await openZarrRaster('https://example.org/store');
    expect(file.info.variables[0]?.dtype).toBe('float32');
    const part = await file.readChunk('ch4', [0, 0, 0]);
    expect(part.values).toBeInstanceOf(Float32Array);
    expect(part.shape).toEqual([2, 2, 3]);
    expect(Array.from(part.values)).toEqual([1850.25, 1851.5, NaN, 1852.75, 1853, 1854.25, 1855.5, NaN, 1856.75, 1857, 1858.25, 1859.5]);
    file.dispose();
  });
});

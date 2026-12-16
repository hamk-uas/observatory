// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openZarrRaster } from '../src/viewer/zarr-source';

afterEach(() => vi.unstubAllGlobals());

type Typed = Float64Array | Int32Array | BigInt64Array;
/** A Zarr v3 store without consolidated metadata, served from memory; arrays hold one chunk unless `chunks` says otherwise. */
function store(groups: Record<string, Record<string, unknown>>, arrays: Record<string, { shape: number[]; chunks?: number[]; values: Typed; dims?: string[]; attributes?: Record<string, unknown> }>) {
  const files = new Map<string, Uint8Array>();
  const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
  for (const [path, attributes] of Object.entries(groups)) files.set(`${path ? `${path}/` : ''}zarr.json`, json({ zarr_format: 3, node_type: 'group', attributes }));
  for (const [path, array] of Object.entries(arrays)) {
    const chunks = array.chunks ?? array.shape;
    const dataType = array.values instanceof BigInt64Array ? 'int64' : array.values instanceof Int32Array ? 'int32' : 'float64';
    files.set(`${path}/zarr.json`, json({ zarr_format: 3, node_type: 'array', shape: array.shape, data_type: dataType, fill_value: 0,
      chunk_grid: { name: 'regular', configuration: { chunk_shape: chunks } }, chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
      codecs: [{ name: 'bytes', configuration: { endian: 'little' } }], ...(array.dims ? { dimension_names: array.dims } : {}), attributes: array.attributes ?? {} }));
    const counts = array.shape.map((size, axis) => Math.ceil(size / chunks[axis]!));
    const total = counts.reduce((size, count) => size * count, 1);
    const Type = array.values.constructor as { new(length: number): Typed };
    for (let index = 0; index < total; index++) {
      const position = counts.map(() => 0);
      for (let axis = counts.length - 1, rest = index; axis >= 0; axis--) { position[axis] = rest % counts[axis]!; rest = Math.floor(rest / counts[axis]!); }
      const values = new Type(chunks.reduce((size, length) => size * length, 1));
      for (let element = 0; element < values.length; element++) {
        let source = 0; let inside = true;
        for (let axis = 0, rest = element, stride = values.length; axis < chunks.length; axis++) {
          stride /= chunks[axis]!;
          const offset = Math.floor(rest / stride); rest %= stride;
          const coordinate = position[axis]! * chunks[axis]! + offset;
          if (coordinate >= array.shape[axis]!) inside = false;
          source = source * array.shape[axis]! + Math.min(coordinate, array.shape[axis]! - 1);
        }
        if (inside) (values as unknown as { [index: number]: number | bigint })[element] = array.values[source]!;
      }
      files.set(`${path}/c/${position.join('/')}`, new Uint8Array(values.buffer));
    }
  }
  const fetch = vi.fn(async (request: Request) => {
    const value = files.get(decodeURIComponent(new URL(request.url).pathname).replace(/^\/store\//, ''));
    return value ? new Response(value.slice().buffer) : new Response('', { status: 404 });
  });
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const conventions = { 'spatial:dimensions': ['y', 'x'], 'spatial:transform': [10, 0, 500000, 0, -10, 7000040], 'spatial:shape': [2, 3], 'spatial:registration': 'pixel', 'proj:code': 'EPSG:32635' };

describe('Zarr spatial and proj conventions', () => {
  it('georeferences groups without consolidated metadata from spatial:transform and proj:code', async () => {
    const fetch = store({ '': conventions }, { b02: { shape: [2, 3], values: Float64Array.from([1, 2, 3, 4, 5, 6]), dims: ['y', 'x'], attributes: { units: '1' } } });
    const file = await openZarrRaster('https://example.org/store', { variables: ['b02'] });
    expect(file.info.projection).toBe('EPSG:32635');
    expect(file.info.coords.map(coord => [coord.name, Array.from(coord.values), coord.attrs])).toEqual([
      ['y', [7000035, 7000025], { axis: 'Y' }], ['x', [500005, 500015, 500025], { axis: 'X' }]]);
    expect(file.info.variables).toEqual([expect.objectContaining({ name: 'b02', dims: ['y', 'x'], shape: [2, 3] })]);
    expect(fetch.mock.calls.map(([request]) => new URL(request.url).pathname)).not.toContain('/store/x/zarr.json');
    expect(Array.from((await file.readChunk('b02', [0, 0])).values)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('offers each channel of an interleaved band dimension as its own raster and reads only that plane', async () => {
    const values = Float64Array.from({ length: 2 * 3 * 2 * 3 }, (_, index) => index);
    store({ '': conventions }, {
      emb: { shape: [2, 3, 2, 3], chunks: [1, 3, 2, 3], values, dims: ['time', 'band', 'y', 'x'] },
      band: { shape: [3], values: Int32Array.from([0, 1, 2]), dims: ['band'] },
      time: { shape: [2], values: Int32Array.from([2020, 2021]), dims: ['time'] },
    });
    const file = await openZarrRaster('https://example.org/store', { variables: ['emb'] });
    expect(file.info.variables.map(variable => [variable.name, variable.dims, variable.shape, variable.chunks])).toEqual([0, 1, 2].map(index =>
      [`emb[band=${index}]`, ['time', 'y', 'x'], [2, 2, 3], [1, 2, 3]]));
    expect(file.info.variables[1]!.attrs.long_name).toBe('emb, band 1');
    const plane = await file.readChunk('emb[band=1]', [1, 0, 0]);
    expect(plane.shape).toEqual([1, 2, 3]);
    expect(plane.origin).toEqual([1, 0, 0]);
    expect(Array.from(plane.values)).toEqual([24, 25, 26, 27, 28, 29]);
    const time = file.info.coords.find(coord => coord.dim === 'time')!;
    expect(Array.from(time.values)).toEqual([Date.UTC(2020, 0, 1), Date.UTC(2021, 0, 1)]);
    expect(Array.from(time.cellBounds!.end)).toEqual([Date.UTC(2021, 0, 1), Date.UTC(2022, 0, 1)]);
    expect(file.info.rewrites).toEqual([expect.objectContaining({ target: 'Zarr', asset: 'time/zarr.json', message: expect.stringContaining('read as calendar years') })]);
  });

  it('reads small storage chunks in spatial windows of several chunks, channels included', async () => {
    const grid = { ...conventions, 'spatial:shape': [300, 600] };
    const values = Float64Array.from({ length: 300 * 600 }, (_, index) => index);
    const fetch = store({ '': grid }, {
      v: { shape: [300, 600], chunks: [100, 100], values, dims: ['y', 'x'] },
      emb: { shape: [2, 300, 600], chunks: [2, 100, 100], values: Float64Array.from({ length: 2 * 300 * 600 }, (_, index) => -index), dims: ['band', 'y', 'x'] },
    });
    const file = await openZarrRaster('https://example.org/store', { variables: ['v', 'emb'] });
    expect(file.info.variables.map(variable => [variable.name, variable.chunks, variable.readBytes])).toEqual([
      ['v', [300, 300], 8 * 300 * 300], ['emb[band=0]', [300, 300], 8 * 2 * 300 * 300], ['emb[band=1]', [300, 300], 8 * 2 * 300 * 300]]);
    fetch.mockClear();
    const window = await file.readChunk('v', [0, 1]);
    expect(window.origin).toEqual([0, 300]);
    expect(window.shape).toEqual([300, 300]);
    expect(window.values[0]).toBe(300);
    expect(window.values[300 * 300 - 1]).toBe(299 * 600 + 599);
    expect(fetch.mock.calls.map(([request]) => new URL(request.url).pathname).filter(path => path.startsWith('/store/v/c/')).sort()).toEqual(
      [0, 1, 2].flatMap(row => [3, 4, 5].map(column => `/store/v/c/${row}/${column}`)).sort());
    const plane = await file.readChunk('emb[band=1]', [0, 0]);
    expect(plane.shape).toEqual([300, 300]);
    expect(plane.values[0]).toBe(-(300 * 600));
    expect(plane.values[301]).toBe(-(300 * 600 + 601));
  });

  it('reads unitless time coordinates from companion CF bounds, including 64-bit nanoseconds', async () => {
    const day = 86_400_000_000_000n;
    store({ '': conventions }, {
      v: { shape: [2, 2, 3], values: new Float64Array(12), dims: ['time', 'y', 'x'] },
      time: { shape: [2], values: Int32Array.from([2017, 2018]), dims: ['time'] },
      time_bnds: { shape: [2, 2], values: BigInt64Array.from([17167n * day, 17532n * day, 17532n * day, 17897n * day]), dims: ['time', 'bnds'], attributes: { units: 'nanoseconds since 1970-01-01', calendar: 'proleptic_gregorian' } },
    });
    const file = await openZarrRaster('https://example.org/store', { variables: ['v'] });
    const time = file.info.coords.find(coord => coord.dim === 'time')!;
    expect(Array.from(time.values)).toEqual([Date.UTC(2017, 0, 1), Date.UTC(2018, 0, 1)]);
    expect(Array.from(time.cellBounds!.end)).toEqual([Date.UTC(2018, 0, 1), Date.UTC(2019, 0, 1)]);
    expect(file.info.rewrites?.[0]?.message).toContain('companion array time_bnds');
  });

  it('serves multiscales pyramid levels as overviews of the finest level', async () => {
    const pyramid = { 'spatial:dimensions': ['lat', 'lon'], 'proj:code': 'EPSG:4326', multiscales: { layout: [
      { asset: '0', 'spatial:shape': [2, 4], 'spatial:transform': [90, 0, -180, 0, -90, 90] },
      { asset: '1', 'spatial:shape': [1, 2], 'spatial:transform': [180, 0, -180, 0, -180, 90] },
    ] } };
    store({ '': pyramid, 0: {}, 1: {} }, {
      '0/rgb': { shape: [2, 4, 2], values: Float64Array.from({ length: 16 }, (_, index) => index), dims: ['lat', 'lon', 'band'] },
      '0/band': { shape: [2], values: Int32Array.from([0, 1]), dims: ['band'] },
      '1/rgb': { shape: [1, 2, 2], values: Float64Array.from([100, 101, 102, 103]), dims: ['lat', 'lon', 'band'] },
    });
    const file = await openZarrRaster('https://example.org/store', { variables: ['rgb'] });
    expect(file.info.projection).toBe('EPSG:4326');
    expect(file.info.variables.map(variable => variable.name)).toEqual(['rgb[band=0]', 'rgb[band=1]']);
    expect(Array.from(file.info.coords.find(coord => coord.dim === 'lon')!.values)).toEqual([-135, -45, 45, 135]);
    expect(file.info.overviews).toHaveLength(1);
    expect(file.info.overviews![0]!.variables.map(variable => variable.shape)).toEqual([[1, 2], [1, 2]]);
    expect(Array.from(file.info.overviews![0]!.coords.find(coord => coord.dim === 'lon')!.values)).toEqual([-90, 90]);
    expect(Array.from((await file.readChunk('rgb[band=1]', [0, 0], 1)).values)).toEqual([101, 103]);
    expect(Array.from((await file.readChunk('rgb[band=0]', [0, 0])).values)).toEqual([0, 2, 4, 6, 8, 10, 12, 14]);
  });

  it('preserves per-level attributes, scale factors, resampling method and companion uncertainty arrays on Zarr multiscales', async () => {
    const pyramid = {
      'spatial:dimensions': ['latitude', 'longitude'],
      'proj:code': 'EPSG:4326',
      multiscales: {
        resampling_method: 'average',
        layout: [
          { asset: '0', transform: { scale: [1, 1], translation: [0, 0] }, 'spatial:shape': [4, 8], 'spatial:transform': [0.05, 0, 24, 0, 0.05, 60] },
          { asset: '1', derived_from: '0', transform: { scale: [2, 2], translation: [0, 0] }, resampling_method: 'average', 'spatial:shape': [2, 4], 'spatial:transform': [0.1, 0, 24, 0, 0.1, 60] },
        ],
      },
    };
    const files = new Map<string, Uint8Array>();
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    const consolidated: Record<string, unknown> = {
      0: { zarr_format: 3, node_type: 'group', attributes: {} },
      1: { zarr_format: 3, node_type: 'group', attributes: {} },
    };
    const addArray = (path: string, shape: number[], chunks: number[], values: Float64Array, dims: string[], attributes: Record<string, unknown>) => {
      const meta = {
        zarr_format: 3, node_type: 'array', shape, data_type: 'float64', fill_value: 'NaN',
        chunk_grid: { name: 'regular', configuration: { chunk_shape: chunks } },
        chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
        codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
        dimension_names: dims, attributes,
      };
      consolidated[path] = meta;
      files.set(`${path}/zarr.json`, json(meta));
      files.set(`${path}/c/${shape.map(() => 0).join('/')}`, new Uint8Array(values.buffer));
    };
    addArray('0/time', [2], [2], Float64Array.from([0, 1]), ['time'], { standard_name: 'time', units: 'days since 2024-07-01' });
    addArray('0/ch4', [2, 4, 8], [1, 4, 8], new Float64Array(64).fill(1860), ['time', 'latitude', 'longitude'],
      { units: 'ppbv', uncertainty_variables: 'ch4_unc', cell_methods: 'area: mean (1x1)' });
    addArray('0/ch4_unc', [2, 4, 8], [1, 4, 8], new Float64Array(64).fill(8), ['time', 'latitude', 'longitude'],
      { units: 'ppbv', standard_name: 'dry_atmosphere_mole_fraction_of_methane standard_error' });
    addArray('1/ch4', [2, 2, 4], [2, 2, 4], new Float64Array(16).fill(1862), ['time', 'latitude', 'longitude'],
      { units: 'ppbv', uncertainty_variables: 'ch4_unc', cell_methods: 'area: mean (2x2)' });
    addArray('1/ch4_unc', [2, 2, 4], [2, 2, 4], new Float64Array(16).fill(4), ['time', 'latitude', 'longitude'],
      { units: 'ppbv', standard_name: 'dry_atmosphere_mole_fraction_of_methane standard_error' });
    files.set('zarr.json', json({
      zarr_format: 3, node_type: 'group', attributes: pyramid,
      consolidated_metadata: { kind: 'inline', must_understand: false, metadata: consolidated },
    }));
    vi.stubGlobal('fetch', vi.fn(async (request: Request) => {
      const value = files.get(decodeURIComponent(new URL(request.url).pathname).replace(/^\/store\//, ''));
      return value ? new Response(value.slice().buffer) : new Response('', { status: 404 });
    }));

    const file = await openZarrRaster('https://example.org/store', { variables: ['ch4'] });
    expect(file.info.levelId).toBe('0');
    expect(file.info.scale).toEqual([1, 1]);
    expect(file.info.resamplingMethod).toBe('average');
    expect(file.info.variables.map(v => v.name)).toEqual(['ch4', 'ch4_unc']);
    expect(file.info.overviews).toHaveLength(1);
    expect(file.info.overviews![0]!).toMatchObject({ levelId: '1', scale: [2, 2], resamplingMethod: 'average' });
    expect(file.info.overviews![0]!.variables.find(v => v.name === 'ch4')?.attrs.cell_methods).toBe('area: mean (2x2)');
    expect(Array.from((await file.readChunk('ch4_unc', [0, 0, 0], 1)).values)).toEqual(new Array(16).fill(4));
    file.dispose();
  });

  it('reopens channel and pyramid variables from cached metadata', async () => {
    store({ '': conventions }, {
      emb: { shape: [3, 2, 3], values: Float64Array.from({ length: 18 }, (_, index) => index), dims: ['band', 'y', 'x'] },
      band: { shape: [3], values: Int32Array.from([0, 1, 2]), dims: ['band'] },
    });
    const original = await openZarrRaster('https://example.org/store', { variables: ['emb'] });
    const reopened = await openZarrRaster('https://example.org/store', { variables: ['emb'] }, original.info);
    expect(Array.from((await reopened.readChunk('emb[band=2]', [0, 0])).values)).toEqual([12, 13, 14, 15, 16, 17]);
  });

  it('resolves Zarr CRS from CF grid_mapping and proj:wkt2 and exposes storage/runtime dtypes', async () => {
    store(
      { '': {} },
      {
        spatial_ref: { shape: [], values: Int32Array.from([0]), attributes: { grid_mapping_name: 'lambert_azimuthal_equal_area', crs_wkt: 'PROJCRS["ETRS89 / LAEA",BASEGEOGCRS["ETRS89",ID["EPSG",4258]],ID["EPSG",3035]]' } },
        y: { shape: [2], values: Float64Array.from([3210500, 3209500]), dims: ['y'], attributes: { standard_name: 'projection_y_coordinate', units: 'm' } },
        x: { shape: [3], values: Float64Array.from([4321500, 4322500, 4323500]), dims: ['x'], attributes: { standard_name: 'projection_x_coordinate', units: 'm' } },
        stock: { shape: [2, 3], values: Int32Array.from([1, 2, 3, 4, 5, 6]), dims: ['y', 'x'], attributes: { grid_mapping: 'spatial_ref', units: 'kg' } },
      },
    );
    const file = await openZarrRaster('https://example.org/store', { variables: ['stock'] });
    expect(file.info.projection).toBe('EPSG:3035');
    expect(file.info.variables[0]).toMatchObject({ name: 'stock', crs: 'EPSG:3035', storageDtype: 'int32', dtype: 'float64' });
  });

  it('rejects rotated grids and projected transforms without a CRS', async () => {
    store({ '': { ...conventions, 'spatial:transform': [10, 1, 500000, 0, -10, 7000040] } }, { b: { shape: [2, 3], values: new Float64Array(6), dims: ['y', 'x'] } });
    await expect(openZarrRaster('https://example.org/store', { variables: ['b'] })).rejects.toThrow('Rotated or sheared');
    const { 'proj:code': _code, ...unknown } = conventions;
    store({ '': unknown }, { b: { shape: [2, 3], values: new Float64Array(6), dims: ['y', 'x'] } });
    await expect(openZarrRaster('https://example.org/store', { variables: ['b'] })).rejects.toThrow('lacks proj:code');
  });
});

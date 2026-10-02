// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openZarrRaster } from '../src/viewer/zarr-source';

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

import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveS3Href } from '../dist/index.js';
import { gridGeometry, loadNetCDF, selectDisplayVariable } from '../dist/ndarray.js';

const h5 = await import('h5wasm/node');
await h5.ready;

let dir;
let fixtureBytes;

const FILL = 9.96921e36;

/** Builds a NetCDF4-style HDF5 file: flux(time,lat,lon) with dimension scales lat/lon/time. */
before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'observatory-ndarray-'));
  const path = join(dir, 'fixture.nc');
  const file = new h5.File(path, 'w');
  const lat = [58.5, 59.5, 60.5];
  const lon = [14.5, 15.5, 16.5, 17.5];
  const flux = new Float32Array(3 * 4);
  for (let row = 0; row < 3; row++) for (let col = 0; col < 4; col++) flux[row * 4 + col] = row * 10 + col;
  flux[5] = FILL;

  file.create_dataset({ name: 'time', data: [0], dtype: '<d' });
  scale(file.get('time'), 'time', 0);
  file.create_dataset({ name: 'lat', data: lat, dtype: '<d' });
  scale(file.get('lat'), 'lat', 1);
  file.create_dataset({ name: 'lon', data: lon, dtype: '<d' });
  scale(file.get('lon'), 'lon', 2);
  file.create_dataset({ name: 'flux', data: flux, shape: [1, 3, 4], dtype: '<f' });
  const fluxDataset = file.get('flux');
  fluxDataset.create_attribute('_FillValue', new Float32Array([FILL]), [1], '<f');
  fluxDataset.create_attribute('units', 'mol m-2 year-1');
  fluxDataset.create_attribute('_Netcdf4Coordinates', new Int32Array([0, 1, 2]), [3], '<i');
  file.create_attribute('Conventions', 'CF-1.4');
  file.close();
  fixtureBytes = await readFile(path);
});

after(async () => {
  await rm(dir, { recursive: true, force: true });
});

function scale(dataset, name, dimid) {
  dataset.create_attribute('CLASS', 'DIMENSION_SCALE');
  dataset.create_attribute('NAME', name);
  dataset.create_attribute('_Netcdf4Dimid', new Int32Array([dimid]), [1], '<i');
}

test('loadNetCDF decodes variables, dims, coords and fill values', async () => {
  const dataset = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  try {
    assert.equal(dataset.attrs.Conventions, 'CF-1.4');
    assert.deepEqual([...dataset.coords.keys()].sort(), ['lat', 'lon', 'time']);
    assert.deepEqual([...dataset.variables.keys()], ['flux']);

    const flux = dataset.variables.get('flux');
    assert.deepEqual(flux.dims, ['time', 'lat', 'lon']);
    assert.deepEqual(flux.shape, [1, 3, 4]);
    assert.equal(flux.dtype, 'float32');
    assert.equal(flux.attrs.units, 'mol m-2 year-1');
    assert.equal('CLASS' in flux.attrs, false);
    assert.deepEqual(Array.from(flux.coords.get('lon').values), [14.5, 15.5, 16.5, 17.5]);

    const values = await flux.toTypedArray();
    assert.equal(values.length, 12);
    assert.equal(values[0], 0);
    assert.equal(values[4], 10);
    assert.ok(Number.isNaN(values[5]));
    assert.equal(values[11], 23);
    assert.deepEqual([...flux.values.shape], [1, 3, 4]);
  } finally {
    dataset.dispose();
    dataset.dispose();
  }
});

test('loadNetCDF honours the variables filter and URL sources', async () => {
  const fetchImpl = async () => new Response(fixtureBytes);
  const dataset = await loadNetCDF('https://example.com/fixture.nc', { h5, scratchDir: dir, fetch: fetchImpl, variables: ['missing'] });
  try {
    assert.equal(dataset.variables.size, 0);
    assert.equal(dataset.coords.size, 3);
  } finally {
    dataset.dispose();
  }
});

test('gridGeometry reports cell-edge extent and row order', async () => {
  const dataset = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  try {
    const flux = selectDisplayVariable(dataset);
    assert.equal(flux?.name, 'flux');
    const geometry = gridGeometry(flux);
    assert.deepEqual(geometry.extent, [14, 58, 18, 61]);
    assert.equal(geometry.width, 4);
    assert.equal(geometry.height, 3);
    assert.equal(geometry.xAxis, 2);
    assert.equal(geometry.yAxis, 1);
    assert.equal(geometry.flipY, true);
  } finally {
    dataset.dispose();
  }
});

test('resolveS3Href rewrites s3 hrefs against a path-style endpoint', () => {
  assert.equal(resolveS3Href('s3://hiket-data/fmi/a b/file.nc', 'https://lake.fmi.fi'), 'https://lake.fmi.fi/hiket-data/fmi/a%20b/file.nc');
  assert.equal(resolveS3Href('https://example.com/x.nc', 'https://lake.fmi.fi'), 'https://example.com/x.nc');
});

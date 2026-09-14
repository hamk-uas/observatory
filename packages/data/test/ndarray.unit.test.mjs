import assert from 'node:assert/strict';
import test, { after, before } from 'node:test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { resolveS3Href } from '../dist/index.js';
import { alignGrid, co2MassRaster, createDataArray, createDataset, gridGeometry, loadGeoTIFF, loadNetCDF, MOLAR_MASS_CO2, selectDisplayVariable, sumMasked } from '../dist/ndarray.js';
import { writeArrayBuffer } from 'geotiff';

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

/** North-up 3x4 GeoTIFF over the fixture's extent: row 0 is the northern row (lat 60.5). */
function geoTiffBytes(values, nodata) {
  const metadata = {
    width: 4, height: 3,
    ModelPixelScale: [1, 1, 0],
    ModelTiepoint: [0, 0, 0, 14, 61, 0],
    GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326,
    ...(nodata === undefined ? {} : { GDAL_NODATA: String(nodata) }),
  };
  return new Uint8Array(writeArrayBuffer(Float32Array.from(values), metadata));
}

test('loadGeoTIFF decodes a single band with cell-centre lat/lon coordinates', async () => {
  const bytes = geoTiffBytes([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, -9999], -9999);
  const dataset = await loadGeoTIFF(bytes, { name: 'area', attrs: { units: 'm2' } });
  try {
    const area = dataset.variables.get('area');
    assert.deepEqual(area.dims, ['lat', 'lon']);
    assert.deepEqual(area.shape, [3, 4]);
    assert.equal(area.dtype, 'float32');
    assert.equal(area.attrs.units, 'm2');
    assert.equal(area.attrs.crs, 'EPSG:4326');
    assert.deepEqual(Array.from(area.coords.get('lat').values), [60.5, 59.5, 58.5]);
    assert.deepEqual(Array.from(area.coords.get('lon').values), [14.5, 15.5, 16.5, 17.5]);
    const values = await area.toTypedArray();
    assert.equal(values[0], 1);
    assert.ok(Number.isNaN(values[11]));
    assert.deepEqual(gridGeometry(area).extent, [14, 58, 18, 61]);
    assert.equal(gridGeometry(area).flipY, false);
  } finally {
    dataset.dispose();
  }
});

test('co2MassRaster and sumMasked align a north-up grid with the ascending-latitude flux', async () => {
  const flux = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  // Area 2 m2 everywhere except the northern row (lat 60.5), which is 4 m2; the flux stores that row last.
  const area = await loadGeoTIFF(geoTiffBytes([4, 4, 4, 4, 2, 2, 2, 2, 2, 2, 2, 2]), { name: 'pixel_area' });
  // Mask selects lon 14.5 and 15.5 in every row.
  const mask = await loadGeoTIFF(geoTiffBytes([1, 1, 0, 0, 1, 1, 0, 0, 1, 1, 0, 0]), { name: 'mask' });
  let mass;
  let total;
  try {
    mass = await co2MassRaster(flux.variables.get('flux'), area.variables.get('pixel_area'));
    assert.deepEqual(mass.dims, ['time', 'lat', 'lon']);
    assert.equal(mass.attrs.units, 'Mt a-1');
    assert.equal('_FillValue' in mass.attrs, false);
    const massValues = await mass.toTypedArray();
    const perMol = MOLAR_MASS_CO2 / 1e12;
    const close = (actual, expected) => assert.ok(Math.abs(actual - expected) <= Math.abs(expected) * 1e-6, `${actual} != ${expected}`);
    close(massValues[1], 1 * 2 * perMol);
    close(massValues[8], 20 * 4 * perMol);
    assert.ok(Number.isNaN(massValues[5]));

    total = await sumMasked(mass, mask.variables.get('mask'));
    assert.deepEqual(total.dims, ['time']);
    assert.deepEqual(total.shape, [1]);
    assert.equal(total.dtype, 'float64');
    assert.deepEqual(Array.from(total.coords.get('time').values), [0]);
    // Cells (row, col) with col < 2: (0,0)=0,(0,1)=1 at 2 m2; (1,0)=10,(1,1)=fill at 2 m2; (2,0)=20,(2,1)=21 at 4 m2.
    const expected = ((0 + 1 + 10) * 2 + (20 + 21) * 4) * perMol;
    const [sum] = await total.toTypedArray();
    close(sum, expected);
  } finally {
    total?.dispose();
    mass?.dispose();
    mask.dispose();
    area.dispose();
    flux.dispose();
  }
});

test('alignGrid rejects mismatched grids', async () => {
  const flux = await loadNetCDF(fixtureBytes, { h5, scratchDir: dir });
  const shifted = await loadGeoTIFF(new Uint8Array(writeArrayBuffer(new Float32Array(12), {
    width: 4, height: 3, ModelPixelScale: [1, 1, 0], ModelTiepoint: [0, 0, 0, 15, 61, 0], GTModelTypeGeoKey: 2, GTRasterTypeGeoKey: 1, GeographicTypeGeoKey: 4326,
  })));
  try {
    assert.throws(() => alignGrid(shifted.variables.get('band_1'), flux.variables.get('flux')), /Coordinates of lon differ/);
  } finally {
    shifted.dispose();
    flux.dispose();
  }
});

test('createDataArray and createDataset build synthetic datasets', async () => {
  const time = { name: 'time', dim: 'time', values: Float64Array.from([2015, 2016]), attrs: { units: 'year' } };
  const series = await createDataArray({ name: 'total', values: Float64Array.from([1.5, -2.5]), shape: [2], dims: ['time'], attrs: { units: 'Mt a-1' }, coords: [time] });
  const dataset = createDataset({ attrs: { title: 'series' }, variables: [series] });
  try {
    assert.equal(series.dtype, 'float64');
    assert.deepEqual(Array.from(await series.toTypedArray()), [1.5, -2.5]);
    assert.equal(dataset.coords.get('time'), time);
    assert.equal(dataset.variables.get('total'), series);
    await assert.rejects(createDataArray({ name: 'bad', values: new Float32Array(3), shape: [2], dims: ['x'] }), /does not match/);
  } finally {
    dataset.dispose();
  }
});

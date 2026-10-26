import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, afterEach, before } from 'node:test';

import { writeArrayBuffer } from 'geotiff';

import { createDataContext } from '../dist/index.js';
import { compareWithSTAC, describeEmbeddedField, embeddedReaderKind, parseGDALMetadata, readEmbeddedMetadata } from '../dist/embedded.js';
import { readNetCDFMetadata } from '../dist/ndarray.js';

const fixtures = new URL('../../../schemas/stac-schema-explorer/test/fixtures/embedded/', import.meta.url);
const fixture = async name => JSON.parse(await readFile(new URL(name, fixtures), 'utf8'));
const h5 = await import('h5wasm/node');
await h5.ready;

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** A fake network of JSON documents and binary files; binary files answer range requests with 206. */
function serve(files) {
  const requests = [];
  globalThis.fetch = async (input, init = {}) => {
    const url = String(input instanceof Request ? input.url : input);
    requests.push(url);
    const body = files[url];
    if (body === undefined) return new Response('missing', { status: 404 });
    if (!(body instanceof Uint8Array)) return new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } });
    const range = /bytes=(\d+)-(\d+)/.exec(new Headers(init.headers ?? (input instanceof Request ? input.headers : undefined)).get('range') ?? '');
    if (!range) return new Response(body, { headers: { 'content-length': String(body.length) } });
    const start = Number(range[1]), end = Math.min(Number(range[2]), body.length - 1);
    return new Response(body.slice(start, end + 1), { status: 206, headers: { 'content-range': `bytes ${start}-${end}/${body.length}`, 'content-length': String(end - start + 1) } });
  };
  return requests;
}

const STORE = 'https://example.org/arctic.zarr';

test('embeddedReaderKind recognises Zarr, netCDF and TIFF assets by media type or name', () => {
  assert.equal(embeddedReaderKind({ href: 'x', type: 'application/vnd.zarr; version=3' }), 'zarr');
  assert.equal(embeddedReaderKind({ href: 'x', type: 'application/vnd+zarr' }), 'zarr');
  assert.equal(embeddedReaderKind({ href: 'https://h/s.zarr/zarr.json', type: 'application/json' }), 'zarr');
  assert.equal(embeddedReaderKind({ href: 'https://h/s.zarr/.zmetadata', type: 'application/json' }), 'zarr');
  assert.equal(embeddedReaderKind({ href: 'x', type: 'application/netcdf' }), 'netcdf');
  assert.equal(embeddedReaderKind({ href: 'https://h/a.nc' }), 'netcdf');
  assert.equal(embeddedReaderKind({ href: 'x', type: 'image/tiff; application=geotiff; profile=cloud-optimized' }), 'tiff');
  assert.equal(embeddedReaderKind({ href: 'https://h/a.TIF' }), 'tiff');
  assert.equal(embeddedReaderKind({ href: 'https://h/a.json', type: 'application/json' }), undefined);
  assert.equal(embeddedReaderKind({ href: 'https://h/a.png', type: 'image/png' }), undefined);
});

test('Zarr v3: nodes from consolidated metadata, declared and recognised conventions, documentation and STAC comparison', async () => {
  serve({ [`${STORE}/zarr.json`]: await fixture('arctic-ch4.zarr.json') });
  const context = createDataContext();
  const metadata = await readEmbeddedMetadata({ href: STORE, type: 'application/vnd.zarr; version=3' }, { context });
  assert.equal(metadata.format.id, 'zarr-v3');
  assert.deepEqual(metadata.sources, [`${STORE}/zarr.json`]);
  assert.equal(metadata.nodes.length, 8);
  assert.equal(metadata.nodes[0].path, '');
  assert.equal(metadata.nodes[0].metadata.consolidated_metadata.metadata, undefined, 'descendants are nodes of their own');
  assert.deepEqual(metadata.notes, [{ code: 'consolidated', params: { count: 7, href: `${STORE}/zarr.json` } }]);
  const conventions = Object.fromEntries(metadata.conventions.map(convention => [convention.id, convention]));
  assert.deepEqual(Object.keys(conventions).sort(), ['acdd', 'cf', 'gdal', 'proj', 'spatial']);
  assert.equal(conventions.proj.declaration, 'zarr_conventions');
  assert.deepEqual(conventions.proj.nodes, ['']);
  assert.equal(conventions.proj.resolution, 'vendored');
  assert.equal(conventions.cf.declaration, 'Conventions');
  assert.equal(conventions.cf.version, '1.11');
  assert.equal(conventions.cf.nodes.length, 8);
  assert.equal(conventions.gdal.declaration, 'detected');
  assert.deepEqual(metadata.warnings, []);

  const root = metadata.nodes[0];
  const array = metadata.nodes.find(node => node.path === 'CH4_column_volume_mixing_ratio_dry_air');
  const options = { schemas: context.schemas };
  assert.deepEqual(describeEmbeddedField(metadata, root, ['attributes', 'proj:code'], options).source, { kind: 'convention', id: 'proj', title: 'proj', declaration: 'zarr_conventions' });
  assert.equal(describeEmbeddedField(metadata, root, ['attributes', 'proj:code'], options).title, 'CRS code');
  assert.equal(describeEmbeddedField(metadata, array, ['attributes', 'units'], options).source.id, 'cf');
  assert.equal(describeEmbeddedField(metadata, array, ['shape'], options).source.id, 'zarr-v3');
  assert.equal(describeEmbeddedField(metadata, array, ['codecs', 1, 'configuration', 'level'], options).title, 'Compression level');
  const unknown = describeEmbeddedField(metadata, root, ['attributes', 'attribution'], options);
  assert.equal(unknown.defined, false);

  const item = await fixture('arctic-ch4.zarr.json');
  const asset = { 'proj:code': 'EPSG:4326', 'proj:shape': [800, 7200], 'zarr:zarr_format': 3, 'proj:bbox': [-180, 50, 180, 89] };
  const document = { title: item.attributes.title, keywords: ['XCH4', 'methane', 'CH4', 'TROPOMI', 'Sentinel-5P', 'Copernicus', 'Level 3', 'Arctic'] };
  const statuses = Object.fromEntries(compareWithSTAC(metadata, root, { asset, document }).map(match => [match.entry.id, match.status]));
  assert.equal(statuses['proj-code'], 'same');
  assert.equal(statuses['spatial-shape'], 'same');
  assert.equal(statuses['spatial-bbox'], 'different');
  assert.equal(statuses['zarr-format'], 'same');
  assert.equal(statuses['acdd-title'], 'same');
  assert.equal(statuses['acdd-keywords'], 'same', 'comma-separated keywords compare as a set');
  assert.equal(statuses['spatial-transform'], 'missing');
  assert.equal(statuses['acdd-summary'], 'missing');
});

test('Zarr conventions are identified by UUID; a schema fetched from another URL is registered under that URL', async () => {
  const tessera = await fixture('tessera.zarr.json');
  const files = { [`${STORE}/zarr.json`]: tessera };
  for (const declared of tessera.attributes.zarr_conventions) {
    const tag = declared.schema_url.replace(/\/[0-9a-f]{40}\//, '/refs/tags/v0.1/');
    files[declared.schema_url] = JSON.parse(await readFile(new URL(`../src/schemas/zarr-conventions/${tag.split('/zarr-conventions/')[1]}`, import.meta.url), 'utf8'));
  }
  serve(files);
  const context = createDataContext({ schemaHosts: 'any' });
  const metadata = await readEmbeddedMetadata({ href: STORE, type: 'application/vnd.zarr' }, { context });
  const spatial = metadata.conventions.find(convention => convention.id === 'spatial');
  assert.equal(spatial.known, true, 'the name "spatial:" does not hide the UUID');
  assert.equal(spatial.resolution, 'fetched');
  assert.equal(spatial.documentationUri, 'https://raw.githubusercontent.com/zarr-conventions/spatial/refs/tags/v0.1/schema.json');
  assert.match(spatial.schemaUri, /54d81b7ced/);
  // The declaration does not match the constants of the schema it names: the convention's own check reports it.
  assert.ok(metadata.warnings.some(warning => warning.source === 'spatial' && warning.path.startsWith('/attributes/zarr_conventions')));
  assert.deepEqual(metadata.notes.map(note => note.code), ['not-consolidated']);
  // TESSERA declares spatial before multiscales; spatial's schema documents its additions to `multiscales`, but the key is
  // the multiscales convention's, and `spatial:shape` in its layout is spatial's.
  const root = metadata.nodes.find(node => node.path === '');
  const describe = path => describeEmbeddedField(metadata, root, path, { schemas: context.schemas });
  assert.deepEqual([describe(['attributes', 'multiscales']).source.id, describe(['attributes', 'multiscales']).title], ['multiscales', 'Multiscales']);
  assert.equal(describe(['attributes', 'multiscales', 'layout', 0, 'spatial:shape']).source.id, 'spatial');
  assert.equal(describe(['attributes', 'spatial:dimensions']).source.id, 'spatial');
});

test('Zarr v2: a group inside a store reads the consolidated metadata of the store root', async () => {
  const nodes = await fixture('eopf-nodes.json');
  const zmetadata = { zarr_consolidated_format: 1, metadata: { '.zgroup': { zarr_format: 2 }, '.zattrs': nodes[0].node.attributes,
    'measurements/reflectance/r10m/.zgroup': { zarr_format: 2 }, 'measurements/reflectance/r10m/.zattrs': {} } };
  const { node_type: _type, attributes, ...array } = nodes[1].node;
  zmetadata.metadata['measurements/reflectance/r10m/b02/.zarray'] = array;
  zmetadata.metadata['measurements/reflectance/r10m/b02/.zattrs'] = attributes;
  const product = 'https://example.org/S2.zarr';
  const requests = serve({ [`${product}/.zmetadata`]: zmetadata });
  const context = createDataContext();
  const metadata = await readEmbeddedMetadata({ href: `${product}/measurements/reflectance/r10m`, type: 'application/vnd+zarr' }, { context });
  assert.equal(metadata.format.id, 'zarr-v2');
  assert.deepEqual(metadata.nodes.map(node => [node.path, node.nodeType]), [['', 'group'], ['b02', 'array']]);
  assert.deepEqual(metadata.notes, [{ code: 'store-root', params: { href: `${product}/.zmetadata`, path: 'measurements/reflectance/r10m' } }]);
  assert.ok(requests.includes(`${product}/measurements/reflectance/r10m/zarr.json`), 'Zarr v3 is tried first');
  assert.deepEqual(metadata.conventions.map(convention => `${convention.id}:${convention.declaration}`).sort(), ['eopf:detected', 'xarray:detected']);
  assert.deepEqual(metadata.warnings, []);
  const b02 = metadata.nodes[1];
  assert.equal(describeEmbeddedField(metadata, b02, ['attributes', '_ARRAY_DIMENSIONS'], { schemas: context.schemas }).source.id, 'xarray');
  const candidate = describeEmbeddedField(metadata, b02, ['attributes', 'scale_factor'], { schemas: context.schemas });
  assert.equal(candidate.defined, false);
  assert.deepEqual(candidate.candidates.map(convention => convention.id), ['cf'], 'CF would document it, but the product does not declare CF');
});

let dir;
before(async () => { dir = await mkdtemp(join(tmpdir(), 'observatory-embedded-')); });
after(async () => { await rm(dir, { recursive: true, force: true }); });

/** A netCDF-4 file with a subgroup: flux(time, lat) with CF attributes; time is unlimited. */
async function netcdf4() {
  const path = join(dir, 'embedded.nc');
  const file = new h5.File(path, 'w');
  const scale = (dataset, name, dimid) => {
    dataset.create_attribute('CLASS', 'DIMENSION_SCALE');
    dataset.create_attribute('NAME', name);
    dataset.create_attribute('_Netcdf4Dimid', new Int32Array([dimid]), [1], '<i');
  };
  file.create_dataset({ name: 'time', data: [0, 1], dtype: '<d', maxshape: [null], chunks: [2] });
  scale(file.get('time'), 'time', 0);
  file.get('time').create_attribute('units', 'days since 2020-01-01');
  file.create_dataset({ name: 'lat', data: [60, 61, 62], dtype: '<d' });
  scale(file.get('lat'), 'lat', 1);
  file.create_dataset({ name: 'flux', data: new Float32Array(6), shape: [2, 3], chunks: [1, 3], dtype: '<f', compression: 4 });
  const flux = file.get('flux');
  flux.create_attribute('_Netcdf4Coordinates', new Int32Array([0, 1]), [2], '<i');
  flux.create_attribute('_FillValue', new Float32Array([Number.NaN]), [1], '<f');
  flux.create_attribute('units', 'mol m-2 s-1');
  flux.create_attribute('standard_name', 'surface_upward_mole_flux_of_carbon_dioxide');
  file.create_attribute('Conventions', 'CF-1.8');
  file.create_attribute('title', 'Test flux');
  file.create_group('extra');
  file.get('extra').create_attribute('comment', 'a subgroup');
  file.close();
  return readFile(path);
}

test('netCDF-4: groups, dimensions, variables and attributes without HDF5 internals', async () => {
  const { nodes } = await readNetCDFMetadata(await netcdf4(), { h5, scratchDir: dir });
  assert.deepEqual(nodes.map(node => node.path), ['', 'flux', 'lat', 'time', 'extra']);
  const [root, flux] = nodes;
  assert.equal(root.node.format, 'netCDF-4');
  assert.deepEqual(root.node.dimensions, { time: { size: 2, unlimited: true }, lat: { size: 3 } });
  assert.deepEqual(root.node.attributes, { Conventions: 'CF-1.8', title: 'Test flux' });
  assert.equal(flux.node.data_type, 'float');
  assert.deepEqual(flux.node.dimensions, ['time', 'lat']);
  assert.deepEqual(flux.node.chunk_shape, [1, 3]);
  assert.equal(flux.node.filters[0].id, 1);
  assert.deepEqual(flux.node.attributes, { _FillValue: 'NaN', units: 'mol m-2 s-1', standard_name: 'surface_upward_mole_flux_of_carbon_dioxide' });

  const bytes = await netcdf4();
  const context = createDataContext();
  const metadata = await readEmbeddedMetadata({ href: 'https://example.org/flux.nc', type: 'application/netcdf' }, {
    context, readNetCDF: href => { assert.equal(href, 'https://example.org/flux.nc'); return readNetCDFMetadata(bytes, { h5, scratchDir: dir }); } });
  assert.deepEqual(metadata.warnings, []);
  assert.deepEqual(metadata.conventions.map(convention => `${convention.id} ${convention.version}`), ['cf 1.8']);
  const node = metadata.nodes.find(candidate => candidate.path === 'flux');
  assert.equal(describeEmbeddedField(metadata, node, ['attributes', 'standard_name'], { schemas: context.schemas }).source.id, 'cf');
  assert.equal(describeEmbeddedField(metadata, node, ['attributes', '_FillValue'], { schemas: context.schemas }).source.id, 'cf');
  assert.equal(describeEmbeddedField(metadata, node, ['chunk_shape'], { schemas: context.schemas }).source.id, 'netcdf');
  const comparison = compareWithSTAC(metadata, node, { asset: { 'cube:variables': { flux: { dimensions: ['time', 'lat'], unit: 'mol/m2/s' } } } });
  assert.deepEqual(comparison.map(match => `${match.entry.id} ${match.status}`).sort(),
    ['cf-fill-value missing', 'cf-standard-name missing', 'cf-units related', 'netcdf-dimension-names same']);
});

test('GeoTIFF: tags, GeoKeys, GDAL metadata and nodata read by range requests', async () => {
  const bytes = new Uint8Array(writeArrayBuffer(new Uint8Array(16).fill(3), {
    width: 4, height: 4, ModelPixelScale: [10, 10, 0], ModelTiepoint: [0, 0, 0, 600000, 9800020, 0],
    GeographicTypeGeoKey: 4326, ProjectedCSTypeGeoKey: 32723, GTModelTypeGeoKey: 1, GTRasterTypeGeoKey: 1,
    GDAL_NODATA: '0',
  }));
  const href = 'https://example.org/b04.tif';
  serve({ [href]: bytes });
  const context = createDataContext();
  const metadata = await readEmbeddedMetadata({ href, type: 'image/tiff; application=geotiff' }, { context });
  assert.equal(metadata.format.id, 'tiff');
  assert.deepEqual(metadata.nodes.map(node => node.nodeType), ['file', 'image']);
  const image = metadata.nodes[1];
  assert.equal(image.metadata.tags.ImageWidth, 4);
  assert.deepEqual(image.metadata.tags.ModelPixelScaleTag, [10, 10, 0]);
  assert.equal(image.metadata.tags.GDAL_NODATA, '0');
  assert.equal(image.metadata.tags.GeoKeyDirectory, undefined, 'decoded into geo_keys');
  assert.equal(image.metadata.geo_keys.ProjectedCRSGeoKey, 32723);
  assert.deepEqual(metadata.conventions.map(convention => convention.id).sort(), ['gdal', 'geotiff']);
  assert.deepEqual(metadata.warnings, []);
  assert.equal(describeEmbeddedField(metadata, image, ['geo_keys', 'ProjectedCRSGeoKey'], { schemas: context.schemas }).title, 'Projected CRS');
  assert.equal(describeEmbeddedField(metadata, image, ['tags', 'Compression'], { schemas: context.schemas }).source.id, 'tiff');
  const statuses = Object.fromEntries(compareWithSTAC(metadata, image, { asset: { nodata: 0 }, document: { 'proj:code': 'EPSG:32723', 'proj:shape': [4, 5] } })
    .map(match => [match.entry.id, match.status]));
  assert.equal(statuses['geotiff-projected-crs'], 'same');
  assert.equal(statuses['gdal-nodata'], 'same');
  assert.equal(statuses['tiff-length'], 'same');
  assert.equal(statuses['tiff-width'], 'different');
});

test('GDAL_METADATA items are grouped by band and domain', () => {
  const parsed = parseGDALMetadata('<GDALMetadata><Item name="AREA_OR_POINT">Area</Item><Item name="SCALE" sample="1" role="scale">0.0001</Item>'
    + '<Item name="DESCRIPTION" sample="0" role="description">Red &amp; near</Item><Item name="X" domain="IMAGERY">1</Item></GDALMetadata>');
  assert.deepEqual(parsed, { dataset: { AREA_OR_POINT: 'Area', 'IMAGERY:X': '1' }, bands: [{ DESCRIPTION: 'Red & near' }, { SCALE: '0.0001' }] });
});

import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import test, { afterEach, beforeEach } from 'node:test';
import Ajv from 'ajv';

import {
  buildDataFrom,
  buildSTACFrom,
  DataAsset,
  DataCatalog,
  DataChildNode,
  DataCollection,
  DataFeature,
  DataItemNode,
  getSTACComponentSchemaInfo,
  getSTACComponentFieldSchemaInfo,
  getSTACFieldSchemaInfo,
  STACCatalog,
  STACCollection,
  STACFeature,
  createDataContext,
} from '../dist/index.js';

const realFetch = globalThis.fetch;

function validCatalog(overrides = {}) {
  return {
    stac_version: '1.1.0',
    type: 'Catalog',
    id: 'root',
    description: 'Catalog description',
    links: [],
    ...overrides,
  };
}

function validCollection(overrides = {}) {
  return {
    stac_version: '1.1.0',
    type: 'Collection',
    id: 'coll',
    description: 'Collection description',
    license: 'proprietary',
    extent: {
      spatial: { bbox: [[-180, -90, 180, 90]] },
      temporal: { interval: [[null, null]] },
    },
    links: [],
    ...overrides,
  };
}

function validFeature(overrides = {}) {
  return {
    stac_version: '1.1.0',
    type: 'Feature',
    id: 'feat',
    geometry: null,
    properties: {
      datetime: '2020-05-01T00:00:00Z',
    },
    links: [],
    assets: {},
    ...overrides,
  };
}

function omitKey(object, key) {
  const { [key]: _omitted, ...rest } = object;
  return rest;
}

test('a data context\'s STAC rewriters repair matching documents before validation, without mutating published input', async () => {
  const href = 'https://example.org/stac/item.json';
  const original = validFeature({ id: 'item', links: [{ rel: 'collection', href: './collection.json' }] });
  const snapshot = structuredClone(original);
  const context = createDataContext({ rewriters: [(document, source) => source === href ? [{
    asset: '/collection', reason: 'The linked Collection declares id "verified".',
    matches: data => data.collection === undefined, transform: data => { data.collection = 'verified'; return data; },
  }] : undefined] });
  stubFetch({ [href]: original });
  const result = await buildSTACFrom(href, { context });
  assert.equal(result.raw.collection, 'verified');
  assert.equal(result.context, context);
  assert.deepEqual(original, snapshot);
  assert.deepEqual(result.metadataRewrites.map(rewrite => rewrite.asset), ['/collection']);
  assert.match(result.metadataRewrites[0].diff, /^\+.*"collection": "verified"/m);
  assert.ok(result.validationWarnings.some(warning => warning.path === '/collection' && warning.message.includes('Published STAC')));
  stubFetch({ [href]: result.raw });
  assert.deepEqual((await buildSTACFrom(href, { context })).metadataRewrites, []);
  stubFetch({ ['https://example.org/other.json']: original });
  await assert.rejects(buildSTACFrom('https://example.org/other.json', { context }), /collection/);
  // Other contexts, the default one included, do not see the repair.
  stubFetch({ [href]: original });
  await assert.rejects(buildSTACFrom(href), /collection/);
  await assert.rejects(buildSTACFrom(href, { context: createDataContext() }), /collection/);
});

test('extension schemas a permissive context fetches stay invisible to other contexts', async () => {
  const extension = 'https://schemas.example.org/demo/v1.0.0/schema.json';
  const schema = { $schema: 'http://json-schema.org/draft-07/schema#', $id: `${extension}#`, title: 'Demo Extension',
    type: 'object', properties: { properties: { type: 'object', properties: { 'demo:value': { title: 'Demo value', type: 'number' } } } } };
  const href = 'https://example.org/stac/demo.json';
  const document = validFeature({ id: 'demo', stac_extensions: [extension], properties: { datetime: '2020-05-01T00:00:00Z', 'demo:value': 'text' } });
  const calls = stubFetch({ [href]: document, [extension]: schema });
  const any = createDataContext({ schemaHosts: 'any' });
  const permissive = await buildSTACFrom(href, { context: any });
  assert.ok(any.schemas.has(extension));
  assert.ok(permissive.validationWarnings.some(warning => warning.path === '/properties/demo:value'));
  const strict = await buildSTACFrom(href);
  assert.equal(strict.context.schemas.has(extension), false);
  assert.ok(strict.validationWarnings.some(warning => warning.path === '/stac_extensions/0' && /allowlist/.test(warning.message)));
  assert.ok(!strict.validationWarnings.some(warning => warning.path === '/properties/demo:value'));
  assert.equal(calls.urls.filter(url => url === extension).length, 1);
});

/**
 * Installs a fake `fetch` that serves the given documents keyed by absolute URL.
 * Returns a call counter so tests can assert de-duplication of in-flight requests.
 */
function stubFetch(routes) {
  const calls = { count: 0, urls: [] };
  globalThis.fetch = async (input) => {
    const url = String(input);
    calls.count += 1;
    calls.urls.push(url);
    const entry = routes[url];
    if (!entry) {
      return {
        ok: false,
        status: 404,
        statusText: 'Not Found',
        json: async () => ({}),
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      url,
      json: async () => entry,
      text: async () => JSON.stringify(entry),
    };
  };
  return calls;
}

beforeEach(() => {
  globalThis.fetch = realFetch;
});

afterEach(() => {
  globalThis.fetch = realFetch;
});

test('Observatory schema generation synchronizes the submodule and checks drift without writes', () => {
  const root = mkdtempSync(join(tmpdir(), 'observatory-schemas-'));
  try {
    const scripts = join(root, 'packages/data/scripts');
    const sourceDir = join(root, 'schemas/observatory');
    const targetDir = join(root, 'packages/data/src/schemas/observatory');
    for (const dir of [scripts, sourceDir, targetDir]) mkdirSync(dir, { recursive: true });
    const script = join(scripts, 'generate-schemas.mjs');
    copyFileSync(new URL('../scripts/generate-schemas.mjs', import.meta.url), script);
    const source = join(sourceDir, 'schema.json');
    const target = join(targetDir, 'schema.json');
    const registry = join(root, 'packages/data/src/schemas.ts');
    const run = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: tmpdir(), encoding: 'utf8' });
    const missing = run('--check');
    assert.equal(missing.status, 1);
    assert.match(missing.stderr, /git submodule update --init --recursive/);
    writeFileSync(source, '{"$id":"https://example.org/schema.json","title":"Local edit"}\r\n');
    writeFileSync(target, '{"$id":"https://example.org/schema.json","title":"Old copy"}\n');
    writeFileSync(registry, 'old registry');
    const oldCopy = readFileSync(target, 'utf8');
    const stale = run('--check');
    assert.equal(stale.status, 1);
    assert.match(stale.stdout, /Observatory schema copy is out of date/);
    assert.equal(readFileSync(target, 'utf8'), oldCopy);
    assert.equal(readFileSync(registry, 'utf8'), 'old registry');
    const generated = run();
    assert.equal(generated.status, 0, generated.stderr);
    assert.equal(readFileSync(target, 'utf8'), readFileSync(source, 'utf8').replaceAll('\r\n', '\n'));
    const checked = run('--check');
    assert.equal(checked.status, 0, checked.stderr);
    const currentRegistry = readFileSync(registry, 'utf8');
    assert.equal(run().status, 0);
    assert.equal(readFileSync(registry, 'utf8'), currentRegistry);
    writeFileSync(source, '{"$id":"https://example.org/schema.json","title":"Another local edit"}\n');
    assert.equal(run('--check').status, 1);
    assert.equal(run().status, 0);
    assert.equal(JSON.parse(readFileSync(target, 'utf8')).title, 'Another local edit');
    assert.equal(run('--check').status, 0);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Observatory combined schema validates separate ICOS quantities and Item-only placement', async () => {
  const { default: addFormats } = await import('ajv-formats');
  const schema = JSON.parse(readFileSync(new URL('../src/schemas/observatory/schema.json', import.meta.url), 'utf8'));
  const cf = JSON.parse(readFileSync(new URL('../src/schemas/stac-extensions/cf/v1.0.0/schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(cf);
  const validate = ajv.compile(schema);
  const item = validFeature({
    stac_extensions: [schema.$id],
    properties: {
      datetime: '2020-05-01T00:00:00Z',
      'in_situ:station_altitude': 565,
      'in_situ:sensor_height_above_ground': 12,
      'other:metadata': true,
    },
  });
  assert.equal(validate(item), true, JSON.stringify(validate.errors));
  for (const properties of [
    {},
    { 'in_situ:station_altitude': -10 },
    { 'in_situ:sensor_height_above_ground': 0 },
    { 'in_situ:sampling_height': 12 },
    { 'in_situ:station_altitude': 565, 'in_situ:station_altitude_vertical_datum': 'https://example.org/verified-datum' },
  ]) assert.equal(validate({ ...item, properties }), true, JSON.stringify(validate.errors));
  for (const properties of [
    { 'in_situ:station_altitude': '565' },
    { 'in_situ:station_altitude': null },
    { 'in_situ:sensor_height_above_ground': -1 },
    { 'in_situ:sensor_height_above_ground': '12 m' },
    { 'in_situ:sampling_height': null },
    { 'in_situ:station_altitude': 565, 'in_situ:typo': 12 },
    { 'in_situ:sampling_height': 12, 'in_situ:station_altitude_vertical_datum': 'datum' },
    { 'in_situ:station_altitude': 565, 'in_situ:station_altitude_vertical_datum': '' },
  ]) assert.equal(validate({ ...item, properties }), false, JSON.stringify(properties));
  for (const overrides of [
    { type: 'Collection', 'in_situ:station_altitude': 565 },
    { type: 'Catalog' },
    { stac_extensions: [] },
    { stac_extensions: ['urn:unrelated:extension'] },
    { properties: null },
    { 'in_situ:station_altitude': 565 },
    { assets: { data: { href: 'data.csv', 'in_situ:sampling_height': 12 } } },
    { links: [{ rel: 'via', href: 'https://example.org', 'in_situ:sampling_height': 12 }] },
  ]) assert.equal(validate({ ...item, ...overrides }), false, JSON.stringify(overrides));
  assert.equal(validate(omitKey(item, 'stac_extensions')), false);
  assert.equal(validate(omitKey(item, 'properties')), false);
});

test('Observatory development schema validates column metadata, CF modifiers and in-situ placement', async () => {
  const { default: addFormats } = await import('ajv-formats');
  const schema = JSON.parse(readFileSync(new URL('../src/schemas/observatory/schema.json', import.meta.url), 'utf8'));
  const cf = JSON.parse(readFileSync(new URL('../src/schemas/stac-extensions/cf/v1.0.0/schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(cf);
  const validate = ajv.compile(schema);
  const columns = [{ name: 'AT', unit: 'K', 'cf:standard_name': 'air_temperature', 'obs:role': 'measurement',
    'obs:related': [{ column: 'AT-SE', relation: 'standard_error', uncertainty_type: 'absolute', multiplier: 1 }] },
  { name: 'AT-SE', 'cf:standard_name': 'air_temperature standard_error', 'obs:role': 'ancillary' }];
  const declaration = { stac_extensions: [schema.$id] };
  for (const doc of [
    validCollection({ ...declaration, 'table:columns': columns }),
    validFeature({ ...declaration, properties: { datetime: null, 'table:columns': columns, 'in_situ:station_altitude': -10 } }),
    validCollection({ ...declaration, assets: { data: { href: 'data.csv', 'table:columns': columns } } }),
    validCollection({ ...declaration, item_assets: { data: { 'table:columns': columns } } }),
  ]) assert.equal(validate(doc), true, JSON.stringify(validate.errors));
  for (const extra of [
    { 'cf:cell_methods': ['time: standard_deviation'] },
    { 'obs:categories': [{ value: 0, meaning: 'good' }] },
    { 'obs:temporal_extent': ['2020-01-01T00:00:00Z', null] },
    { 'obs:temporal_extent': ['2020-01-01', '2020-12-31'] },
    { 'cf:standard_name': 'air_temperature number_of_observations' },
  ]) assert.equal(validate(validCollection({ ...declaration, 'table:columns': [{ name: 'x', ...extra }] })), true, JSON.stringify(validate.errors));
  for (const extra of [
    { 'obs:role': 'error' }, { 'obs:typo': true }, { 'cf:typo': true },
    { 'cf:standard_name': 'air_temperature standard_deviation' }, { 'cf:standard_name': '' },
    { 'cf:cell_methods': 'time: mean' },
    { 'obs:related': [{ column: 'x', relation: 'standard_error' }] },
    { 'obs:related': [{ column: 'x', relation: 'confidence_interval_lower', confidence_level: 95, uncertainty_type: 'absolute' }] },
    { 'obs:related': [{ column: 'x', relation: 'quality_flag', multiplier: 2 }] },
    { 'obs:categories': [{ value: 0, meaning: 'not good' }] },
    { 'obs:temporal_extent': [null, null] }, { 'obs:temporal_extent': ['2020-99-99', null] },
  ]) assert.equal(validate(validCollection({ ...declaration, 'table:columns': [{ name: 'x', ...extra }] })), false, JSON.stringify(extra));
  for (const doc of [
    validCollection({ ...declaration, 'in_situ:sampling_height': 12 }),
    validFeature({ ...declaration, 'table:columns': columns }),
    validFeature({ ...declaration, properties: { 'obs:role': 'measurement' } }),
    validFeature({ ...declaration, properties: { 'in_situ:station_altitude_vertical_datum': 'datum' } }),
    validCollection({ stac_extensions: [], 'table:columns': columns }),
  ]) assert.equal(validate(doc), false, JSON.stringify(doc));
});

test('Observatory scan emits literal, idempotent, unit-guarded metadata patches', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const hints = JSON.parse(readFileSync(new URL('../src/observatory-variable-hints.json', import.meta.url), 'utf8'));
  const source = hints.containers.find(container => container.columns.some(column => column.signature[0] === 'std_c'));
  const columns = source.columns.map(column => ({ name: column.signature[0], title: column.signature[1], description: column.signature[2], unit: column.unit }));
  const doc = validCollection({ stac_extensions: ['https://stac-extensions.github.io/table/v1.2.0/schema.json'], 'table:columns': columns });
  const before = JSON.stringify(doc);
  const findings = lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata');
  assert.equal(JSON.stringify(doc), before);
  function patchesFrom(findings) {
    return findings.flatMap(finding => [...finding.recommendation.matchAll(/```json\n([\s\S]*?)\n```/g)]
      .flatMap(match => { const value = JSON.parse(match[1]); return Array.isArray(value) ? value : []; }));
  }
  const patches = patchesFrom(findings);
  const at = name => `/table:columns/${columns.findIndex(column => column.name === name)}`;
  const related = name => patches.find(patch => patch.path === `${at(name)}/obs:related`)?.value ?? [];
  assert.deepEqual(related('F_c'), [{ column: 'Qc_F_c', relation: 'quality_flag' }]);
  assert.deepEqual(related('NEE'), [{ column: 'Qc_gapf_NEE', relation: 'processing_flag' }]);
  assert.deepEqual(related('av_c'), [{ column: 'std_c', relation: 'standard_deviation' }]);
  assert.deepEqual(related('av_u'), []);
  assert.ok(!patches.some(patch => patch.path === `${at('F_c')}/cf:standard_name`));
  assert.equal(patches.find(patch => patch.path === `${at('av_t')}/cf:standard_name`).value, 'air_temperature');
  assert.match(findings.find(finding => finding.path === '/stac_extensions').recommendation, /mutable work in progress, not a versioned release/);
  assert.ok(findings.some(finding => finding.recommendation.includes('standard_error modifier')));
  assert.ok(findings.some(finding => finding.recommendation.includes('18.01528e-6')));
  const changed = structuredClone(doc);
  changed['table:columns'][columns.findIndex(column => column.name === 'av_t')].unit = 'kg';
  assert.ok(!patchesFrom(lintSTACDocument(changed).filter(finding => finding.code === 'variable-metadata'))
    .some(patch => patch.path === `${at('av_t')}/cf:standard_name`));
  for (const patch of patches) {
    const parts = patch.path.slice(1).split('/').map(part => part.replaceAll('~1', '/').replaceAll('~0', '~'));
    const key = parts.pop();
    const target = parts.reduce((value, part) => value[part], doc);
    if (patch.op === 'remove') delete target[key];
    else if (key === '-') target.push(patch.value);
    else target[key] = patch.value;
  }
  assert.deepEqual(patchesFrom(lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata')), []);
});

test('data features inherit top-level collection descriptions, column and dimension metadata without changing raw documents', async () => {
  const { DataCollection, STACCollection } = await import('../dist/index.js');
  const columns = [{ name: 'value', unit: 'K' }];
  const dimensions = { time: { type: 'temporal', extent: [null, null], step: 'PT30M' } };
  const collection = new DataCollection(new STACCollection(validCollection({ sourceHref: 'https://example.com/collection.json',
    description: 'Collection method and citation.',
    'table:columns': columns, 'cube:dimensions': dimensions, links: [{ rel: 'item', href: './item.json' }] })));
  const before = JSON.stringify(collection.stac.raw);
  stubFetch({ 'https://example.com/item.json': validFeature() });
  const feature = await collection.itemNodes[0].get();
  assert.deepEqual(feature.effectiveProperties['table:columns'], columns);
  assert.deepEqual(feature.effectiveProperties['cube:dimensions'], dimensions);
  assert.equal(feature.effectiveProperties.description, 'Collection method and citation.');
  assert.equal(feature.ownProperties.description, undefined);
  assert.equal(feature.stac.raw.properties.description, undefined);
  const overridden = new DataFeature(new STACFeature(validFeature({ properties: { description: 'Item description.' } })), collection.effectiveProperties);
  assert.equal(overridden.effectiveProperties.description, 'Item description.');
  assert.equal(JSON.stringify(collection.stac.raw), before);
  assert.equal(feature.ownProperties['table:columns'], undefined);
  assert.equal(feature.stac.raw.properties['table:columns'], undefined);
});

test('CSV sampling hints describe start coordinates and period without inventing timezone metadata', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const doc = validFeature({ id: 'Hyytiala_2_flux', assets: { january: { href: 'data.csv', type: 'text/csv',
    start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-31T23:59:59Z' } } });
  const before = JSON.stringify(doc);
  const hint = lintSTACDocument(doc).find(finding => finding.code === 'sampling-metadata');
  assert.equal(hint.path, '/assets/january');
  assert.match(hint.recommendation, /PT30M/);
  assert.match(hint.recommendation, /only after confirming/);
  assert.match(hint.recommendation, /TIMESTAMP_START/);
  assert.match(hint.recommendation, /missing timestamps become NaN/);
  assert.equal(JSON.stringify(doc), before);
  doc.assets.january['cube:dimensions'] = { time: { type: 'temporal', extent: ['2020-01-01T00:00:00Z', null], step: 'PT30M' } };
  assert.ok(!lintSTACDocument(doc).some(finding => finding.code === 'sampling-metadata'));
  const unrelated = validFeature({ assets: { csv: { href: 'data.csv', type: 'text/csv' } } });
  assert.ok(!lintSTACDocument(unrelated).find(finding => finding.code === 'sampling-metadata').recommendation.includes('```json'));
});

test('Datacube CF hints include conditional Observatory declaration guidance before publication', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const schema = JSON.parse(readFileSync(new URL('../../../schemas/observatory/schema.json', import.meta.url), 'utf8'));
  const hints = JSON.parse(readFileSync(new URL('../src/observatory-variable-hints.json', import.meta.url), 'utf8'));
  const source = hints.containers.find(container => container.kind === 'cube:variables'
    && container.columns.some(column => column.signature[0] === 'CO2_flux_net'));
  assert.ok(source);
  const doc = validCollection({ stac_extensions: ['https://stac-extensions.github.io/datacube/v2.2.0/schema.json'],
    'cube:variables': source.columns.map(column => ({ name: column.signature[0], title: column.signature[1], description: column.signature[2], unit: column.unit })) });
  const finding = lintSTACDocument(doc).find(finding => finding.code === 'variable-metadata' && finding.path === '/stac_extensions');
  assert.ok(finding);
  assert.ok(finding.recommendation.includes(schema.$id));
  assert.match(finding.recommendation, /Observatory is not required for that placement alone/);
  assert.match(finding.recommendation, /Confirm the schema is deployed before adoption/);
  const patches = JSON.parse([...finding.recommendation.matchAll(/```json\n([\s\S]*?)\n```/g)][0][1]);
  assert.deepEqual(patches, [{ op: 'add', path: '/stac_extensions/-', value: 'https://stac-extensions.github.io/cf/v1.0.0/schema.json' }]);
});

test('Observatory reviewed suggestions conform to the current source schema', async () => {
  const { default: addFormats } = await import('ajv-formats');
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const schema = JSON.parse(readFileSync(new URL('../../../schemas/observatory/schema.json', import.meta.url), 'utf8'));
  const vendored = JSON.parse(readFileSync(new URL('../src/schemas/observatory/schema.json', import.meta.url), 'utf8'));
  assert.deepEqual(vendored, schema);
  const hints = JSON.parse(readFileSync(new URL('../src/observatory-variable-hints.json', import.meta.url), 'utf8'));
  const cf = JSON.parse(readFileSync(new URL('../src/schemas/stac-extensions/cf/v1.0.0/schema.json', import.meta.url), 'utf8'));
  const ajv = new Ajv({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addSchema(cf);
  ajv.addSchema(schema);
  const validate = ajv.compile({ $ref: `${schema.$id}#/definitions/column` });
  for (const container of hints.containers.filter(container => container.kind === 'table:columns')) {
    for (const hint of container.columns) {
      const column = { name: hint.signature[0], ...hint.add, ...hint.candidate };
      assert(validate(column), `${column.name}: ${JSON.stringify(validate.errors)}`);
    }
    const doc = validCollection({ stac_extensions: [schema.$id],
      'table:columns': container.columns.map(hint => ({ name: hint.signature[0], ...hint.add })) });
    assert.deepEqual(lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata-invalid'), []);
  }
});

test('Observatory temporal hints withhold schema-incompatible legacy coverage', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  for (const extent of ['2021-02-29/2021-03-01', '2020-01-01/2020-13-01', '2021-01-01/2020-01-01']) {
    const doc = validCollection({ 'table:columns': [{ name: 'value', temporal_extent: extent }] });
    const findings = lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata');
    assert.ok(findings.some(finding => finding.recommendation.includes('Review temporal_extent manually')), extent);
    assert.ok(!findings.some(finding => finding.recommendation.includes('```json')), extent);
    assert.equal(doc['table:columns'][0].temporal_extent, extent);
  }
  for (const extent of ['2020-02-29/2020-03-01', '2020-01-01/2020-01-01']) {
    const findings = lintSTACDocument(validCollection({ 'table:columns': [{ name: 'value', temporal_extent: extent }] }));
    assert.ok(findings.some(finding => finding.recommendation?.includes('/obs:temporal_extent')), extent);
  }
});

test('Observatory scan checks references, category uniqueness, temporal ordering and declaration help', async () => {
  const { lintSTACDocument, getSTACDocumentFieldSchemaInfo } = await import('../dist/metadata.js');
  const schema = JSON.parse(readFileSync(new URL('../src/schemas/observatory/schema.json', import.meta.url), 'utf8'));
  const doc = validCollection({ stac_extensions: [schema.$id], assets: { 'a/b': { href: 'data.csv', 'table:columns': [
    { name: 'flux', 'obs:related': [{ column: 'missing', relation: 'quality_flag' }] },
    { name: 'flag', 'obs:categories': [{ value: 0, meaning: 'good' }, { value: 0, meaning: 'bad' }] },
    { name: 'x', 'obs:temporal_extent': ['2021-01-01', '2020-01-01'] },
  ] } } });
  const invalid = lintSTACDocument(doc).filter(finding => finding.code === 'variable-metadata-invalid');
  assert.equal(invalid.length, 3);
  assert.ok(invalid.every(finding => finding.path.startsWith('/assets/a~1b/table:columns/')));
  assert.equal(getSTACDocumentFieldSchemaInfo({ type: 'Feature', stacVersion: '1.1.0', stacExtensions: [schema.$id] }, 'properties', 'in_situ:sampling_height').defined, true);
  const temporal = lintSTACDocument(validCollection({ 'table:columns': [{ name: 'x', temporal_extent: '2000-01-01/2021-12-31' }] }));
  assert.ok(temporal.some(finding => finding.recommendation?.includes('"obs:temporal_extent"') || finding.recommendation?.includes('/obs:temporal_extent')));
  assert.ok(temporal.some(finding => finding.path === '/stac_extensions' && finding.recommendation.includes(schema.$id)));
});

test('Datacube variable arrays produce an actionable warning without alternative-branch noise', async () => {
  const href = 'https://example.com/datacube-collection.json';
  stubFetch({ [href]: validCollection({
    stac_extensions: ['https://stac-extensions.github.io/datacube/v2.3.0/schema.json'],
    'cube:dimensions': { time: { type: 'temporal', extent: [null, null] } },
    'cube:variables': [{ name: 'CO2_flux_net', unit: 'mol m-2 s-1' }],
    assets: { data: { href: 'https://example.com/data.nc', type: 'application/netcdf' } },
    links: [{ rel: 'self', href: './collection.json' }],
  }) });
  const component = await buildSTACFrom(href);
  assert.deepEqual(component.validationWarnings, [
    { path: '/links/0/href', message: 'The self link must use an absolute URL.' },
    { path: '/cube:variables', message: 'Datacube variables must be an object keyed by variable name, not an array. Preserve each variable\'s metadata and include its dimensions.' },
  ]);
});

test('Datacube diagnostics use the context\'s fetched schema for unvendored Datacube versions', async () => {
  const uri = 'https://stac-extensions.github.io/datacube/v2.2.0/schema.json';
  const vendored = readFileSync(new URL('../src/schemas/stac-extensions/datacube/v2.3.0/schema.json', import.meta.url), 'utf8');
  const href = 'https://example.com/datacube-v2.2.0.json';
  stubFetch({ [uri]: JSON.parse(vendored.replaceAll('/datacube/v2.3.0/', '/datacube/v2.2.0/')), [href]: validCollection({
    stac_extensions: [uri],
    'cube:dimensions': { time: { type: 'temporal', extent: [null, null] } },
    'cube:variables': [{ name: 'CO2_flux_net', unit: 'mol m-2 s-1' }],
  }) });
  const component = await buildSTACFrom(href, { context: createDataContext() });
  assert.deepEqual(component.validationWarnings, [
    { path: '/cube:variables', message: 'Datacube variables must be an object keyed by variable name, not an array. Preserve each variable\'s metadata and include its dimensions.' },
  ]);
});

test('Datacube respects alternative placements, partial definitions and variable schema requirements', async () => {
  const uri = 'https://stac-extensions.github.io/datacube/v2.3.0/schema.json';
  const cube = { 'cube:dimensions': { time: { type: 'temporal', extent: [null, null] } },
    'cube:variables': { flux: { dimensions: ['time'] } } };
  const href = 'https://example.com/cube.json';
  const documents = [
    validCollection(cube),
    validFeature({ properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2021-01-01T00:00:00Z', ...cube } }),
    validCollection({ assets: { data: { href: 'data.nc', ...cube }, ordinary: { href: 'other.nc' } } }),
    validFeature({ assets: { data: { href: 'data.nc', ...cube } } }),
    validCollection({ item_assets: { data: { type: 'application/netcdf', 'cube:variables': { scalar: { dimensions: [] } } } } }),
    validCollection({ summaries: { 'cube:variables': [{ name: 'summary, not a Variable Object' }] } }),
    validCollection({ ...cube, assets: { invalidAlternative: { href: 'data.nc', 'cube:variables': [] } } }),
  ];
  for (const document of documents) {
    stubFetch({ [href]: { ...document, stac_extensions: [uri] } });
    assert.deepEqual((await buildSTACFrom(href)).validationWarnings, [], JSON.stringify(document));
  }
  for (const document of [validCollection(), validFeature(), validCollection({ assets: {} }), validCollection({ item_assets: {} })]) {
    stubFetch({ [href]: { ...document, stac_extensions: [uri] } });
    const warnings = (await buildSTACFrom(href)).validationWarnings;
    assert.equal(warnings.length, 1);
    assert.equal(warnings[0].path, '/stac_extensions/0');
    assert.match(warnings[0].message, /Datacube is declared/);
  }
  stubFetch({ [href]: validCatalog({ stac_extensions: [uri] }) });
  assert.match((await buildSTACFrom(href)).validationWarnings[0].message, /not Catalogs/);
  for (const [group, document] of [
    ['properties', validFeature({ properties: { datetime: '2020-01-01T00:00:00Z', ...cube, 'cube:variables': [] } })],
    ['assets/data~1~0', validCollection({ assets: { 'data/~': { href: 'data.nc', ...cube, 'cube:variables': [] } } })],
    ['item_assets/data', validCollection({ item_assets: { data: { type: 'application/netcdf', 'cube:variables': [] } } })],
  ]) {
    stubFetch({ [href]: { ...document, stac_extensions: [uri] } });
    assert.deepEqual((await buildSTACFrom(href)).validationWarnings.map(warning => warning.path), [`/${group}/cube:variables`]);
  }
  stubFetch({ [href]: validCollection({ stac_extensions: [uri], ...cube,
    'cube:variables': { 'bad/~': { variable_type: 'invalid' } } }) });
  const variableWarnings = (await buildSTACFrom(href)).validationWarnings;
  assert.ok(variableWarnings.some(warning => warning.path === '/cube:variables/bad~1~0/dimensions'));
  assert.ok(variableWarnings.some(warning => warning.path === '/cube:variables/bad~1~0/variable_type' && warning.message.includes('auxiliary')));
  assert.ok(!variableWarnings.some(warning => warning.path.endsWith('/type')));
});

test('Datacube dimension diagnostics select applicable shapes without spurious alternatives', async () => {
  const href = 'https://example.com/dimensions.json';
  const uri = 'https://stac-extensions.github.io/datacube/v2.3.0/schema.json';
  const valid = [
    { type: 'spatial', axis: 'x', extent: [0, 10], reference_system: 3067 },
    { type: 'spatial', axis: 'z', values: ['surface', 'top'] },
    { type: 'temporal', extent: ['2020-01-01', null], step: 'P1D' },
    { type: 'temporal', extent: [0, 360], step: 1, reference_system: '360_day calendar' },
    { type: 'bands', values: ['red', 'nir'] },
    { type: 'geometry', bbox: [0, 0, 10, 10] },
  ];
  for (const dimension of valid) {
    stubFetch({ [href]: validCollection({ stac_extensions: [uri], 'cube:dimensions': { dim: dimension } }) });
    assert.deepEqual((await buildSTACFrom(href)).validationWarnings, [], JSON.stringify(dimension));
  }
  for (const [dimension, suffix, text] of [
    [null, '', /must be an object/],
    [{ type: 'spatial', extent: [0, 1] }, '/axis', /"x", "y", or "z"/],
    [{ type: 'spatial', axis: 'x' }, '/extent', /requires/],
    [{ type: 'spatial', axis: 'z' }, '', /either "extent" or "values"/],
    [{ type: 'bands' }, '', /either "extent" or "values"/],
    [{ type: 'geometry', bbox: [0, 1, 2] }, '/bbox', /4 or 6 numbers/],
    [{ type: 'spatial', axis: 'x', extent: [0, 1], reference_system: {} }, '/reference_system', /PROJJSON/],
    [{ type: 'temporal', extent: ['2020-01-01', null], axis: 'x' }, '/axis', /must not have/],
    [{ type: 'temporal', extent: ['2020-01-01', false] }, '/extent/1', /string.*null/],
    [{ type: 'spatial', axis: 'y', extent: [null, 1] }, '/extent/0', /number/],
  ]) {
    stubFetch({ [href]: validCollection({ stac_extensions: [uri], 'cube:dimensions': { 'dim/~': dimension } }) });
    const warnings = (await buildSTACFrom(href)).validationWarnings;
    assert.ok(warnings.some(warning => warning.path === `/cube:dimensions/dim~1~0${suffix}` && text.test(warning.message)), JSON.stringify(warnings));
    assert.ok(warnings.every(warning => !/must NOT be valid|anyOf|oneOf|constant/.test(warning.message)));
  }
});

test('Datacube diagnostics retain independent dimension errors and normalized declaration paths', async () => {
  const uri = 'https://stac-extensions.github.io/datacube/v2.3.0/schema.json';
  const href = 'https://example.com/cube-errors.json';
  stubFetch({ [href]: validCollection({ stac_extensions: [uri], 'cube:dimensions': {
    broken: { type: 123, axis: 'x', step: 'bad' },
    time: { type: 'temporal', extent: [null, null], step: false },
  } }) });
  const warnings = (await buildSTACFrom(href)).validationWarnings;
  for (const path of ['/cube:dimensions/broken', '/cube:dimensions/broken/type', '/cube:dimensions/broken/axis',
    '/cube:dimensions/broken/step', '/cube:dimensions/time/step']) {
    assert.ok(warnings.some(warning => warning.path === path), `${path}: ${JSON.stringify(warnings)}`);
  }
  assert.match(warnings.find(warning => warning.path === '/cube:dimensions/time/step').message, /string.*null/);
  stubFetch({ [href]: validCollection({ stac_extensions: [`${uri}#`] }) });
  assert.equal((await buildSTACFrom(href)).validationWarnings[0].path, '/stac_extensions/0');
});

test('buildSTACFrom dispatches to STACCatalog', async () => {
  stubFetch({
    'https://example.com/catalog.json': validCatalog(),
  });

  const component = await buildSTACFrom('https://example.com/catalog.json');

  assert.ok(component instanceof STACCatalog);
  assert.equal(component.type, 'Catalog');
  assert.equal(component.id, 'root');
  assert.equal(component.description, 'Catalog description');
  assert.equal(component.sourceHref, 'https://example.com/catalog.json');
});

test('schema metadata exposes component and field titles', () => {
  const componentInfo = getSTACComponentSchemaInfo('Feature', '1.1.0');
  const componentFieldInfo = getSTACComponentFieldSchemaInfo('Catalog', '1.1.0', 'description');

  assert.equal(componentInfo?.title, 'STAC Item');
  assert.equal(componentFieldInfo?.title, 'Description');
});

test('schema metadata resolves vendored translations by locale', () => {
  assert.equal(getSTACComponentSchemaInfo('Feature', '1.1.0', 'fi')?.title, 'STAC-kohde');
  assert.equal(getSTACComponentSchemaInfo('Feature', '1.1.0', 'sv')?.title, 'STAC-objekt');
  assert.equal(getSTACComponentFieldSchemaInfo('Catalog', '1.1.0', 'description', 'fi')?.title, 'Kuvaus');
  assert.equal(getSTACComponentFieldSchemaInfo('Catalog', '1.1.0', 'description', 'sv')?.title, 'Beskrivning');
  assert.equal(getSTACFieldSchemaInfo('1.1.0', 'title', 'fi')?.title, 'Otsikko');
  // Unknown locale falls back to the canonical English text.
  assert.equal(getSTACComponentSchemaInfo('Feature', '1.1.0', 'de')?.title, 'STAC Item');
});

test('buildSTACFrom dispatches to STACCollection', async () => {
  stubFetch({
    'https://example.com/collection.json': validCollection(),
  });

  const component = await buildSTACFrom('https://example.com/collection.json');

  assert.ok(component instanceof STACCollection);
  assert.equal(component.type, 'Collection');
});

test('buildSTACFrom dispatches to STACFeature', async () => {
  stubFetch({
    'https://example.com/feature.json': validFeature(),
  });

  const component = await buildSTACFrom('https://example.com/feature.json');

  assert.ok(component instanceof STACFeature);
  assert.equal(component.type, 'Feature');
  assert.deepEqual(component.assets, {});
});

test('buildSTACFrom parses feature assets without hierarchy helpers', async () => {
  stubFetch({
    'https://example.com/stac/feature.json': validFeature({
      properties: {
        dataset: 'ch4',
        datetime: '2020-05-01T00:00:00Z',
      },
      assets: {
        thumbnail: {
          href: './thumb.png',
          roles: ['thumbnail'],
        },
        dataset: {
          href: './data.nc',
          title: 'Dataset',
          datetime: '2020-05-02T00:00:00Z',
          bands: [{
            data_type: 'uint16',
            'eo:common_name': 'red',
            'raster:spatial_resolution': 10,
          }],
          roles: ['metadata', 'data'],
        },
        metadata: {
          href: './metadata.json',
          roles: ['metadata'],
        },
      },
    }),
  });

  const feature = await buildSTACFrom('https://example.com/stac/feature.json');

  assert.ok(feature instanceof STACFeature);
  assert.equal(Object.keys(feature.assets).length, 3);
  assert.equal(feature.assets.dataset.href, './data.nc');
  assert.equal(feature.assets.dataset.title, 'Dataset');
  assert.deepEqual(feature.assets.dataset.roles, ['metadata', 'data']);
  assert.equal(feature.properties.dataset, 'ch4');
  assert.equal(feature.assets.dataset.datetime, '2020-05-02T00:00:00Z');
  assert.deepEqual(feature.assets.dataset.bands, [{
    data_type: 'uint16',
    'eo:common_name': 'red',
    'raster:spatial_resolution': 10,
  }]);
});

test('buildSTACFrom throws on unsupported type', async () => {
  stubFetch({
    'https://example.com/weird.json': {
      ...validCatalog({ id: 'x' }),
      type: 'Something',
    },
  });

  await assert.rejects(
    () => buildSTACFrom('https://example.com/weird.json'),
    /unsupported or missing "type"/i,
  );
});

test('buildSTACFrom throws when id is missing', async () => {
  stubFetch({
    'https://example.com/no-id.json': omitKey(validCatalog(), 'id'),
  });

  await assert.rejects(
    () => buildSTACFrom('https://example.com/no-id.json'),
    /required property 'id'/,
  );
});

test('buildSTACFrom keeps non-fatal schema mismatches as warnings', async () => {
  stubFetch({
    'https://example.com/warn-collection.json': validCollection({
      providers: [{
        name: 'Example provider',
        roles: ['owner'],
      }],
    }),
  });

  const component = await buildSTACFrom('https://example.com/warn-collection.json');

  assert.ok(component instanceof STACCollection);
  assert.deepEqual(component.validationWarnings, [{
    message: 'must be equal to one of the allowed values',
    path: '/providers/0/roles/0',
  }]);
  assert.equal(component.providers[0].roles[0], 'owner');
});

test('relative self links produce one actionable warning without hiding unrelated errors', async () => {
  const href = 'https://example.com/self-link.json';
  stubFetch({ [href]: validCatalog({ links: [
    { rel: 'parent', href: '../catalog.json' },
    { rel: 'self', href: './catalog.json' },
    { rel: 'child', href: './collection.json', type: 123 },
  ] }) });
  const component = await buildSTACFrom(href);
  assert.deepEqual(component.validationWarnings, [
    { path: '/links/1/href', message: 'The self link must use an absolute URL.' },
    { path: '/links/2/type', message: 'must be string' },
  ]);
  assert.equal(component.raw.links[1].href, './catalog.json');

  stubFetch({ [href]: validCatalog({ links: [{ rel: 'self', href }, { rel: 'child', href: './collection.json' }] }) });
  assert.deepEqual((await buildSTACFrom(href)).validationWarnings, []);
});

test('buildDataFrom exposes non-fatal schema mismatches on wrapped components', async () => {
  stubFetch({
    'https://example.com/warn-collection.json': validCollection({
      providers: [{
        name: 'Example provider',
        roles: ['owner'],
      }],
    }),
  });

  const component = await buildDataFrom('https://example.com/warn-collection.json');

  assert.ok(component instanceof DataCollection);
  assert.equal(component.validationWarnings.length, 1);
  assert.equal(component.validationWarnings[0].path, '/providers/0/roles/0');
});

test('buildSTACFrom throws on a non-ok response', async () => {
  stubFetch({});

  await assert.rejects(
    () => buildSTACFrom('https://example.com/missing.json'),
    /Failed to load STAC component .*404 Not Found/,
  );
});

test('buildDataFrom dispatches to DataCatalog', async () => {
  stubFetch({
    'https://example.com/catalog.json': validCatalog(),
  });

  const component = await buildDataFrom('https://example.com/catalog.json');

  assert.ok(component instanceof DataCatalog);
  assert.ok(component.stac instanceof STACCatalog);
});

test('catalog resolves relative child links against its own href', async () => {
  stubFetch({
    'https://example.com/stac/catalog.json': validCatalog({
      links: [
        { rel: 'child', href: './child/collection.json', title: 'Child' },
        { rel: 'self', href: 'https://example.com/stac/catalog.json' },
      ],
    }),
  });

  const catalog = await buildDataFrom('https://example.com/stac/catalog.json');
  const children = catalog.childNodes;

  assert.ok(catalog instanceof DataCatalog);
  assert.equal(catalog.stac.links.length, 2);
  assert.equal(children.length, 1);
  assert.ok(children[0] instanceof DataChildNode);
  assert.equal(children[0].href, 'https://example.com/stac/child/collection.json');
  assert.equal(children[0].title, 'Child');
  assert.equal(children[0].loaded, false);
});

test('child nodes lazily load their component', async () => {
  stubFetch({
    'https://example.com/catalog.json': validCatalog({
      links: [{ rel: 'child', href: 'https://example.com/collection.json' }],
    }),
    'https://example.com/collection.json': validCollection(),
  });

  const catalog = await buildDataFrom('https://example.com/catalog.json');
  const [child] = catalog.childNodes;

  assert.equal(child.loaded, false);
  const component = await child.get();
  assert.equal(child.loaded, true);
  assert.ok(component instanceof DataCollection);
  assert.ok(component.stac instanceof STACCollection);
  assert.equal(component.href, child.href);
});

test('concurrent get() calls share a single fetch', async () => {
  const calls = stubFetch({
    'https://example.com/catalog.json': validCatalog({
      links: [{ rel: 'child', href: 'https://example.com/collection.json' }],
    }),
    'https://example.com/collection.json': validCollection(),
  });

  const catalog = await buildDataFrom('https://example.com/catalog.json');
  const [child] = catalog.childNodes;

  const fetchesBefore = calls.count;
  const [a, b] = await Promise.all([child.get(), child.get()]);

  assert.equal(a, b);
  assert.equal(calls.count - fetchesBefore, 1);
});

test('a failed get() can be retried', async () => {
  const routes = {
    'https://example.com/catalog.json': validCatalog({
      links: [{ rel: 'child', href: 'https://example.com/collection.json' }],
    }),
  };
  stubFetch(routes);

  const catalog = await buildDataFrom('https://example.com/catalog.json');
  const [child] = catalog.childNodes;

  await assert.rejects(() => child.get());
  assert.equal(child.loaded, false);

  routes['https://example.com/collection.json'] = validCollection();

  const component = await child.get();
  assert.ok(component instanceof DataCollection);
  assert.equal(child.loaded, true);
});

test('collection resolves relative item links against its own href', async () => {
  stubFetch({
    'https://example.com/stac/collection.json': validCollection({
      links: [
        { rel: 'item', href: './items/feature.json', title: 'Feature' },
        { rel: 'self', href: 'https://example.com/stac/collection.json' },
      ],
    }),
  });

  const collection = await buildDataFrom('https://example.com/stac/collection.json');

  assert.ok(collection instanceof DataCollection);
  assert.equal(collection.itemNodes.length, 1);
  assert.ok(collection.itemNodes[0] instanceof DataItemNode);
  assert.equal(collection.itemNodes[0].href, 'https://example.com/stac/items/feature.json');
  assert.equal(collection.itemNodes[0].title, 'Feature');
  assert.equal(collection.itemNodes[0].loaded, false);
});

test('collection item nodes lazily load their feature', async () => {
  stubFetch({
    'https://example.com/collection.json': validCollection({
      properties: {
        dataset: 'ch4',
        platform: 'sentinel',
      },
      links: [{ rel: 'item', href: 'https://example.com/feature.json' }],
    }),
    'https://example.com/feature.json': validFeature({
      properties: {
        platform: 'landsat',
        datetime: '2020-05-01T00:00:00Z',
      },
      assets: {
        dataset: {
          href: './data.nc',
          roles: ['data'],
          dataset: 'co2',
        },
      },
    }),
  });

  const collection = await buildDataFrom('https://example.com/collection.json');

  assert.ok(collection instanceof DataCollection);
  const [item] = collection.itemNodes;
  assert.ok(item);
  assert.equal(item.loaded, false);

  const component = await item.get();

  assert.equal(item.loaded, true);
  assert.ok(component instanceof DataFeature);
  assert.ok(component.stac instanceof STACFeature);
  assert.equal(component.href, item.href);
  assert.equal(component.stac.sourceHref, item.href);
  assert.equal(component.properties.dataset, 'ch4');
  assert.equal(component.properties.platform, 'landsat');
  assert.equal(component.properties.datetime, '2020-05-01T00:00:00Z');
  assert.equal(Object.getPrototypeOf(component.properties), collection.properties);
  assert.equal(component.stac.properties.dataset, undefined);
  assert.equal(component.dataAssets.length, 1);
  assert.ok(component.dataAssets[0] instanceof DataAsset);
  assert.equal(component.dataAssets[0].key, 'dataset');
  assert.equal(component.dataAssets[0].href, 'https://example.com/data.nc');
  assert.equal(component.dataAssets[0].stac.href, './data.nc');
  assert.equal(component.dataAssets[0].properties.dataset, 'co2');
  assert.equal(component.dataAssets[0].properties.platform, 'landsat');
  assert.equal(component.dataAssets[0].properties.datetime, '2020-05-01T00:00:00Z');
  assert.equal(Object.getPrototypeOf(component.dataAssets[0].properties), component.properties);
});

test('collection item nodes reject non-feature targets and can be retried', async () => {
  const routes = {
    'https://example.com/collection.json': validCollection({
      links: [{ rel: 'item', href: 'https://example.com/item.json' }],
    }),
    'https://example.com/item.json': validCollection({ id: 'nested' }),
  };
  stubFetch(routes);

  const collection = await buildDataFrom('https://example.com/collection.json');

  assert.ok(collection instanceof DataCollection);
  const [item] = collection.itemNodes;

  await assert.rejects(() => item.get(), /did not resolve to a Feature/);
  assert.equal(item.loaded, false);

  routes['https://example.com/item.json'] = validFeature();

  const component = await item.get();
  assert.ok(component instanceof DataFeature);
  assert.equal(item.loaded, true);
});

test('warning-only malformed fields remain raw without crashing navigation', async () => {
  const documents = [
    validCatalog({ links: [null, { rel: 'child', href: 'http://[' }] }),
    validFeature({ assets: { nullAsset: null, objectRoles: { href: './data.nc', roles: {} }, stringRoles: { href: './data.nc', roles: 'data' } } }),
  ];
  for (const document of documents) {
    stubFetch({ 'https://example.com/doc.json': document });
    const component = await buildDataFrom('https://example.com/doc.json');
    assert.deepEqual(component.stac.raw, document);
    assert.ok(component.validationWarnings.length > 0);
    if (component instanceof DataCatalog) assert.equal(component.childNodes.length, 0);
    if (component instanceof DataFeature) assert.equal(component.dataAssets.length, 0);
  }
});

test('catalogs expose direct item links', async () => {
  stubFetch({
    'https://example.com/catalog.json': validCatalog({ links: [{ rel: 'item', href: './item.json' }] }),
    'https://example.com/item.json': validFeature(),
  });
  const catalog = await buildDataFrom('https://example.com/catalog.json');
  assert.equal(catalog.itemNodes.length, 1);
  assert.ok(await catalog.itemNodes[0].get() instanceof DataFeature);
});

test('collections page through a linked STAC API items endpoint and look items up by ID', async () => {
  const items = 'https://api.example.org/collections/coll/items';
  const apiItem = id => validFeature({ id, properties: { datetime: '2020-05-01T00:00:00Z', title: `Item ${id}` }, assets: { data: { href: `https://files.example.org/${id}.tif`, roles: ['data'] } },
    links: [{ rel: 'self', href: `${items}/${id}` }] });
  const calls = stubFetch({
    'https://api.example.org/collections/coll': validCollection({ links: [{ rel: 'items', type: 'application/geo+json', href: items }, { rel: 'items', type: 'text/html', href: 'https://x.example/html' }] }),
    [items]: { type: 'FeatureCollection', numberMatched: 3, features: [apiItem('a'), apiItem('b')], links: [{ rel: 'next', href: `${items}?startIndex=2` }] },
    [`${items}?startIndex=2`]: { type: 'FeatureCollection', numberMatched: 3, features: [apiItem('c')], links: [] },
    [`${items}/b`]: apiItem('b'),
  });
  const collection = await buildDataFrom('https://api.example.org/collections/coll');
  assert.ok(collection instanceof DataCollection);
  assert.equal(collection.itemsHref, items);
  const first = await collection.loadItemsPage();
  assert.equal(first.matched, 3);
  assert.equal(first.next, `${items}?startIndex=2`);
  assert.deepEqual(first.nodes.map(node => node.title), ['Item a', 'Item b']);
  const feature = await first.nodes[0].get();
  assert.equal(feature.id, 'a');
  assert.equal(feature.dataAssets[0].href, 'https://files.example.org/a.tif');
  const second = await collection.loadItemsPage(first.next);
  assert.equal(second.next, undefined);
  assert.equal(second.nodes.length, 1);
  assert.equal((await (await collection.findApiItem('b')).get()).id, 'b');
  assert.equal(await collection.findApiItem('missing'), undefined);
  assert.ok(calls.urls.includes(`${items}/missing`));
});

test('collections without an items link have no items API', async () => {
  stubFetch({ 'https://example.com/coll.json': validCollection({ links: [{ rel: 'items', href: 'https://example.com/html', type: 'text/html' }] }) });
  const collection = await buildDataFrom('https://example.com/coll.json');
  assert.equal(collection.itemsHref, undefined);
  assert.equal(await collection.findApiItem('x'), undefined);
  await assert.rejects(collection.loadItemsPage(), /no items API link/);
});

test('redirected documents resolve links and assets from the final response URL', async () => {
  globalThis.fetch = async () => ({ ok: true, url: 'https://example.com/redirect/catalog.json', json: async () => validCatalog({ links: [{ rel: 'child', href: './child.json' }] }) });
  const catalog = await buildDataFrom('https://example.com/catalog.json');
  assert.equal(catalog.href, 'https://example.com/redirect/catalog.json');
  assert.equal(catalog.childNodes[0].href, 'https://example.com/redirect/child.json');
  globalThis.fetch = async () => ({ ok: true, url: 'https://example.com/redirect/item.json', json: async () => validFeature({ assets: { data: { href: './data.nc', roles: ['data'] } } }) });
  const feature = await buildDataFrom('https://example.com/item.json');
  assert.equal(feature.dataAssets[0].href, 'https://example.com/redirect/data.nc');
});

test('effective properties enumerate and serialize inherited values without changing legacy lookup', () => {
  const parent = { platform: 'parent', dataset: 'inherited' };
  const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', properties: { platform: 'own' } }), parent);
  assert.deepEqual(feature.ownProperties, { platform: 'own' });
  assert.equal(Object.getPrototypeOf(feature.properties), parent);
  assert.deepEqual(JSON.parse(JSON.stringify(feature.effectiveProperties)), { platform: 'own', dataset: 'inherited' });
});

test('metadata lookup covers every vendored STAC version without validator compilation', async () => {
  const metadata = await import('../dist/metadata.js');
  for (const version of ['1.0.0', '1.1.0']) {
    for (const type of ['Catalog', 'Collection', 'Feature']) {
      assert.ok(metadata.getSTACComponentSchemaInfo(type, version)?.title, `${type} ${version}`);
      assert.ok(metadata.getSTACComponentFieldSchemaInfo(type, version, 'id')?.title, `${type} ${version} id`);
    }
  }
});

test('document field lookup only honours extensions the document declares', async () => {
  const { getSTACDocumentFieldSchemaInfo } = await import('../dist/metadata.js');
  const projection = 'https://stac-extensions.github.io/projection/v2.0.0/schema.json';
  const undeclared = { type: 'Feature', stacVersion: '1.1.0' };
  const declared = { ...undeclared, stacExtensions: [projection] };

  assert.deepEqual(getSTACDocumentFieldSchemaInfo(undeclared, 'properties', 'proj:code'), {
    defined: false,
    candidates: [{ uri: projection, title: 'Projection Extension v2.0.0' }],
  });
  assert.equal(getSTACDocumentFieldSchemaInfo(declared, 'properties', 'proj:code').title, 'Projection code');
  assert.equal(getSTACDocumentFieldSchemaInfo(declared, 'asset', 'proj:code').defined, true);
  // Core fields resolve without any declaration, in every scope.
  assert.equal(getSTACDocumentFieldSchemaInfo(undeclared, 'component', 'id').title, 'Provider ID');
  assert.equal(getSTACDocumentFieldSchemaInfo(undeclared, 'asset', 'href').title, 'Asset reference');
  assert.equal(getSTACDocumentFieldSchemaInfo(undeclared, 'properties', 'datetime').defined, true);
  assert.equal(getSTACDocumentFieldSchemaInfo({ ...undeclared, stacVersion: '1.0.0' }, 'asset', 'platform').defined, true);
  // Unprefixed extension fields and non-`fields` layouts are still found via the declaration.
  const timestamps = 'https://stac-extensions.github.io/timestamps/v1.1.0/schema.json';
  const language = 'https://stac-extensions.github.io/language/v1.0.0/schema.json';
  assert.equal(getSTACDocumentFieldSchemaInfo({ ...undeclared, stacExtensions: [timestamps] }, 'properties', 'published').title, 'Publish Time');
  assert.equal(getSTACDocumentFieldSchemaInfo({ ...undeclared, stacExtensions: [language] }, 'properties', 'language').defined, true);
  // Unvendored or malformed declarations are ignored rather than trusted.
  assert.deepEqual(getSTACDocumentFieldSchemaInfo({ ...undeclared, stacExtensions: ['https://example.com/custom/v1.0.0/schema.json', 42] }, 'properties', 'custom:field'), { defined: false });
  assert.deepEqual(getSTACDocumentFieldSchemaInfo(declared, 'properties', 'dataset'), { defined: false });
});

test('keys inside field values resolve to schema titles and descriptions', async () => {
  const { getSTACDocumentPathSchemaInfo: info } = await import('../dist/metadata.js');
  const collection = { type: 'Collection', stacVersion: '1.1.0', stacExtensions: [
    'https://stac-extensions.github.io/datacube/v2.3.0/schema.json', 'https://stac-extensions.github.io/attribution/v0.1.0/schema.json'] };
  const title = (path, scope = 'component', context = collection) => info(context, scope, path)?.title;

  assert.equal(title(['extent', 'spatial', 'bbox']), 'Spatial extents');
  assert.equal(title(['extent', 'temporal', 'interval']), 'Temporal extents');
  assert.match(info(collection, 'component', ['extent', 'spatial']).description, /spatial extents/);
  assert.equal(title(['providers', 0, 'url']), 'Organization homepage');
  assert.equal(title(['links', 3, 'rel']), 'Link relation type');
  assert.equal(title(['attribution']), 'Attribution');
  // Asset objects resolve as assets, including the extension fields they carry.
  assert.equal(title(['item_assets', 'data', 'roles']), 'Asset roles');
  assert.equal(title(['assets', 'thumbnail', 'type']), 'Asset type');
  assert.equal(title(['item_assets', 'data', 'cube:variables']), 'Variables');
  // Summaries are keyed by Item property names; ranges are described by the summaries schema.
  assert.equal(title(['summaries', 'platform']), 'Platform');
  assert.equal(title(['summaries', 'gsd', 'minimum']), 'Minimum value');
  // Names chosen by the author are not labelled, but the fields inside them are.
  assert.equal(info(collection, 'component', ['item_assets', 'data']), undefined);
  assert.equal(info(collection, 'properties', ['cube:dimensions', 'x']), undefined);
  assert.equal(title(['cube:dimensions', 'x', 'axis'], 'properties'), 'Axis');
  // Alternatives that do not fit the value are skipped: each dimension kind documents its own `type`.
  const dimensions = { time: { type: 'temporal', extent: [null, null] }, x: { type: 'spatial', axis: 'x', extent: [0, 1] } };
  assert.match(info(collection, 'properties', ['cube:dimensions', 'time', 'type'], undefined, dimensions).description, /always `temporal`/);
  assert.match(info(collection, 'properties', ['cube:dimensions', 'x', 'type'], undefined, dimensions).description, /always `spatial`/);
  assert.equal(info(collection, 'properties', ['cube:dimensions', 'time', 'type'], undefined, dimensions).title, 'Dimension type');
  // Prefixed fields that one declared extension places inside another's objects resolve through their own extension.
  const withCF = { ...collection, stacExtensions: [...collection.stacExtensions, 'https://stac-extensions.github.io/cf/v1.0.0/schema.json'] };
  assert.equal(info(withCF, 'properties', ['cube:variables', 'ch4', 'cf:standard_name'])?.title, 'Standard Name');
  assert.equal(info(collection, 'properties', ['cube:variables', 'ch4', 'cf:standard_name']), undefined);
  // Table columns resolve both when Table is declared and when both Table and Observatory are declared; Common Metadata fields in columns resolve too.
  const table12 = 'https://stac-extensions.github.io/table/v1.2.0/schema.json';
  const table13 = 'https://stac-extensions.github.io/table/v1.3.0/schema.json';
  const obs = 'https://sklvarjo.github.io/observatory-stac-extension/schema.json';
  for (const table of [table12, table13]) {
    const withTable = { type: 'Collection', stacVersion: '1.1.0', stacExtensions: [obs, table] };
    assert.equal(info(withTable, 'component', ['table:columns'])?.title, 'Columns');
    assert.match(info(withTable, 'component', ['table:columns'])?.description ?? '', /Column Objects/);
    assert.equal(info(withTable, 'component', ['table:columns', 0, 'name'])?.title, 'Column name');
    assert.equal(info(withTable, 'component', ['table:columns', 0, 'type'])?.title, 'Data Type');
    assert.equal(info(withTable, 'component', ['table:columns', 0, 'unit'])?.title, 'Unit denomination of the data value');
    assert.equal(info(withTable, 'component', ['table:columns', 0, 'obs:role'])?.title, 'Column role');
    assert.equal(info(withTable, 'component', ['table:columns', 0, 'obs:related', 0, 'column'])?.title, 'Companion column');
  }
  assert.equal(info(collection, 'component', ['providers', 0]), undefined);
  // Undeclared extensions describe nothing.
  assert.equal(info({ ...collection, stacExtensions: [] }, 'properties', ['cube:dimensions', 'x', 'axis']), undefined);
  assert.equal(info({ ...collection, stacExtensions: [] }, 'component', ['attribution']), undefined);
});

test('undefined fields name the vendored extensions that define them', async () => {
  const { findExtensionsDefiningField, getSTACDocumentFieldSchemaInfo } = await import('../dist/metadata.js');
  const context = { type: 'Feature', stacVersion: '1.1.0' };
  const fileInfo = { uri: 'https://stac-extensions.github.io/file/v2.1.0/schema.json', title: 'File Info Extension v2.1.0' };

  assert.deepEqual(getSTACDocumentFieldSchemaInfo(context, 'asset', 'file:size'), { defined: false, candidates: [fileInfo] });
  assert.deepEqual(getSTACDocumentFieldSchemaInfo(context, 'asset', 'zenodo:checksum'), { defined: false });
  // `description` is core, so it is defined and never gets candidates even though CF lists it too.
  assert.equal(getSTACDocumentFieldSchemaInfo(context, 'asset', 'description').candidates, undefined);
  // Once declared, the field is defined and the candidate list disappears.
  assert.equal(getSTACDocumentFieldSchemaInfo({ ...context, stacExtensions: [fileInfo.uri] }, 'asset', 'file:size').defined, true);
  // Repeated lookups reuse the same cached array.
  assert.equal(findExtensionsDefiningField('file:size'), findExtensionsDefiningField('file:size'));
  assert.ok(findExtensionsDefiningField('published').some(candidate => candidate.title === 'Timestamps Extension v1.1.0'));
});

test('lint follows the STAC Zarr best practices and keeps display configuration out of STAC', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const store = 'https://example.org/data.zarr';
  const variables = { xch4: { type: 'data', dimensions: ['time'], unit: 'ppbv', 'viewer:color-range': [1500, 2100] } };
  const item = validFeature({
    stac_extensions: ['https://stac-extensions.github.io/zarr/v1.1.0/schema.json'],
    properties: { datetime: '2020-05-01T00:00:00Z', 'viewer:color-scale': 'sequential' },
    assets: {
      data: { href: store, type: 'application/vnd+zarr; profile=multiscales', 'zarr:zarr_format': 2, roles: ['data'], 'cube:variables': variables, bands: [{ name: 'b', 'viewer:color-scale': 'sequential' }] },
      bare: { href: `${store}/group`, type: 'application/vnd.zarr', roles: ['data'] },
      array: { href: `${store}/xch4`, type: 'application/vnd.zarr; version=3', 'zarr:node_type': 'array', roles: ['data'] },
    },
  });
  const findings = lintSTACDocument(item);
  const tested = code => code === 'display-config-in-stac' || code === 'media-type-nonstandard' || code.startsWith('zarr-');
  const at = path => findings.filter(finding => finding.path === path && tested(finding.code)).map(finding => finding.code);
  assert.deepEqual(at('/assets/data/type'), ['media-type-nonstandard']);
  // The version comes from zarr:zarr_format, and other parameters are kept.
  assert.ok(findings.find(finding => finding.path === '/assets/data/type').recommendation.startsWith('Use `application/vnd.zarr; version=2; profile=multiscales`.'));
  assert.deepEqual(at('/assets/bare/type'), ['zarr-media-type']);
  assert.ok(findings.find(finding => finding.path === '/assets/bare/type').recommendation.includes('version=2'));
  assert.deepEqual(at('/assets/array/type'), []);
  assert.deepEqual(at('/assets/array/zarr:node_type'), ['zarr-asset-array']);
  assert.ok(at('/links').includes('zarr-store-link'));
  for (const path of ['/properties/viewer:color-scale', '/assets/data/cube:variables/xch4/viewer:color-range', '/assets/data/bands/0/viewer:color-scale']) {
    assert.deepEqual(at(path), ['display-config-in-stac'], path);
  }
  assert.ok(findings.filter(finding => finding.code === 'display-config-in-stac' || finding.code.startsWith('zarr-')).every(finding => finding.links?.length));

  const clean = validFeature({
    assets: { data: { href: store, type: 'application/vnd.zarr; version=3; profile=multiscales', roles: ['data'], 'zarr:node_type': 'group', 'cube:variables': { xch4: { type: 'data', dimensions: ['time'] } } } },
    links: [{ rel: 'store', href: store, type: 'application/vnd.zarr; version=3' }],
  });
  assert.deepEqual(lintSTACDocument(clean).filter(finding => finding.code === 'display-config-in-stac' || finding.code.startsWith('zarr-') || finding.code === 'media-type-nonstandard'), []);
  // A Collection whose Items hold the stores needs no store link of its own.
  assert.ok(!lintSTACDocument(validCollection()).some(finding => finding.code === 'zarr-store-link'));
});

test('lint recommends standard counterparts for orphan fields and hints at better alternatives', async () => {
  const { lintSTACDocument, STAC_LINT_RULES } = await import('../dist/metadata.js');
  const doc = {
    type: 'Feature', stac_version: '1.0.0', id: 'x', stac_extensions: ['https://github.io', 'https://stac-extensions.github.io/datacube/v2.2.0/schema.json'],
    title: ' bad \uFFFD ', license: 'proprietary', providers: [{ name: 'Host', roles: ['host'] }, { name: 'Producer', roles: ['producer'] }],
    geometry: null, properties: { datetime: '2020-01-01T00:00:00Z', dataset: 'co2', 'storage:platform': 'S3', 'file:size': 1, 'acme:thing': 1, custom: 1,
      'cube:variables': [{ name: 'v' }], 'cube:dimensions': { time: { type: 'temporal', extent: ['2020-01-01T00:00:00', null] } } },
    assets: { data: { href: 's3://bucket/a.nc', 'zenodo:checksum': 'md5:aa', 'file:checksum': 'md5:aa', alternate: {},
      start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2021-01-01T00:00:00Z' }, page: { href: 'https://example.com/p', type: 'application/html', roles: ['metadata'] } },
    links: [{ rel: 'root', href: 'https://example.com/other/catalog.json', type: 'text/html' }, { rel: 'items', href: 'https://example.com/api/items' }],
  };
  const findings = lintSTACDocument(doc, { sourceHref: 'https://example.com/item.json', ancestorHrefs: ['https://example.com/catalog.json'] });
  const byPath = Object.fromEntries(findings.map(finding => [`${finding.path} ${finding.code}`, finding]));
  const codes = key => findings.filter(finding => finding.path === key).map(finding => finding.code);

  assert.ok(byPath['/properties/dataset non-standard-field'].recommendation.includes('product:type'));
  assert.equal(byPath['/properties/storage:platform legacy-field'].links[0].href, 'https://github.com/stac-extensions/storage/blob/v2.0.0/README.md#fields');
  assert.equal(byPath['/properties/file:size undeclared-extension'].links[0].title, 'File Info Extension v2.1.0');
  assert.ok(byPath['/properties/acme:thing non-standard-field'].recommendation.includes('Publish a JSON Schema'));
  assert.ok(byPath['/properties/custom non-standard-field'].message.includes('unprefixed'));
  // Declared datacube v2.2.0 defines cube:* only when fetched; offline the declaration itself is still hinted about.
  assert.deepEqual(codes('/properties/cube:variables'), ['datacube-variables-array']);
  assert.ok(byPath['/properties/cube:variables datacube-variables-array'].links.some(link => link.href.includes('/cf/blob/v1.0.0/README.md#cfstandard_name')));
  assert.ok(findings.every(finding => finding.links?.length), 'Every emitted suggestion in this fixture needs documentation');
  assert.ok(findings.flatMap(finding => finding.links ?? []).every(link => !link.href.endsWith('/schema.json')));
  assert.deepEqual(codes('/properties/cube:dimensions/time/extent/0'), ['timestamp-without-offset']);
  assert.ok(byPath['/assets/data/zenodo:checksum non-standard-field'].recommendation.includes('file:checksum'));
  assert.equal(byPath['/assets/data/alternate non-standard-field'].links[0].title, 'Alternate Assets Extension v1.2.0');
  assert.deepEqual(codes('/assets/data').sort(), ['asset-type-missing']);
  assert.deepEqual(codes('/assets/data/href'), ['asset-href-scheme']);
  assert.equal(byPath['/assets/page/type media-type-nonstandard'].recommendation, 'Use `text/html`.');
  assert.deepEqual(codes('/links/0/href'), ['root-link-mismatch']);
  assert.deepEqual(codes('/links/1/rel'), ['api-link-relation']);
  assert.deepEqual(codes('/links'), ['parent-link-missing']);
  assert.ok(byPath['/stac_extensions/0 extension-uri-invalid'].recommendation.includes('storage/v2.0.0'));
  assert.ok(byPath['/stac_extensions/0 extension-uri-invalid'].recommendation.includes('alternate-assets'));
  assert.deepEqual(codes('/stac_extensions/1'), ['extension-newer-release']);
  assert.deepEqual(codes('/stac_version'), ['stac-version-outdated']);
  assert.ok(findings.every(finding => STAC_LINT_RULES[finding.code].severity === finding.severity));
  const allRules = [...findings, ...lintSTACDocument({ ...doc, links: [] })];
  assert.deepEqual([...new Set(allRules.map(finding => finding.code))].sort(), Object.keys(STAC_LINT_RULES).filter(code => !code.startsWith('variable-metadata') && !code.startsWith('zarr-') && code !== 'sampling-metadata' && code !== 'display-config-in-stac').sort());
  assert.ok(allRules.every(finding => finding.links?.length));
  assert.ok(byPath['/stac_extensions/0 extension-uri-invalid'].recommendation.includes('/schema.json'));

  // A clean document produces nothing; the root may omit `parent` and point `root` at itself.
  const clean = { type: 'Catalog', stac_version: '1.1.0', id: 'root', description: 'd', links: [{ rel: 'root', href: './catalog.json', type: 'application/json' }, { rel: 'self', href: './catalog.json', type: 'application/json' }] };
  assert.deepEqual(lintSTACDocument(clean, { sourceHref: 'https://example.com/catalog.json', isRoot: true }), []);
  // Declared-but-unloaded extensions are not reported twice: the validation warning on stac_extensions already explains them.
  const declared = { ...clean, type: 'Collection', contacts: [], stac_extensions: ['https://stac-extensions.github.io/contacts/v0.1.1/schema.json'] };
  assert.equal(lintSTACDocument(declared, { sourceHref: 'https://example.com/catalog.json', isRoot: true }).filter(f => f.path === '/contacts').length, 0);
});

test('contacts advice preserves creator attribution and requires the extension declaration', async () => {
  const { lintSTACDocument, getSTACFieldRecommendations } = await import('../dist/metadata.js');
  const contacts = [{ name: 'Tiina Tonteri', roles: ['creator'], organization: 'Natural Resources Institute Finland' }];
  const schema = 'https://stac-extensions.github.io/contacts/v0.1.1/schema.json';
  for (const [doc, path] of [
    [validCollection({ contacts }), '/contacts'],
    [validFeature({ properties: { datetime: '2020-01-01T00:00:00Z', contacts } }), '/properties/contacts'],
  ]) {
    const finding = lintSTACDocument(doc).find(entry => entry.path === path);
    assert.ok(finding);
    assert.match(finding.recommendation, /Preserve dataset creator attribution/);
    assert.match(finding.recommendation, /where supplied by the source; retain other published roles/);
    assert.match(finding.recommendation, /does not imply responsibility for enquiries or individual field measurements/);
    assert.match(finding.recommendation, /even without email addresses/);
    assert.match(finding.recommendation, /do not automatically convert `creator` to `producer`/);
    assert.ok(finding.recommendation.includes(schema));
    assert.ok(finding.links.some(link => link.href.includes('/contacts/blob/v0.1.1/README.md')));
    assert.equal(lintSTACDocument({ ...doc, stac_extensions: [schema] }).some(entry => entry.path === path), false);
  }
  for (const key of ['creator', 'author', 'publisher']) {
    const recommendation = getSTACFieldRecommendations().get(key).recommendation;
    assert.match(recommendation, /Preserve creator\/author attribution/);
    assert.match(recommendation, /infer `licensor` from affiliation/);
    assert.match(recommendation, /equate publisher with `host`/);
  }
  assert.deepEqual(contacts, [{ name: 'Tiina Tonteri', roles: ['creator'], organization: 'Natural Resources Institute Finland' }]);
});

test('Datacube advice separates schema requirements from documentation and respects its scopes', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const cube = { 'cube:variables': [{ name: 'flux' }, { name: 'flux' }],
    'cube:dimensions': { time: { type: 'temporal', extent: ['2020-01-01T00:00:00', null] } } };
  const doc = validCollection({ stac_extensions: ['https://stac-extensions.github.io/datacube/v2.2.0/schema.json'],
    assets: { data: { href: 'data.nc', type: 'application/netcdf', ...cube } },
    item_assets: { partial: { type: 'application/netcdf', ...cube } },
    summaries: { 'cube:variables': [{ name: 'summary' }] } });
  const findings = lintSTACDocument(doc);
  const variableHints = findings.filter(finding => finding.code === 'datacube-variables-array');
  assert.deepEqual(variableHints.map(finding => finding.path), ['/assets/data/cube:variables', '/item_assets/partial/cube:variables']);
  assert.ok(variableHints.every(finding => /optional `variable_type`/.test(finding.recommendation)
    && /README/.test(finding.recommendation) && /overwriting duplicates/.test(finding.recommendation)));
  assert.ok(variableHints.every(finding => finding.links.some(link => link.href.includes('/v2.2.0/README.md#variable-object'))));
  assert.ok(findings.filter(finding => finding.code === 'timestamp-without-offset').every(finding => /semantic check/.test(finding.message)));
  for (const time of [{ type: 'temporal', extent: ['2020-01-01', null] },
    { type: 'temporal', extent: [0, 360], reference_system: '360_day', values: ['2020-01-01T00:00:00'] }]) {
    assert.equal(lintSTACDocument(validCollection({ 'cube:dimensions': { time } })).some(finding => finding.code === 'timestamp-without-offset'), false);
  }
  assert.equal(lintSTACDocument(validCatalog(cube)).some(finding => finding.code === 'datacube-variables-array'), false);
});

test('lint preserves Common Metadata and extension fields in table columns', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const findings = lintSTACDocument(validFeature({
    stac_version: '1.1.0',
    stac_extensions: ['https://stac-extensions.github.io/table/v1.2.0/schema.json'],
    assets: { data: { href: 'https://example.com/data.csv', type: 'text/csv',
      'table:columns': [{ name: 'temperature', type: 'number', unit: 'K', data_type: 'float32', nodata: -9999, statistics: { minimum: 0 }, 'custom:quality': 'measured' }] } },
  }));
  assert.equal(findings.filter(finding => finding.path.includes('table:columns')).length, 0);
});

test('lint keeps semantic recommendations conditional and preserves scientific metadata', async () => {
  const { lintSTACDocument, getSTACFieldRecommendations } = await import('../dist/metadata.js');
  const advice = getSTACFieldRecommendations();
  for (const [key, entry] of advice) {
    assert.ok(entry.links.length, `${key} needs documentation`);
    assert.ok(entry.links.every(link => URL.canParse(link.href) && link.title && !link.href.endsWith('/schema.json')), key);
    for (const [reference, destination] of [
      [/\bCF\b/, '/cf/'], [/cube:variables/, '/datacube/'], [/CommonMark/, 'commonmark.org'],
      [/RFC 3339/, 'rfc3339'], [/GeoJSON z/, 'rfc7946'], [/multihash/, '/multihash'],
      [/SPDX/, 'spdx.org'], [/IANA/, 'iana.org'], [/ESA EOPF/, 'eopf'],
    ]) {
      if (reference.test(entry.recommendation)) assert.ok(entry.links.some(link => link.href.includes(destination)), `${key}: missing ${reference}`);
    }
  }
  assert.match(advice.get('dataset').recommendation, /constituent.*keywords/);
  assert.match(advice.get('gtk:use_limitation').recommendation, /fitness-for-use.*description/);
  assert.match(advice.get('in_situ:station_altitude').recommendation, /Do not overwrite/);
  assert.match(advice.get('in_situ:sensor_height_above_ground').recommendation, /separately from absolute altitude/);
  assert.match(advice.get('resolution').recommendation, /checking units and meaning/);
  const findings = lintSTACDocument(validFeature({
    properties: { datetime: '2020-01-01T00:00:00Z' },
    stac_extensions: ['https://example.com/schema'],
    assets: { data: { href: 'data.nc', type: 'application/netcdf', start_datetime: '2020-01-01T00:00:00', end_datetime: '2020-12-31T00:00:00Z' } },
  }));
  assert.equal(findings.some(finding => ['extension-uri-invalid', 'parent-link-missing'].includes(finding.code)), false);
  assert.match(findings.find(finding => finding.code === 'item-datetime-vs-asset-range').recommendation, /Keep a meaningful nominal/);
  assert.match(findings.find(finding => finding.code === 'timestamp-without-offset').recommendation, /only if.*known to be UTC/);
});

test('crs advice suggests considering removal when it only describes the STAC bounding box', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const doc = {
    type: 'Collection',
    stac_version: '1.1.0',
    crs: ['http://www.opengis.net/def/crs/OGC/1.3/CRS84'],
    extent: { spatial: { bbox: [[19, 59, 32, 71]] } },
  };
  const before = structuredClone(doc);
  const finding = lintSTACDocument(doc).find(entry => entry.path === '/crs' && entry.code === 'non-standard-field');
  assert.ok(finding);
  assert.match(finding.recommendation, /If the only spatial coordinates.*`crs` merely describes that box, consider removing `crs`/);
  assert.match(finding.recommendation, /WGS 84 with longitude\/latitude ordering/);
  assert.match(finding.recommendation, /Preserve API capability metadata at the API/);
  assert.match(finding.recommendation, /verified native data CRS.*proj:code/);
  assert.ok(finding.links.some(link => link.href.endsWith('#spatial-extent-object')));
  assert.deepEqual(doc, before);
});

test('Fairdata access restriction advice suggests manual download instructions only for the matching value', async () => {
  const { lintSTACDocument, getSTACFieldRecommendations } = await import('../dist/metadata.js');
  for (const value of ['Authentication required via Fairdata services', 'API authentication required']) {
    for (const [doc, path] of [
      [{ type: 'Collection', stac_version: '1.1.0', access_restriction: value }, '/access_restriction'],
      [validFeature({ properties: { datetime: null, access_restriction: value } }), '/properties/access_restriction'],
    ]) {
      const before = structuredClone(doc);
      const finding = lintSTACDocument(doc).find(entry => entry.path === path && entry.code === 'non-standard-field');
      assert.ok(finding);
      if (value === 'Authentication required via Fairdata services') {
        assert.match(finding.recommendation, /Include in `description`: "Data download must be done manually via Fairdata Etsin, using the provided link\."/);
        assert.match(finding.recommendation, /Retain the public Etsin dataset page in `links`/);
        assert.doesNotMatch(finding.recommendation, /auth:schemes|license/);
        assert.ok(finding.links.length);
        assert.ok(finding.links.every(link => !link.href.includes('/authentication/')));
      } else {
        assert.ok(finding.recommendation.endsWith(getSTACFieldRecommendations().get('access_restriction').recommendation));
        assert.doesNotMatch(finding.recommendation, /Fairdata Etsin/);
      }
      assert.deepEqual(doc, before);
    }
  }
});

test('lint checks multihash varints and digest lengths, not just hexadecimal spelling', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  for (const [value, valid] of [
    ['d50110' + 'ab'.repeat(16), true], ['1220' + 'ab'.repeat(32), true],
    ['1114' + 'ab'.repeat(20), true], ['d510' + 'ab'.repeat(16), false],
    ['1220' + 'ab'.repeat(31), false], ['1221' + 'ab'.repeat(33), false],
    ['abcdef', false], ['md5:' + 'ab'.repeat(16), false], ['1220a', false],
  ]) {
    const findings = lintSTACDocument(validFeature({ assets: { data: { href: 'data.bin', type: 'application/octet-stream', 'file:checksum': value } } }));
    assert.equal(findings.some(finding => finding.code === 'file-checksum-not-multihash'), !valid, value);
  }
});

test('a declared resolved schema does not hide unknown fields sharing its prefix', async () => {
  const { lintSTACDocument } = await import('../dist/metadata.js');
  const uri = 'https://stac-extensions.github.io/table/v9.8.7/schema.json';
  stubFetch({ [uri]: extensionSchema(uri, 'table', 'known'),
    'https://example.com/table-item.json': validFeature({ stac_extensions: [uri], properties: { datetime: '2020-01-01T00:00:00Z', 'table:typo': 1 } }),
  });
  const component = await buildSTACFrom('https://example.com/table-item.json');
  assert.ok(lintSTACDocument(component.raw).some(finding => finding.path === '/properties/table:typo'));
  const impostor = validFeature({ stac_extensions: ['https://example.com/table/v1.2.0/schema.json'], properties: { datetime: null, 'table:typo': 1 } });
  assert.ok(lintSTACDocument(impostor).some(finding => finding.path === '/properties/table:typo'));
});

function extensionSchema(id, prefix, field) {
  return {
    $schema: 'http://json-schema.org/draft-07/schema#',
    $id: `${id}#`,
    type: 'object',
    properties: { properties: { $ref: '#/definitions/fields' } },
    definitions: { fields: { type: 'object', properties: { [`${prefix}:${field}`]: { title: `${prefix} ${field}`, type: 'integer' } } } },
  };
}

test('unvendored extensions are fetched from allowlisted hosts and then govern labels and validation', async () => {
  const { getSTACDocumentFieldSchemaInfo } = await import('../dist/metadata.js');
  const fetched = 'https://stac-extensions.github.io/observatory-test-a/v9.0.0/schema.json';
  const blocked = 'https://example.com/observatory-test-b/v9.0.0/schema.json';
  const missing = 'https://stac-extensions.github.io/observatory-test-c/v9.0.0/schema.json';
  const calls = stubFetch({
    [fetched]: extensionSchema(fetched, 'testa', 'count'),
    'https://example.com/item.json': validFeature({
      stac_extensions: [fetched, blocked, missing],
      properties: { datetime: '2020-05-01T00:00:00Z', 'testa:count': 'not-an-integer', 'testb:other': 1 },
    }),
  });

  const component = await buildSTACFrom('https://example.com/item.json');
  assert.deepEqual(component.validationWarnings, [
    { path: '/properties/testa:count', message: 'must be integer' },
    { path: '/stac_extensions/1', message: 'extension schema host is not on the allowlist; its fields are shown as non-standard' },
    { path: '/stac_extensions/2', message: 'extension schema could not be loaded; its fields are shown as non-standard' },
  ]);
  const context = { type: 'Feature', stacVersion: '1.1.0', stacExtensions: [fetched, blocked, missing] };
  assert.equal(getSTACDocumentFieldSchemaInfo(context, 'properties', 'testa:count').title, 'testa count');
  assert.equal(getSTACDocumentFieldSchemaInfo(context, 'properties', 'testb:other').defined, false);

  // The schema is fetched once per session and the failure is remembered too.
  await buildSTACFrom('https://example.com/item.json');
  assert.equal(calls.urls.filter(url => url === fetched).length, 1);
  assert.equal(calls.urls.filter(url => url === missing).length, 1);
  assert.ok(!calls.urls.includes(blocked));
});

test('other extension alternatives are explained without hiding independent errors or ambiguous matches', async () => {
  const uri = 'https://stac-extensions.github.io/observatory-alternatives/v1.0.0/schema.json';
  const href = 'https://example.com/alternatives.json';
  const schema = { $id: uri, title: 'Alternative Test Extension', type: 'object',
    properties: { count: { type: 'integer' }, forbidden: { not: { const: true } } },
    oneOf: [{ required: ['first'] }, { required: ['second'] }] };
  stubFetch({ [uri]: schema, [href]: validCollection({ stac_extensions: [uri], count: 'bad', forbidden: true }) });
  const warnings = (await buildSTACFrom(href)).validationWarnings;
  assert.ok(warnings.some(warning => warning.path === '/count' && warning.message === 'must be integer'));
  assert.ok(warnings.some(warning => warning.path === '/forbidden' && /fails an exclusion check/.test(warning.message)));
  assert.ok(warnings.some(warning => /One alternative.*requires "first"/.test(warning.message)));
  assert.ok(warnings.some(warning => /None of the allowed alternatives/.test(warning.message)));
  assert.ok(warnings.every(warning => !/must NOT be valid|must have required property/.test(warning.message)));
  stubFetch({ [href]: validCollection({ stac_extensions: [uri], first: true, second: true }) });
  assert.match((await buildSTACFrom(href)).validationWarnings[0].message, /More than one alternative/);
  stubFetch({ [href]: validCollection({ stac_extensions: [uri], first: true }) });
  assert.deepEqual((await buildSTACFrom(href)).validationWarnings, []);
});

test('vendored extensions validate without any network access', async () => {
  const projection = 'https://stac-extensions.github.io/projection/v2.0.0/schema.json';
  const calls = stubFetch({
    'https://example.com/proj.json': validFeature({ stac_extensions: [projection], properties: { datetime: '2020-05-01T00:00:00Z', 'proj:code': 12 } }),
  });
  const component = await buildSTACFrom('https://example.com/proj.json');
  const paths = component.validationWarnings.map(warning => warning.path);
  assert.ok(paths.includes('/properties/proj:code'));
  assert.ok(!paths.some(path => path.startsWith('/stac_extensions')));
  assert.deepEqual(calls.urls, ['https://example.com/proj.json']);
});

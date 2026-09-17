import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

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

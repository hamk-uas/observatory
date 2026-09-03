import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

import {
  buildSTACFrom,
  STACAsset,
  STACCatalog,
  STACCollection,
  STACFeature,
  STACChildNode,
  STACItemNode,
} from '../dist/index.js';

const realFetch = globalThis.fetch;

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
      json: async () => entry,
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
    'https://example.com/catalog.json': {
      id: 'root',
      type: 'Catalog',
      stac_version: '1.0.0',
      links: [],
    },
  });

  const component = await buildSTACFrom('https://example.com/catalog.json');

  assert.ok(component instanceof STACCatalog);
  assert.equal(component.type, 'Catalog');
  assert.equal(component.id, 'root');
  assert.equal(component.href, 'https://example.com/catalog.json');
});

test('buildSTACFrom dispatches to STACCollection', async () => {
  stubFetch({
    'https://example.com/collection.json': {
      id: 'coll',
      type: 'Collection',
      links: [],
    },
  });

  const component = await buildSTACFrom('https://example.com/collection.json');

  assert.ok(component instanceof STACCollection);
  assert.equal(component.type, 'Collection');
});

test('buildSTACFrom dispatches to STACFeature', async () => {
  stubFetch({
    'https://example.com/feature.json': {
      id: 'feat',
      type: 'Feature',
    },
  });

  const component = await buildSTACFrom('https://example.com/feature.json');

  assert.ok(component instanceof STACFeature);
  assert.equal(component.type, 'Feature');
  assert.equal(component.dataAssets.length, 0);
});

test('feature collects data assets from its assets dictionary', async () => {
  stubFetch({
    'https://example.com/stac/feature.json': {
      id: 'feat',
      type: 'Feature',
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
          roles: ['metadata', 'data'],
        },
        metadata: {
          href: './metadata.json',
          roles: ['metadata'],
        },
      },
    },
  });

  const feature = await buildSTACFrom('https://example.com/stac/feature.json');

  assert.ok(feature instanceof STACFeature);
  assert.equal(feature.dataAssets.length, 1);
  assert.ok(feature.dataAssets[0] instanceof STACAsset);
  assert.equal(feature.dataAssets[0].key, 'dataset');
  assert.equal(feature.dataAssets[0].href, 'https://example.com/stac/data.nc');
  assert.equal(feature.dataAssets[0].title, 'Dataset');
  assert.deepEqual(feature.dataAssets[0].roles, ['metadata', 'data']);
  assert.equal(feature.properties.dataset, 'ch4');
  assert.equal(feature.dataAssets[0].properties.dataset, 'ch4');
  assert.equal(feature.dataAssets[0].properties.datetime, '2020-05-02T00:00:00Z');
  assert.equal(Object.getPrototypeOf(feature.dataAssets[0].properties), feature.properties);
});

test('buildSTACFrom throws on unsupported type', async () => {
  stubFetch({
    'https://example.com/weird.json': { id: 'x', type: 'Something' },
  });

  await assert.rejects(
    () => buildSTACFrom('https://example.com/weird.json'),
    /Unsupported STAC type: Something/,
  );
});

test('buildSTACFrom throws when id is missing', async () => {
  stubFetch({
    'https://example.com/no-id.json': { type: 'Catalog', links: [] },
  });

  await assert.rejects(
    () => buildSTACFrom('https://example.com/no-id.json'),
    /missing a required "id"/,
  );
});

test('buildSTACFrom throws on a non-ok response', async () => {
  stubFetch({});

  await assert.rejects(
    () => buildSTACFrom('https://example.com/missing.json'),
    /Failed to load STAC component .*404 Not Found/,
  );
});

test('catalog resolves relative child links against its own href', async () => {
  stubFetch({
    'https://example.com/stac/catalog.json': {
      id: 'root',
      type: 'Catalog',
      links: [
        { rel: 'child', href: './child/collection.json', title: 'Child' },
        { rel: 'self', href: './catalog.json' },
      ],
    },
  });

  const catalog = await buildSTACFrom('https://example.com/stac/catalog.json');
  const children = catalog.childNodes;

  assert.equal(catalog.links.length, 2);
  assert.equal(children.length, 1);
  assert.ok(children[0] instanceof STACChildNode);
  assert.equal(children[0].href, 'https://example.com/stac/child/collection.json');
  assert.equal(children[0].title, 'Child');
  assert.equal(children[0].loaded, false);
});

test('child nodes lazily load their component', async () => {
  stubFetch({
    'https://example.com/catalog.json': {
      id: 'root',
      type: 'Catalog',
      links: [{ rel: 'child', href: 'https://example.com/collection.json' }],
    },
    'https://example.com/collection.json': {
      id: 'coll',
      type: 'Collection',
      links: [],
    },
  });

  const catalog = await buildSTACFrom('https://example.com/catalog.json');
  const [child] = catalog.childNodes;

  assert.equal(child.loaded, false);
  const component = await child.get();
  assert.equal(child.loaded, true);
  assert.ok(component instanceof STACCollection);
  assert.equal(component.href, child.href);
});

test('concurrent get() calls share a single fetch', async () => {
  const calls = stubFetch({
    'https://example.com/catalog.json': {
      id: 'root',
      type: 'Catalog',
      links: [{ rel: 'child', href: 'https://example.com/collection.json' }],
    },
    'https://example.com/collection.json': {
      id: 'coll',
      type: 'Collection',
      links: [],
    },
  });

  const catalog = await buildSTACFrom('https://example.com/catalog.json');
  const [child] = catalog.childNodes;

  const fetchesBefore = calls.count;
  const [a, b] = await Promise.all([child.get(), child.get()]);

  assert.equal(a, b);
  assert.equal(calls.count - fetchesBefore, 1);
});

test('a failed get() can be retried', async () => {
  const routes = {
    'https://example.com/catalog.json': {
      id: 'root',
      type: 'Catalog',
      links: [{ rel: 'child', href: 'https://example.com/collection.json' }],
    },
  };
  stubFetch(routes);

  const catalog = await buildSTACFrom('https://example.com/catalog.json');
  const [child] = catalog.childNodes;

  await assert.rejects(() => child.get());
  assert.equal(child.loaded, false);

  routes['https://example.com/collection.json'] = {
    id: 'coll',
    type: 'Collection',
    links: [],
  };

  const component = await child.get();
  assert.ok(component instanceof STACCollection);
  assert.equal(child.loaded, true);
});

test('collection resolves relative item links against its own href', async () => {
  stubFetch({
    'https://example.com/stac/collection.json': {
      id: 'coll',
      type: 'Collection',
      links: [
        { rel: 'item', href: './items/feature.json', title: 'Feature' },
        { rel: 'self', href: './collection.json' },
      ],
    },
  });

  const collection = await buildSTACFrom('https://example.com/stac/collection.json');

  assert.ok(collection instanceof STACCollection);
  assert.equal(collection.itemNodes.length, 1);
  assert.ok(collection.itemNodes[0] instanceof STACItemNode);
  assert.equal(collection.itemNodes[0].href, 'https://example.com/stac/items/feature.json');
  assert.equal(collection.itemNodes[0].title, 'Feature');
  assert.equal(collection.itemNodes[0].loaded, false);
});

test('collection item nodes lazily load their feature', async () => {
  stubFetch({
    'https://example.com/collection.json': {
      id: 'coll',
      type: 'Collection',
      properties: {
        dataset: 'ch4',
        platform: 'sentinel',
      },
      links: [{ rel: 'item', href: 'https://example.com/feature.json' }],
    },
    'https://example.com/feature.json': {
      id: 'feat',
      type: 'Feature',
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
    },
  });

  const collection = await buildSTACFrom('https://example.com/collection.json');

  assert.ok(collection instanceof STACCollection);
  const [item] = collection.itemNodes;
  assert.ok(item);
  assert.equal(item.loaded, false);

  const component = await item.get();

  assert.equal(item.loaded, true);
  assert.ok(component instanceof STACFeature);
  assert.equal(component.href, item.href);
  assert.equal(component.properties.dataset, 'ch4');
  assert.equal(component.properties.platform, 'landsat');
  assert.equal(component.properties.datetime, '2020-05-01T00:00:00Z');
  assert.equal(Object.getPrototypeOf(component.properties), collection.properties);
  assert.equal(component.dataAssets[0].properties.dataset, 'co2');
  assert.equal(component.dataAssets[0].properties.platform, 'landsat');
  assert.equal(component.dataAssets[0].properties.datetime, '2020-05-01T00:00:00Z');
  assert.equal(Object.getPrototypeOf(component.dataAssets[0].properties), component.properties);
});

test('collection item nodes reject non-feature targets and can be retried', async () => {
  const routes = {
    'https://example.com/collection.json': {
      id: 'coll',
      type: 'Collection',
      links: [{ rel: 'item', href: 'https://example.com/item.json' }],
    },
    'https://example.com/item.json': {
      id: 'nested',
      type: 'Collection',
      links: [],
    },
  };
  stubFetch(routes);

  const collection = await buildSTACFrom('https://example.com/collection.json');

  assert.ok(collection instanceof STACCollection);
  const [item] = collection.itemNodes;

  await assert.rejects(() => item.get(), /did not resolve to a Feature/);
  assert.equal(item.loaded, false);

  routes['https://example.com/item.json'] = {
    id: 'feat',
    type: 'Feature',
  };

  const component = await item.get();
  assert.ok(component instanceof STACFeature);
  assert.equal(item.loaded, true);
});

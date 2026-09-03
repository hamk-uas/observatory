import assert from 'node:assert/strict';
import test, { afterEach, beforeEach } from 'node:test';

import {
  buildSTACFrom,
  STACCatalog,
  STACCollection,
  STACFeature,
  STACChildNode,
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

import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';

import {
  builtinCatalogFor, builtinCatalogs, builtinCatalogSource, canonicalCatalogSource, catalogSourceTitle, createCatalogPathResolver, createCatalogRoot, createDataContext, createTesseraCatalog,
  DataCollection, defaultBuiltinCatalogs, defaultDataContext, loadCatalogSource, parseCatalogSource, readCatalogRegistrations, mirroredSTACHref,
  SCHEMA_HOST_ALLOWLIST, suggestCatalogKey, writeCatalogRegistrations, DataCatalog,
} from '../dist/index.js';

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

function serve(routes) {
  const urls = [];
  globalThis.fetch = async input => {
    const url = String(input instanceof Request ? input.url : input);
    urls.push(url);
    const body = routes[url];
    if (body === undefined) return new Response('missing', { status: 404, statusText: 'Not Found' });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status: 200 });
  };
  return urls;
}

const catalog = (id, links = [], extra = {}) => ({ type: 'Catalog', stac_version: '1.1.0', id, description: id, links, ...extra });
const collection = (id, links = []) => ({
  type: 'Collection', stac_version: '1.1.0', id, description: id, license: 'other',
  extent: { spatial: { bbox: [[-180, -90, 180, 90]] }, temporal: { interval: [[null, null]] } }, links,
});

test('registrations round-trip through stac.<key> query parameters and skip invalid entries', () => {
  const invalid = [];
  const query = new URLSearchParams('stac.eopf=builtin(eopf)&stac.tessera=builtin(tessera)&a=x&stac.my-cat=https%3A%2F%2Fexample.org%2Fcatalog.json&stac.Bad=https%3A%2F%2Fexample.org&stac.ftp=ftp%3A%2F%2Fexample.org&stac.none=builtin(none)');
  const registrations = readCatalogRegistrations(query, { invalid: parameter => invalid.push(parameter) });
  // Older builtin(<name>) links of published catalogs read as their root URL; constructed ones stay builtin(<name>).
  assert.deepEqual(registrations, [
    { key: 'eopf', source: 'https://stac.core.eopf.eodc.eu/' }, { key: 'tessera', source: 'builtin(tessera)' }, { key: 'my-cat', source: 'https://example.org/catalog.json' },
  ]);
  assert.deepEqual(invalid, ['stac.Bad', 'stac.ftp', 'stac.none']);
  assert.deepEqual(writeCatalogRegistrations(registrations), { 'stac.eopf': 'https://stac.core.eopf.eodc.eu/', 'stac.tessera': 'builtin(tessera)', 'stac.my-cat': 'https://example.org/catalog.json' });
  assert.deepEqual(writeCatalogRegistrations([{ key: 'hiket', source: 'builtin(hiket)' }]), { 'stac.hiket': 'https://lake.fmi.fi/hiket-stac/catalog.json' });
  assert.deepEqual(readCatalogRegistrations({ 'stac.x': ['https://example.org/'], node: 'x.y' }), [{ key: 'x', source: 'https://example.org/' }]);
  assert.throws(() => writeCatalogRegistrations([{ key: '1x', source: 'https://example.org/' }]), /Invalid catalog registration/);
});

test('published built-in catalogs are sourced by their root URL and keep their name and title for it', () => {
  const byName = Object.fromEntries(builtinCatalogs().map(entry => [entry.name, entry]));
  assert.equal(builtinCatalogSource(byName.eopf), 'https://stac.core.eopf.eodc.eu/');
  assert.equal(builtinCatalogSource(byName.tessera), 'builtin(tessera)');
  assert.equal(builtinCatalogFor('https://lake.fmi.fi/hiket-stac/catalog.json')?.name, 'hiket');
  assert.equal(builtinCatalogFor('builtin(tessera)')?.name, 'tessera');
  assert.equal(builtinCatalogFor('https://example.org/catalog.json'), undefined);
  assert.equal(catalogSourceTitle('https://stac.core.eopf.eodc.eu/'), 'EOPF Sentinel Zarr Samples');
  assert.equal(catalogSourceTitle('https://example.org/stac/catalog.json'), 'example.org/stac');
  assert.equal(suggestCatalogKey('https://lake.fmi.fi/hiket-stac/catalog.json'), 'hiket');
  assert.equal(canonicalCatalogSource('builtin(eopf)'), 'https://stac.core.eopf.eodc.eu/');
  assert.equal(canonicalCatalogSource('builtin(none)'), undefined);
});

test('keys are suggested from built-in names and URL hosts without collisions', () => {
  assert.equal(suggestCatalogKey('builtin(tessera)'), 'tessera');
  assert.equal(suggestCatalogKey('https://stac.earthgenome.org/'), 'earthgenome');
  assert.equal(suggestCatalogKey('https://stac.earthgenome.org/', ['earthgenome']), 'earthgenome2');
  assert.equal(suggestCatalogKey('https://planetarycomputer.microsoft.com/api/stac/v1'), 'planetarycomputer');
  assert.equal(suggestCatalogKey('https://123.example/'), 'catalog');
  assert.deepEqual(builtinCatalogs().map(entry => entry.name), ['earthgenome', 'eopf', 'tessera', 'hiket']);
  assert.equal(parseCatalogSource('builtin(nope)'), undefined);
  assert.equal(parseCatalogSource('javascript:alert(1)'), undefined);
});

test('a virtual root resolves registered catalogs by key and their contents by ID', async () => {
  serve({
    'https://a.example.org/catalog.json': catalog('alpha-root', [{ rel: 'child', href: './c/collection.json' }]),
    'https://a.example.org/c/collection.json': collection('c'),
    'https://b.example.org/': catalog('alpha-root'),
  });
  const root = createCatalogRoot([{ key: 'a', source: 'https://a.example.org/catalog.json' }, { key: 'b', source: 'https://b.example.org/' }], { title: 'Registered' });
  assert.equal(root.stac.title, 'Registered');
  assert.deepEqual(root.childNodes.map(node => [node.pathId, node.title]), [['a', 'a.example.org'], ['b', 'b.example.org']]);
  const remembered = [];
  const resolve = createCatalogPathResolver(async () => root, { onCollection: value => remembered.push(value.id) });
  assert.equal((await resolve(['a'])).id, 'alpha-root');
  assert.equal((await resolve(['b'])).id, 'alpha-root');
  assert.equal((await resolve(['a', 'c'])).id, 'c');
  await assert.rejects(resolve(['alpha-root']), /Unknown catalog ID: alpha-root/);
  await assert.rejects(resolve(['a', 'missing']), /Unknown catalog ID: a\.missing/);
});

test('built-in catalogs load by name, and apps offer their own in their data context only', async () => {
  const local = { name: 'local', title: 'Local', load: async context => DataCatalog.local({ id: 'local-root', context }) };
  const context = createDataContext({ catalogs: [...defaultBuiltinCatalogs, local] });
  const loaded = await loadCatalogSource('builtin(local)', context);
  assert.equal(loaded.id, 'local-root');
  assert.equal(loaded.context, context);
  assert.equal(catalogSourceTitle('builtin(local)', context), 'Local');
  assert.deepEqual(readCatalogRegistrations({ 'stac.l': 'builtin(local)' }, { context }), [{ key: 'l', source: 'builtin(local)' }]);
  assert.deepEqual(builtinCatalogs(context).map(entry => entry.name), ['earthgenome', 'eopf', 'tessera', 'hiket', 'local']);
  assert.equal(parseCatalogSource('builtin(local)'), undefined);
  assert.deepEqual(readCatalogRegistrations({ 'stac.l': 'builtin(local)' }), []);
  assert.throws(() => createDataContext({ catalogs: [{ name: 'both', title: 'x', href: 'https://example.org/', load: async () => undefined }] }), /exactly one/);
  assert.throws(() => createDataContext({ catalogs: [local, local] }), /Duplicate/);
  assert.ok(Object.isFrozen(context) && Object.isFrozen(context.catalogs));
});

test('STAC API landing pages list their paged /collections as children without refetching them', async () => {
  const urls = serve({
    'https://api.example.org/': catalog('api', [{ rel: 'data', href: '/collections', type: 'application/json' }, { rel: 'self', href: 'https://api.example.org/' }]),
    'https://api.example.org/collections': { collections: [{ ...collection('one'), links: [{ rel: 'self', href: 'https://api.example.org/collections/one' }] }], links: [{ rel: 'next', href: '/collections?offset=1' }] },
    'https://api.example.org/collections?offset=1': { collections: [collection('two')], links: [] },
  });
  const root = await loadCatalogSource('https://api.example.org/');
  assert.deepEqual(root.childNodes.map(node => [node.href, node.title]), [['https://api.example.org/collections/one', 'one'], ['https://api.example.org/collections/two', 'two']]);
  const two = await root.childNodes[1].get();
  assert.ok(two instanceof DataCollection);
  assert.equal(two.id, 'two');
  assert.equal(urls.filter(url => url.includes('/collections/')).length, 0);
});

test('STAC mirrors serve documents from another URL while they keep their published hrefs', async () => {
  const urls = serve({
    'http://localhost:5173/stac/catalog.json': catalog('site', [
      { rel: 'self', href: 'https://site.example.org/stac/catalog.json' },
      { rel: 'child', href: './one/collection.json' },
      { rel: 'child', href: './missing/collection.json' },
    ]),
    'http://localhost:5173/stac/one/collection.json': collection('one', [{ rel: 'self', href: 'https://site.example.org/stac/one/collection.json' }]),
    'https://other.example.org/catalog.json': catalog('other'),
  });
  const context = createDataContext({ mirrors: [href => href.startsWith('https://site.example.org/')
    ? href.replace('https://site.example.org/', 'http://localhost:5173/') : undefined] });
  const root = await loadCatalogSource('https://site.example.org/stac/catalog.json', context);
  assert.equal(root.href, 'https://site.example.org/stac/catalog.json');
  assert.deepEqual(root.childNodes.map(node => node.href), ['https://site.example.org/stac/one/collection.json', 'https://site.example.org/stac/missing/collection.json']);
  // Children load through the mirrors of the context their parent was loaded with.
  const one = await root.childNodes[0].get();
  assert.equal(one.href, 'https://site.example.org/stac/one/collection.json');
  assert.equal(one.context, context);
  await assert.rejects(root.childNodes[1].get(), /from https:\/\/site\.example\.org\/stac\/missing\/collection\.json \(mirrored at http:\/\/localhost:5173\/stac\/missing\/collection\.json\): 404/);
  assert.equal((await loadCatalogSource('https://other.example.org/catalog.json', context)).id, 'other');
  assert.ok(urls.every(url => !url.startsWith('https://site.example.org/')));
  assert.equal(mirroredSTACHref('https://site.example.org/stac/one/collection.json', context), 'http://localhost:5173/stac/one/collection.json');
  assert.equal(mirroredSTACHref('https://other.example.org/catalog.json', context), undefined);
  assert.equal(mirroredSTACHref('https://site.example.org/stac/one/collection.json', defaultDataContext), undefined);
  await assert.rejects(loadCatalogSource('https://site.example.org/stac/catalog.json'), /404/);
});

test('schema hosts default to the allowlist, can allow every HTTPS origin, and belong to one context', () => {
  const schemas = defaultDataContext.schemas;
  assert.deepEqual(schemas.hosts, SCHEMA_HOST_ALLOWLIST);
  assert.equal(schemas.isAllowed('https://stac-extensions.github.io/x/v1.0.0/schema.json'), true);
  assert.equal(schemas.isAllowed('https://raw.githubusercontent.com/zarr-conventions/spatial/v1/schema.json'), true);
  assert.equal(schemas.isAllowed('https://raw.githubusercontent.com/other/x/schema.json'), false);
  assert.equal(schemas.isAllowed('https://example.org/schema.json'), false);
  const any = createDataContext({ schemaHosts: 'any' }).schemas;
  assert.equal(any.isAllowed('https://example.org/schema.json'), true);
  assert.equal(any.isAllowed('http://example.org/schema.json'), false);
  assert.equal(createDataContext({ schemaHosts: ['example.org'] }).schemas.isAllowed('https://stac-extensions.github.io/x/v1.0.0/schema.json'), false);
  assert.equal(schemas.isAllowed('https://example.org/schema.json'), false);
});

test('the TESSERA catalog lists store versions and their zone groups from the public bucket', async () => {
  const listing = (prefixes) => `<?xml version="1.0"?><ListBucketResult><IsTruncated>false</IsTruncated>${prefixes.map(prefix => `<CommonPrefixes><Prefix>tessera/tessera/zarr/${prefix}</Prefix></CommonPrefixes>`).join('')}</ListBucketResult>`;
  const bucket = 'https://s3.us-west-2.amazonaws.com/us-west-2.opendata.source.coop';
  serve({
    [`${bucket}?list-type=2&delimiter=%2F&prefix=tessera%2Ftessera%2Fzarr%2F`]: listing(['v1/', 'v2-2B-L~beta1/']),
    [`${bucket}?list-type=2&delimiter=%2F&prefix=tessera%2Ftessera%2Fzarr%2Fv2-2B-L%7Ebeta1%2F`]: listing(['v2-2B-L~beta1/global_rgb/', 'v2-2B-L~beta1/utm35/', 'v2-2B-L~beta1/utm01/', 'v2-2B-L~beta1/other/']),
  });
  const tessera = await createTesseraCatalog();
  assert.equal(tessera.id, 'tessera');
  assert.deepEqual(tessera.childNodes.map(node => node.title), ['TESSERA v1', 'TESSERA v2-2B-L~beta1']);
  const version = await tessera.childNodes[1].get();
  assert.ok(version instanceof DataCollection);
  assert.equal(version.id, 'v2-2B-L~beta1');
  assert.deepEqual(version.validationWarnings, []);
  assert.deepEqual(version.itemNodes.map(node => node.title), ['Global RGB preview', 'UTM zone 1', 'UTM zone 35']);
  const preview = await version.itemNodes[0].get();
  assert.equal(preview.dataAssets[0].href, 's3://us-west-2.opendata.source.coop/tessera/tessera/zarr/v2-2B-L~beta1/global_rgb');
  assert.deepEqual(preview.validationWarnings, []);
});

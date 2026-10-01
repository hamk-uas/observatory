import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { get, open, registry, root } from 'zarrita';
import { openZarrStore, readZarrMultiscales } from '../dist/zarr.js';

// Must precede the first openZarrStore, which wraps the registered zstd codec as its fallback.
const numcodecsZstdLoads = [];
const numcodecsZstd = registry.get('zstd');
registry.set('zstd', () => { numcodecsZstdLoads.push(1); return numcodecsZstd(); });

const realFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = realFetch; });

/** Installs a fake network; zstddec still loads its WebAssembly through fetch(data:...). */
function stubFetch(handler) {
  globalThis.fetch = (input, init) => String(input instanceof Request ? input.url : input).startsWith('data:') ? realFetch(input, init) : handler(input, init);
}

/**
 * One uint8 array of shape [4] in a single shard of two inner chunks, [1, 2] and [3, 4].
 * The index has no checksum, so it is 32 bytes; `indexLocation` places it before or after the chunks.
 */
function shard(indexLocation) {
  const indexSize = 32;
  const chunkStart = indexLocation === 'start' ? indexSize : 0;
  const indexStart = indexLocation === 'start' ? 0 : 4;
  const bytes = new Uint8Array(indexSize + 4);
  const view = new DataView(bytes.buffer);
  [[1, 2], [3, 4]].forEach((chunk, index) => {
    bytes.set(chunk, chunkStart + index * 2);
    view.setBigUint64(indexStart + index * 16, BigInt(chunkStart + index * 2), true);
    view.setBigUint64(indexStart + index * 16 + 8, 2n, true);
  });
  return bytes;
}

function arrayMetadata(indexLocation, attributes = {}) {
  return {
    zarr_format: 3, node_type: 'array', shape: [4], data_type: 'uint8', fill_value: 0, attributes, dimension_names: ['x'],
    chunk_grid: { name: 'regular', configuration: { chunk_shape: [4] } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
    codecs: [{ name: 'sharding_indexed', configuration: {
      chunk_shape: [2], codecs: [{ name: 'bytes' }], index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }],
      ...(indexLocation ? { index_location: indexLocation } : {}),
    } }],
  };
}

/** An in-memory zarrita store that records the ranges it serves. */
function memoryStore(indexLocation) {
  const bytes = shard(indexLocation);
  const ranges = [];
  return {
    ranges,
    get: async key => key === '/zarr.json' ? new TextEncoder().encode(JSON.stringify(arrayMetadata(indexLocation))) : undefined,
    getRange: async (key, range) => {
      if (key !== '/c/0') return undefined;
      ranges.push(range);
      return 'suffixLength' in range ? bytes.slice(bytes.length - range.suffixLength) : bytes.slice(range.offset, range.offset + range.length);
    },
  };
}

test('patched zarrita reads a shard index at the start with an explicit range', async () => {
  const store = memoryStore('start');
  const array = await open(root(store), { kind: 'array' });
  assert.deepEqual(Array.from((await get(array, [null])).data), [1, 2, 3, 4]);
  assert.deepEqual(store.ranges[0], { offset: 0, length: 32 });
  assert.ok(store.ranges.every(range => !('suffixLength' in range)));
});

test('patched zarrita still reads a shard index at the end, the default', async () => {
  for (const location of ['end', undefined]) {
    const store = memoryStore(location);
    const array = await open(root(store), { kind: 'array' });
    assert.deepEqual(Array.from((await get(array, [null])).data), [1, 2, 3, 4]);
    assert.deepEqual(store.ranges[0], { suffixLength: 32 });
  }
});

test('patched zarrita rejects an unknown index location', async () => {
  const store = memoryStore('start');
  store.get = async key => key === '/zarr.json' ? new TextEncoder().encode(JSON.stringify(arrayMetadata('middle'))) : undefined;
  await assert.rejects(open(root(store), { kind: 'array' }), /index_location/);
});

const storeUrl = 'https://example.test/store.zarr';

/** A consolidated v3 store with a two-level pyramid; level `1` takes its grid from the group attributes. */
function pyramidRoot({ layout = true } = {}) {
  const level = (resolution, size) => ({ zarr_format: 3, node_type: 'group', attributes: { 'spatial:transform': [resolution, 0, 0, 0, -resolution, 0], 'spatial:shape': [1, size] } });
  return {
    zarr_format: 3, node_type: 'group',
    attributes: {
      title: 'pyramid', 'proj:code': 'EPSG:4326', 'spatial:dimensions': ['y', 'x'],
      ...(layout ? { multiscales: { layout: [{ asset: '0', 'spatial:transform': [1, 0, 0, 0, -1, 0], 'spatial:shape': [1, 4] }, { asset: '1' }] } } : {}),
    },
    consolidated_metadata: { kind: 'inline', must_understand: false, metadata: {
      0: level(1, 4), '0/a': arrayMetadata('start', { name: 'level 0' }),
      1: level(2, 2), '1/a': arrayMetadata('start', { name: 'level 1' }),
    } },
  };
}

/** Serves the pyramid over fetch, like FetchStore expects: Request objects with Range headers, 206 for ranges. */
function serve(options = {}) {
  const requests = [];
  const bytes = shard('start');
  const fetch = async input => {
    const request = input instanceof Request ? input : new Request(input);
    const path = request.url.slice(storeUrl.length);
    const range = request.headers.get('range');
    requests.push(range ? `${path} ${range}` : path);
    if (options.fail?.(path, requests.length)) return new Response('', { status: 503 });
    if (path === '/zarr.json') return new Response(JSON.stringify(pyramidRoot(options)));
    const match = /^\/[01]\/a\/c\/0$/.test(path) && /^bytes=(\d+)-(\d+)$/.exec(range ?? '');
    if (!match) return new Response('', { status: 404 });
    return new Response(bytes.slice(Number(match[1]), Number(match[2]) + 1), { status: 206 });
  };
  return { requests, fetch };
}

test('openZarrStore uses consolidated v3 metadata without probing for Zarr v2 files', async () => {
  const server = serve();
  stubFetch(server.fetch);
  const store = await openZarrStore(`${storeUrl}/`);
  assert.equal(store.url, storeUrl);
  assert.equal(store.attributes.title, 'pyramid');
  assert.deepEqual(store.nodes.map(node => `${node.kind}:${node.path}`).sort(), ['array:0/a', 'array:1/a', 'group:0', 'group:1']);
  const array = await store.array('0/a');
  assert.equal(await store.array('/0/a/'), array);
  assert.equal(array.attrs.name, 'level 0');
  assert.deepEqual((await store.group('1')).attrs['spatial:shape'], [1, 2]);
  assert.deepEqual(server.requests, ['/zarr.json']);
  assert.deepEqual(Array.from((await array.getChunk([1])).data), [3, 4]);
  assert.deepEqual(server.requests.slice(1), ['/0/a/c/0 bytes=0-31', '/0/a/c/0 bytes=34-35']);
});

test('the byte cache shares downloads between arrays and readers', async () => {
  const server = serve();
  stubFetch(server.fetch);
  const store = await openZarrStore(storeUrl);
  const array = await store.array('0/a');
  // Concurrent and repeated reads of one chunk share the shard index and the chunk download.
  await Promise.all([array.getChunk([0]), array.getChunk([0]), array.getChunk([1])]);
  await array.getChunk([0]);
  assert.deepEqual(server.requests.slice(1), ['/0/a/c/0 bytes=0-31', '/0/a/c/0 bytes=32-33', '/0/a/c/0 bytes=34-35']);
});

test('the byte cache does not keep failures', async () => {
  const server = serve({ fail: (path, count) => path === '/0/a/c/0' && count === 2 });
  stubFetch(server.fetch);
  const store = await openZarrStore(storeUrl);
  const array = await store.array('0/a');
  await assert.rejects(array.getChunk([0]), /503/);
  assert.deepEqual(Array.from((await array.getChunk([0])).data), [1, 2]);
});

test('the byte cache is bounded by entries and bytes, and can be disabled', async () => {
  // One entry, or 3 bytes, holds only the last two-byte chunk; re-reading both chunks then downloads both again.
  for (const [cache, expected] of [[{ maxEntries: 1 }, 2], [{ maxBytes: 3 }, 2], [false, 2], [{}, 0]]) {
    const server = serve();
    stubFetch(server.fetch);
    const store = await openZarrStore(storeUrl, { cache });
    const array = await store.array('0/a');
    await array.getChunk([0]);
    await array.getChunk([1]);
    const before = server.requests.length;
    await array.getChunk([0]);
    await array.getChunk([1]);
    assert.equal(server.requests.length - before, expected, JSON.stringify(cache));
  }
});

test('a custom fetch receives the store requests', async () => {
  const server = serve();
  const seen = [];
  const store = await openZarrStore(storeUrl, { fetch: request => { seen.push(request.url); return server.fetch(request); } });
  await (await store.array('1/a')).getChunk([0]);
  assert.deepEqual(seen.map(url => url.slice(storeUrl.length)), ['/zarr.json', '/1/a/c/0', '/1/a/c/0']);
});

test('readZarrMultiscales lists levels from coarsest to finest with layout or group grids', async () => {
  stubFetch(serve().fetch);
  const multiscales = await readZarrMultiscales(await openZarrStore(storeUrl));
  assert.equal(multiscales.crs, 'EPSG:4326');
  assert.deepEqual(multiscales.dimensions, ['y', 'x']);
  assert.deepEqual(multiscales.levels, [
    { path: '1', transform: [2, 0, 0, 0, -2, 0], shape: [1, 2] },
    { path: '0', transform: [1, 0, 0, 0, -1, 0], shape: [1, 4] },
  ]);
});

test('readZarrMultiscales rejects a group without a multiscales layout', async () => {
  stubFetch(serve({ layout: false }).fetch);
  await assert.rejects(readZarrMultiscales(await openZarrStore(storeUrl)), /no multiscales layout/);
});

/** Unsharded uint8 [4] arrays compressed with zstd; `short` holds a frame of 5 bytes where 4 are expected. */
function serveZstd() {
  const array = { zarr_format: 3, node_type: 'array', shape: [4], data_type: 'uint8', fill_value: 0,
    chunk_grid: { name: 'regular', configuration: { chunk_shape: [4] } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
    codecs: [{ name: 'bytes' }, { name: 'zstd', configuration: { level: 3, checksum: false } }] };
  const chunks = { '/exact/c/0': zstdCompressSync(Uint8Array.of(5, 6, 7, 8)), '/short/c/0': zstdCompressSync(Uint8Array.of(5, 6, 7, 8, 9)) };
  const rootMetadata = { zarr_format: 3, node_type: 'group', attributes: {},
    consolidated_metadata: { kind: 'inline', must_understand: false, metadata: { exact: array, short: array } } };
  return async input => {
    const path = new Request(input).url.slice(storeUrl.length);
    if (path === '/zarr.json') return new Response(JSON.stringify(rootMetadata));
    return chunks[path] ? new Response(new Uint8Array(chunks[path])) : new Response('', { status: 404 });
  };
}

test('zstd chunks of known size decode with zstddec, without loading the numcodecs codec', async () => {
  stubFetch(serveZstd());
  const store = await openZarrStore(storeUrl);
  const before = numcodecsZstdLoads.length;
  assert.deepEqual(Array.from((await (await store.array('exact')).getChunk([0])).data), [5, 6, 7, 8]);
  assert.equal(numcodecsZstdLoads.length, before);
});

test('zstd falls back to the numcodecs codec when the decoded size does not match', async () => {
  stubFetch(serveZstd());
  const store = await openZarrStore(storeUrl);
  const before = numcodecsZstdLoads.length;
  // The fallback decodes all 5 bytes; the bytes codec then reads the first 4 elements.
  await (await store.array('short')).getChunk([0]).catch(() => undefined);
  assert.equal(numcodecsZstdLoads.length, before + 1);
});
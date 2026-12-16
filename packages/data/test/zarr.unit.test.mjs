import assert from 'node:assert/strict';
import test, { afterEach } from 'node:test';
import { zstdCompressSync } from 'node:zlib';

import { get, open, registry, root } from 'zarrita';
import jpeg from 'jpeg-js';
import { encode as encodeLpcodec } from 'lpcodec-wasm';
import { openZarrStore, readZarrMultiscales, readZarrRegion } from '../dist/zarr.js';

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
  // Concurrent and repeated reads of one chunk share the shard index and the chunk download; the concurrent reads of
  // adjacent inner chunks coalesce into one range request.
  await Promise.all([array.getChunk([0]), array.getChunk([0]), array.getChunk([1])]);
  await array.getChunk([0]);
  assert.deepEqual(server.requests.slice(1), ['/0/a/c/0 bytes=0-31', '/0/a/c/0 bytes=32-35']);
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

/**
 * A uint8 array in one shard of `count` inner chunks of `size` bytes, chunk `n` filled with `n`, index first. Range
 * responses for chunk data wait for `release()` when `held`, so tests control which requests are in flight together.
 */
function serveShard(count, size) {
  const indexSize = count * 16;
  const bytes = new Uint8Array(indexSize + count * size);
  const view = new DataView(bytes.buffer);
  for (let chunk = 0; chunk < count; chunk++) {
    bytes.fill(chunk, indexSize + chunk * size, indexSize + (chunk + 1) * size);
    view.setBigUint64(chunk * 16, BigInt(indexSize + chunk * size), true);
    view.setBigUint64(chunk * 16 + 8, BigInt(size), true);
  }
  const array = { ...arrayMetadata('start'), shape: [count * size], chunk_grid: { name: 'regular', configuration: { chunk_shape: [count * size] } } };
  array.codecs[0].configuration.chunk_shape = [size];
  const rootGroup = { zarr_format: 3, node_type: 'group', attributes: {}, consolidated_metadata: { kind: 'inline', must_understand: false, metadata: { a: array, plain: { ...array, codecs: [{ name: 'bytes' }] } } } };
  const server = { requests: [], held: false, waiting: [], active: 0, peak: 0, release() { server.waiting.splice(0).forEach(resolve => resolve()); } };
  server.fetch = async input => {
    const request = input instanceof Request ? input : new Request(input);
    if (request.url === `${storeUrl}/zarr.json`) return new Response(JSON.stringify(rootGroup));
    const [, first, last] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range')).map(Number);
    if (first >= indexSize) {
      // Requested chunks, e.g. "4-6" for one request covering chunks 4, 5 and 6.
      server.requests.push([(first - indexSize) / size, (last + 1 - indexSize) / size - 1].join('-'));
      server.peak = Math.max(server.peak, ++server.active);
      if (server.held) await new Promise(resolve => server.waiting.push(resolve));
      server.active--;
    }
    if (request.signal.aborted) throw request.signal.reason;
    return new Response(bytes.slice(first, last + 1), { status: 206 });
  };
  return server;
}
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
const firstValues = chunks => chunks.map(chunk => chunk.data[0]);

test('range requests merge waiting neighbours up to the byte limit, within the request limit', async () => {
  const server = serveShard(16, 4);
  const store = await openZarrStore(storeUrl, { fetch: server.fetch, ranges: { maxRequests: 2, maxBytes: 12, maxGap: 0 } });
  const array = await store.array('a');
  await array.getChunk([15]);
  server.requests.length = 0;
  server.held = true;
  // Requested together: each request takes the oldest waiting chunk and neighbours up to 12 bytes, two at a time.
  const together = Promise.all(Array.from({ length: 12 }, (_, chunk) => array.getChunk([chunk])));
  await tick();
  assert.deepEqual(server.requests, ['0-2', '3-5']);
  server.release(); await tick();
  assert.deepEqual(server.requests.slice(2), ['6-8', '9-11']);
  server.release();
  assert.deepEqual(firstValues(await together), Array.from({ length: 12 }, (_, chunk) => chunk));
  assert.equal(server.peak, 2);
});

test('range requests arriving while the store is busy wait and are merged around the oldest', async () => {
  const server = serveShard(16, 4);
  const store = await openZarrStore(storeUrl, { cache: false, fetch: server.fetch, ranges: { maxRequests: 2, maxBytes: 64, maxGap: 4 } });
  const array = await store.array('a');
  await array.getChunk([15]);
  server.requests.length = 0;
  server.held = true;
  const reads = [];
  // Separate tasks, like chunk requests reaching a worker: nothing is delayed while a request slot is free.
  for (const chunk of [12, 0, 6, 5, 8, 2, 7]) { reads.push(array.getChunk([chunk])); await tick(); }
  assert.deepEqual(server.requests, ['12-12', '0-0']);
  server.release(); await tick();
  // The oldest waiting chunk (6) with the waiting chunks around it: 5, 7, and 8; 2 is beyond the 4-byte gap.
  assert.deepEqual(server.requests.slice(2), ['5-8', '2-2']);
  server.release();
  assert.deepEqual(firstValues(await Promise.all(reads)), [12, 0, 6, 5, 8, 2, 7]);
});

test('ranges longer than the byte limit keep their own parallel requests, and abandoned ranges do not fail their neighbours', async () => {
  const server = serveShard(16, 4);
  const store = await openZarrStore(storeUrl, { cache: false, fetch: server.fetch, ranges: { maxRequests: 3, maxBytes: 6, maxGap: 0 } });
  const array = await store.array('a');
  await array.getChunk([15]);
  server.requests.length = 0;
  server.held = true;
  const large = Promise.all([0, 1, 2, 3].map(chunk => array.getChunk([chunk])));
  await tick();
  assert.deepEqual(server.requests, ['0-0', '1-1', '2-2']);
  server.held = false; server.release();
  assert.deepEqual(firstValues(await large), [0, 1, 2, 3]);

  const merging = await openZarrStore(storeUrl, { cache: false, fetch: server.fetch, ranges: { maxRequests: 1 } });
  const merged = await merging.array('a');
  await merged.getChunk([15]);
  server.requests.length = 0;
  server.held = true;
  const controller = new AbortController();
  const kept = merged.getChunk([4]), abandoned = merged.getChunk([5], { signal: controller.signal });
  await tick();
  controller.abort(new Error('abandoned'));
  await assert.rejects(abandoned, /abandoned/);
  server.release();
  assert.equal((await kept).data[0], 4);
  assert.deepEqual(server.requests, ['4-5']);
});

test('shards() reports the shard shape of sharded arrays only, from consolidated metadata', async () => {
  const server = serveShard(16, 4);
  const seen = [];
  const store = await openZarrStore(storeUrl, { fetch: request => { seen.push(request.url); return server.fetch(request); } });
  assert.deepEqual(await store.shards('a'), [64]);
  assert.equal(await store.shards('/a/'), await store.shards('a'));
  assert.equal(await store.shards('plain'), undefined);
  assert.deepEqual(seen, [`${storeUrl}/zarr.json`]);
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

test('readZarrMultiscales preserves relative scale, resampling method and level-declared dimensions/registration', async () => {
  const rootMeta = {
    zarr_format: 3, node_type: 'group',
    attributes: {
      multiscales: {
        resampling_method: 'average',
        layout: [
          { asset: '0', transform: { scale: [1, 1], translation: [0, 0] }, 'spatial:transform': [0.05, 0, -180, 0, 0.05, 50], 'spatial:shape': [800, 7200] },
          { asset: '1', derived_from: '0', transform: { scale: [2, 2], translation: [0, 0] }, resampling_method: 'average', 'spatial:transform': [0.1, 0, -180, 0, 0.1, 50], 'spatial:shape': [400, 3600] },
        ],
      },
    },
    consolidated_metadata: {
      kind: 'inline', must_understand: false,
      metadata: {
        '0': { zarr_format: 3, node_type: 'group', attributes: { 'proj:code': 'EPSG:4326', 'spatial:dimensions': ['latitude', 'longitude'], 'spatial:registration': 'pixel' } },
        '1': { zarr_format: 3, node_type: 'group', attributes: { 'proj:code': 'EPSG:4326', 'spatial:dimensions': ['latitude', 'longitude'], 'spatial:registration': 'pixel' } },
      },
    },
  };
  stubFetch(async input => new Request(input).url === `${storeUrl}/zarr.json`
    ? new Response(JSON.stringify(rootMeta)) : new Response('', { status: 404 }));
  const multiscales = await readZarrMultiscales(await openZarrStore(storeUrl));
  assert.equal(multiscales.crs, 'EPSG:4326');
  assert.deepEqual(multiscales.dimensions, ['latitude', 'longitude']);
  assert.equal(multiscales.registration, 'pixel');
  assert.deepEqual(multiscales.levels, [
    { path: '1', transform: [0.1, 0, -180, 0, 0.1, 50], shape: [400, 3600], scale: [2, 2], resamplingMethod: 'average' },
    { path: '0', transform: [0.05, 0, -180, 0, 0.05, 50], shape: [800, 7200], scale: [1, 1], resamplingMethod: 'average' },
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
// Node has no native JPEG decoding, so these tests decode with jpeg-js, which also encodes the fixtures.
const nodeJpegDecoder = async (bytes, channels) => {
  const { width, height, data } = jpeg.decode(bytes, { useTArray: true, formatAsRGBA: false });
  assert.equal(channels, 3);
  return { width, height, data };
};

const size = 8;
/** Smooth red, green and blue ramps as [band, y, x] samples, which JPEG reproduces closely. */
const ramps = Array.from({ length: 3 }, (_, band) => Array.from({ length: size * size }, (_, index) => {
  const [y, x] = [Math.floor(index / size), index % size];
  return [20 + 20 * x, 200 - 20 * y, 90 + 10 * (x + y)][band];
}));

function jpegBytes() {
  const rgba = new Uint8Array(size * size * 4);
  ramps[0].forEach((_, index) => { rgba.set([ramps[0][index], ramps[1][index], ramps[2][index], 255], index * 4); });
  return new Uint8Array(jpeg.encode({ data: rgba, width: size, height: size }, 100).data);
}

const transposeThenJpeg = [{ name: 'transpose', configuration: { order: [1, 2, 0] } }, { name: 'jpeg', configuration: { quality: 100, subsampling: '4:4:4' } }];

/** A uint8 [band, y, x] array of one JPEG chunk, plain or as the only inner chunk of a shard with the index first. */
function jpegStore({ sharded, codecs = transposeThenJpeg }) {
  const jpegFile = jpegBytes();
  const index = new DataView(new ArrayBuffer(16 + 4));
  index.setBigUint64(0, 20n, true);
  index.setBigUint64(8, BigInt(jpegFile.length), true);
  const shardFile = new Uint8Array(20 + jpegFile.length);
  shardFile.set(new Uint8Array(index.buffer));
  shardFile.set(jpegFile, 20);
  const metadata = { zarr_format: 3, node_type: 'array', shape: [3, size, size], data_type: 'uint8', fill_value: 0,
    chunk_grid: { name: 'regular', configuration: { chunk_shape: [3, size, size] } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
    codecs: sharded
      ? [{ name: 'sharding_indexed', configuration: { chunk_shape: [3, size, size], codecs, index_location: 'start',
        index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'crc32c' }] } }]
      : codecs };
  const rootMetadata = { zarr_format: 3, node_type: 'group', attributes: {},
    consolidated_metadata: { kind: 'inline', must_understand: false, metadata: { image: metadata } } };
  const requests = [];
  stubFetch(async input => {
    const request = new Request(input);
    const path = request.url.slice(storeUrl.length);
    const range = request.headers.get('range');
    requests.push(range ? `${path} ${range}` : path);
    if (path === '/zarr.json') return new Response(JSON.stringify(rootMetadata));
    if (path !== '/image/c/0/0/0') return new Response('', { status: 404 });
    if (!sharded) return new Response(jpegFile);
    const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).slice(1).map(Number);
    return new Response(shardFile.slice(start, end + 1), { status: 206 });
  });
  return requests;
}

/** zarrita reports codec failures as a CodecPipelineError whose cause carries the codec's message. */
const failedBecause = pattern => error => error.message.includes('jpeg') && pattern.test(error.cause?.message);

function assertRamps(chunk) {
  assert.deepEqual(chunk.shape, [3, size, size]);
  assert.deepEqual(chunk.stride, [1, size * 3, 3], 'band samples are interleaved');
  for (let band = 0; band < 3; band++) for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const decoded = chunk.data[band * chunk.stride[0] + y * chunk.stride[1] + x * chunk.stride[2]];
    assert.ok(Math.abs(decoded - ramps[band][y * size + x]) <= 6, `band ${band} (${y}, ${x}): ${decoded} vs ${ramps[band][y * size + x]}`);
  }
}

test('jpeg chunks decode through transpose to a [band, y, x] chunk', async () => {
  jpegStore({ sharded: false });
  const array = await (await openZarrStore(storeUrl, { jpegDecoder: nodeJpegDecoder })).array('image');
  assertRamps(await array.getChunk([0, 0, 0]));
});

test('jpeg chunks in shards with the index first are read with explicit ranges', async () => {
  const requests = jpegStore({ sharded: true });
  const array = await (await openZarrStore(storeUrl, { jpegDecoder: nodeJpegDecoder })).array('image');
  const chunk = await array.getChunk([0, 0, 0]);
  assertRamps(chunk);
  assert.equal(requests[1], '/image/c/0/0/0 bytes=0-19');
  assert.match(requests[2], /^\/image\/c\/0\/0\/0 bytes=20-\d+$/);
});

test('jpeg chunks work with get() selections like any other array', async () => {
  jpegStore({ sharded: true });
  const array = await (await openZarrStore(storeUrl, { jpegDecoder: nodeJpegDecoder })).array('image');
  const selection = await get(array, [null, { start: 2, stop: 4, step: null }, { start: 1, stop: 3, step: null }]);
  assert.deepEqual(selection.shape, [3, 2, 2]);
  assert.ok(Math.abs(selection.data[0] - ramps[0][2 * size + 1]) <= 6);
});

test('a jpeg chunk that does not match the array shape is rejected', async () => {
  jpegStore({ sharded: false });
  const array = await (await openZarrStore(storeUrl, { jpegDecoder: async () => ({ width: 4, height: 4, data: new Uint8Array(48) }) })).array('image');
  await assert.rejects(array.getChunk([0, 0, 0]), failedBecause(/JPEG chunk is 4 x 4 with 3 channels/));
});

test('each store decodes jpeg chunks with its own decoder', async () => {
  jpegStore({ sharded: true });
  const calls = [];
  const counting = name => async (bytes, channels) => { calls.push(name); return nodeJpegDecoder(bytes, channels); };
  const first = await (await openZarrStore(storeUrl, { jpegDecoder: counting('first') })).array('image');
  const second = await (await openZarrStore(storeUrl, { jpegDecoder: counting('second') })).array('image');
  assertRamps(await second.getChunk([0, 0, 0]));
  assertRamps(await first.getChunk([0, 0, 0]));
  assert.deepEqual(calls, ['second', 'first']);
  const saved = globalThis.createImageBitmap;
  delete globalThis.createImageBitmap;
  try {
    const plain = await (await openZarrStore(storeUrl)).array('image');
    await assert.rejects(plain.getChunk([0, 0, 0]), failedBecause(/jpegDecoder/));
  } finally {
    if (saved) globalThis.createImageBitmap = saved;
  }
});

test('the jpeg codec only supports uint8 chunks with 1 or 3 channels', async () => {
  const unsharded = shape => ({ zarr_format: 3, node_type: 'array', shape, data_type: 'uint8', fill_value: 0,
    chunk_grid: { name: 'regular', configuration: { chunk_shape: shape } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } }, codecs: [{ name: 'jpeg', configuration: {} }] });
  const rootMetadata = { zarr_format: 3, node_type: 'group', attributes: {},
    consolidated_metadata: { kind: 'inline', must_understand: false, metadata: { flat: unsharded([8, 8]), four: unsharded([4, 8, 8]) } } };
  stubFetch(async input => new Request(input).url.endsWith('/zarr.json') ? new Response(JSON.stringify(rootMetadata)) : new Response(jpegBytes()));
  const store = await openZarrStore(storeUrl);
  await assert.rejects((await store.array('flat')).getChunk([0, 0]), /jpeg codec supports uint8 chunks with 3 axes and 1 or 3 channels/);
  await assert.rejects((await store.array('four')).getChunk([0, 0, 0]), /jpeg codec supports uint8/);
});

test('browser-native decoding asks for unconverted pixels and drops the alpha channel', async () => {
  jpegStore({ sharded: true });
  const calls = [];
  const rgba = new Uint8ClampedArray(size * size * 4);
  ramps[0].forEach((_, index) => rgba.set([ramps[0][index], ramps[1][index], ramps[2][index], 255], index * 4));
  const saved = { createImageBitmap: globalThis.createImageBitmap, OffscreenCanvas: globalThis.OffscreenCanvas };
  globalThis.createImageBitmap = async (blob, options) => { calls.push({ type: blob.type, options }); return { width: size, height: size, close: () => calls.push('closed') }; };
  globalThis.OffscreenCanvas = class {
    constructor(width, height) { calls.push({ canvas: [width, height] }); }
    getContext(kind, options) { calls.push({ kind, options }); return { drawImage: () => calls.push('drawn'), getImageData: () => ({ data: rgba }) }; }
  };
  try {
    const array = await (await openZarrStore(storeUrl)).array('image');
    const chunk = await array.getChunk([0, 0, 0]);
    // The stubbed canvas returns the exact ramps, so the pixels survive unchanged.
    for (let band = 0; band < 3; band++) for (let index = 0; index < size * size; index++) {
      assert.equal(chunk.data[Math.floor(index / size) * chunk.stride[1] + (index % size) * chunk.stride[2] + band * chunk.stride[0]], ramps[band][index]);
    }
  } finally {
    Object.assign(globalThis, saved);
  }
  assert.deepEqual(calls, [
    { type: 'image/jpeg', options: { colorSpaceConversion: 'none', premultiplyAlpha: 'none' } },
    { canvas: [size, size] }, { kind: '2d', options: { willReadFrequently: true } }, 'drawn', 'closed',
  ]);
});
test('without browser decoding or a custom decoder, jpeg chunks fail with an actionable message', async () => {
  jpegStore({ sharded: false });
  const saved = globalThis.createImageBitmap;
  delete globalThis.createImageBitmap;
  try {
    const array = await (await openZarrStore(storeUrl)).array('image');
    await assert.rejects(array.getChunk([0, 0, 0]), failedBecause(/openZarrStore\(url, \{ jpegDecoder \}\)/));
  } finally {
    if (saved) globalThis.createImageBitmap = saved;
  }
});

test('lpcodec float32 chunks in shards with the index first preserve NaNs and accuracy bounds', async () => {
  const chunkShape = [2, 4, 4];
  const samples = Float32Array.from({ length: 32 }, (_, index) => index % 7 === 0 ? Number.NaN : 1840 + index * 1.25);
  const encoded = await encodeLpcodec(samples, 'float32', chunkShape, {
    nodata: 'nan',
    tolerance: { mode: 'noise_sigma', noise_sigma: 0.8, step_over_sigma: 1.0 },
    dither: { mode: 'seeded', key: 20260401n },
  });
  const index = new DataView(new ArrayBuffer(16 + 4));
  index.setBigUint64(0, 20n, true);
  index.setBigUint64(8, BigInt(encoded.byteLength), true);
  const shardBytes = new Uint8Array(20 + encoded.byteLength);
  shardBytes.set(new Uint8Array(index.buffer));
  shardBytes.set(encoded, 20);
  const arrayMeta = (codecName, sharded) => ({
    zarr_format: 3, node_type: 'array', shape: chunkShape, data_type: 'float32', fill_value: 'NaN',
    chunk_grid: { name: 'regular', configuration: { chunk_shape: chunkShape } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
    codecs: sharded
      ? [{ name: 'sharding_indexed', configuration: { chunk_shape: chunkShape, index_location: 'start',
        codecs: [{ name: codecName, configuration: { effort: 'default', tolerance: { mode: 'lossless' }, nodata_mode: 'fill_value' } }],
        index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'crc32c' }] } }]
      : [{ name: codecName, configuration: {} }],
  });
  const rootMetadata = {
    zarr_format: 3, node_type: 'group', attributes: {},
    consolidated_metadata: { kind: 'inline', must_understand: false, metadata: {
      ch4: arrayMeta('lpcodec', true),
      uri: arrayMeta('https://github.com/OlliNiemitalo/LPCodec#lpcodec-v1', false),
      compat: arrayMeta('numcodecs.lpcodec', false),
    } },
  };
  const requests = [];
  stubFetch(async input => {
    const request = new Request(input);
    const path = request.url.slice(storeUrl.length);
    const range = request.headers.get('range');
    requests.push(range ? `${path} ${range}` : path);
    if (path === '/zarr.json') return new Response(JSON.stringify(rootMetadata));
    if (path === '/ch4/c/0/0/0') {
      const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).slice(1).map(Number);
      return new Response(shardBytes.slice(start, end + 1), { status: 206 });
    }
    if (path === '/uri/c/0/0/0' || path === '/compat/c/0/0/0') return new Response(encoded);
    return new Response('', { status: 404 });
  });
  const store = await openZarrStore(storeUrl);
  const ch4 = await store.array('ch4');
  const chunk = await ch4.getChunk([0, 0, 0]);
  assert.deepEqual(chunk.shape, chunkShape);
  for (let i = 0; i < samples.length; i++) {
    if (Number.isNaN(samples[i])) assert.ok(Number.isNaN(chunk.data[i]), `element ${i} expected NaN`);
    else assert.ok(Math.abs(chunk.data[i] - samples[i]) <= 0.4, `element ${i}: ${chunk.data[i]} vs ${samples[i]}`);
  }
  const sliceRegion = await readZarrRegion(ch4, [1, [0, 2], [1, 4]]);
  assert.deepEqual(sliceRegion.shape, [2, 3]);
  assert.ok(Number.isNaN(sliceRegion.data[3]));
  assert.equal(requests[1], '/ch4/c/0/0/0 bytes=0-19');
  assert.equal(requests[2], `/ch4/c/0/0/0 bytes=20-${19 + encoded.byteLength}`);
  for (const alias of ['uri', 'compat']) {
    const decoded = await (await store.array(alias)).getChunk([0, 0, 0]);
    assert.deepEqual(decoded.shape, chunkShape);
    assert.ok(Number.isNaN(decoded.data[0]));
    assert.ok(Math.abs(decoded.data[1] - samples[1]) <= 0.4);
  }
});

/** Builds a sharded float32 LPCodec store with two inner chunks `[1, 2, 2]` in one `[2, 2, 2]` shard. */
async function buildTwoChunkLpcodecShard(firstSamples, secondSamples, padPrefixBytes = 0) {
  const innerShape = [1, 2, 2];
  const first = await encodeLpcodec(Float32Array.from(firstSamples), 'float32', innerShape, { nodata: 'nan', tolerance: { mode: 'lossless' } });
  const second = await encodeLpcodec(Float32Array.from(secondSamples), 'float32', innerShape, { nodata: 'nan', tolerance: { mode: 'lossless' } });
  const indexBytes = 32 + 4;
  const firstOffset = indexBytes + padPrefixBytes;
  const secondOffset = firstOffset + first.byteLength;
  const shardBytes = new Uint8Array(secondOffset + second.byteLength);
  const index = new DataView(shardBytes.buffer, 0, indexBytes);
  index.setBigUint64(0, BigInt(firstOffset), true);
  index.setBigUint64(8, BigInt(first.byteLength), true);
  index.setBigUint64(16, BigInt(secondOffset), true);
  index.setBigUint64(24, BigInt(second.byteLength), true);
  shardBytes.set(first, firstOffset);
  shardBytes.set(second, secondOffset);
  const metadata = {
    zarr_format: 3, node_type: 'array', shape: [2, 2, 2], data_type: 'float32', fill_value: 'NaN',
    chunk_grid: { name: 'regular', configuration: { chunk_shape: [2, 2, 2] } },
    chunk_key_encoding: { name: 'default', configuration: { separator: '/' } },
    codecs: [{ name: 'sharding_indexed', configuration: {
      chunk_shape: innerShape, index_location: 'start',
      codecs: [{ name: 'lpcodec', configuration: { effort: 'default', tolerance: { mode: 'lossless' }, nodata_mode: 'fill_value' } }],
      index_codecs: [{ name: 'bytes', configuration: { endian: 'little' } }, { name: 'crc32c' }],
    } }],
  };
  const rootMetadata = { zarr_format: 3, node_type: 'group', attributes: {}, consolidated_metadata: { kind: 'inline', must_understand: false, metadata: { ch4: metadata } } };
  return { shardBytes, rootMetadata, indexBytes };
}

test('lpcodec decode failures from stale or stitched browser cache entries refresh cache and retry cleanly', async () => {
  const current = await buildTwoChunkLpcodecShard([1850, Number.NaN, 1852, 1853], [1860, 1861, 1862, Number.NaN]);
  // Simulate an older shard build still partially cached in the browser's sparse HTTP cache with shifted chunk offsets.
  const stale = await buildTwoChunkLpcodecShard([1700, 1701, 1702, 1703], [1710, 1711, 1712, 1713], 13);
  let browserCache = stale.shardBytes;
  const seen = [];
  stubFetch(async input => {
    const request = input instanceof Request ? input : new Request(input);
    const path = request.url.slice(storeUrl.length);
    const range = request.headers.get('range');
    seen.push({ path, range, cache: request.cache });
    if (path === '/zarr.json') return new Response(JSON.stringify(current.rootMetadata));
    const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(range).slice(1).map(Number);
    if (request.cache === 'reload') browserCache = current.shardBytes;
    const source = request.cache === 'reload' || request.cache === 'no-store' ? current.shardBytes : browserCache;
    // Simulate a sparse-cache stitch: stale index in cache (0..35), fresh payload bytes from origin (36+).
    const slice = source === stale.shardBytes && start >= current.indexBytes
      ? current.shardBytes.slice(start, end + 1)
      : source.slice(start, end + 1);
    return new Response(slice, { status: 206 });
  });

  const store = await openZarrStore(storeUrl);
  const ch4 = await store.array('ch4');
  const region = await readZarrRegion(ch4, [[0, 2], [0, 2], [0, 2]]);
  assert.deepEqual(region.shape, [2, 2, 2]);
  assert.equal(region.data[0], 1850);
  assert.ok(Number.isNaN(region.data[1]));
  assert.equal(region.data[4], 1860);
  assert.ok(Number.isNaN(region.data[7]));
  const shardRequests = seen.filter(entry => entry.path === '/ch4/c/0/0/0');
  assert.ok(shardRequests.some(entry => entry.cache === 'reload'), 'dooms and refreshes the browser cache entry with reload');
  assert.ok(shardRequests.some(entry => entry.cache === 'no-store'), 'subsequent range reads bypass browser cache');
});

test('stale shard indexes pointing past the updated shard size (HTTP 416 or short read) refresh cache and retry', async () => {
  const current = await buildTwoChunkLpcodecShard([10, 20, 30, 40], [50, 60, 70, 80]);
  const oversizedOld = await buildTwoChunkLpcodecShard([1, 2, 3, 4], [5, 6, 7, 8], 512);
  const caches = [];
  stubFetch(async input => {
    const request = input instanceof Request ? input : new Request(input);
    const path = request.url.slice(storeUrl.length);
    if (path === '/zarr.json') return new Response(JSON.stringify(current.rootMetadata));
    caches.push(request.cache);
    const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range')).slice(1).map(Number);
    const fresh = request.cache === 'reload' || request.cache === 'no-store';
    // Stale cached index points at byte >500 while the live shard is much smaller -> HTTP 416.
    if (!fresh && start < current.indexBytes) return new Response(oversizedOld.shardBytes.slice(start, end + 1), { status: 206 });
    if (start >= current.shardBytes.byteLength) return new Response('', { status: 416, statusText: 'Range Not Satisfiable' });
    return new Response(current.shardBytes.slice(start, end + 1), { status: 206 });
  });

  const ch4 = await (await openZarrStore(storeUrl)).array('ch4');
  const chunk = await ch4.getChunk([1, 0, 0]);
  assert.deepEqual(Array.from(chunk.data), [50, 60, 70, 80]);
  assert.ok(caches.includes('reload'));
});

test('range requests receiving 200 OK refresh stale If-Range cache entries and slice servers ignoring Range', async () => {
  const current = await buildTwoChunkLpcodecShard([1, 2, 3, 4], [5, 6, 7, 8]);
  for (const serverSupportsRange of [true, false]) {
    const caches = [];
    stubFetch(async input => {
      const request = input instanceof Request ? input : new Request(input);
      const path = request.url.slice(storeUrl.length);
      if (path === '/zarr.json') return new Response(JSON.stringify(current.rootMetadata));
      caches.push(request.cache);
      const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range')).slice(1).map(Number);
      if (!serverSupportsRange || (request.cache !== 'reload' && request.cache !== 'no-store')) {
        return new Response(current.shardBytes, { status: 200 });
      }
      return new Response(current.shardBytes.slice(start, end + 1), { status: 206 });
    });
    const ch4 = await (await openZarrStore(storeUrl)).array('ch4');
    const chunk = await ch4.getChunk([1, 0, 0]);
    assert.deepEqual(Array.from(chunk.data), [5, 6, 7, 8]);
    assert.ok(caches.includes('reload'));
  }
});

test('genuinely corrupt server chunks still reject with CodecPipelineError after one cache-refresh retry', async () => {
  const current = await buildTwoChunkLpcodecShard([1, 2, 3, 4], [5, 6, 7, 8]);
  const corrupted = current.shardBytes.slice();
  corrupted.fill(0xff, current.indexBytes);
  let payloadFetches = 0;
  stubFetch(async input => {
    const request = input instanceof Request ? input : new Request(input);
    const path = request.url.slice(storeUrl.length);
    if (path === '/zarr.json') return new Response(JSON.stringify(current.rootMetadata));
    const [start, end] = /^bytes=(\d+)-(\d+)$/.exec(request.headers.get('range')).slice(1).map(Number);
    if (start >= current.indexBytes) payloadFetches++;
    return new Response(corrupted.slice(start, end + 1), { status: 206 });
  });
  const ch4 = await (await openZarrStore(storeUrl)).array('ch4');
  await assert.rejects(ch4.getChunk([0, 0, 0]), /Failed to decode chunk via codec "lpcodec"/);
  assert.equal(payloadFetches, 2);
});
import { afterEach, expect, it, vi } from 'vitest';
import { createNetCDFClient, defaultRasterWorkers, type NetCDFRequest } from '../src/viewer/netcdf-client';

class FakeWorker {
  static created: FakeWorker[] = [];
  readonly messages: NetCDFRequest[] = [];
  readonly posts: number[] = [];
  readonly listeners = new Map<string, (event: { data: unknown; message?: string }) => void>();
  terminated = false;
  constructor(_url: URL, readonly options: WorkerOptions) { FakeWorker.created.push(this); }
  addEventListener(type: string, listener: (event: { data: unknown }) => void) { this.listeners.set(type, listener); }
  postMessage(posted: NetCDFRequest | NetCDFRequest[]) {
    const batch = Array.isArray(posted) ? posted : [posted];
    this.posts.push(batch.length);
    for (const message of batch) {
      this.messages.push(message);
      const value = message.type === 'open' ? { variables: FakeWorker.variables, coords: [] } : { values: new Float64Array([message.indices[0]!]), shape: [1], origin: message.indices };
      queueMicrotask(() => this.listeners.get('message')?.({ data: { id: message.id, value } }));
    }
  }
  static variables: unknown[] = [];
  terminate() { this.terminated = true; }
}
afterEach(() => { FakeWorker.created = []; FakeWorker.variables = []; vi.unstubAllGlobals(); });

it('routes the chunks of a batch group to one worker and posts requests made together as one message', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.variables = [{ name: 'flux', dims: ['time', 'y'], shape: [64, 1], chunks: [1, 1], nativeChunks: true, attrs: {}, readGroup: [8, 1] }];
  const client = createNetCDFClient({ workers: 4 });
  const href = 'https://example.org/data.zarr';
  await client.open(href, { format: 'zarr' });
  await Promise.all(Array.from({ length: 64 }, (_, index) => client.chunk(href, 'flux', [index, 0])));
  const owners = Array.from({ length: 64 }, (_, index) => FakeWorker.created.findIndex(worker => worker.messages.some(message => message.type === 'chunk' && message.indices[0] === index)));
  // Eight groups of eight consecutive chunks, each on one worker, spread over the pool.
  for (let start = 0; start < 64; start += 8) expect(new Set(owners.slice(start, start + 8)).size).toBe(1);
  expect(new Set(owners).size).toBeGreaterThan(1);
  // One message per worker for the 64 requests made together; a later request is posted on its own.
  expect(FakeWorker.created.flatMap(worker => worker.posts.filter(count => count > 1)).reduce((sum, count) => sum + count, 0)).toBe(64);
  await client.chunk(href, 'flux', [3, 0]);
  expect(FakeWorker.created[owners[3]!]!.posts.at(-1)).toBe(1);
  // A variable without a batch group is still routed chunk by chunk.
  expect(new Set(await Promise.all(Array.from({ length: 16 }, async (_, index) => {
    await client.chunk(href, 'other', [index, 0]);
    return FakeWorker.created.findIndex(worker => worker.messages.some(message => message.type === 'chunk' && message.variable === 'other' && message.indices[0] === index));
  }))).size).toBeGreaterThan(1);
  client.dispose();
});

it('routes all inner chunks of a sharded Zarr variable to the same worker even when readGroup is smaller than the shard', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.variables = [{
    name: 'ch4',
    dims: ['time', 'y', 'x'],
    shape: [128, 400, 600],
    chunks: [1, 400, 300],
    shards: [32, 400, 300],
    readGroup: [4, 1, 1],
    nativeChunks: true,
    attrs: {},
  }];
  const client = createNetCDFClient({ workers: 4 });
  const href = 'https://example.org/sharded.zarr';
  await client.open(href, { format: 'zarr' });
  const tasks: Promise<unknown>[] = [];
  for (let t = 0; t < 128; t++) {
    for (const xTile of [0, 1]) tasks.push(client.chunk(href, 'ch4', [t, 0, xTile]));
  }
  await Promise.all(tasks);
  // 4 time shards × 2 spatial tiles = 8 shards: every shard's 32 inner chunks stay on one worker, while shards spread across workers.
  const shardWorkers = new Set<number>();
  for (let shardT = 0; shardT < 4; shardT++) {
    for (const xTile of [0, 1]) {
      const owners = new Set<number>();
      for (let dt = 0; dt < 32; dt++) {
        const t = shardT * 32 + dt;
        const owner = FakeWorker.created.findIndex(w =>
          w.messages.some(m => m.type === 'chunk' && m.indices[0] === t && m.indices[2] === xTile));
        owners.add(owner);
      }
      expect(owners.size).toBe(1);
      shardWorkers.add([...owners][0]!);
    }
  }
  expect(shardWorkers.size).toBeGreaterThan(1);
  client.dispose();
});

it('resolves batched array replies posted in one worker message', async () => {
  class BatchReplyWorker {
    static created: BatchReplyWorker[] = [];
    readonly listeners = new Map<string, (event: { data: unknown }) => void>();
    constructor() { BatchReplyWorker.created.push(this); }
    addEventListener(type: string, listener: (event: { data: unknown }) => void) { this.listeners.set(type, listener); }
    postMessage(posted: NetCDFRequest | NetCDFRequest[]) {
      const batch = Array.isArray(posted) ? posted : [posted];
      const replies = batch.map(message => ({
        id: message.id,
        value: message.type === 'open'
          ? { variables: [], coords: [] }
          : { values: new Float64Array([message.indices[0]! * 10]), shape: [1], origin: message.indices },
      }));
      queueMicrotask(() => this.listeners.get('message')?.({ data: replies.length === 1 ? replies[0] : replies }));
    }
    terminate() {}
  }
  vi.stubGlobal('Worker', BatchReplyWorker);
  const client = createNetCDFClient({ workers: 1 });
  const href = 'https://example.org/batched-replies.zarr';
  await client.open(href, { format: 'zarr' });
  const results = await Promise.all([0, 1, 2, 3].map(t => client.chunk(href, 'ch4', [t])));
  expect(results.map(r => r.values[0])).toEqual([0, 10, 20, 30]);
  client.dispose();
});

it('spreads chunk reads over a lazily started worker pool with stable routing and per-worker open options', async () => {
  vi.stubGlobal('Worker', FakeWorker);
  const client = createNetCDFClient({ workers: 3 });
  const href = 'https://example.org/data.zarr';
  await client.open(href, { format: 'zarr', variables: ['flux'] });
  expect(FakeWorker.created).toHaveLength(1);
  const values = await Promise.all(Array.from({ length: 24 }, (_, index) => client.chunk(href, 'flux', [index, 0])));
  expect(values.map(value => value.values[0])).toEqual(Array.from({ length: 24 }, (_, index) => index));
  expect(FakeWorker.created).toHaveLength(3);
  for (const [index, worker] of FakeWorker.created.entries()) {
    const chunks = worker.messages.filter(message => message.type === 'chunk');
    expect(chunks.length).toBeGreaterThan(0);
    // Only the first chunk a worker receives for an asset it has not opened carries the open options.
    const configured = chunks.filter(message => message.type === 'chunk' && message.configure);
    expect(configured).toHaveLength(index === 0 ? 0 : 1);
    if (index) expect(chunks[0]).toMatchObject({ configure: { options: { format: 'zarr', variables: ['flux'] } } });
  }
  const owner = FakeWorker.created.find(worker => worker.messages.some(message => message.type === 'chunk' && message.indices[0] === 7))!;
  await client.chunk(href, 'flux', [7, 0]);
  expect(owner.messages.filter(message => message.type === 'chunk' && message.indices[0] === 7)).toHaveLength(2);
  const pending = client.chunk(href, 'flux', [99, 0]);
  client.dispose();
  await expect(pending).rejects.toThrow('disposed');
  expect(FakeWorker.created.every(worker => worker.terminated)).toBe(true);
  await expect(client.chunk(href, 'flux', [1, 0])).rejects.toThrow('disposed');
});

it('uses fewer raster workers on coarse-pointer devices and keeps a core free', () => {
  vi.stubGlobal('navigator', { hardwareConcurrency: 8 });
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('coarse') ? false : false }));
  expect(defaultRasterWorkers()).toBe(4);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  expect(defaultRasterWorkers()).toBe(2);
  vi.stubGlobal('navigator', { hardwareConcurrency: 2 });
  expect(defaultRasterWorkers()).toBe(1);
});

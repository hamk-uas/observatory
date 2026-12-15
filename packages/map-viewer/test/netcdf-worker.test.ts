import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openNetCDF } from '@observatory/data/ndarray';
import { openZarrRaster } from '../src/viewer/zarr-source';
import { openCOGRaster } from '../src/viewer/cog-source';
import type { NetCDFInfo, NetCDFRequest, NetCDFResponse } from '../src/viewer/netcdf-client';

vi.mock('@observatory/data/ndarray', () => ({ openNetCDF: vi.fn() }));
vi.mock('../src/viewer/zarr-source', () => ({ openZarrRaster: vi.fn() }));
vi.mock('../src/viewer/cog-source', () => ({ openCOGRaster: vi.fn() }));

type RasterFile = Awaited<ReturnType<typeof openCOGRaster>>;
type Chunk = Awaited<ReturnType<RasterFile['readChunk']>>;
const info: NetCDFInfo = { coords: [], variables: [] };
const chunk = (value = 1): Chunk => ({ values: new Float64Array([value]), shape: [1], origin: [0] });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function file() {
  return { info, readChunk: vi.fn<RasterFile['readChunk']>().mockImplementation(async () => chunk()), dispose: vi.fn() };
}
let send: (data: NetCDFRequest) => void;
let replies: NetCDFResponse[];
let postBatches: number[];
let nextId: number;
const href = 'https://example.org/data.zarr';
function open(url = href, format: 'zarr' | 'geotiff' = 'zarr') {
  const id = ++nextId;
  send({ id, type: 'open', href: url, options: { format } });
  return id;
}
function read(index: number, url = href, level?: number) {
  const id = ++nextId;
  send({ id, type: 'chunk', href: url, variable: 'value', indices: [index], level });
  return id;
}
async function reply(id: number) {
  await vi.waitFor(() => expect(replies.some(response => response.id === id)).toBe(true));
  return replies.find(response => response.id === id)!;
}
function values(response: NetCDFResponse) {
  if (!response.value || !('values' in response.value)) throw new Error(`Expected chunk response: ${JSON.stringify(response)}`);
  return response.value.values;
}
beforeEach(async () => {
  vi.resetModules();
  vi.resetAllMocks();
  nextId = 0;
  replies = [];
  postBatches = [];
  vi.stubGlobal('self', {
    addEventListener(_type: string, listener: (event: { data: NetCDFRequest }) => void) { send = data => listener({ data }); },
    postMessage(response: NetCDFResponse | NetCDFResponse[], options?: StructuredSerializeOptions) {
      const cloned = structuredClone(response, options);
      if (Array.isArray(cloned)) {
        postBatches.push(cloned.length);
        replies.push(...cloned);
      } else {
        postBatches.push(1);
        replies.push(cloned);
      }
    },
  });
  await import('../src/viewer/netcdf.worker');
});
afterEach(() => vi.unstubAllGlobals());

it('starts four independent chunk reads before any completes, queues the fifth, and routes out-of-order replies', async () => {
  const raster = file();
  vi.mocked(openCOGRaster).mockResolvedValue(raster);
  const tiff = 'https://example.org/data.tif';
  await reply(open(tiff, 'geotiff'));
  const reads = Array.from({ length: 6 }, () => deferred<Chunk>());
  let active = 0;
  let peak = 0;
  raster.readChunk.mockImplementation(async (_name, indices) => {
    active++;
    peak = Math.max(peak, active);
    try { return await reads[indices[0]!]!.promise; }
    finally { active--; }
  });
  const ids = reads.map((_, index) => read(index, tiff));
  await vi.waitFor(() => expect(raster.readChunk).toHaveBeenCalledTimes(4));
  expect(active).toBe(4);
  reads[2]!.resolve(chunk(2));
  expect(values(await reply(ids[2]!))[0]).toBe(2);
  await vi.waitFor(() => expect(raster.readChunk).toHaveBeenCalledTimes(5));
  expect(replies.some(response => response.id === ids[0])).toBe(false);
  reads[0]!.resolve(chunk(0));
  await vi.waitFor(() => expect(raster.readChunk).toHaveBeenCalledTimes(6));
  reads.forEach((pending, index) => pending.resolve(chunk(index)));
  for (const [index, id] of ids.entries()) expect(values(await reply(id))[0]).toBe(index);
  expect(peak).toBe(4);
});

it('admits Zarr chunk reads beyond the request limit so their byte ranges can wait together, without delaying other reads', async () => {
  const zarr = file(), tiff = file();
  vi.mocked(openZarrRaster).mockResolvedValue(zarr);
  vi.mocked(openCOGRaster).mockResolvedValue(tiff);
  const tiffHref = 'https://example.org/data.tif';
  await reply(open());
  await reply(open(tiffHref, 'geotiff'));
  const gate = deferred<Chunk>();
  zarr.readChunk.mockImplementation(() => gate.promise);
  tiff.readChunk.mockImplementation(() => gate.promise);
  const ids = [...Array.from({ length: 520 }, (_, index) => read(index)), ...Array.from({ length: 6 }, (_, index) => read(index, tiffHref))];
  // Requests posted as one message (made together in the page) are all queued and started together.
  const posted = Array.from({ length: 3 }, (_, index) => ({ id: ++nextId, type: 'chunk' as const, href: tiffHref, variable: 'value', indices: [100 + index] }));
  (send as (data: NetCDFRequest | NetCDFRequest[]) => void)(posted);
  ids.push(...posted.map(message => message.id));
  // Zarr reads up to their own bound, and the other format's four, start although they arrived after 520 Zarr reads.
  await vi.waitFor(() => expect(tiff.readChunk).toHaveBeenCalledTimes(4));
  expect(zarr.readChunk).toHaveBeenCalledTimes(512);
  gate.resolve(chunk(7));
  for (const id of ids) expect(values(await reply(id))[0]).toBe(7);
  expect(zarr.readChunk).toHaveBeenCalledTimes(520);
});

it('shares pending opens and chunks while transferring independent reply buffers and retaining the cache', async () => {
  const raster = file();
  const opening = deferred<RasterFile>();
  const reading = deferred<Chunk>();
  vi.mocked(openZarrRaster).mockReturnValue(opening.promise);
  raster.readChunk.mockReturnValue(reading.promise);
  const opens = [open(), open()];
  const reads = [read(0), read(0)];
  expect(openZarrRaster).toHaveBeenCalledTimes(1);
  opening.resolve(raster);
  await Promise.all(opens.map(reply));
  await vi.waitFor(() => expect(raster.readChunk).toHaveBeenCalledTimes(1));
  const original = chunk(42);
  reading.resolve(original);
  const [first, second] = await Promise.all(reads.map(reply));
  expect(postBatches).toContain(2);
  expect(Array.from(values(first!))).toEqual([42]);
  expect(Array.from(values(second!))).toEqual([42]);
  expect(values(first!).buffer).not.toBe(values(second!).buffer);
  values(first!)[0] = 100;
  expect(values(second!)[0]).toBe(42);
  expect(original.values[0]).toBe(42);
  expect(values(await reply(read(0)))[0]).toBe(42);
  expect(raster.readChunk).toHaveBeenCalledTimes(1);
});

it('pins all four active files during reads and trims the cache only after a file is released', async () => {
  const rasters: ReturnType<typeof file>[] = [];
  const reads = Array.from({ length: 4 }, () => deferred<Chunk>());
  vi.mocked(openZarrRaster).mockImplementation(async url => {
    const index = Number(url.at(-1));
    const raster = file();
    raster.readChunk.mockReturnValue(reads[index]!.promise);
    rasters[index] = raster;
    return raster;
  });
  for (let index = 0; index < 4; index++) await reply(open(`https://example.org/${index}`));
  const ids = reads.map((_, index) => read(0, `https://example.org/${index}`));
  await vi.waitFor(() => rasters.forEach(raster => expect(raster.readChunk).toHaveBeenCalledOnce()));
  rasters.forEach(raster => expect(raster.dispose).not.toHaveBeenCalled());
  reads[0]!.resolve(chunk(0));
  await reply(ids[0]!);
  expect(rasters[0]!.dispose).toHaveBeenCalledOnce();
  rasters.slice(1).forEach(raster => expect(raster.dispose).not.toHaveBeenCalled());
  reads.forEach((pending, index) => pending.resolve(chunk(index)));
  await Promise.all(ids.slice(1).map(reply));
});

it('does not dispose pending opens under cache pressure and remembers formats after eviction', async () => {
  const rasters = Array.from({ length: 5 }, file);
  const pending = rasters.map(() => deferred<RasterFile>());
  vi.mocked(openZarrRaster).mockImplementation(url => pending[Number(url.at(-1))]!.promise);
  const ids = rasters.map((_, index) => open(`https://example.org/${index}`));
  expect(openZarrRaster).toHaveBeenCalledTimes(4);
  pending[3]!.resolve(rasters[3]!);
  await reply(ids[3]!);
  await vi.waitFor(() => expect(openZarrRaster).toHaveBeenCalledTimes(5));
  rasters.slice(0, 3).forEach(raster => expect(raster.dispose).not.toHaveBeenCalled());
  pending.forEach((entry, index) => entry.resolve(rasters[index]!));
  await Promise.all(ids.map(reply));
  expect(rasters.reduce((sum, raster) => sum + raster.dispose.mock.calls.length, 0)).toBe(2);
  const evicted = rasters.findIndex(raster => raster.dispose.mock.calls.length > 0);
  const reopened = file();
  vi.mocked(openZarrRaster).mockResolvedValueOnce(reopened);
  expect(values(await reply(read(0, `https://example.org/${evicted}`)))[0]).toBe(1);
  expect(reopened.readChunk).toHaveBeenCalledOnce();
  expect(rasters[evicted]!.readChunk).not.toHaveBeenCalled();
  expect(openZarrRaster).toHaveBeenCalledTimes(6);
  expect(openNetCDF).not.toHaveBeenCalled();
});

it('reports shared open and read failures to every caller and allows retries without stalling the queue', async () => {
  const opening = deferred<RasterFile>();
  const raster = file();
  vi.mocked(openZarrRaster).mockReturnValueOnce(opening.promise).mockResolvedValue(raster);
  const ids = [open(), open()];
  opening.reject(new Error('Open failed'));
  for (const id of ids) expect((await reply(id)).error).toBe('Open failed');
  await reply(open());
  const reading = deferred<Chunk>();
  raster.readChunk.mockReturnValueOnce(reading.promise).mockResolvedValue(chunk(7));
  const reads = [read(0), read(0)];
  await vi.waitFor(() => expect(raster.readChunk).toHaveBeenCalledOnce());
  reading.reject(new Error('Read failed'));
  for (const id of reads) expect((await reply(id)).error).toBe('Read failed');
  expect(values(await reply(read(0)))[0]).toBe(7);
  expect(raster.readChunk).toHaveBeenCalledTimes(2);
});

it('counts shared chunks once in the 16 MiB cache and separates overview levels', async () => {
  const raster = file();
  vi.mocked(openCOGRaster).mockResolvedValue(raster);
  const large = () => ({ values: new Float64Array(1024 * 1024), shape: [1024 * 1024], origin: [0] });
  raster.readChunk.mockImplementation(async () => large());
  await reply(open(href, 'geotiff'));
  await Promise.all([reply(read(0)), reply(read(0))]);
  await reply(read(1));
  await reply(read(0));
  expect(raster.readChunk).toHaveBeenCalledTimes(2);
  await reply(read(2));
  await reply(read(1));
  expect(raster.readChunk).toHaveBeenCalledTimes(4);
  await reply(read(1, href, 1));
  expect(raster.readChunk).toHaveBeenLastCalledWith('value', [1], 1);
});

it('serves cached chunks without reopening an evicted file and never retains an oversized chunk', async () => {
  const rasters = Array.from({ length: 4 }, file);
  vi.mocked(openZarrRaster).mockImplementation(async url => rasters[Number(url.at(-1))]!);
  await reply(open('https://example.org/0'));
  await reply(read(0, 'https://example.org/0'));
  for (let index = 1; index < 4; index++) await reply(open(`https://example.org/${index}`));
  expect(rasters[0]!.dispose).toHaveBeenCalledOnce();
  expect(values(await reply(read(0, 'https://example.org/0')))[0]).toBe(1);
  expect(openZarrRaster).toHaveBeenCalledTimes(4);
  const oversized: Chunk = { values: new Float64Array(2 * 1024 * 1024 + 1), shape: [2 * 1024 * 1024 + 1], origin: [0] };
  rasters[3]!.readChunk.mockResolvedValue(oversized);
  await reply(read(0, 'https://example.org/3'));
  await reply(read(0, 'https://example.org/3'));
  expect(rasters[3]!.readChunk).toHaveBeenCalledTimes(2);
  expect(oversized.values.byteLength).toBeGreaterThan(16 * 1024 * 1024);
});

it('retains validated Zarr metadata independently of the three active file sessions', async () => {
  const retained = { ...info, rewrites: [{ asset: 'zarr.json', message: 'Verified grid', diff: 'grid' }] };
  vi.mocked(openZarrRaster).mockImplementation(async () => ({ ...file(), info: retained }));
  for (let index = 0; index < 4; index++) await reply(open(`https://example.org/${index}`));
  await reply(read(0, 'https://example.org/0'));
  expect(openZarrRaster).toHaveBeenLastCalledWith('https://example.org/0', { format: 'zarr' }, retained);
});

it('replies with compact float32 NetCDF values unchanged and serves repeats from the cache', async () => {
  const readChunkValues = vi.fn(async (_name: string, indices: readonly number[]) => ({ values: Float32Array.of(indices[0]! + 0.5, NaN), shape: [2], origin: [0] }));
  vi.mocked(openNetCDF).mockResolvedValue({ variables: new Map(), coords: new Map(), attrs: {}, readChunk: vi.fn(), readChunkValues, dispose: vi.fn() } as never);
  const id = ++nextId;
  send({ id, type: 'open', href: 'https://example.org/data.nc' });
  await reply(id);
  const chunkRequest = (index: number) => { const request = ++nextId; send({ id: request, type: 'chunk', href: 'https://example.org/data.nc', variable: 'flux', indices: [index] }); return request; };
  const first = values(await reply(chunkRequest(0)));
  // Cloned replies come from another realm under jsdom, so compare the element type rather than the constructor.
  expect(Object.prototype.toString.call(first)).toBe('[object Float32Array]');
  expect([...first]).toEqual([0.5, NaN]);
  expect(Object.prototype.toString.call(values(await reply(chunkRequest(0))))).toBe('[object Float32Array]');
  expect(readChunkValues).toHaveBeenCalledOnce();
});

it('opens an asset first seen through a pool chunk request with the open options it carries', async () => {
  const raster = file();
  vi.mocked(openCOGRaster).mockResolvedValue(raster);
  const id = ++nextId;
  send({ id, type: 'chunk', href, variable: 'value', indices: [3], configure: { options: { format: 'geotiff' } } });
  expect(values(await reply(id))[0]).toBe(1);
  expect(openCOGRaster).toHaveBeenCalledWith(href, undefined);
  expect(openZarrRaster).not.toHaveBeenCalled();
  expect(raster.readChunk).toHaveBeenCalledWith('value', [3], undefined);
});

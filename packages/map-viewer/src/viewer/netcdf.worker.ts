import '@observatory/data/dispose-polyfill';
import { openNetCDF } from '@observatory/data/ndarray';
import type { NetCDFInfo, NetCDFRequest, NetCDFResponse, RasterOpenOptions, RasterValues } from './netcdf-client';
import { openZarrRaster } from './zarr-source';
import { openCOGRaster } from './cog-source';

type RasterFile = Awaited<ReturnType<typeof openCOGRaster>>;
type RasterChunk = Awaited<ReturnType<RasterFile['readChunk']>>;
interface FileEntry { pending: Promise<RasterFile>; file?: RasterFile; users: number }
const files = new Map<string, FileEntry>();
const options = new Map<string, RasterOpenOptions | undefined>();
const chunks = new Map<string, RasterChunk>();
const pendingChunks = new Map<string, Promise<RasterChunk>>();
const zarrInfos = new Map<string, NetCDFInfo>();
const maximumRequests = 4;
/**
 * Zarr chunk reads are asynchronous, and their store schedules its own range requests, merging the ranges that wait for
 * a request slot. They are therefore admitted beyond {@link maximumRequests}, so that neighbouring chunks can wait together.
 * The bound is far above what callers keep outstanding (computed series: eight batch groups over the pool), so a batch
 * is not split at admission.
 */
const maximumZarrReads = 512;
const maximumFiles = 3;
const maximumBytes = 16 * 1024 * 1024;
let bytes = 0;
async function openFile(href: string, configuration?: RasterOpenOptions): Promise<RasterFile> {
  if (configuration?.format === 'geotiff') return openCOGRaster(href, configuration.missing);
  if (configuration?.format === 'zarr') {
    const key = JSON.stringify([href, configuration]);
    const file = await openZarrRaster(href, configuration, zarrInfos.get(key));
    // Rewritten (verified) Zarr metadata is small; retain it independently of file/byte/chunk caches.
    if (file.info.rewrites?.length) {
      zarrInfos.delete(key); zarrInfos.set(key, file.info);
      while (zarrInfos.size > 12) zarrInfos.delete(zarrInfos.keys().next().value!);
    }
    return file;
  }
  const native = await openNetCDF(href, { rangeRequests: true });
  return {
    info: {
      variables: [...native.variables.values()],
      coords: [...native.coords.values()],
      ...(native.crs ? { projection: native.crs } : {}),
      ...(native.proj4Defs ? { proj4Defs: native.proj4Defs } : {}),
    },
    dispose: () => native.dispose(),
    // Typed values only: rendering and graph inputs need no backend array here, so jax-js is never initialised in this worker.
    readChunk: async (name, indices) => {
      const { values, shape, origin } = await native.readChunkValues(name, indices);
      // Fresh arrays decoded in this worker, never backed by a SharedArrayBuffer; the published d.ts loses that generic.
      return { values: values as RasterValues, shape: [...shape], origin: [...origin] };
    } };
}
function trimFiles() {
  for (const [href, entry] of files) {
    if (files.size <= maximumFiles) break;
    // Pending opens and active reads own the session until their last user releases it.
    if (!entry.users && entry.file) {
      entry.file.dispose();
      files.delete(href);
    }
  }
}
async function withFile<T>(href: string, read: (file: RasterFile) => T | Promise<T>): Promise<T> {
  let entry = files.get(href);
  if (!entry) {
    const created: FileEntry = { pending: openFile(href, options.get(href)), users: 0 };
    created.pending = created.pending.then(file => { created.file = file; return file; }, error => {
      if (files.get(href) === created) files.delete(href);
      throw error;
    });
    entry = created;
  }
  files.delete(href); files.set(href, entry);
  entry.users++;
  try { return await read(await entry.pending); }
  finally { entry.users--; trimFiles(); }
}
async function readChunk(message: Extract<NetCDFRequest, { type: 'chunk' }>): Promise<RasterChunk> {
  const key = JSON.stringify([message.href, message.variable, message.indices, message.level]);
  const cached = chunks.get(key);
  if (cached) {
    chunks.delete(key); chunks.set(key, cached);
    return cached;
  }
  let pending = pendingChunks.get(key);
  if (!pending) {
    pending = withFile(message.href, file => file.readChunk(message.variable, message.indices, message.level)).then(chunk => {
      if (chunk.values.byteLength <= maximumBytes) {
        bytes += chunk.values.byteLength;
        chunks.set(key, chunk);
        while (bytes > maximumBytes) {
          const oldest = chunks.keys().next().value!;
          bytes -= chunks.get(oldest)!.values.byteLength;
          chunks.delete(oldest);
        }
      }
      return chunk;
    }).finally(() => pendingChunks.delete(key));
    pendingChunks.set(key, pending);
  }
  return pending;
}
async function handle(message: NetCDFRequest) {
  if (message.type === 'open') {
    options.set(message.href, message.options);
    return withFile(message.href, file => file.info);
  }
  if (message.configure && !options.has(message.href)) options.set(message.href, message.configure.options);
  const chunk = await readChunk(message);
  // Each reply transfers its own buffer, never the cached or shared in-flight buffer.
  return { values: chunk.values.slice(), origin: chunk.origin, shape: chunk.shape };
}
const queue: NetCDFRequest[] = [];
let active = 0, activeZarr = 0;
const isZarrRead = (message: NetCDFRequest) => message.type === 'chunk'
  && (options.has(message.href) ? options.get(message.href) : message.configure?.options)?.format === 'zarr';
function drain() {
  for (let index = 0; index < queue.length && (active < maximumRequests || activeZarr < maximumZarrReads);) {
    const zarr = isZarrRead(queue[index]!);
    if (zarr ? activeZarr >= maximumZarrReads : active >= maximumRequests) { index++; continue; }
    const [message] = queue.splice(index, 1);
    if (zarr) activeZarr++; else active++;
    void respond(message!, zarr);
  }
}
// Replies settled in the same microtask turn (such as the chunks of one merged Zarr range read) are posted together so
// they arrive on the main thread in one message task and keep downstream companion reads grouped.
const outbox: NetCDFResponse[] = [];
const transfers: Transferable[] = [];
let flushing = false;
function flushReplies() {
  flushing = false;
  if (!outbox.length) return;
  const messages = outbox.splice(0);
  const transfer = transfers.splice(0);
  const payload = messages.length === 1 ? messages[0]! : messages;
  if (transfer.length) self.postMessage(payload, { transfer });
  else self.postMessage(payload);
}
function enqueueReply(response: NetCDFResponse, transfer?: Transferable) {
  outbox.push(response);
  if (transfer) transfers.push(transfer);
  if (!flushing) {
    flushing = true;
    queueMicrotask(flushReplies);
  }
}
async function respond(message: NetCDFRequest, zarr: boolean) {
  try {
    const value = await handle(message);
    enqueueReply({ id: message.id, value }, 'values' in value ? value.values.buffer : undefined);
  } catch (error) {
    enqueueReply({ id: message.id, error: error instanceof Error ? error.message : String(error) });
  } finally { if (zarr) activeZarr--; else active--; drain(); }
}
self.addEventListener('message', (event: MessageEvent<NetCDFRequest | NetCDFRequest[]>) => {
  // Requests posted together are started together (see the client).
  if (Array.isArray(event.data)) queue.push(...event.data); else queue.push(event.data);
  drain();
});
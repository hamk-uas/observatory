import { openNetCDF, type LazyNetCDF, type NetCDFChunk } from '@observatory/data/ndarray';
import type { NetCDFRequest, NetCDFResponse } from './netcdf-client';

const files = new Map<string, LazyNetCDF>();
const chunks = new Map<string, NetCDFChunk>();
let bytes = 0;
async function handle(message: NetCDFRequest) {
  let file = files.get(message.href);
  if (!file) {
    file = await openNetCDF(message.href, { rangeRequests: true });
    files.set(message.href, file);
    if (files.size > 3) {
      const oldest = files.keys().next().value!;
      files.get(oldest)!.dispose(); files.delete(oldest);
    }
  }
  if (message.type === 'open') return { variables: [...file.variables.values()], coords: [...file.coords.values()] };
  const key = JSON.stringify([message.href, message.variable, message.indices]);
  let chunk = chunks.get(key);
  if (!chunk) {
    chunk = await file.readChunk(message.variable, message.indices);
    bytes += chunk.data.shape.reduce((size, value) => size * value, 8);
  }
  chunks.delete(key); chunks.set(key, chunk);
  const values = Float64Array.from(await chunk.data.toTypedArray());
  while (bytes > 32 * 1024 * 1024 && chunks.size > 1) {
    const oldest = chunks.keys().next().value!;
    const evicted = chunks.get(oldest)!;
    bytes -= evicted.data.shape.reduce((size, value) => size * value, 8);
    evicted.data.dispose(); chunks.delete(oldest);
  }
  return { values, origin: chunk.origin, shape: chunk.data.shape };
}
let queue = Promise.resolve();
self.addEventListener('message', (event: MessageEvent<NetCDFRequest>) => {
  queue = queue.then(async () => {
    try {
      const value = await handle(event.data);
      const response: NetCDFResponse = { id: event.data.id, value };
      self.postMessage(response, value.values ? { transfer: [value.values.buffer] } : undefined);
    } catch (error) { self.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : String(error) } satisfies NetCDFResponse); }
  });
});
import { openNetCDF } from '@observatory/data/ndarray';
import type { NetCDFRequest, NetCDFResponse, RasterOpenOptions } from './netcdf-client';
import { openZarrRaster } from './zarr-source';
import { openCOGRaster } from './cog-source';

type RasterFile = Awaited<ReturnType<typeof openCOGRaster>>;
const files = new Map<string, RasterFile>();
const options = new Map<string, RasterOpenOptions | undefined>();
const chunks = new Map<string, Awaited<ReturnType<RasterFile['readChunk']>>>();
let bytes = 0;
async function handle(message: NetCDFRequest) {
  if (message.type === 'open') options.set(message.href, message.options);
  let file = files.get(message.href);
  if (!file) {
    const configuration = options.get(message.href);
    if (configuration?.format === 'geotiff') file = await openCOGRaster(message.href);
    else if (configuration?.format === 'zarr') file = await openZarrRaster(message.href, configuration);
    else {
      const native = await openNetCDF(message.href, { rangeRequests: true });
      file = { info: { variables: [...native.variables.values()], coords: [...native.coords.values()] }, dispose: () => native.dispose(),
        async readChunk(name, indices) {
          const chunk = await native.readChunk(name, indices);
          try { return { values: Float64Array.from(await chunk.data.toTypedArray()), shape: [...chunk.data.shape], origin: [...chunk.origin] }; }
          finally { chunk.data.dispose(); }
        } };
    }
    files.set(message.href, file);
    if (files.size > 3) {
      const oldest = files.keys().next().value!;
      files.get(oldest)!.dispose(); files.delete(oldest);
    }
  }
  if (message.type === 'open') return file.info;
  const key = JSON.stringify([message.href, message.variable, message.indices, message.level]);
  let chunk = chunks.get(key);
  if (!chunk) {
    chunk = await file.readChunk(message.variable, message.indices, message.level);
    bytes += chunk.values.byteLength;
  }
  chunks.delete(key); chunks.set(key, chunk);
  const values = chunk.values.slice();
  while (bytes > 32 * 1024 * 1024 && chunks.size > 1) {
    const oldest = chunks.keys().next().value!;
    const evicted = chunks.get(oldest)!;
    bytes -= evicted.values.byteLength;
    chunks.delete(oldest);
  }
  return { values, origin: chunk.origin, shape: chunk.shape };
}
let queue = Promise.resolve();
self.addEventListener('message', (event: MessageEvent<NetCDFRequest>) => {
  queue = queue.then(async () => {
    try {
      const value = await handle(event.data);
      const response: NetCDFResponse = { id: event.data.id, value };
      self.postMessage(response, 'values' in value ? { transfer: [value.values.buffer] } : undefined);
    } catch (error) { self.postMessage({ id: event.data.id, error: error instanceof Error ? error.message : String(error) } satisfies NetCDFResponse); }
  });
});
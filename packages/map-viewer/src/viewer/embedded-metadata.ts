import type { NetCDFMetadata } from '@observatory/data/ndarray';

/**
 * Reads the metadata of a netCDF file in a worker of its own, by HTTP range requests that fetch only the file's metadata
 * blocks (or a bounded download when the server cannot serve ranges). Pass it as `readNetCDF` to `readEmbeddedMetadata`.
 * The worker ends with the read or when `signal` aborts it.
 */
export function readNetCDFMetadataInWorker(href: string, signal?: AbortSignal): Promise<NetCDFMetadata> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  const worker = new Worker(new URL('./embedded-metadata.worker.ts', import.meta.url), { type: 'module', name: 'observatory-netcdf-metadata' });
  return new Promise((resolve, reject) => {
    const finish = () => { worker.terminate(); signal?.removeEventListener('abort', abort); };
    const abort = () => { finish(); reject(signal!.reason); };
    signal?.addEventListener('abort', abort, { once: true });
    worker.addEventListener('message', (event: MessageEvent<{ value?: NetCDFMetadata; error?: string }>) => {
      finish();
      if (event.data.error !== undefined || !event.data.value) reject(new Error(event.data.error ?? 'netCDF metadata worker returned nothing'));
      else resolve(event.data.value);
    });
    worker.addEventListener('error', event => { finish(); reject(new Error(event.message || 'netCDF metadata worker failed')); });
    worker.postMessage({ href });
  });
}

import '@observatory/data/dispose-polyfill';
import { readNetCDFMetadata } from '@observatory/data/ndarray';

/** Reads one netCDF file's metadata by HTTP range requests, or by a bounded download when the server cannot serve ranges. */
self.addEventListener('message', async (event: MessageEvent<{ href: string }>) => {
  const { href } = event.data;
  try {
    let value;
    try { value = await readNetCDFMetadata(href, { rangeRequests: true }); }
    catch { value = await readNetCDFMetadata(href); }
    self.postMessage({ value });
  } catch (error) { self.postMessage({ error: error instanceof Error ? error.message : String(error) }); }
});

import type { NdCoordinate, NetCDFVariable } from '@observatory/data/ndarray';

export interface RasterMetadataRewrite {
  asset: string; message: string; diff: string;
  /** Metadata being rewritten; legacy rewrites without a target describe STAC. */
  target?: 'STAC' | 'Zarr';
}
export interface NetCDFInfo { variables: NetCDFVariable[]; coords: NdCoordinate[]; projection?: string; overviews?: NetCDFInfo[]; rewrites?: RasterMetadataRewrite[] }
export interface RasterOpenOptions { format?: 'zarr' | 'geotiff'; variables?: string[]; tropomi?: boolean }
export type NetCDFRequest = { id: number; type: 'open'; href: string; options?: RasterOpenOptions } | { id: number; type: 'chunk'; href: string; variable: string; indices: number[]; level?: number };
export type NetCDFResponse = { id: number; value?: NetCDFInfo | { values: Float64Array; shape: readonly number[]; origin: readonly number[] }; error?: string };

export function createNetCDFClient() {
  const worker = new Worker(new URL('./netcdf.worker.ts', import.meta.url), { type: 'module', name: 'observatory-netcdf' });
  let nextId = 0;
  let disposed = false;
  let failure: Error | undefined;
  const pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
  const fail = (error: Error) => { pending.forEach(request => request.reject(error)); pending.clear(); };
  worker.addEventListener('error', event => { failure = new Error(event.message || 'NetCDF worker failed'); fail(failure); });
  worker.addEventListener('message', (event: MessageEvent<NetCDFResponse>) => {
    const request = pending.get(event.data.id);
    if (!request) return;
    pending.delete(event.data.id);
    if (event.data.error) request.reject(new Error(event.data.error));
    else request.resolve(event.data.value as never);
  });
  function request<T>(message: Omit<Extract<NetCDFRequest, { type: 'open' }>, 'id'> | Omit<Extract<NetCDFRequest, { type: 'chunk' }>, 'id'>): Promise<T> {
    if (disposed) return Promise.reject(new Error('NetCDF client disposed'));
    if (failure) return Promise.reject(failure);
    const id = ++nextId;
    return new Promise((resolve, reject) => { pending.set(id, { resolve: resolve as (value: never) => void, reject }); worker.postMessage({ ...message, id }); });
  }
  return {
    open: (href: string, options?: RasterOpenOptions) => request<NetCDFInfo>({ type: 'open', href, options }),
    chunk: (href: string, variable: string, indices: number[], level?: number) => request<{ values: Float64Array; shape: readonly number[]; origin: readonly number[] }>({ type: 'chunk', href, variable, indices, ...(level === undefined ? {} : { level }) }),
    dispose() { disposed = true; worker.terminate(); fail(new Error('NetCDF client disposed')); },
  };
}
export type NetCDFClient = ReturnType<typeof createNetCDFClient>;
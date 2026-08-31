import type { Remote } from 'comlink';

export type ComputeWorkerApi = Remote<typeof import('./compute.worker')>;

// Instantiated in a plain module so vite-plugin-comlink can transform it (not inside a .vue SFC).
export const computeWorker: ComputeWorkerApi = new ComlinkWorker(
  new URL('./compute.worker', import.meta.url),
  {}
);

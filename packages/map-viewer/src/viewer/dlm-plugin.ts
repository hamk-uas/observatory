/**
 * Opt-in `dlm-js` 1D time-series computation plugin for {@link index.createViewerContext}.
 *
 * Evaluates univariate DLM models in a dedicated lazy Web Worker (with an inline fallback for non-worker test
 * environments) so neither the main UI thread nor the 60 fps chart-rendering worker is blocked during parameter
 * estimation or smoothing.
 *
 * @module
 */
import type { TemporalSeries } from '@observatory/data/computation';
import type { DlmWorkerRequest, DlmWorkerResponse } from './dlm.worker';
import type { LinearTrendPluginRequest, TimeSeriesComputationPlugin } from './series-plugins';

interface PendingCall {
  resolve(series: TemporalSeries): void;
  reject(error: Error): void;
}

const abortedError = () => new DOMException('Computation cancelled', 'AbortError');

/**
 * Creates a `TimeSeriesComputationPlugin` backed by `@observatory/data/dlm` (`dlm-js`).
 *
 * Register in `createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin()] })` for Observatory instances that offer
 * DLM time-series trend layers (such as Observatory lab and Carbon Earth Observatory).
 */
export function dlmTimeSeriesPlugin(options: { worker?: boolean } = {}): TimeSeriesComputationPlugin {
  let worker: Worker | undefined;
  let nextId = 0;
  const pending = new Map<number, PendingCall>();

  const ensureWorker = (): Worker => {
    if (!worker) {
      worker = new Worker(new URL('./dlm.worker.ts', import.meta.url), { type: 'module', name: 'observatory-dlm' });
      worker.addEventListener('message', (event: MessageEvent<DlmWorkerResponse>) => {
        const entry = pending.get(event.data.id);
        if (!entry) return;
        pending.delete(event.data.id);
        if (event.data.type === 'result') entry.resolve(event.data.series);
        else entry.reject(new Error(event.data.message));
      });
      worker.addEventListener('error', event => {
        const error = new Error(event.message || 'The DLM computation worker failed.');
        for (const [, entry] of pending) entry.reject(error);
        pending.clear();
        worker?.terminate();
        worker = undefined;
      });
    }
    return worker;
  };

  return {
    name: 'observatory:dlm',
    operations: ['linear-trend'],
    async runLinearTrend(request: LinearTrendPluginRequest): Promise<TemporalSeries> {
      request.signal.throwIfAborted();
      const useWorker = options.worker ?? typeof Worker === 'function';
      if (!useWorker) {
        const { fitLinearTrend } = await import('@observatory/data/dlm');
        request.signal.throwIfAborted();
        const clonedSeries = structuredClone(request.series);
        const result = await fitLinearTrend(clonedSeries, {
          range: request.range,
          obsNoise: request.obsNoise,
          signal: request.signal,
        });
        return structuredClone(result.series);
      }

      const activeWorker = ensureWorker();
      const id = ++nextId;
      return new Promise<TemporalSeries>((resolve, reject) => {
        const onAbort = () => {
          if (!pending.delete(id)) return;
          const cancelMsg: DlmWorkerRequest = { id, type: 'cancel' };
          activeWorker.postMessage(cancelMsg);
          reject(abortedError());
        };
        if (request.signal.aborted) {
          reject(abortedError());
          return;
        }
        request.signal.addEventListener('abort', onAbort, { once: true });
        pending.set(id, {
          resolve: series => { request.signal.removeEventListener('abort', onAbort); resolve(series); },
          reject: error => { request.signal.removeEventListener('abort', onAbort); reject(error); },
        });
        const message: DlmWorkerRequest = {
          id,
          type: 'linear-trend',
          series: request.series,
          ...(request.range ? { range: [request.range[0], request.range[1]] } : {}),
          ...(request.obsNoise ? { obsNoise: request.obsNoise } : {}),
        };
        activeWorker.postMessage(message);
      });
    },
  };
}

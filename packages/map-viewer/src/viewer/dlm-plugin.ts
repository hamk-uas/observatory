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
import type { DlmModelFit } from '@observatory/data/dlm';
import type { DlmWorkerRequest, DlmWorkerResponse } from './dlm.worker';
import type { DlmTrendPluginRequest, LinearTrendPluginRequest, SeriesPluginWarmupRequest, TimeSeriesComputationPlugin } from './series-plugins';

interface PendingCall {
  resolve(series: TemporalSeries): void;
  reject(error: Error): void;
}

const abortedError = () => new DOMException('Computation cancelled', 'AbortError');
const MAX_INLINE_CACHE = 8;

function inlineModelKey(series: TemporalSeries, req: DlmTrendPluginRequest): string {
  const sampleHead = Array.from(series.values.subarray(0, 8));
  const sampleTail = Array.from(series.values.subarray(Math.max(0, series.values.length - 8)));
  return JSON.stringify([
    series.values.length,
    sampleHead,
    sampleTail,
    series.axis.values[0] ?? null,
    series.axis.values.at(-1) ?? null,
    series.axis.calendar ?? series.attrs['cf:calendar'] ?? series.attrs.calendar ?? null,
    series.attrs.units ?? series.attrs.unit ?? null,
    series.uncertainty?.characterisation ?? null,
    series.uncertainty?.slots.map(s => [s.effectId, s.values[0] ?? null, s.values.at(-1) ?? null, s.assumptions ?? null]) ?? null,
    req.range ?? null,
    req.harmonics ?? null,
    req.arOrder ?? 1,
    req.obsNoise ?? 'auto',
    req.fixedObsStd ?? null,
    req.periodDays ?? null,
    req.seasonalProcessGrouping ?? 'tied',
    req.processStdGroups ?? null,
    req.fixedProcessStd ?? null,
    req.fixedArCoefficients ?? null,
  ]);
}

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
  const inlineCache = new Map<string, Promise<DlmModelFit>>();
  const warmed = new Set<string>();

  const ensureWorker = (): Worker => {
    if (!worker) {
      warmed.clear();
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

  const dispatchWorker = (signal: AbortSignal, buildMessage: (id: number) => DlmWorkerRequest): Promise<TemporalSeries> => {
    const activeWorker = ensureWorker();
    const id = ++nextId;
    return new Promise<TemporalSeries>((resolve, reject) => {
      const onAbort = () => {
        if (!pending.delete(id)) return;
        const cancelMsg: DlmWorkerRequest = { id, type: 'cancel' };
        activeWorker.postMessage(cancelMsg);
        reject(abortedError());
      };
      if (signal.aborted) {
        reject(abortedError());
        return;
      }
      signal.addEventListener('abort', onAbort, { once: true });
      pending.set(id, {
        resolve: series => { signal.removeEventListener('abort', onAbort); resolve(series); },
        reject: error => { signal.removeEventListener('abort', onAbort); reject(error); },
      });
      activeWorker.postMessage(buildMessage(id));
    });
  };

  return {
    name: 'observatory:dlm',
    operations: ['linear-trend', 'dlm-trend'],
    warmup(request: SeriesPluginWarmupRequest): void {
      const useWorker = options.worker ?? typeof Worker === 'function';
      if (!useWorker) return;
      const key = `${request.operation}|${request.harmonics ?? ''}|${request.arOrder ?? ''}|${request.obsNoise ?? ''}`;
      const activeWorker = ensureWorker();
      if (warmed.has(key)) return;
      warmed.add(key);
      const msg: DlmWorkerRequest = {
        id: 0,
        type: 'warmup',
        operation: request.operation,
        ...(request.harmonics !== undefined ? { harmonics: request.harmonics } : {}),
        ...(request.arOrder !== undefined ? { arOrder: request.arOrder } : {}),
        ...(request.obsNoise !== undefined ? { obsNoise: request.obsNoise } : {}),
      };
      activeWorker.postMessage(msg);
    },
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
          fixedObsStd: request.fixedObsStd,
          forecastDays: request.forecastDays,
          signal: request.signal,
        });
        return structuredClone(result.series);
      }
      return dispatchWorker(request.signal, id => ({
        id,
        type: 'linear-trend',
        series: request.series,
        ...(request.range ? { range: [request.range[0], request.range[1]] } : {}),
        ...(request.obsNoise ? { obsNoise: request.obsNoise } : {}),
        ...(request.fixedObsStd !== undefined ? { fixedObsStd: request.fixedObsStd } : {}),
        ...(request.forecastDays !== undefined ? { forecastDays: request.forecastDays } : {}),
      }));
    },
    async runDlmTrend(request: DlmTrendPluginRequest): Promise<TemporalSeries> {
      request.signal.throwIfAborted();
      const useWorker = options.worker ?? typeof Worker === 'function';
      if (!useWorker) {
        const { fitDlmModel, extractDlmComponent } = await import('@observatory/data/dlm');
        request.signal.throwIfAborted();
        const key = inlineModelKey(request.series, request);
        let fitPromise = inlineCache.get(key);
        if (fitPromise) {
          inlineCache.delete(key);
          inlineCache.set(key, fitPromise);
        } else {
          const clonedSeries = structuredClone(request.series);
          fitPromise = fitDlmModel(clonedSeries, {
            range: request.range,
            harmonics: request.harmonics,
            arOrder: request.arOrder,
            obsNoise: request.obsNoise,
            fixedObsStd: request.fixedObsStd,
            periodDays: request.periodDays,
            seasonalProcessGrouping: request.seasonalProcessGrouping,
            processStdGroups: request.processStdGroups,
            fixedProcessStd: request.fixedProcessStd,
            fixedArCoefficients: request.fixedArCoefficients,
          });
          fitPromise.catch(() => {
            if (inlineCache.get(key) === fitPromise) inlineCache.delete(key);
          });
          inlineCache.set(key, fitPromise);
          while (inlineCache.size > MAX_INLINE_CACHE) {
            const oldest = inlineCache.keys().next().value;
            if (oldest === undefined) break;
            inlineCache.delete(oldest);
          }
        }
        const modelFit = await fitPromise;
        request.signal.throwIfAborted();
        const extracted = await extractDlmComponent(modelFit, {
          component: request.component,
          forecastDays: request.forecastDays,
          signal: request.signal,
        });
        return structuredClone(extracted.series);
      }
      return dispatchWorker(request.signal, id => ({
        id,
        type: 'dlm-trend',
        series: request.series,
        ...(request.range ? { range: [request.range[0], request.range[1]] } : {}),
        ...(request.component ? { component: request.component } : {}),
        ...(request.harmonics !== undefined ? { harmonics: request.harmonics } : {}),
        ...(request.arOrder !== undefined ? { arOrder: request.arOrder } : {}),
        ...(request.obsNoise ? { obsNoise: request.obsNoise } : {}),
        ...(request.fixedObsStd !== undefined ? { fixedObsStd: request.fixedObsStd } : {}),
        ...(request.periodDays !== undefined ? { periodDays: request.periodDays } : {}),
        ...(request.forecastDays !== undefined ? { forecastDays: request.forecastDays } : {}),
        ...(request.seasonalProcessGrouping ? { seasonalProcessGrouping: request.seasonalProcessGrouping } : {}),
        ...(request.processStdGroups ? { processStdGroups: [...request.processStdGroups] } : {}),
        ...(request.fixedProcessStd !== undefined
          ? { fixedProcessStd: typeof request.fixedProcessStd === 'number' ? request.fixedProcessStd : [...request.fixedProcessStd] }
          : {}),
        ...(request.fixedArCoefficients !== undefined
          ? { fixedArCoefficients: typeof request.fixedArCoefficients === 'number' ? request.fixedArCoefficients : [...request.fixedArCoefficients] }
          : {}),
      }));
    },
  };
}

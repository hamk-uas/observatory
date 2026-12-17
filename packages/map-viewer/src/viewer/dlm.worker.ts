/// <reference lib="webworker" />
import '@observatory/data/dispose-polyfill';
import type { TemporalSeries } from '@observatory/data/computation';
import {
  extractDlmComponent, fitDlmModel, fitLinearTrend, warmupDlmKernels,
  type DlmModelFit, type DlmModelOptions, type DlmObsNoiseMode, type DlmSeasonalProcessGrouping, type DlmTrendComponent,
} from '@observatory/data/dlm';
import type { TimeRange } from '../time-range';

export type DlmWorkerRequest =
  | {
    id: number;
    type: 'warmup';
    operation: 'linear-trend' | 'dlm-trend';
    harmonics?: number;
    arOrder?: number;
    obsNoise?: DlmObsNoiseMode;
  }
  | {
    id: number;
    type: 'linear-trend';
    series: TemporalSeries;
    range?: TimeRange;
    obsNoise?: DlmObsNoiseMode;
    fixedObsStd?: number;
    forecastDays?: number;
  }
  | {
    id: number;
    type: 'dlm-trend';
    series: TemporalSeries;
    range?: TimeRange;
    component?: DlmTrendComponent;
    harmonics?: number;
    arOrder?: number;
    obsNoise?: DlmObsNoiseMode;
    fixedObsStd?: number;
    periodDays?: number;
    forecastDays?: number;
    seasonalProcessGrouping?: DlmSeasonalProcessGrouping;
    processStdGroups?: readonly number[];
    fixedProcessStd?: number | readonly (number | null)[];
    fixedArCoefficients?: number | readonly (number | null)[];
  }
  | { id: number; type: 'cancel' };

export type DlmWorkerResponse =
  | { id: number; type: 'result'; series: TemporalSeries }
  | { id: number; type: 'error'; message: string };

const MAX_MODEL_CACHE = 8;
const FNV_OFFSET = 0xcbf29ce484222325n;
const FNV_PRIME = 0x100000001b3n;
const MASK_64 = 0xffffffffffffffffn;

function hashBytes(hash: bigint, bytes: Uint8Array): bigint {
  let h = hash;
  for (let i = 0; i < bytes.length; i++) {
    h = ((h ^ BigInt(bytes[i]!)) * FNV_PRIME) & MASK_64;
  }
  return h;
}

function hashFloat64(hash: bigint, arr: Float64Array | undefined): bigint {
  if (!arr) return (hash ^ 0xffn) * FNV_PRIME & MASK_64;
  const view = new Uint8Array(arr.buffer, arr.byteOffset, arr.byteLength);
  return hashBytes((hash ^ BigInt(arr.length)) * FNV_PRIME & MASK_64, view);
}

function dlmModelKey(series: TemporalSeries, opts: DlmModelOptions): string {
  let h = FNV_OFFSET;
  h = hashFloat64(h, series.values);
  h = hashFloat64(h, series.axis.values);
  h = hashFloat64(h, series.axis.nominalValues);
  h = hashFloat64(h, series.axis.bounds?.start);
  h = hashFloat64(h, series.axis.bounds?.end);
  if (series.uncertainty) {
    for (const slot of series.uncertainty.slots) {
      h = hashFloat64(h, slot.values);
      h = hashFloat64(h, slot.signedValues);
    }
  }
  const meta = JSON.stringify([
    series.values.length,
    series.axis.calendar ?? series.attrs['cf:calendar'] ?? series.attrs.calendar ?? null,
    series.axis.integration ?? null,
    series.axis.timezoneOffsetMinutes ?? 0,
    series.attrs.units ?? series.attrs.unit ?? null,
    series.attrs.bbox ?? null,
    series.uncertainty?.characterisation ?? null,
    series.uncertainty?.slots.map(s => [s.effectId, s.role, s.correlation, s.assumptions ?? null, s.provenance]) ?? null,
    opts.range ?? null,
    opts.harmonics ?? null,
    opts.arOrder ?? 1,
    opts.obsNoise ?? 'auto',
    opts.fixedObsStd ?? null,
    opts.periodDays ?? null,
    opts.seasonalProcessGrouping ?? 'tied',
    opts.processStdGroups ?? null,
    opts.fixedProcessStd ?? null,
    opts.fixedArCoefficients ?? null,
  ]);
  return `${h.toString(16)}:${meta}`;
}

interface CachedFitEntry {
  promise: Promise<DlmModelFit>;
  controller: AbortController;
  settled: boolean;
  waiters: number;
}

const modelCache = new Map<string, CachedFitEntry>();

function acquireModelFit(series: TemporalSeries, opts: DlmModelOptions, signal: AbortSignal): Promise<DlmModelFit> {
  signal.throwIfAborted();
  const key = dlmModelKey(series, opts);
  let entry = modelCache.get(key);
  if (entry) {
    modelCache.delete(key);
    modelCache.set(key, entry);
    if (!entry.settled) entry.waiters++;
  } else {
    const controller = new AbortController();
    const newEntry: CachedFitEntry = {
      controller,
      settled: false,
      waiters: 1,
      promise: Promise.resolve().then(() => fitDlmModel(series, { ...opts, signal: controller.signal })),
    };
    newEntry.promise.then(
      () => {
        newEntry.settled = true;
        while (modelCache.size > MAX_MODEL_CACHE) {
          const oldest = modelCache.keys().next().value;
          if (oldest === undefined) break;
          modelCache.delete(oldest);
        }
      },
      () => {
        newEntry.settled = true;
        if (modelCache.get(key) === newEntry) modelCache.delete(key);
      },
    );
    modelCache.set(key, newEntry);
    entry = newEntry;
  }

  const activeEntry = entry;
  return new Promise<DlmModelFit>((resolve, reject) => {
    const onAbort = () => {
      if (!activeEntry.settled && --activeEntry.waiters <= 0) {
        if (modelCache.get(key) === activeEntry) modelCache.delete(key);
        activeEntry.controller.abort();
      }
      reject(new DOMException('Computation cancelled', 'AbortError'));
    };
    if (signal.aborted) {
      onAbort();
      return;
    }
    signal.addEventListener('abort', onAbort, { once: true });
    activeEntry.promise.then(
      fit => { signal.removeEventListener('abort', onAbort); resolve(fit); },
      err => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

const controllers = new Map<number, AbortController>();

self.addEventListener('message', (event: MessageEvent<DlmWorkerRequest>) => {
  const message = event.data;
  if (message.type === 'warmup') {
    void warmupDlmKernels({
      operation: message.operation,
      harmonics: message.harmonics,
      arOrder: message.arOrder,
      obsNoise: message.obsNoise,
    }).catch(() => {});
    return;
  }
  if (message.type === 'cancel') {
    controllers.get(message.id)?.abort();
    controllers.delete(message.id);
    return;
  }
  const controller = new AbortController();
  controllers.set(message.id, controller);
  const run = message.type === 'linear-trend'
    ? fitLinearTrend(message.series, {
      range: message.range,
      obsNoise: message.obsNoise,
      fixedObsStd: message.fixedObsStd,
      forecastDays: message.forecastDays,
      signal: controller.signal,
    }).then(r => r.series)
    : acquireModelFit(
      message.series,
      {
        range: message.range,
        harmonics: message.harmonics,
        arOrder: message.arOrder,
        obsNoise: message.obsNoise,
        fixedObsStd: message.fixedObsStd,
        periodDays: message.periodDays,
        seasonalProcessGrouping: message.seasonalProcessGrouping,
        processStdGroups: message.processStdGroups,
        fixedProcessStd: message.fixedProcessStd,
        fixedArCoefficients: message.fixedArCoefficients,
      },
      controller.signal,
    ).then(fit => extractDlmComponent(fit, {
      component: message.component,
      forecastDays: message.forecastDays,
      signal: controller.signal,
    }).then(r => r.series));

  void run.then(
    series => {
      if (!controllers.delete(message.id)) return;
      const response: DlmWorkerResponse = { id: message.id, type: 'result', series };
      self.postMessage(response);
    },
    error => {
      if (!controllers.delete(message.id)) return;
      const response: DlmWorkerResponse = {
        id: message.id,
        type: 'error',
        message: error instanceof Error ? error.message : String(error),
      };
      self.postMessage(response);
    },
  );
});

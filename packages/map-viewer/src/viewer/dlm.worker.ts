/// <reference lib="webworker" />
import type { TemporalSeries } from '@observatory/data/computation';
import { fitLinearTrend, type DlmObsNoiseMode } from '@observatory/data/dlm';
import type { TimeRange } from '../time-range';

export type DlmWorkerRequest =
  | { id: number; type: 'linear-trend'; series: TemporalSeries; range?: TimeRange; obsNoise?: DlmObsNoiseMode }
  | { id: number; type: 'cancel' };

export type DlmWorkerResponse =
  | { id: number; type: 'result'; series: TemporalSeries }
  | { id: number; type: 'error'; message: string };

const controllers = new Map<number, AbortController>();

self.addEventListener('message', (event: MessageEvent<DlmWorkerRequest>) => {
  const message = event.data;
  if (message.type === 'cancel') {
    controllers.get(message.id)?.abort();
    controllers.delete(message.id);
    return;
  }
  const controller = new AbortController();
  controllers.set(message.id, controller);
  void fitLinearTrend(message.series, {
    range: message.range,
    obsNoise: message.obsNoise,
    signal: controller.signal,
  }).then(
    result => {
      if (!controllers.delete(message.id)) return;
      const response: DlmWorkerResponse = { id: message.id, type: 'result', series: result.series };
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

import type { TimeRange } from '../time-range';
import type { TemporalSeries } from '@observatory/data/computation';
import { SeriesEngine } from './series-engine';
import type { ChartFrame, ChartSpec, ProbeResult, SeriesRequest, SeriesResponse, SeriesSourceSpec, SourceEvent } from './series-protocol';

export interface ChartHandle {
  update(spec: ChartSpec): void;
  onFrame(listener: (frame: ChartFrame) => void): void;
  onWorking?(listener: () => void): void;
  probe(time: number): Promise<ProbeResult>;
  exportCSV(): Promise<string>;
  dispose(): void;
}

/** Main-thread proxy of the series engine. Messages must be structured-cloneable plain data. */
export interface SeriesClient {
  computed(source: string, variable: string, series: TemporalSeries | undefined, pending: boolean, reset?: boolean, loaded?: readonly TimeRange[]): void;
  open(source: string, spec: SeriesSourceSpec): void;
  close(source: string): void;
  load(source: string, generation: number, variables: readonly string[], range: TimeRange): void;
  cancel(source: string): void;
  listen(source: string, listener: (event: SourceEvent) => void): () => void;
  readSeries(source: string, variable: string): Promise<TemporalSeries | undefined>;
  exportSeries?(source: string, variable: string, range: TimeRange): Promise<string>;
  chart(): ChartHandle;
  dispose(): void;
}

interface Port { post(message: SeriesRequest): void; terminate(): void }

/** Everything in a chart spec except its view (range and size): changing it makes older frames invalid. */
export function chartContentKey(spec: ChartSpec): string {
  const { range: _range, width: _width, height: _height, ...content } = spec;
  return JSON.stringify(content);
}

function workerPort(receive: (message: SeriesResponse) => void, fail: (message: string) => void): Port {
  const worker = new Worker(new URL('./series.worker.ts', import.meta.url), { type: 'module', name: 'observatory-series' });
  worker.addEventListener('message', (event: MessageEvent<SeriesResponse>) => receive(event.data));
  worker.addEventListener('error', event => fail(event.message || 'The data worker failed to start.'));
  return { post: message => worker.postMessage(message), terminate: () => worker.terminate() };
}

/** Same message semantics without a thread, for tests and hosts without module workers. */
function inlinePort(receive: (message: SeriesResponse) => void): Port {
  let terminated = false;
  const engine = new SeriesEngine(message => queueMicrotask(() => { if (!terminated) receive(message); }));
  return {
    post: message => {
      const copy = structuredClone(message);
      queueMicrotask(() => { if (!terminated) engine.handle(copy); });
    },
    terminate: () => { terminated = true; engine.dispose(); },
  };
}

let clients = 0;

export function createSeriesClient(options: { worker?: boolean } = {}): SeriesClient {
  const prefix = `client-${++clients}`;
  const listeners = new Map<string, Set<(event: SourceEvent) => void>>();
  const frames = new Map<string, (frame: ChartFrame, revision: number) => void>();
  const working = new Map<string, (revision: number) => void>();
  const pending = new Map<number, { chart?: string; resolve: (value: never) => void; reject: (error: Error) => void }>();
  const generations = new Map<string, number>();
  let requests = 0;
  let charts = 0;
  let disposed = false;
  let failure: Error | undefined;
  const rejectPending = (error: Error, chart?: string) => {
    for (const [id, entry] of pending) {
      if (chart === undefined || entry.chart === chart) {
        pending.delete(id);
        entry.reject(error);
      }
    }
  };
  const receive = (message: SeriesResponse) => {
    if (message.type === 'frame') frames.get(message.chart)?.(message.frame, message.revision);
    else if (message.type === 'working') working.get(message.chart)?.(message.revision);
    else if (message.type === 'probe') { pending.get(message.id)?.resolve(message.result as never); pending.delete(message.id); }
    else if (message.type === 'export') { pending.get(message.id)?.resolve(message.csv as never); pending.delete(message.id); }
    else if (message.type === 'export-error') { pending.get(message.id)?.reject(new Error(message.message)); pending.delete(message.id); }
    else if (message.type === 'series-data') { pending.get(message.id)?.resolve(message.series as never); pending.delete(message.id); }
    else listeners.get(message.source)?.forEach(listener => listener(message));
  };
  const fail = (message: string) => {
    failure = new Error(message);
    rejectPending(failure);
    for (const [source, set] of listeners) set.forEach(listener => listener({ type: 'error', source, generation: generations.get(source) ?? 0, message }));
  };
  const port = (options.worker ?? typeof Worker === 'function') ? workerPort(receive, fail) : inlinePort(receive);
  const post = (message: SeriesRequest) => { if (!disposed && !failure) port.post(message); };
  const request = <T>(chart: string | undefined, message: (id: number) => SeriesRequest) => new Promise<T>((resolve, reject) => {
    if (disposed) { reject(new Error('Series client disposed')); return; }
    if (failure) { reject(failure); return; }
    const id = ++requests;
    pending.set(id, { chart, resolve: resolve as (value: never) => void, reject });
    post(message(id));
  });
  return {
    computed: (source, variable, series, pending, reset, loaded) => post({ type: 'computed', source, variable, series, pending, reset, loaded }),
    open: (source, spec) => post({ type: 'open', source, spec }),
    close: source => { generations.delete(source); post({ type: 'close', source }); },
    load: (source, generation, variables, range) => { generations.set(source, generation); post({ type: 'load', source, generation, variables: [...variables], range: [range[0], range[1]] }); },
    cancel: source => post({ type: 'cancel', source }),
    listen(source, listener) {
      let set = listeners.get(source);
      if (!set) listeners.set(source, set = new Set());
      set.add(listener);
      return () => { set.delete(listener); if (!set.size) listeners.delete(source); };
    },
    readSeries: (source, variable) => request<TemporalSeries | undefined>(undefined, id => ({ type: 'read-series', id, source, variable })),
    exportSeries: (source, variable, range) => request<string>(undefined, id => ({ type: 'export-series', id, source, variable, range: [range[0], range[1]] })),
    chart() {
      const chart = `${prefix}-chart-${++charts}`;
      let revision = 0;
      // Frames for view-only changes (range or size) stay valid, so an older one is shown while newer ones render:
      // otherwise continuous zooming would discard almost every frame. Frames from before a content change (layers,
      // aggregation, styling) are still ignored, as are frames older than one already shown.
      let contentRevision = 0;
      let contentKey = '';
      let shown = 0;
      return {
        update: spec => {
          revision++;
          const key = chartContentKey(spec);
          if (key !== contentKey) { contentKey = key; contentRevision = revision; }
          post({ type: 'chart', chart, revision, spec });
        },
        onFrame: listener => { frames.set(chart, (frame, receivedRevision) => {
          if (receivedRevision < contentRevision || receivedRevision < shown) return;
          shown = receivedRevision;
          listener(frame);
        }); },
        onWorking: listener => { working.set(chart, receivedRevision => { if (receivedRevision === revision && receivedRevision === contentRevision) listener(); }); },
        probe: time => request<ProbeResult>(chart, id => ({ type: 'probe', id, chart, time })),
        exportCSV: () => request<string>(chart, id => ({ type: 'export', id, chart })),
        dispose: () => { frames.delete(chart); working.delete(chart); rejectPending(new Error('Chart disposed'), chart); post({ type: 'drop-chart', chart }); },
      };
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      port.terminate();
      rejectPending(new Error('Series client disposed'));
      listeners.clear(); frames.clear(); working.clear();
    },
  };
}

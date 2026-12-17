import '@observatory/data/dispose-polyfill';
import { SeriesEngine } from './series-engine';
import type { SeriesRequest } from './series-protocol';

const engine = new SeriesEngine(message => self.postMessage(message));
self.addEventListener('message', (event: MessageEvent<SeriesRequest>) => engine.handle(event.data));

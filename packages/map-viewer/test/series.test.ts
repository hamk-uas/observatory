import { afterEach, expect, it, vi } from 'vitest';
import { linePath, renderChart, scaleDomain, timeTicks, type RenderLayer } from '../src/viewer/series-render';
import { SeriesEngine } from '../src/viewer/series-engine';
import type { ChartSpec, SeriesResponse } from '../src/viewer/series-protocol';

const area = { left: 0, top: 0, width: 10, height: 100 };
const segment = (start: number, values: number[], step = 1) => ({ time: Float64Array.from(values, (_, index) => start + index * step), values });
const layer = (...segments: ReturnType<typeof segment>[]): RenderLayer => ({ id: 'a', color: '#123456', scale: 'mol', segments });
const commands = (path: string) => path.match(/[MLh]/g) ?? [];

it('keeps each pixel column envelope while bounding path size', () => {
  const values = Array.from({ length: 10_000 }, (_, index) => index === 500 ? 10 : index === 5500 ? -10 : Math.sin(index / 7));
  const path = linePath(layer(segment(0, values)), [0, 10_000], area, { min: -10, max: 10 });
  expect(commands(path).length).toBeLessThanOrEqual(10 * 4);
  expect(path).toContain(' 0.0');
  expect(path).toContain(' 100.0');
});

it('breaks lines at missing values and sampling gaps, drawing isolated samples as dots', () => {
  expect(commands(linePath(layer(segment(0, [1, NaN, 2, 3])), [0, 4], area, { min: 0, max: 4 })).join('')).toBe('MhML');
  expect(commands(linePath(layer(segment(0, [1, 2]), segment(5, [3, 4])), [0, 7], { ...area, width: 100 }, { min: 0, max: 4 })).join('')).toBe('MLML');
  expect(linePath(layer(segment(0, [1, 2])), [5, 9], area, { min: 0, max: 4 })).toBe('');
});

it('chooses nice value domains and calendar-aligned UTC ticks', () => {
  expect(scaleDomain('mol', -0.83, 4.2, 200)).toMatchObject({ min: -1, max: 5, step: 1 });
  expect(scaleDomain('mol', Infinity, -Infinity, 200)).toMatchObject({ min: 0, max: 1 });
  const months = timeTicks([Date.UTC(2020, 0, 15), Date.UTC(2020, 6, 1)], 600);
  expect(months.unit).toBe('month');
  expect(months.ticks.map(tick => new Date(tick).toISOString().slice(0, 10))).toEqual(['2020-02-01', '2020-03-01', '2020-04-01', '2020-05-01', '2020-06-01']);
  const years = timeTicks([Date.UTC(2020, 0, 1), Date.UTC(2026, 8, 1)], 600);
  expect(years.unit).toBe('year');
  expect(new Date(years.ticks[0]!).getUTCFullYear()).toBe(2020);
});

it('escapes every text node and rejects unsafe colours', () => {
  const spec: ChartSpec = { width: 400, height: 260, range: [0, 10], locale: 'en', scales: [{ key: 'a', label: '<b>"x"</b>' }, { key: 'b', label: 'mmol' }],
    layers: [{ id: 'one', source: 's', variable: 'v', color: 'red" onload="x', scale: 'a', title: '' }] };
  const frame = renderChart(spec, [{ id: 'one', color: 'red" onload="x', scale: 'a', segments: [segment(0, [1, 2, 3])] }]);
  expect(frame.svg).toContain('&#60;b&#62;&#34;x&#34;&#60;/b&#62;');
  expect(frame.svg).not.toContain('onload');
  expect(frame.svg).toContain('stroke="currentColor"');
  expect(frame.plot).toEqual({ left: 56, top: 12, width: 400 - 112, height: 220 });
  expect(frame.samples).toBe(3);
});

it('renders annual samples as zero-based columns with calendar spacing and no bars for missing years', () => {
  const spec: ChartSpec = { width: 500, height: 260, range: [Date.UTC(2019, 0, 1), Date.UTC(2023, 0, 1)], locale: 'en', scales: [{ key: 'mol', label: 'mol' }], layers: [] };
  const annual: RenderLayer = { ...layer(), annual: true, segments: [{ time: Float64Array.from([2019, 2020, 2021, 2022].map(year => Date.UTC(year, 0, 1))), values: [-4, 3, NaN, 0] }] };
  const frame = renderChart(spec, [annual]);
  expect(frame.columns).toHaveLength(3);
  expect(frame.svg).not.toContain('<path class="series"');
  expect([...frame.svg.matchAll(/<rect class="series-column"[^>]*fill="([^"]+)"/g)].map(match => match[1])).toEqual([annual.color, annual.color, annual.color]);
  expect(frame.columns!.map(column => column.value)).toEqual([-4, 3, 0]);
  expect(frame.columns!.every(column => column.x >= frame.plot.left && column.x + column.width <= frame.plot.left + frame.plot.width)).toBe(true);
  expect(frame.svg).toContain('>2019</text>');
  expect(frame.svg).toContain('>2022</text>');
  expect(frame.scales[0]!.min).toBe(-frame.scales[0]!.max);
  const mixed = renderChart(spec, [annual, { ...layer(segment(Date.UTC(2020, 0, 1), [1, 2], 86400000)), id: 'daily' }]);
  expect(mixed.columns).toHaveLength(3);
  expect(mixed.svg).toContain('<path class="series"');
  expect(mixed.range).toEqual(spec.range);
});

afterEach(() => vi.unstubAllGlobals());

it('loads CSV chunks into jax-js cubes, renders only affected charts and aborts unrequested downloads', async () => {
  const start = Date.UTC(2020, 0, 1);
  const hour = 3_600_000;
  const aborted = Promise.withResolvers<void>();
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    if (String(input).endsWith('late.csv')) return new Promise<Response>((_, reject) => init?.signal?.addEventListener('abort', () => { aborted.resolve(); reject(init.signal!.reason); }));
    return new Response('time,flux,qc,other\n202001010000,1,0,5\n202001010030,,1,6\n202001010100,3,2,7\n');
  }));
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const waitFor = <T extends SeriesResponse['type']>(type: T, check: (message: Extract<SeriesResponse, { type: T }>) => boolean = () => true) =>
    vi.waitFor(() => { const found = messages.find(message => message.type === type && check(message as Extract<SeriesResponse, { type: T }>)); expect(found).toBeDefined(); return found as Extract<SeriesResponse, { type: T }>; });
  try {
    engine.handle({ type: 'open', source: 'station', spec: { documents: {},
      sampling: { startColumn: 'time', periodMilliseconds: 1_800_000, timestampFormat: 'yyyyMMddHHmm', timezoneOffsetMinutes: 0 },
      plan: { sources: [{ id: 'jan', href: 'https://example.org/jan.csv', start, end: start + 2 * hour }, { id: 'late', href: 'https://example.org/late.csv', start: start + 2 * hour, end: start + 4 * hour }],
        variables: [{ name: 'flux', metadata: { unit: 'mol' }, related: [{ column: 'qc', relation: 'quality_flag' }] }, { name: 'qc' }, { name: 'other' }], chunkVariables: {} } } });
    const chart = (id: string, variable: string): ChartSpec => ({ width: 300, height: 260, range: [start, start + 2 * hour], locale: 'en', scales: [{ key: 'mol', label: 'mol' }],
      layers: [{ id, source: 'station', variable, color: '#2166ac', scale: 'mol', title: 'Station' }] });
    engine.handle({ type: 'chart', chart: 'flux', revision: 1, spec: chart('flux', 'flux') });
    engine.handle({ type: 'chart', chart: 'other', revision: 1, spec: chart('other', 'other') });
    engine.handle({ type: 'load', source: 'station', generation: 1, variables: ['flux'], range: [start, start + 4 * hour] });
    await waitFor('loaded', message => message.chunk === 'jan');
    const frame = await waitFor('frame', message => message.chart === 'flux' && message.frame.samples === 4);
    expect(frame.frame.svg).toContain('class="series"');
    engine.handle({ type: 'load', source: 'station', generation: 2, variables: ['flux'], range: [start, start + 2 * hour] });
    await aborted.promise;
    await waitFor('done', message => message.generation === 2);
    expect(messages.some(message => message.type === 'failed')).toBe(false);
    const otherFrames = messages.filter(message => message.type === 'frame' && message.chart === 'other').length;
    engine.handle({ type: 'probe', id: 1, chart: 'flux', time: start + 1_900_000 });
    expect((messages.at(-1) as Extract<SeriesResponse, { type: 'probe' }>).result).toMatchObject({ time: start + 1_800_000, layers: [{ id: 'flux', value: null, quality: { qc: 1 } }] });
    engine.handle({ type: 'export', id: 2, chart: 'flux' });
    expect((messages.at(-1) as Extract<SeriesResponse, { type: 'export' }>).csv.split('\r\n')).toEqual(['"time","flux","qc"', '2020-01-01T00:00:00.000Z,1,0', '2020-01-01T00:30:00.000Z,,1', '2020-01-01T01:00:00.000Z,3,2', '2020-01-01T01:30:00.000Z,,']);
    await waitFor('frame', message => message.chart === 'flux' && message.frame.pending === false);
    await new Promise(resolve => setTimeout(resolve, 80));
    messages.length = 0;
    engine.handle({ type: 'load', source: 'station', generation: 3, variables: ['flux', 'other'], range: [start, start + 2 * hour] });
    await waitFor('done', message => message.generation === 3);
    await waitFor('frame', message => message.chart === 'other');
    await new Promise(resolve => setTimeout(resolve, 80));
    expect(messages.filter(message => message.type === 'frame').map(message => (message as { chart: string }).chart)).toEqual(['other']);
    expect(otherFrames).toBeGreaterThan(0);
  } finally { engine.dispose(); }
});

it('draws the first data at once, further progress about every half second and completion at once', async () => {
  const start = Date.UTC(2020, 0, 1);
  const slot = 1_800_000;
  const gates = { b: Promise.withResolvers<void>(), c: Promise.withResolvers<void>() };
  const stamps = { a: '202001010000', b: '202001010030', c: '202001010100' };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
    const id = String(input).slice(-5, -4) as keyof typeof stamps;
    if (id !== 'a') await gates[id].promise;
    return new Response(`time,flux\n${stamps[id]},1\n`);
  }));
  const frames: { samples: number; at: number; pending?: boolean }[] = [];
  const loaded: Record<string, number> = {};
  const engine = new SeriesEngine(message => {
    if (message.type === 'frame') frames.push({ samples: message.frame.samples, at: performance.now(), pending: message.frame.pending });
    if (message.type === 'loaded') loaded[message.chunk] = performance.now();
  });
  const frameWith = (samples: number, pending?: boolean) => vi.waitFor(() => { const frame = frames.find(entry => entry.samples === samples && (pending === undefined || entry.pending === pending)); expect(frame).toBeDefined(); return frame!; }, { timeout: 3000 });
  try {
    engine.handle({ type: 'open', source: 's', spec: { documents: {}, sampling: { startColumn: 'time', periodMilliseconds: slot, timestampFormat: 'yyyyMMddHHmm', timezoneOffsetMinutes: 0 },
      plan: { sources: (['a', 'b', 'c'] as const).map((id, index) => ({ id, href: `https://example.org/${id}.csv`, start: start + index * slot, end: start + (index + 1) * slot })), variables: [{ name: 'flux' }], chunkVariables: {} } } });
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: { width: 300, height: 260, range: [start, start + 3 * slot], locale: 'en', scales: [{ key: 'mol', label: 'mol' }],
      layers: [{ id: 'l', source: 's', variable: 'flux', color: '#2166ac', scale: 'mol', title: '' }] } });
    engine.handle({ type: 'load', source: 's', generation: 1, variables: ['flux'], range: [start, start + 3 * slot] });
    await frameWith(1);
    gates.b.resolve();
    await vi.waitFor(() => expect(loaded.b).toBeDefined());
    expect((await frameWith(2, true)).at - loaded.b!).toBeGreaterThan(400);
    gates.c.resolve();
    await vi.waitFor(() => expect(loaded.c).toBeDefined());
    expect((await frameWith(3, false)).at - loaded.c!).toBeLessThan(300);
    expect(frames.filter(frame => frame.pending === false)).toHaveLength(1);
  } finally { gates.b.resolve(); gates.c.resolve(); engine.dispose(); }
});

import { afterEach, expect, it, vi } from 'vitest';
import { linePath, renderChart, scaleDomain, timeTicks, type RenderLayer } from '../src/viewer/series-render';
import { SeriesEngine } from '../src/viewer/series-engine';
import type { ChartSpec, SeriesResponse } from '../src/viewer/series-protocol';
import { createTimeAxis, regularTimeAxis } from '@observatory/data/temporal';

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

it('does not invent annual bars when samples are explicitly instantaneous', () => {
  const time = Float64Array.from([2020, 2021].map(year => Date.UTC(year, 0, 1)));
  const spec: ChartSpec = { width: 500, height: 260, range: [time[0]!, Date.UTC(2022, 0, 1)], locale: 'en', scales: [{ key: 'mol', label: 'mol' }], layers: [] };
  const point: RenderLayer = { ...layer(), annual: true, segments: [{ time, values: [1, 2], integration: 'instantaneous' }] };
  const frame = renderChart(spec, [point]);
  expect(frame.columns).toHaveLength(0);
  expect(frame.svg).toContain('<path class="series"');
  expect(() => renderChart(spec, [{ ...point, segments: [{ ...point.segments[0]!, bounds: { start: time, end: time.map(value => value + 1) } }] }])).toThrow(/Instantaneous/);
});

afterEach(() => vi.unstubAllGlobals());

it('aggregates across chunks consistently for rendering, probing and export, then restores native samples', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const hour = 3600000;
  const spec: ChartSpec = { width: 500, height: 260, range: [0, 6 * hour], locale: 'en',
    layers: [{ id: 'a', source: 's', variable: 'flux', color: '#123456', scale: 'mol', title: '' }],
    scales: [{ key: 'mol', label: 'mol' }], aggregationSteps: ['PT6H', 'PT3H', 'PT1H'] };
  const frameAt = (revision: number) => messages.findLast(message => message.type === 'frame' && message.revision === revision);
  const update = async (revision: number, aggregationStep?: string) => {
    engine.handle({ type: 'chart', chart: 'c', revision, spec: structuredClone({ ...spec, aggregationStep }) });
    await vi.waitFor(() => expect(frameAt(revision)?.type).toBe('frame'));
    const message = frameAt(revision);
    if (message?.type !== 'frame') throw new Error('Missing frame');
    expect(message.frame.aggregationError).toBeUndefined();
    return message.frame;
  };
  try {
    engine.handle({ type: 'open', source: 's', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: hour,
        integration: { start: {}, end: { hours: 1 } } },
      documents: {
        a: { header: ['t', 'flux'], rows: [0, 1].map(i => [new Date(i * hour).toISOString(), '0']) },
        b: { header: ['t', 'flux'], rows: [2, 3, 4, 5].map(i => [new Date(i * hour).toISOString(), String(i === 2 ? 9 : 3)]) },
      },
      plan: { sources: [
        { id: 'a', href: 'https://example.org/a.csv', start: 0, end: 2 * hour },
        { id: 'b', href: 'https://example.org/b.csv', start: 2 * hour, end: 6 * hour },
      ], variables: [{ name: 'flux', metadata: { unit: 'mol' } }], chunkVariables: {} },
    } });
    engine.handle({ type: 'load', source: 's', generation: 1, variables: ['flux'], range: spec.range });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'done')).toBe(true), { timeout: 5000 });
    const native = await update(1);
    expect(native.samples).toBe(6);
    expect(native.availableAggregationSteps).toEqual(['PT6H', 'PT3H']);
    const three = await update(2, 'PT3H');
    expect(three.columns?.map(column => column.value)).toEqual([3, 3]);
    expect(three.columns![0]!.x + three.columns![0]!.width).toBeCloseTo(three.columns![1]!.x, 12);
    engine.handle({ type: 'probe', chart: 'c', id: 10, time: hour });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { time: 0, layers: [{ value: 3, quality: { 'flux:count': 3, 'flux:coverage': 1 } }] } });
    engine.handle({ type: 'export', chart: 'c', id: 11 });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: [
      '"time","flux","flux:count","flux:coverage","interval_start","interval_end"',
      '1970-01-01T00:00:00.000Z,3,3,1,1970-01-01T00:00:00.000Z,1970-01-01T03:00:00.000Z',
      '1970-01-01T03:00:00.000Z,3,3,1,1970-01-01T03:00:00.000Z,1970-01-01T06:00:00.000Z',
    ].join('\r\n') });
    expect((await update(3, 'PT6H')).columns?.map(column => column.value)).toEqual([3]);
    expect((await update(4, 'PT3H')).columns?.map(column => column.value)).toEqual([3, 3]);
    expect((await update(5)).samples).toBe(6);
    engine.handle({ type: 'probe', chart: 'c', id: 12, time: 2 * hour });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { layers: [{ value: 9, quality: {} }] } });
  } finally { engine.dispose(); }
});

it('does not offer a reduction that would upsample another displayed layer and reports invalid requests', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  try {
    engine.handle({ type: 'open', source: 's', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: 3600000 },
      documents: { a: { header: ['t', 'flux'], rows: [['1970-01-01T00:00:00Z', '2'], ['1970-01-01T01:00:00Z', '4']] } },
      plan: { sources: [{ id: 'a', href: 'https://example.org/a.csv', start: 0, end: 7200000 }], variables: [{ name: 'flux' }], chunkVariables: {} },
    } });
    engine.handle({ type: 'load', source: 's', generation: 1, variables: ['flux'], range: [0, 7200000] });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'done')).toBe(true), { timeout: 5000 });
    engine.handle({ type: 'open', source: 'coarse', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT6H', periodMilliseconds: 21600000,
        integration: { start: {}, end: { hours: 6 } } },
      documents: { a: { header: ['t', 'flux'], rows: [['1970-01-01T00:00:00Z', '3'], ['1970-01-01T06:00:00Z', '5']] } },
      plan: { sources: [{ id: 'a', href: 'https://example.org/coarse.csv', start: 0, end: 43200000 }], variables: [{ name: 'flux' }], chunkVariables: {} },
    } });
    engine.handle({ type: 'load', source: 'coarse', generation: 1, variables: ['flux'], range: [0, 43200000] });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'done' && message.source === 'coarse')).toBe(true), { timeout: 5000 });
    const fine = { id: 'fine', source: 's', variable: 'flux', color: '#123456', scale: 's', title: '' };
    const coarse = { ...fine, id: 'coarse', source: 'coarse' };
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: { width: 500, height: 260, range: [0, 43200000], locale: 'en',
      layers: [fine, coarse], scales: [{ key: 's', label: 'mol' }], aggregationSteps: ['P1D', 'PT3H'], aggregationStep: 'PT3H' } });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame')).toBe(true));
    expect(messages.findLast(message => message.type === 'frame')).toMatchObject({ frame: {
      availableAggregationSteps: ['P1D'], aggregationError: expect.stringContaining('unavailable'), samples: 0,
    } });
    engine.handle({ type: 'probe', chart: 'c', id: 5, time: 0 });
    expect(messages.at(-1)).toMatchObject({ result: { layers: [{ value: null }, { value: null }] } });
  } finally { engine.dispose(); }
});

it('renders overlapping observations as a line without rejecting or altering their support', () => {
  const time = new Float64Array([1000, 2000]);
  const bounds = { start: new Float64Array([0, 500]), end: new Float64Array([2000, 3000]) };
  const spec: ChartSpec = { width: 500, height: 250, range: [0, 4000], locale: 'en', scales: [{ key: 'mol', label: '' }], layers: [] };
  const frame = renderChart(spec, [{ ...layer(), segments: [{ time, bounds, values: [1, 2] }] }]);
  expect(frame.columns).toHaveLength(0);
  expect(frame.samples).toBe(2);
  expect(frame.svg).toContain('<path class="series"');
});

it('loads end-labelled support, renders variable-specific intervals and exports visible interval samples', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  try {
    engine.handle({ type: 'open', source: 'mixed', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: 0 },
      documents: { a: { header: ['t', 'point', 'mean'], rows: [['1970-01-01T01:00:00Z', '5', '7']] } },
      plan: { sources: [{ id: 'a', href: 'https://example.org/a.csv', start: 3600000, end: 7200000 }], variables: [
        { name: 'point', metadata: { 'cf:cell_methods': ['point'] } },
        { name: 'mean', metadata: { 'obs:integration': { start: { hours: -1 }, end: {} } } },
      ], chunkVariables: {} },
    } });
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: { width: 500, height: 250, range: [0, 3600000], locale: 'en', scales: [{ key: 's', label: '' }],
      layers: ['point', 'mean'].map(variable => ({ id: variable, source: 'mixed', variable, color: '#123456', scale: 's', title: '' })) } });
    engine.handle({ type: 'load', source: 'mixed', generation: 1, variables: ['point', 'mean'], range: [0, 3600000] });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'loaded'), JSON.stringify(messages)).toBe(true), { timeout: 5000 });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.frame.columns?.length === 1)).toBe(true));
    const frame = messages.findLast(message => message.type === 'frame');
    if (frame?.type !== 'frame') throw new Error('Missing chart frame');
    expect(frame.frame.columns?.[0]?.layer).toBe('mean');
    engine.handle({ type: 'export', id: 1, chart: 'c' });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: expect.stringContaining('1970-01-01T01:00:00.000Z,,7') });
  } finally { engine.dispose(); }
});

it('uses integration edges for gapless monthly bars, including a label outside the visible range', () => {
  const axis = regularTimeAxis({ origin: Date.UTC(2020, 0, 1), step: 'P1M' }, 3);
  const values = [1, 2, 3];
  const monthly = createTimeAxis(axis.bounds!.end, { bounds: axis.bounds });
  const spec: ChartSpec = { width: 600, height: 260, range: [axis.bounds!.start[0]!, axis.bounds!.end[2]!], locale: 'en', scales: [{ key: 'mol', label: 'mol' }], layers: [] };
  const frame = renderChart(spec, [{ ...layer(), segments: [{ time: monthly.values, bounds: monthly.bounds, values }] }]);
  expect(frame.columns).toHaveLength(3);
  expect(frame.columns![0]!.x).toBe(frame.plot.left);
  expect(frame.columns![1]!.x).toBeCloseTo(frame.columns![0]!.x + frame.columns![0]!.width, 12);
  expect(frame.columns![2]!.x).toBeCloseTo(frame.columns![1]!.x + frame.columns![1]!.width, 12);
  expect(frame.columns![0]!.width / frame.columns![1]!.width).toBeCloseTo(31 / 29, 12);
  expect(frame.columns![2]!.x + frame.columns![2]!.width).toBe(frame.plot.left + frame.plot.width);
  const clipped = renderChart({ ...spec, range: [Date.UTC(2020, 0, 15), Date.UTC(2020, 0, 20)] }, [{ ...layer(), segments: [{ time: monthly.values, bounds: monthly.bounds, values }] }]);
  expect(clipped.columns).toHaveLength(1);
  expect(clipped.columns![0]!.width).toBe(clipped.plot.width);
});

it('uses fixed-offset year boundaries for legacy annual bars without labelling a local year as the previous UTC year', () => {
  const axis = regularTimeAxis({ origin: Date.parse('2020-01-01T00:00:00+02:00'), step: 'P1Y', timezoneOffsetMinutes: 120 }, 2);
  const spec: ChartSpec = { width: 500, height: 260, range: [axis.values[0]!, axis.bounds!.end[1]!], locale: 'en', scales: [{ key: 'mol', label: 'mol' }], layers: [] };
  const annual: RenderLayer = { ...layer(), annual: true, segments: [{ time: axis.values, values: [1, 2], timezoneOffsetMinutes: 120 }] };
  const frame = renderChart(spec, [annual]);
  expect(frame.columns).toHaveLength(2);
  expect(frame.columns![0]!.interval).toEqual([Date.parse('2019-12-31T22:00:00Z'), Date.parse('2020-12-31T22:00:00Z')]);
  expect(frame.columns![1]!.x).toBeCloseTo(frame.columns![0]!.x + frame.columns![0]!.width, 12);
  expect(frame.columns![0]!.width / frame.columns![1]!.width).toBeCloseTo(366 / 365, 12);
  expect(frame.svg).not.toContain('>2019</text>');
});

it.each(['nominal', 'interval'] as const)('probes different acquisition timestamps by shared %s coordinates', async by => {
  const day = 86400000;
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const waitDone = (source: string) => vi.waitFor(() => expect(messages.find(message => message.type === 'done' && message.source === source), JSON.stringify(messages)).toBeDefined(), { timeout: 5000 });
  try {
    for (const [index, source] of ['a', 'b'].entries()) {
      const origin = by === 'interval' && index === 1 ? day / 2 : 0;
      const times = [origin + index * 10000, origin + day + index * 20000];
      engine.handle({ type: 'open', source, spec: {
        sampling: { startColumn: 'time', timestampFormat: 'iso8601', step: 'P1D', origin, periodMilliseconds: 0,
          toleranceMilliseconds: 60000, ...(by === 'interval' ? { integration: { reference: 'nominal' as const, start: { milliseconds: -origin }, end: { milliseconds: day - origin } } } : {}) },
        plan: { sources: [{ id: 'data', href: `https://example.org/${source}.csv`, start: origin, end: origin + 2 * day }], variables: [{ name: 'v' }], chunkVariables: {} },
        documents: { data: { header: ['time', 'v'], rows: times.map((time, sample) => [new Date(time).toISOString(), String(index * 10 + sample + 1)]) } },
      } });
      engine.handle({ type: 'load', source, generation: 1, variables: ['v'], range: [0, 3 * day] });
      await waitDone(source);
    }
    engine.handle({ type: 'chart', chart: 'compare', revision: 1, spec: { width: 500, height: 250, range: [0, 2 * day], locale: 'en', scales: [{ key: 's', label: '' }],
      layers: ['a', 'b'].map(source => ({ id: source, source, variable: 'v', color: '#123456', scale: 's', title: '' })) } });
    engine.handle({ type: 'probe', chart: 'compare', id: 100, time: day });
    const result = messages.at(-1);
    expect(result).toMatchObject({ type: 'probe', result: { time: day, layers: [{ id: 'a', value: 2 }, { id: 'b', value: 12 }] } });
  } finally { engine.dispose(); }
});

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

import { afterEach, expect, it, vi } from 'vitest';
import { linePath, prepareRenderLayer, renderChart, scaleDomain, timeTicks, type RenderLayer } from '../src/viewer/series-render';
import * as seriesRender from '../src/viewer/series-render';
import { SeriesEngine } from '../src/viewer/series-engine';
import { createSeriesClient } from '../src/viewer/series-client';
import * as chartAggregation from '../src/viewer/chart-aggregation';
import { ComputationRuntime, type ComputationGraph, type ComputationRequest } from '@observatory/data/computation';
import type { ChartSpec, SeriesRequest, SeriesResponse } from '../src/viewer/series-protocol';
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
  // One-sample segments (one step per chunk) join only at the layer's finest spacing; sparse preview samples stay dots.
  const single = (time: number) => segment(time, [1]);
  expect(commands(linePath(layer(single(0), single(1), single(2), single(10), single(20)), [0, 30], { ...area, width: 100 }, { min: 0, max: 4 })).join('')).toBe('MLLMhMh');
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

it('defaults to rounded stepped lines and autozooms to intersecting intervals, including end-labelled samples', () => {
  const series: RenderLayer = { ...layer(), segments: [{
    time: new Float64Array([10, 20, 30]), values: [100, 101, 10000],
    bounds: { start: new Float64Array([0, 10, 20]), end: new Float64Array([10, 20, 30]) },
  }] };
  const spec: ChartSpec = { width: 500, height: 260, range: [5, 15], locale: 'en', scales: [{ key: 'mol', label: '' }], layers: [] };
  const frame = renderChart(spec, [series]);
  expect(frame.drawingMode).toBe('stepped-line');
  expect(frame.scales[0]).toMatchObject({ min: 100, max: 101 });
  expect(frame.svg).not.toContain('series-column');
  expect(frame.svg).toContain('stroke-linecap="round"');
  expect(frame.svg).toContain('stroke-linejoin="round"');
  const path = /class="series"[^>]* d="([^"]+)"/.exec(frame.svg)![1]!;
  expect(path).toContain('H');
  expect(path).toContain('V');
  expect(path).not.toContain('L');
  expect(frame.columns!.map(column => column.interval)).toEqual([[0, 10], [10, 20]]);
  expect(frame.columns![0]).toMatchObject({ x: frame.plot.left, width: frame.plot.width / 2, height: 1 });
  const columns = renderChart({ ...spec, drawingMode: 'columns' }, [series]);
  expect(columns.svg).toContain('series-column');
  expect(columns.svg).not.toContain('class="series"');
  expect(columns.scales[0]!.min).toBe(0);
  const panned = renderChart({ ...spec, range: [20, 30] }, [series]);
  expect(panned.scales[0]!.min).toBeGreaterThan(100);
  expect(panned.scales[0]!.max).toBeGreaterThanOrEqual(10000);
});

it('autozooms point steps to the plateau in view without treating it as integration support', () => {
  const series = layer(segment(0, [100000, 100, 1000], 10));
  const spec: ChartSpec = { width: 500, height: 260, range: [12, 14], locale: 'en', scales: [{ key: 'mol', label: '' }], layers: [] };
  const frame = renderChart(spec, [series]);
  expect(frame.scales[0]!.min).toBeGreaterThan(0);
  expect(frame.scales[0]!.max).toBeLessThan(1000);
  expect(frame.svg).toContain('class="series"');
  expect(frame.columns).toEqual([]);
  expect(series.segments[0]).not.toHaveProperty('bounds');
  const next = renderChart({ ...spec, range: [16, 18] }, [series]);
  expect(next.scales[0]!.min).toBeGreaterThan(100);
  expect(next.scales[0]!.max).toBeGreaterThanOrEqual(1000);
  expect(renderChart({ ...spec, drawingMode: 'columns', range: [0, 30] }, [series]).svg.match(/class="series-column"/g)).toHaveLength(3);
});

it('breaks steps at missing intervals and sampling gaps, retaining short plateaus as rounded dots', () => {
  const bounds = { start: new Float64Array([0, 1, 2, 8]), end: new Float64Array([1, 2, 3, 9]) };
  const series: RenderLayer = { ...layer(), segments: [{ time: bounds.start, bounds, values: [10, NaN, 11, 12] }] };
  const path = linePath(series, [0, 10], { ...area, width: 100 }, { min: 10, max: 12 }, true);
  expect(path.match(/M/g)).toHaveLength(3);
  const tiny = linePath({ ...layer(), segments: [{ time: new Float64Array([0]), values: [10],
    bounds: { start: new Float64Array([0]), end: new Float64Array([0.001]) } }] }, [0, 10], area, { min: 9, max: 11 }, true);
  expect(tiny).toContain('h0');
  const sparse = linePath(layer(segment(0, [1, 2]), segment(5, [3, 4])), [0, 7], { ...area, width: 100 }, { min: 0, max: 4 }, true);
  expect(sparse.match(/M/g)).toHaveLength(2);
});

it('bounds dense stepped paths and columns by pixel width while preserving extrema', () => {
  const values = Array.from({ length: 10000 }, (_, index) => index === 500 ? 10 : index === 5500 ? -10 : Math.sin(index / 7));
  const path = linePath(layer(segment(0, values)), [0, 10000], area, { min: -10, max: 10 }, true);
  expect(path.match(/[MH]/g)!.length).toBeLessThanOrEqual(area.width * 4);
  expect(path).toContain('V0.0');
  expect(path).toContain('V100.0');
  const missing = linePath(layer(segment(0, values.map((value, index) => index % 2 ? NaN : value))), [0, 10000], area, { min: -10, max: 10 }, true);
  expect(missing.match(/[MH]/g)!.length).toBeLessThanOrEqual(area.width * 4);
  expect(missing).toContain(' 0.0');
  expect(missing).toContain(' 100.0');
  const spec: ChartSpec = { drawingMode: 'columns', width: 78, height: 140, range: [0, 10000], locale: 'en', scales: [{ key: 'mol', label: '' }], layers: [] };
  const frame = renderChart(spec, [layer(segment(0, values))]);
  expect(frame.svg.match(/class="series-column"/g)!.length).toBeLessThanOrEqual(frame.plot.width * 2);
  expect(frame.svg).not.toContain('class="series"');
});

it('ignores nonfinite values and autozooms each scale independently without annual symmetry', () => {
  const spec: ChartSpec = { width: 500, height: 260, range: [Date.UTC(2020, 0, 1), Date.UTC(2023, 0, 1)], locale: 'en',
    scales: [{ key: 'mol', label: '' }, { key: 'kg', label: '' }], layers: [] };
  const time = Float64Array.from([2020, 2021, 2022].map(year => Date.UTC(year, 0, 1)));
  const frame = renderChart(spec, [
    { ...layer(), annual: true, segments: [{ time, values: [100, 101, Infinity] }] },
    { ...layer(), id: 'b', scale: 'kg', annual: true, segments: [{ time, values: [-2, -1, NaN] }] },
  ]);
  expect(frame.scales).toEqual([{ key: 'mol', min: 100, max: 101 }, { key: 'kg', min: -2, max: -1 }]);
  expect(frame.svg).not.toMatch(/(?:NaN|Infinity)/);
  const empty = renderChart(spec, [{ ...layer(), segments: [{ time, values: [NaN, Infinity, -Infinity] }] }]);
  expect(empty.scales[0]).toMatchObject({ min: 0, max: 1 });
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
  const spec: ChartSpec = { drawingMode: 'columns', width: 500, height: 260, range: [Date.UTC(2019, 0, 1), Date.UTC(2023, 0, 1)], locale: 'en', scales: [{ key: 'mol', label: 'mol' }], layers: [] };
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
  expect(mixed.svg).not.toContain('<path class="series"');
  expect(mixed.range).toEqual(spec.range);
  const signed = renderChart({ ...spec, columnColors: { positive: '#c80000', negative: '#0000c8', zero: '#dcdcdc' } }, [annual]);
  expect([...signed.svg.matchAll(/<rect class="series-column"[^>]*fill="([^"]+)"/g)].map(match => match[1])).toEqual(['#0000c8', '#c80000', '#dcdcdc']);
  expect(signed.columns).toEqual(frame.columns);
  const unsafe = renderChart({ ...spec, columnColors: { positive: 'red" onload="x', negative: '#0000c8', zero: '#dcdcdc' } }, [annual]);
  expect(unsafe.svg).not.toContain('onload');
  expect(unsafe.svg).toContain('fill="currentColor"');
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

it('reuses aggregation for view-only changes and invalidates it when data or computation inputs change', async () => {
  const merge = vi.spyOn(chartAggregation, 'mergeAggregationSeries');
  const target = vi.spyOn(chartAggregation, 'chartAggregationSampling');
  const evaluate = ComputationRuntime.prototype.evaluate;
  let runtime: ComputationRuntime | undefined;
  const aggregate = vi.spyOn(ComputationRuntime.prototype, 'evaluate').mockImplementation(function (this: ComputationRuntime, graph: ComputationGraph, request: ComputationRequest) {
    runtime = this;
    return evaluate.call(this, graph, request);
  });
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const hour = 3600000;
  let spec: ChartSpec = {
    width: 500, height: 260, range: [0, 6 * hour], locale: 'en',
    layers: [{ id: 'a', source: 's', variable: 'flux', color: '#123456', scale: 'mol', title: '' }],
    scales: [{ key: 'mol', label: 'mol' }], aggregationSteps: ['PT3H', 'PT6H'], aggregationStep: 'PT3H',
  };
  let revision = 0;
  const update = async (patch: Partial<ChartSpec> = {}) => {
    spec = { ...spec, ...patch };
    const current = ++revision;
    engine.handle({ type: 'chart', chart: 'c', revision: current, spec: structuredClone(spec) });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.revision === current)).toBe(true));
  };
  const load = async (generation: number, end: number, variables = ['flux']) => {
    engine.handle({ type: 'load', source: 's', generation, variables, range: [0, end] });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'done' && message.generation === generation)).toBe(true), { timeout: 5000 });
  };
  const calls = () => [merge.mock.calls.length, target.mock.calls.length, runtime?.cacheInfo.computations ?? 0];
  try {
    engine.handle({ type: 'open', source: 's', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: hour,
        integration: { start: {}, end: { hours: 1 } } },
      documents: {
        a: { header: ['t', 'flux', 'other'], rows: [0, 1, 2].map(i => [new Date(i * hour).toISOString(), '2', '10']) },
        b: { header: ['t', 'flux', 'other'], rows: [3, 4, 5].map(i => [new Date(i * hour).toISOString(), '6', '20']) },
      },
      plan: { sources: [
        { id: 'a', href: 'https://example.org/a.csv', start: 0, end: 3 * hour },
        { id: 'b', href: 'https://example.org/b.csv', start: 3 * hour, end: 6 * hour },
      ], variables: [{ name: 'flux' }, { name: 'other' }], chunkVariables: {} },
    } });
    await load(1, 3 * hour);
    await update();
    expect(calls()).toEqual([1, 2, 2]);
    await update({ range: [hour, 2 * hour] });
    await update({ width: 800, height: 300, locale: 'fi', layers: [{ ...spec.layers[0]!, color: '#abcdef', title: 'New title', scale: 'new' }], scales: [{ key: 'new', label: 'Same unit' }] });
    await update({ range: [0, 6 * hour] });
    await update({ drawingMode: 'columns' });
    expect(messages.at(-1)).toMatchObject({ frame: { drawingMode: 'columns' } });
    await update({ drawingMode: 'stepped-line' });
    expect(messages.at(-1)).toMatchObject({ frame: { drawingMode: 'stepped-line' } });
    expect(calls()).toEqual([1, 2, 2]);
    engine.handle({ type: 'probe', chart: 'c', id: 1, time: hour });
    expect(messages.at(-1)).toMatchObject({ result: { layers: [{ value: 2 }] } });
    await load(2, 3 * hour);
    await update();
    expect(calls()).toEqual([1, 2, 2]);
    await load(3, 3 * hour, ['flux', 'other']);
    await update();
    expect(calls()).toEqual([1, 2, 2]);
    await load(4, 6 * hour);
    await update();
    // Depending on timing, a render while the second file streams in may add one intermediate computation;
    // later counts are checked exactly relative to it, so view-only changes must still not recompute.
    const extra = calls()[2]! - 6;
    expect(extra).toBeGreaterThanOrEqual(0);
    expect(extra).toBeLessThanOrEqual(1);
    expect(calls()).toEqual([2, 4, 6 + extra]);
    engine.handle({ type: 'probe', chart: 'c', id: 2, time: 4 * hour });
    expect(messages.at(-1)).toMatchObject({ result: { layers: [{ value: 6 }] } });
    await update({ aggregationStep: 'PT6H' });
    expect(calls()).toEqual([2, 4, 8 + extra]);
    engine.handle({ type: 'probe', chart: 'c', id: 3, time: hour });
    expect(messages.at(-1)).toMatchObject({ result: { layers: [{ value: 4, quality: { 'flux:count': 6 } }] } });
    await update({ aggregationSteps: ['PT6H'] });
    expect(calls()).toEqual([2, 4, 8 + extra]);
    await update({ layers: [{ ...spec.layers[0]!, variable: 'other' }] });
    expect(calls()).toEqual([3, 5, 10 + extra]);
    engine.handle({ type: 'probe', chart: 'c', id: 4, time: hour });
    expect(messages.at(-1)).toMatchObject({ result: { layers: [{ value: 10 }] } });
    engine.handle({ type: 'close', source: 's' });
    await update();
    expect(runtime?.cacheInfo.computations).toBe(10 + extra);
    expect(runtime?.cacheInfo.entries).toBe(0);
    engine.handle({ type: 'probe', chart: 'c', id: 5, time: hour });
    expect(messages.at(-1)).toMatchObject({ result: { layers: [{ value: null }] } });
  } finally { engine.dispose(); merge.mockRestore(); target.mockRestore(); aggregate.mockRestore(); }
});

it('ignores stale worker frames while a newer aggregation revision is being computed', () => {
  const events = new EventTarget();
  const requests: SeriesRequest[] = [];
  vi.stubGlobal('Worker', class {
    addEventListener = events.addEventListener.bind(events);
    postMessage(message: SeriesRequest) { requests.push(message); }
    terminate() {}
  });
  const client = createSeriesClient({ worker: true });
  try {
    const chart = client.chart();
    const receive = vi.fn();
    const working = vi.fn();
    chart.onFrame(receive);
    chart.onWorking?.(working);
    const spec: ChartSpec = { width: 500, height: 260, range: [0, 86400000], locale: 'en', scales: [], layers: [], aggregationSteps: ['P1Y', 'P1M'] };
    chart.update({ ...spec, aggregationStep: 'P1Y' });
    const first = requests.at(-1);
    if (first?.type !== 'chart') throw new Error('Missing chart request');
    chart.update({ ...spec, aggregationStep: 'P1M' });
    const second = requests.at(-1);
    if (second?.type !== 'chart') throw new Error('Missing chart request');
    const frame = renderChart(spec, []);
    const deliver = (revision: number) => {
      const data: SeriesResponse = { type: 'frame', chart: first.chart, revision, frame };
      events.dispatchEvent(new MessageEvent('message', { data }));
    };
    events.dispatchEvent(new MessageEvent('message', { data: { type: 'working', chart: first.chart, revision: first.revision } }));
    expect(working).not.toHaveBeenCalled();
    events.dispatchEvent(new MessageEvent('message', { data: { type: 'working', chart: first.chart, revision: second.revision } }));
    expect(working).toHaveBeenCalledTimes(1);
    deliver(first.revision);
    expect(receive).not.toHaveBeenCalled();
    deliver(second.revision);
    expect(receive).toHaveBeenCalledExactlyOnceWith(frame);
    deliver(first.revision);
    expect(receive).toHaveBeenCalledTimes(1);
    deliver(second.revision);
    expect(receive).toHaveBeenCalledTimes(2);
    // Zooming (a view-only change) keeps showing frames of the previous revision until the new one arrives, but never
    // goes back to an older frame once a newer one was shown.
    chart.update({ ...spec, aggregationStep: 'P1M', range: [0, 43200000] });
    const third = requests.at(-1);
    if (third?.type !== 'chart') throw new Error('Missing chart request');
    events.dispatchEvent(new MessageEvent('message', { data: { type: 'working', chart: first.chart, revision: third.revision } }));
    expect(working).toHaveBeenCalledTimes(1);
    deliver(second.revision);
    expect(receive).toHaveBeenCalledTimes(3);
    deliver(third.revision);
    expect(receive).toHaveBeenCalledTimes(4);
    deliver(second.revision);
    expect(receive).toHaveBeenCalledTimes(4);
    chart.dispose();
    deliver(third.revision);
    expect(receive).toHaveBeenCalledTimes(4);
  } finally { client.dispose(); }
});

it('renders shaded uncertainty bands and error bars, requires temporal correlation when undeclared, and exports uncertainty', async () => {
  const bounds = { start: new Float64Array([0, 10, 20]), end: new Float64Array([10, 20, 30]) };
  const series: RenderLayer = {
    id: 'a', color: '#123456', scale: 'ppbv',
    segments: [{ time: bounds.start, bounds, values: [1850, NaN, 1870], uncertainty: [10, NaN, 15] }],
  };
  const spec: ChartSpec = { width: 500, height: 260, range: [0, 30], locale: 'en', scales: [{ key: 'ppbv', label: 'ppbv' }], layers: [] };

  const autoLine = renderChart(spec, [series]);
  expect(autoLine.uncertaintyMode).toBe('band');
  expect(autoLine.svg).toContain('class="series-uncertainty-band"');
  expect(autoLine.scales[0]!.min).toBeLessThanOrEqual(1840);
  expect(autoLine.scales[0]!.max).toBeGreaterThanOrEqual(1885);

  const autoColumns = renderChart({ ...spec, drawingMode: 'columns' }, [series]);
  expect(autoColumns.uncertaintyMode).toBe('bars');
  expect(autoColumns.svg).toContain('class="series-error-bars"');

  const hidden = renderChart({ ...spec, uncertaintyMode: 'hidden' }, [series]);
  expect(hidden.uncertaintyMode).toBe('hidden');
  expect(hidden.svg).not.toContain('series-uncertainty-band');
  expect(hidden.svg).not.toContain('series-error-bars');

  // SeriesEngine: CSV source with standard_error companion prompts for temporalCorrelation before aggregating.
  const day = 86400000;
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  try {
    engine.handle({
      type: 'open', source: 's', spec: {
        sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'P1D', periodMilliseconds: day, integration: { start: {}, end: { days: 1 } } },
        documents: {
          a: {
            header: ['t', 'xch4', 'xch4_se'],
            rows: [0, 1, 2, 3].map(i => [new Date(i * day).toISOString(), String(1800 + i * 10), '4']),
          },
        },
        plan: {
          sources: [{ id: 'a', href: 'https://example.org/ch4.csv', start: 0, end: 4 * day }],
          variables: [
            { name: 'xch4', metadata: { unit: 'ppbv' }, related: [{ column: 'xch4_se', relation: 'standard_error' }] },
            { name: 'xch4_se', metadata: { unit: 'ppbv' } },
          ],
          chunkVariables: {},
        },
      },
    });
    engine.handle({ type: 'load', source: 's', generation: 1, variables: ['xch4'], range: [0, 4 * day] });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'done')).toBe(true));

    const chartSpec: ChartSpec = {
      width: 500, height: 260, range: [0, 4 * day], locale: 'en',
      layers: [{ id: 'l1', source: 's', variable: 'xch4', color: '#123456', scale: 'ppbv', title: 'TROPOMI' }],
      scales: [{ key: 'ppbv', label: 'ppbv' }],
      aggregationSteps: ['P4D'],
    };
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: chartSpec });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 1)).toBe(true));
    const nativeFrame = messages.findLast(m => m.type === 'frame' && m.revision === 1);
    expect(nativeFrame).toMatchObject({ frame: { hasUncertainty: true, needsTemporalCorrelation: true } });

    // Aggregating without temporalCorrelation flags needsTemporalCorrelationPrompt rather than inventing an assumption.
    engine.handle({ type: 'chart', chart: 'c', revision: 2, spec: { ...chartSpec, aggregationStep: 'P4D' } });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 2)).toBe(true));
    expect(messages.findLast(m => m.type === 'frame' && m.revision === 2)).toMatchObject({
      frame: { needsTemporalCorrelationPrompt: true, samples: 0 },
    });

    // Supplying independent (0%): u = 4 / sqrt(4) = 2.
    engine.handle({ type: 'chart', chart: 'c', revision: 3, spec: { ...chartSpec, aggregationStep: 'P4D', temporalCorrelation: 'independent' } });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 3)).toBe(true));
    engine.handle({ type: 'probe', id: 10, chart: 'c', time: day });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { layers: [{ id: 'l1', value: 1815, uncertainty: 2 }] } });

    // Supplying correlated (100%): u = 4.
    engine.handle({ type: 'chart', chart: 'c', revision: 4, spec: { ...chartSpec, aggregationStep: 'P4D', temporalCorrelation: 'correlated' } });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 4)).toBe(true));
    engine.handle({ type: 'probe', id: 11, chart: 'c', time: day });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { layers: [{ id: 'l1', value: 1815, uncertainty: 4 }] } });

    engine.handle({ type: 'export', id: 12, chart: 'c' });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: expect.stringContaining('xch4_uncertainty') });

    // Dual 1σ + 2σ rendering and per-layer drawing/aggregation/temporalCorrelation overrides in the same chart.
    const dualBand = renderChart(
      { ...chartSpec, uncertaintyMode: 'band', uncertaintySigma: '1+2' },
      [{ id: 'l1', color: '#123456', scale: 'ppbv', segments: [{ time: Float64Array.from([0, day]), values: [100, 110], uncertainty: [5, 5] }] }],
    );
    expect(dualBand.svg).toContain('series-uncertainty-band-1sigma');
    expect(dualBand.svg).toContain('series-uncertainty-band-2sigma');
    // Scale expands to cover 2σ (100 - 10 = 90 .. 110 + 10 = 120).
    expect(dualBand.scales[0]!.min).toBeLessThanOrEqual(90);
    expect(dualBand.scales[0]!.max).toBeGreaterThanOrEqual(120);

    const dualBars = renderChart(
      { ...chartSpec, uncertaintyMode: 'bars', uncertaintySigma: '1+2' },
      [{ id: 'l1', color: '#123456', scale: 'ppbv', segments: [{ time: Float64Array.from([0, day]), values: [100, 110], uncertainty: [5, 5] }] }],
    );
    expect(dualBars.svg).toContain('series-error-bars-1sigma');
    expect(dualBars.svg).toContain('series-error-bars-2sigma');

    // Per-layer temporalCorrelation and native override in SeriesEngine:
    engine.handle({
      type: 'computed',
      source: 'compute:trend',
      variable: 'trend',
      pending: false,
      series: {
        axis: { values: Float64Array.from([0, day, 2 * day, 3 * day]) },
        values: Float64Array.from([1802, 1812, 1822, 1832]),
        width: 1,
        attrs: {},
      },
    });
    engine.handle({
      type: 'chart',
      chart: 'c',
      revision: 5,
      spec: {
        ...chartSpec,
        drawingMode: 'columns',
        aggregationStep: 'P4D',
        layers: [
          { id: 'l1', source: 's', variable: 'xch4', color: '#123456', scale: 'ppbv', title: 'Obs', temporalCorrelation: 'independent' },
          { id: 'l2', source: 'compute:trend', variable: 'trend', color: '#dc2626', scale: 'ppbv', title: 'Trend', drawingMode: 'stepped-line', aggregationStep: null },
        ],
      },
    });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 5)).toBe(true));
    const mixedFrame = messages.findLast(m => m.type === 'frame' && m.revision === 5);
    expect(mixedFrame?.type === 'frame' && mixedFrame.frame.svg).toContain('class="series-column"');
    expect(mixedFrame?.type === 'frame' && mixedFrame.frame.svg).toContain('class="series"');

    // Items-outer, [uncertainty, variable]-inner stacking: when 'topLine' (stepped-line + shaded band) is listed
    // above 'bottomBars' (columns), 'topLine's uncertainty band and curve both paint on top of 'bottomBars's columns.
    const stacked = renderChart(
      {
        width: 400,
        height: 240,
        range: [0, 2 * day],
        locale: 'en',
        scales: [{ key: 'ppbv', label: 'ppbv' }],
        layers: [
          { id: 'topLine', source: 's', variable: 'v1', color: '#dc2626', scale: 'ppbv', title: 'Top', drawingMode: 'stepped-line', uncertaintyMode: 'band' },
          { id: 'bottomBars', source: 's', variable: 'v2', color: '#123456', scale: 'ppbv', title: 'Bottom', drawingMode: 'columns' },
        ],
      },
      [
        { id: 'topLine', color: '#dc2626', scale: 'ppbv', segments: [{ time: Float64Array.from([0, day]), values: [100, 110], uncertainty: [5, 5] }] },
        { id: 'bottomBars', color: '#123456', scale: 'ppbv', segments: [{ time: Float64Array.from([0, day]), values: [95, 105], bounds: { start: Float64Array.from([0, day]), end: Float64Array.from([day, 2 * day]) } }] },
      ],
    );
    const barIdx = stacked.svg.indexOf('class="series-column"');
    const bandIdx = stacked.svg.indexOf('class="series-uncertainty-band"');
    const curveIdx = stacked.svg.indexOf('class="series"');
    expect(barIdx).toBeGreaterThan(0);
    expect(bandIdx).toBeGreaterThan(barIdx);
    expect(curveIdx).toBeGreaterThan(bandIdx);
  } finally { engine.dispose(); }
});


it('lazily computes visible bins and shares them between charts and overlapping ranges', async () => {
  const evaluate = ComputationRuntime.prototype.evaluate;
  let runtime: ComputationRuntime | undefined;
  const spy = vi.spyOn(ComputationRuntime.prototype, 'evaluate').mockImplementation(function (this: ComputationRuntime, graph, request) {
    runtime = this;
    return evaluate.call(this, graph, request);
  });
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const hour = 3600000;
  let revision = 0;
  const update = async (chart: string, range: readonly [number, number]) => {
    const current = ++revision;
    engine.handle({ type: 'chart', chart, revision: current, spec: {
      width: 500, height: 260, range, locale: 'en', scales: [{ key: 'mol', label: 'mol' }],
      layers: [{ id: chart, source: 's', variable: 'flux', color: '#123456', scale: 'mol', title: '' }],
      aggregationSteps: ['PT3H'], aggregationStep: 'PT3H',
    } });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.chart === chart && message.revision === current)).toBe(true));
    const frame = messages.findLast(message => message.type === 'frame' && message.chart === chart);
    if (frame?.type !== 'frame') throw new Error('No chart frame');
    expect(frame.frame.aggregationError).toBeUndefined();
    return frame.frame;
  };
  try {
    engine.handle({ type: 'open', source: 's', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: hour, integration: { start: {}, end: { hours: 1 } } },
      documents: { a: { header: ['t', 'flux'], rows: Array.from({ length: 24 }, (_, i) => [new Date(i * hour).toISOString(), String(i)]) } },
      plan: { sources: [{ id: 'a', href: 'https://example.org/a.csv', start: 0, end: 24 * hour }], variables: [{ name: 'flux' }], chunkVariables: {} },
    } });
    engine.handle({ type: 'load', source: 's', generation: 1, variables: ['flux'], range: [0, 24 * hour] });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'done')).toBe(true), { timeout: 5000 });
    expect((await update('one', [hour, 2 * hour])).columns?.map(column => column.value)).toEqual([1]);
    expect(runtime?.cacheInfo.computations).toBe(2);
    expect((await update('two', [hour, 2 * hour])).columns?.map(column => column.value)).toEqual([1]);
    expect(runtime?.cacheInfo.computations).toBe(2);
    expect((await update('one', [2 * hour, 4 * hour])).columns?.map(column => column.value)).toEqual([1, 4]);
    expect(runtime?.cacheInfo.computations).toBe(4);
    expect((await update('one', [6 * hour, 7 * hour])).columns?.map(column => column.value)).toEqual([7]);
    expect(runtime?.cacheInfo.computations).toBe(6);
    expect((await update('one', [hour, 2 * hour])).columns?.map(column => column.value)).toEqual([1]);
    expect(runtime?.cacheInfo.computations).toBe(6);
    engine.handle({ type: 'export', chart: 'one', id: 50 });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: expect.stringContaining('1970-01-01T00:00:00.000Z,1,3,1,1970-01-01T00:00:00.000Z,1970-01-01T03:00:00.000Z') });
    expect(messages.some(message => message.type === 'working' && message.progress?.status === 'completed')).toBe(true);
  } finally { engine.dispose(); spy.mockRestore(); }
});

it('cancels superseded graph evaluations without publishing stale frames', async () => {
  const evaluate = ComputationRuntime.prototype.evaluate;
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let oldRequest: ComputationRequest | undefined;
  let oldSettled = false;
  const spy = vi.spyOn(ComputationRuntime.prototype, 'evaluate').mockImplementation(async function (this: ComputationRuntime, graph, request) {
    if (!oldRequest) {
      oldRequest = request;
      await gate;
      try { return await evaluate.call(this, graph, request); }
      finally { oldSettled = true; }
    }
    return evaluate.call(this, graph, request);
  });
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const hour = 3600000;
  try {
    engine.handle({ type: 'open', source: 's', spec: {
      sampling: { startColumn: 't', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: hour },
      documents: { a: { header: ['t', 'flux'], rows: [0, 1, 2].map(i => [new Date(i * hour).toISOString(), String(i)]) } },
      plan: { sources: [{ id: 'a', href: 'https://example.org/a.csv', start: 0, end: 3 * hour }], variables: [{ name: 'flux' }], chunkVariables: {} },
    } });
    engine.handle({ type: 'load', source: 's', generation: 1, variables: ['flux'], range: [0, 3 * hour] });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'done')).toBe(true), { timeout: 5000 });
    const spec: ChartSpec = { width: 500, height: 260, range: [0, hour], locale: 'en', scales: [{ key: 's', label: 'mol' }],
      layers: [{ id: 'a', source: 's', variable: 'flux', color: '#123456', scale: 's', title: '' }], aggregationSteps: ['PT3H'], aggregationStep: 'PT3H' };
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec });
    await vi.waitFor(() => expect(oldRequest).toBeDefined());
    engine.handle({ type: 'chart', chart: 'c', revision: 2, spec: { ...spec, range: [hour, 2 * hour] } });
    expect(oldRequest!.signal?.aborted).toBe(true);
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.revision === 2)).toBe(true));
    release();
    await vi.waitFor(() => expect(oldSettled).toBe(true));
    expect(messages.some(message => message.type === 'frame' && message.revision === 1)).toBe(false);
  } finally { release(); engine.dispose(); spy.mockRestore(); }
});

it('sums monthly computed totals for yearly rendering, probing and export, then restores native values', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const start = Date.UTC(2024, 0, 1), end = Date.UTC(2025, 0, 1);
  const spec: ChartSpec = { width: 500, height: 260, range: [start, end], locale: 'en',
    layers: [{ id: 'a', source: 's', variable: 'flux', color: '#123456', scale: 'Mt', title: 'CO2' }],
    scales: [{ key: 'Mt', label: 'Mt' }], aggregationSteps: ['P1Y'], aggregationMethod: 'sum', aggregationPartial: 'reject' };
  const update = async (revision: number, aggregationStep?: string, aggregationMethod: 'sum' | 'mean' = 'sum') => {
    engine.handle({ type: 'chart', chart: 'c', revision, spec: { ...spec, aggregationStep, aggregationMethod } });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.revision === revision)).toBe(true));
    const message = messages.findLast(message => message.type === 'frame' && message.revision === revision);
    if (message?.type !== 'frame') throw new Error('Missing frame');
    expect(message.frame.aggregationError).toBeUndefined();
    return message.frame;
  };
  try {
    for (let month = 0; month < 12; month++) engine.handle({ type: 'computed', source: 's', variable: 'flux', pending: month !== 11,
      series: { width: 1, axis: regularTimeAxis({ origin: Date.UTC(2024, month, 1), step: 'P1M' }, 1),
        values: Float64Array.of(month + 1), attrs: { units: 'Mt / month' } } });
    expect((await update(1)).samples).toBe(12);
    expect((await update(2, 'P1Y')).columns?.map(column => column.value)).toEqual([78]);
    engine.handle({ type: 'probe', chart: 'c', id: 10, time: start });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { layers: [{ value: 78, quality: { 'flux:count': 12, 'flux:coverage': 1 } }] } });
    engine.handle({ type: 'export', chart: 'c', id: 11 });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: expect.stringContaining('2024-01-01T00:00:00.000Z,78,12,1,2024-01-01T00:00:00.000Z,2025-01-01T00:00:00.000Z') });
    expect((await update(3, 'P1Y', 'mean')).columns![0]!.value).toBeLessThan(12);
    expect((await update(4, 'P1Y')).columns?.map(column => column.value)).toEqual([78]);
    expect((await update(5)).columns?.map(column => column.value)).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
  } finally { engine.dispose(); }
});

it('shows aggregated bins of computed sources only once their whole period has loaded', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const start = Date.UTC(2024, 0, 1), end = Date.UTC(2024, 3, 1);
  // Six-hourly instantaneous samples: a spread preview and a chronological fill emit such samples.
  const times = Array.from({ length: (end - start) / 21_600_000 }, (_, index) => start + index * 21_600_000);
  const spec: ChartSpec = { width: 500, height: 260, range: [start, end], locale: 'en',
    layers: [{ id: 'a', source: 's', variable: 'flux', color: '#123456', scale: 'mol', title: '' }],
    scales: [{ key: 'mol', label: 'mol' }], aggregationSteps: ['P1M'], aggregationStep: 'P1M' };
  const frame = async (revision: number) => {
    engine.handle({ type: 'chart', chart: 'c', revision, spec });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.revision === revision)).toBe(true));
    const message = messages.findLast(message => message.type === 'frame' && message.revision === revision);
    if (message?.type !== 'frame') throw new Error('Missing frame');
    return message.frame;
  };
  try {
    engine.handle({ type: 'computed', source: 's', variable: 'flux', pending: true, loaded: [[start, Date.UTC(2024, 1, 15)]],
      series: { width: 1, axis: createTimeAxis(times), values: Float64Array.from(times, (_, index) => index % 2), attrs: {} } });
    expect((await frame(1)).columns?.map(column => [column.time, column.value])).toEqual([[start, 0.5]]);
    engine.handle({ type: 'computed', source: 's', variable: 'flux', pending: false, loaded: [[start, end]] });
    expect((await frame(2)).columns?.map(column => column.time)).toEqual([start, Date.UTC(2024, 1, 1), Date.UTC(2024, 2, 1)]);
  } finally { engine.dispose(); }
});

it('aggregates across chunks consistently for rendering, probing and export, then restores native samples', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const hour = 3600000;
  const spec: ChartSpec = { width: 500, height: 260, range: [0, 6 * hour], locale: 'en',
    layers: [{ id: 'a', source: 's', variable: 'flux', color: '#123456', scale: 'mol', title: '' }],
    scales: [{ key: 'mol', label: 'mol' }], aggregationSteps: ['PT6H', 'PT3H', 'PT1H'],
    drawingMode: 'columns', columnColors: { positive: '#c80000', negative: '#0000c8', zero: '#dcdcdc' } };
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
    expect([...native.svg.matchAll(/class="series-column"[^>]*fill="([^"]+)"/g)].map(match => match[1]))
      .toEqual(['#dcdcdc', '#dcdcdc', '#c80000', '#c80000', '#c80000', '#c80000']);
    expect(native.availableAggregationSteps).toEqual(['PT6H', 'PT3H']);
    const three = await update(2, 'PT3H');
    expect(three.columns?.map(column => column.value)).toEqual([3, 3]);
    expect([...three.svg.matchAll(/class="series-column"[^>]*fill="([^"]+)"/g)].map(match => match[1])).toEqual(['#c80000', '#c80000']);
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

it('renders, probes, scales and exports single and dual asymmetric uncertainty intervals without Gaussian sigma flags', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const axis = createTimeAxis([Date.UTC(2019, 0, 1), Date.UTC(2020, 0, 1)], { integration: { start: {}, end: { years: 1 } } });
  try {
    // 1. Computed series with dual 50% + 95% quantile intervals (PREBAS pattern).
    engine.handle({
      type: 'computed',
      source: 'prebas',
      variable: 'NBE',
      pending: false,
      series: {
        axis,
        width: 1,
        values: Float64Array.of(-38.2, -41.0),
        attrs: { units: 'Mt / year', 'viewer:annual': true },
        uncertaintyIntervals: [
          { id: 'q25_75', coverage: 0.5, label: '50% quantiles', lower: Float64Array.of(-44.6, -48.0), upper: Float64Array.of(-31.4, -34.0) },
          { id: 'q025_975', coverage: 0.95, label: '95% quantiles', lower: Float64Array.of(-57.9, -62.0), upper: Float64Array.of(12.5, -18.0) },
        ],
      },
    });
    const baseSpec: ChartSpec = {
      width: 500,
      height: 260,
      range: [Date.UTC(2019, 0, 1), Date.UTC(2021, 0, 1)],
      locale: 'en',
      drawingMode: 'columns',
      layers: [{ id: 'p', source: 'prebas', variable: 'NBE', color: '#2166ac', scale: 'Mt', title: 'PREBAS' }],
      scales: [{ key: 'Mt', label: 'Mt / yr' }],
    };
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: baseSpec });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 1)).toBe(true));
    const barsFrame = (messages.findLast(m => m.type === 'frame' && m.revision === 1) as Extract<SeriesResponse, { type: 'frame' }>).frame;
    expect(barsFrame.hasUncertainty).toBe(true);
    expect(barsFrame.hasSigmaUncertainty).toBe(false);
    expect(barsFrame.scales[0]!.min).toBeLessThanOrEqual(-62);
    expect(barsFrame.scales[0]!.max).toBeGreaterThanOrEqual(12.5);
    expect(barsFrame.svg).toContain('series-error-bars-2sigma');
    expect(barsFrame.svg).toContain('series-error-bars-1sigma');

    engine.handle({ type: 'chart', chart: 'c', revision: 2, spec: { ...baseSpec, uncertaintyMode: 'band' } });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === 2)).toBe(true));
    const bandFrame = (messages.findLast(m => m.type === 'frame' && m.revision === 2) as Extract<SeriesResponse, { type: 'frame' }>).frame;
    expect(bandFrame.svg).toContain('series-uncertainty-band-2sigma');
    expect(bandFrame.svg).toContain('series-uncertainty-band-1sigma');
    // For column (bar) series with shaded fill intervals, the bars draw first and the shaded interval fills draw on top.
    expect(bandFrame.svg.indexOf('class="series-column"')).toBeGreaterThan(0);
    expect(bandFrame.svg.indexOf('series-uncertainty-band-2sigma')).toBeGreaterThan(bandFrame.svg.indexOf('class="series-column"'));
    expect(bandFrame.svg.indexOf('series-uncertainty-band-1sigma')).toBeGreaterThan(bandFrame.svg.indexOf('series-uncertainty-band-2sigma'));

    engine.handle({ type: 'probe', chart: 'c', id: 1, time: Date.UTC(2019, 6, 1) });
    expect(messages.at(-1)).toMatchObject({
      type: 'probe',
      result: {
        layers: [{
          id: 'p',
          value: -38.2,
          uncertaintyIntervals: [
            { id: 'q25_75', coverage: 0.5, label: '50% quantiles', lower: -44.6, upper: -31.4 },
            { id: 'q025_975', coverage: 0.95, label: '95% quantiles', lower: -57.9, upper: 12.5 },
          ],
        }],
      },
    });

    engine.handle({ type: 'export', chart: 'c', id: 2 });
    expect(messages.at(-1)).toMatchObject({
      type: 'export',
      csv: [
        '"time","NBE","NBE_q25_75_lower","NBE_q25_75_upper","NBE_q025_975_lower","NBE_q025_975_upper"',
        '2019-01-01T00:00:00.000Z,-38.2,-44.6,-31.4,-57.9,12.5',
        '2020-01-01T00:00:00.000Z,-41,-48,-34,-62,-18',
      ].join('\r\n'),
    });

    // 2. CSV source with lower_bound + upper_bound relations (RF-MIP prediction bounds pattern, including non-SI unit string).
    engine.handle({
      type: 'open',
      source: 'rf',
      spec: {
        sampling: { startColumn: 'date', timestampFormat: 'yyyy', step: 'P1Y', periodMilliseconds: 0, integration: { start: {}, end: { years: 1 } } },
        documents: {
          a: {
            header: ['date', 'predicted_flux', 'estimated_prediction_lower', 'estimated_prediction_upper'],
            rows: [['2019', '-72.8', '-202.3', '8.0'], ['2020', '-69.2', '-144.0', '-29.1']],
          },
        },
        plan: {
          sources: [{ id: 'a', href: 'https://example.org/rf.csv', start: Date.UTC(2019, 0, 1), end: Date.UTC(2021, 0, 1) }],
          variables: [
            {
              name: 'predicted_flux',
              metadata: { unit: 'MtCO2 / year' },
              related: [
                { column: 'estimated_prediction_lower', relation: 'lower_bound', intervalId: 'prediction', label: 'Prediction bounds' },
                { column: 'estimated_prediction_upper', relation: 'upper_bound', intervalId: 'prediction', label: 'Prediction bounds' },
              ],
            },
            { name: 'estimated_prediction_lower', metadata: { unit: 'MtCO2 / year' } },
            { name: 'estimated_prediction_upper', metadata: { unit: 'MtCO2 / year' } },
          ],
          chunkVariables: {},
        },
      },
    });
    engine.handle({ type: 'load', source: 'rf', generation: 1, variables: ['predicted_flux'], range: [Date.UTC(2019, 0, 1), Date.UTC(2021, 0, 1)] });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'done' && m.source === 'rf')).toBe(true), { timeout: 5000 });
    engine.handle({
      type: 'chart',
      chart: 'rfChart',
      revision: 1,
      spec: {
        width: 500,
        height: 260,
        range: [Date.UTC(2019, 0, 1), Date.UTC(2021, 0, 1)],
        locale: 'en',
        drawingMode: 'columns',
        layers: [{ id: 'r', source: 'rf', variable: 'predicted_flux', color: '#2166ac', scale: 'Mt', title: 'RF' }],
        scales: [{ key: 'Mt', label: 'MtCO2 / year' }],
      },
    });
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.chart === 'rfChart')).toBe(true));
    const rfFrame = (messages.findLast(m => m.type === 'frame' && m.chart === 'rfChart') as Extract<SeriesResponse, { type: 'frame' }>).frame;
    expect(rfFrame.hasUncertainty).toBe(true);
    expect(rfFrame.hasSigmaUncertainty).toBe(false);
    expect(rfFrame.svg).toContain('class="series-error-bars"');
    expect(rfFrame.scales[0]!.min).toBeLessThanOrEqual(-202.3);
    expect(rfFrame.scales[0]!.max).toBeGreaterThanOrEqual(8.0);
    engine.handle({ type: 'probe', chart: 'rfChart', id: 3, time: Date.UTC(2019, 6, 1) });
    expect(messages.at(-1)).toMatchObject({
      type: 'probe',
      result: {
        layers: [{
          id: 'r',
          value: -72.8,
          quality: {},
          uncertaintyIntervals: [{ id: 'prediction', label: 'Prediction bounds', lower: -202.3, upper: 8.0 }],
        }],
      },
    });
    engine.handle({ type: 'export', chart: 'rfChart', id: 4 });
    expect(messages.at(-1)).toMatchObject({
      type: 'export',
      csv: [
        '"time","predicted_flux","estimated_prediction_lower","estimated_prediction_upper"',
        '2019-01-01T00:00:00.000Z,-72.8,-202.3,8',
        '2020-01-01T00:00:00.000Z,-69.2,-144,-29.1',
      ].join('\r\n'),
    });
  } finally {
    engine.dispose();
  }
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

it('coalesces settled computed chunks and reuses prepared render layers across zoom and color changes', async () => {
  const day = 86_400_000;
  const start = Date.UTC(2024, 0, 1);
  const prepareSpy = vi.spyOn(seriesRender, 'prepareRenderLayer');
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const waitFrame = async (revision: number) => {
    await vi.waitFor(() => expect(messages.some(m => m.type === 'frame' && m.revision === revision)).toBe(true));
    const message = messages.findLast(m => m.type === 'frame' && m.revision === revision);
    if (message?.type !== 'frame') throw new Error('Missing frame');
    return message.frame;
  };
  try {
    for (let i = 0; i < 5; i++) {
      const axis = regularTimeAxis({ origin: start + i * day, step: 'P1D' }, 1);
      engine.handle({
        type: 'computed', source: 'compute:r', variable: 'ch4', pending: i !== 4,
        series: {
          width: 1, axis, values: Float64Array.of(1800 + i * 10), attrs: { units: 'ppbv' },
          uncertainty: { characterisation: 'characterised', slots: [{
            effectId: 's', name: 'se', role: 'standard_error', correlation: { time: 'independent' }, provenance: 'declared',
            values: Float64Array.of(5),
          }] },
        },
      });
    }
    const baseSpec: ChartSpec = {
      width: 500, height: 260, range: [start, start + 5 * day], locale: 'en',
      layers: [{ id: 'l1', source: 'compute:r', variable: 'ch4', color: '#112233', scale: 'ppbv', title: 'CH4' }],
      scales: [{ key: 'ppbv', label: 'ppbv' }],
    };
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: baseSpec });
    const first = await waitFrame(1);
    expect(first.samples).toBe(5);
    expect(first.svg).toContain('#112233');
    // Coalesced 5 1-day chunks into a single segment before preparing the layer once.
    expect(prepareSpy).toHaveBeenCalledTimes(1);
    expect(prepareSpy.mock.calls[0]![0].segments).toHaveLength(1);
    expect(prepareSpy.mock.calls[0]![0].segments[0]!.time).toHaveLength(5);

    // Zooming in and changing theme color reuse the prepared layer without rebuilding segments.
    engine.handle({ type: 'chart', chart: 'c', revision: 2, spec: { ...baseSpec, range: [start + day, start + 4 * day] } });
    const zoomed = await waitFrame(2);
    expect(zoomed.samples).toBe(3);
    expect(zoomed.columns?.map(column => column.value)).toEqual([1810, 1820, 1830]);
    engine.handle({ type: 'chart', chart: 'c', revision: 3, spec: {
      ...baseSpec, range: [start + day, start + 4 * day],
      layers: [{ ...baseSpec.layers[0]!, color: '#aabbcc' }],
    } });
    const recolored = await waitFrame(3);
    expect(recolored.svg).toContain('#aabbcc');
    expect(prepareSpy).toHaveBeenCalledTimes(1);
  } finally { engine.dispose(); prepareSpy.mockRestore(); }
});

it('slices monotonic bounded intervals at exact range edges and falls back for non-monotonic bounds', () => {
  const day = 86_400_000;
  const bounds = {
    start: new Float64Array([0, day, 2 * day, 3 * day]),
    end: new Float64Array([day, 2 * day, 3 * day, 4 * day]),
  };
  const prepared = prepareRenderLayer({
    id: 'a', color: '#123456', scale: 'ppbv',
    segments: [{ time: bounds.start, bounds, values: [10, 20, 30, 40], uncertainty: [1, 2, 3, 4] }],
  });
  expect(prepared.prepared?.monotonicBounds).toEqual([true]);
  const spec: ChartSpec = { width: 400, height: 260, range: [day, 3 * day], locale: 'en', scales: [{ key: 'ppbv', label: 'ppbv' }], layers: [] };
  // [day, 3*day) excludes [0, day) (end === range[0]) and [3*day, 4*day) (start === range[1]).
  const exact = renderChart(spec, [prepared]);
  expect(exact.samples).toBe(2);
  expect(exact.columns?.map(column => column.value)).toEqual([20, 30]);
  // Straddling both edges includes [0, day) and [2*day, 3*day).
  const straddling = renderChart({ ...spec, range: [day / 2, 2.5 * day] }, [prepared]);
  expect(straddling.samples).toBe(3);
  expect(straddling.columns?.map(column => column.value)).toEqual([10, 20, 30]);

  // Non-monotonic bounds fall back to linear scan without dropping visible intervals.
  const unordered = prepareRenderLayer({
    id: 'b', color: '#123456', scale: 'ppbv',
    segments: [{
      time: new Float64Array([2 * day, 0]),
      bounds: { start: new Float64Array([2 * day, 0]), end: new Float64Array([3 * day, day]) },
      values: [30, 10],
    }],
  });
  expect(unordered.prepared?.monotonicBounds).toEqual([false]);
  expect(unordered.prepared?.partition).toBe(false);
  const unorderedFrame = renderChart({ ...spec, range: [0, day] }, [unordered]);
  expect(unorderedFrame.samples).toBe(1);
  expect(unorderedFrame.scales[0]!.min).toBeLessThanOrEqual(10);
  expect(unorderedFrame.scales[0]!.max).toBeGreaterThanOrEqual(10);
});

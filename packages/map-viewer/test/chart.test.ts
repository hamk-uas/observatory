import { flushPromises, mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import TimeSeriesChart from '../src/components/TimeSeriesChart.vue';
import RangeBoundaryFeedback from '../src/components/RangeBoundaryFeedback.vue';
import { layerColor } from '../src/viewer/series-data';
import { renderChart } from '../src/viewer/series-render';
import type { SeriesClient } from '../src/viewer/series-client';
import type { ChartFrame, ChartSpec, ProbeResult } from '../src/viewer/series-protocol';
import type { ChartLayer } from '../src/viewer/layers';
import { regularTimeAxis } from '@observatory/data/temporal';

interface FakeChart { spec?: ChartSpec; updates: number; listener?: (frame: ChartFrame) => void; working?: () => void; probes: number[]; disposed: boolean }

function fakeClient(probe?: (time: number) => Promise<ProbeResult>) {
  const charts: FakeChart[] = [];
  const client: SeriesClient = {
    open() {}, close() {}, load() {}, cancel() {}, listen: () => () => {}, dispose() {},
    chart() {
      const entry: FakeChart = { updates: 0, probes: [], disposed: false };
      charts.push(entry);
      return {
        update(spec) { entry.spec = spec; entry.updates++; },
        onFrame(listener) { entry.listener = listener; },
        onWorking(listener) { entry.working = listener; },
        async probe(time) { entry.probes.push(time); return probe ? probe(time) : { time, layers: entry.spec!.layers.map(layer => ({ id: layer.id, value: 1.5, quality: { QC: 0 }, y: 40 })) }; },
        exportCSV: async () => '',
        dispose() { entry.disposed = true; },
      };
    },
  };
  const render = () => charts.forEach(chart => chart.listener?.(renderChart(chart.spec!, [])));
  return { client, charts, render };
}

const layer = (id: string, unit = 'mol'): ChartLayer => ({ id, featureId: id, variable: 'flux', definition: { name: 'flux', metadata: { unit } }, sourceTitle: `${id} station`, source: `source-${id}`, order: 0 });

it('toggles drawing independently per chart and keeps interval selection and styling aligned with the displayed frame', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const bounds = [0, 20] as const, axis = regularTimeAxis({ origin: 0, step: 'PT0.01S' }, 2);
  const colors = { positive: '#c80000', negative: '#0000c8', zero: '#dcdcdc' };
  const props = { client, variable: { name: 'flux' }, series: [layer('a')], bounds, range: bounds, columnColors: colors, cursorTime: 5 };
  const first = mount(TimeSeriesChart, { props }), second = mount(TimeSeriesChart, { props });
  const render = () => charts[0]!.listener?.(renderChart(charts[0]!.spec!, [{ id: 'a', scale: 'mol', color: '#123456',
    segments: [{ time: axis.values, bounds: axis.bounds, values: [100, 101] }] }]));
  try {
    expect(charts.map(chart => chart.spec!.drawingMode)).toEqual(['stepped-line', 'stepped-line']);
    render();
    await flushPromises();
    expect(first.get('.drawing-mode').attributes('aria-label')).toBe('Show columns');
    expect(first.find('.selected-step').exists()).toBe(true);
    expect(first.get('.series-legend').text()).not.toContain('> 0');
    await first.get('[data-column-time="10"]').trigger('click');
    expect(first.emitted('selectTime')).toEqual([[10]]);
    await first.get('.drawing-mode').trigger('click');
    expect(charts.map(chart => chart.spec!.drawingMode)).toEqual(['columns', 'stepped-line']);
    expect(first.emitted('update:drawingMode')).toEqual([['columns']]);
    expect(first.find('.selected-step').exists()).toBe(true);
    render();
    await flushPromises();
    expect(first.get('.drawing-mode').attributes('aria-label')).toBe('Show stepped line');
    expect(first.find('.selected-step').exists()).toBe(false);
    expect(first.find('.selected-column').element.tagName).toBe('rect');
    expect(first.get('.series-legend').text()).toContain('> 0');
    await first.get('.drawing-mode').trigger('click');
    expect(charts[0]!.spec!.drawingMode).toBe('stepped-line');
    render();
    await flushPromises();
    expect(first.find('.selected-step').exists()).toBe(true);
    expect(first.get('.series-legend').text()).not.toContain('> 0');
  } finally { first.unmount(); second.unmount(); }
});

it('switches monthly totals to yearly sums and changes displayed units only with the returned frame', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const start = Date.UTC(2024, 0, 1), february = Date.UTC(2024, 1, 1), end = Date.UTC(2025, 0, 1);
  const track = layer('a', 'Mt / month');
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'CO2' }, series: [track], bounds: [start, end], range: [start, end],
    aggregationLevels: [{ step: 'P1Y', label: 'Yearly', method: 'sum', partial: 'reject', unit: 'Mt / year' }],
  } });
  const chart = charts[0]!;
  const render = (step?: string) => chart.listener?.({
    ...renderChart(chart.spec!, []), aggregationStep: step, availableAggregationSteps: ['P1Y'],
    columns: [{ layer: 'a', time: step ? start : february, value: step ? 78 : 2, x: 50, y: 30, width: 80, height: 20,
      interval: step ? [start, end] : [february, Date.UTC(2024, 2, 1)] }],
  });
  try {
    render();
    await flushPromises();
    expect(wrapper.get('header').text()).toContain('Mt / month');
    expect(wrapper.get('.aggregation-select').text()).toContain('Sum: Yearly');
    await wrapper.get('[data-column-time]').trigger('click');
    expect(wrapper.emitted('selectTime')).toEqual([[february]]);
    await wrapper.get('.aggregation-select').setValue('P1Y');
    expect(chart.spec).toMatchObject({ aggregationMethod: 'sum', aggregationPartial: 'reject', scales: [{ key: 'Mt / year', label: 'Mt / year' }] });
    expect(wrapper.get('header').text()).toContain('Mt / month');
    render('P1Y');
    await flushPromises();
    expect(wrapper.get('header').text()).toContain('Mt / year');
    expect(wrapper.get('[data-column-time]').attributes('aria-label')).toContain('78 Mt / year');
    await wrapper.get('.aggregation-select').setValue('');
    expect(wrapper.get('header').text()).toContain('Mt / year');
    render();
    await flushPromises();
    expect(wrapper.get('header').text()).toContain('Mt / month');
    expect(wrapper.get('[data-column-time]').attributes('aria-label')).toContain('2 Mt / month');
    expect(track.definition.metadata!.unit).toBe('Mt / month');
  } finally { wrapper.unmount(); }
});

it('selects time mean or sum independently of the period and keeps frame units consistent', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const bounds = [0, 2 * 3600000] as const;
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: { name: 'Flux' }, series: [layer('a')], bounds, range: bounds,
    aggregationLevels: [{ step: 'PT1H', label: 'Hourly', method: 'sum', unit: 'kg' }, { step: 'PT2H', label: '2-hourly' }] } });
  const chart = charts[0]!;
  const render = () => chart.listener?.({ ...renderChart(chart.spec!, []), availableAggregationSteps: ['PT1H', 'PT2H'],
    aggregationStep: chart.spec!.aggregationStep, aggregationMethod: chart.spec!.aggregationMethod });
  try {
    render();
    await flushPromises();
    expect(wrapper.find('.aggregation-method').exists()).toBe(false);
    await wrapper.get('.aggregation-select').setValue('PT1H');
    expect(chart.spec).toMatchObject({ aggregationMethod: 'sum', scales: [{ key: 'kg' }] });
    render();
    await flushPromises();
    expect(wrapper.get('header').text()).toContain('kg');
    await wrapper.get('.aggregation-method').setValue('mean');
    expect(chart.spec).toMatchObject({ aggregationMethod: 'mean', scales: [{ key: 'mol' }] });
    expect(wrapper.get('header').text()).toContain('kg');
    render();
    await flushPromises();
    expect(wrapper.get('header').text()).toContain('mol');
    await wrapper.get('.aggregation-method').setValue('sum');
    expect(chart.spec).toMatchObject({ aggregationMethod: 'sum', scales: [{ key: 'kg' }] });
    await wrapper.get('.aggregation-select').setValue('PT2H');
    expect(chart.spec).toMatchObject({ aggregationStep: 'PT2H', aggregationMethod: 'sum', scales: [{ key: 'mol' }] });
    await wrapper.get('.aggregation-select').setValue('');
    expect(wrapper.find('.aggregation-method').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it.each([false, true])('uses opt-in signed column colors for bars, probe dots and legend (dark=%s)', async dark => {
  vi.stubGlobal('matchMedia', () => ({ matches: dark, addEventListener() {}, removeEventListener() {} }));
  const times = Float64Array.from([2019, 2020, 2021].map(year => Date.UTC(year, 0, 1)));
  const values = [-4, 3, 0];
  const colors = { positive: '#c80000', negative: '#0000c8', zero: '#dcdcdc' };
  const expected = [colors.negative, colors.positive, colors.zero];
  const { client, charts } = fakeClient(async time => ({ time, layers: [{ id: 'a', value: values[times.indexOf(time)]!, quality: {}, y: 40 }] }));
  const bounds = [times[0]!, Date.UTC(2022, 0, 1)] as const;
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds, range: bounds, columnColors: colors, drawingMode: 'columns',
  } });
  try {
    expect(charts[0]!.spec!.columnColors).toEqual(colors);
    charts[0]!.listener?.(renderChart(charts[0]!.spec!, [{
      id: 'a', color: '#123456', scale: 'mol', annual: true, segments: [{ time: times, values }],
    }]));
    await flushPromises();
    expect(wrapper.findAll('.series-column').map(bar => bar.attributes('fill'))).toEqual(expected);
    expect(wrapper.get('.series-legend').text()).toContain('> 0');
    expect(wrapper.get('.series-legend').text()).toContain('< 0');
    expect(wrapper.findAll('.series-swatch').map(swatch => (swatch.element as HTMLElement).style.backgroundColor))
      .toEqual(['rgb(200, 0, 0)', 'rgb(0, 0, 200)']);
    for (const [index, time] of times.entries()) {
      await wrapper.setProps({ cursorTime: time });
      await flushPromises();
      expect(wrapper.get('.cursor-point').attributes('fill')).toBe(expected[index]);
    }
  } finally { wrapper.unmount(); }
});

it('combines variable, inherited collection and thematic descriptions in one safe disclosure', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const { client } = fakeClient();
  const collection = { text: '**Collection method** and [citation](./citation).', baseHref: 'https://example.org/collection.json' };
  const series = [{ ...layer('a'), descriptions: [collection, { text: 'National totals only.' }] },
    { ...layer('b'), descriptions: [collection, { text: 'National totals only.  ' }] }];
  const variable = { name: 'flux', metadata: { description: 'Variable [details](./details).' } };
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable, series, baseHref: 'https://example.org/yearly/item.json', bounds: [0, 100], range: [0, 100],
  } });
  try {
    const description = wrapper.get('.description-text');
    expect(wrapper.findAll('.description-text')).toHaveLength(1);
    expect(description.findAll('p').map(p => p.text())).toEqual([
      'Variable details.', 'Collection method and citation.', 'National totals only.',
    ]);
    expect(description.findAll('a').map(a => a.attributes('href'))).toEqual([
      'https://example.org/yearly/details', 'https://example.org/citation',
    ]);
    await wrapper.setProps({ variable: { name: 'flux', metadata: { description: '' } } });
    expect(description.text()).toContain('Collection method');
    expect(description.text()).not.toContain('Variable details');
    expect(variable.metadata.description).toBe('Variable [details](./details).');
  } finally { wrapper.unmount(); }
});

it('selects the nominal annual date in an integration gap, retaining interval selection elsewhere', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const first = Date.UTC(2023, 0, 1), second = Date.UTC(2024, 0, 1), end = Date.UTC(2025, 0, 1);
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds: [first, end], range: [first, end], mapTime: second,
  } });
  try {
    await flushPromises();
    const chart = charts[0]!;
    chart.listener?.({ ...renderChart(chart.spec!, []), columns: [
      { layer: 'a', time: first, value: 1, x: 50, y: 30, width: 80, height: 20, interval: [first + 2400000, second - 1200000] },
      { layer: 'a', time: second, value: 2, x: 130, y: 20, width: 80, height: 30, interval: [second + 2400000, end - 1200000] },
    ] });
    await flushPromises();
    const selected = () => wrapper.findAll('[role="button"]').map(button => button.attributes('aria-pressed'));
    expect(selected()).toEqual(['false', 'true']);
    await wrapper.setProps({ mapTime: second + 60000 });
    expect(selected()).toEqual(['false', 'false']);
    await wrapper.setProps({ mapTime: first + 3600000 });
    expect(selected()).toEqual(['true', 'false']);
    await wrapper.setProps({ mapTime: second + 3600000 });
    expect(selected()).toEqual(['false', 'true']);
  } finally { wrapper.unmount(); }
});

it('selects applicable mean levels from a dropdown and restores native without changing units', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds: [0, 86400000], range: [0, 86400000],
    aggregationLevels: [{ step: 'P1Y', label: 'Annual' }, { step: 'PT6H', label: 'Six hours' }, { step: 'PT1H', label: 'Hour' }],
  } });
  try {
    await flushPromises();
    const chart = charts[0]!;
    chart.listener?.({ ...renderChart(chart.spec!, []), availableAggregationSteps: ['P1Y', 'PT6H'] });
    await flushPromises();
    expect(chart.spec!.aggregationSteps).toEqual(['P1Y', 'PT6H', 'PT1H']);
    const aggregation = wrapper.get('.chart-actions .aggregation-control');
    const select = aggregation.get('select');
    expect(aggregation.find('svg text').exists()).toBe(false);
    expect(aggregation.get('svg').classes()).toContain('native');
    expect(aggregation.findAll('.native-data circle')).toHaveLength(7);
    expect(aggregation.findAll('.native-data circle').map(dot => dot.attributes('cy'))).toEqual(['13', '10.4', '10.4', '13', '15.6', '15.6', '13']);
    expect(select.attributes('title')).toContain('Time aggregation: Native');
    expect(select.attributes('aria-label')).toContain('Native');
    expect(select.findAll('option').map(option => [option.attributes('value'), option.text()])).toEqual([
      ['', 'Native'], ['P1Y', 'Mean: Annual'], ['PT6H', 'Mean: Six hours'],
    ]);
    expect(aggregation.classes()).not.toContain('active');
    expect(wrapper.find('.aggregation-controls').exists()).toBe(false);
    expect(wrapper.find('.aggregation-hint').exists()).toBe(false);
    const resetIcon = wrapper.get('[aria-label="Reset zoom"] .reset-zoom-icon');
    expect(resetIcon.get('circle').attributes('r')).toBe('7');
    expect(resetIcon.get('path').attributes('d')).toBe('m15 15 6 6M6 10h8m-6-2-2 2 2 2m4-4 2 2-2 2');
    await select.trigger('click');
    expect(chart.spec!.aggregationStep).toBeUndefined();
    await select.setValue('P1Y');
    expect(chart.spec!.aggregationStep).toBe('P1Y');
    expect(aggregation.get('svg text').text()).toBe('Y');
    expect(select.attributes('title')).toContain('Mean: Annual');
    expect(select.attributes('aria-label')).toContain('Mean: Annual');
    expect(aggregation.find('.native-data').exists()).toBe(false);
    expect(aggregation.get('svg').classes()).not.toContain('native');
    expect(aggregation.classes()).toContain('active');
    expect(chart.spec!.scales).toEqual([{ key: 'mol', label: 'mol' }]);
    await select.setValue('PT6H');
    expect(chart.spec!.aggregationStep).toBe('PT6H');
    expect(aggregation.get('svg text').text()).toBe('6h');
    await select.setValue('');
    expect(chart.spec!.aggregationStep).toBeUndefined();
    expect(aggregation.find('svg text').exists()).toBe(false);
    expect(aggregation.find('.native-data').exists()).toBe(true);
    expect(aggregation.classes()).not.toContain('active');
    await select.setValue('PT6H');
    expect(chart.spec!.aggregationStep).toBe('PT6H');
    await wrapper.setProps({ aggregationLevels: [] });
    expect(chart.spec!.aggregationStep).toBeUndefined();
    expect(wrapper.find('.aggregation-control').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('identifies default and custom aggregation units in the compact icon', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const levels = [
    ['P1Y', 'Y'], ['P1M', 'M'], ['P1D', 'D'], ['PT6H', '6h'], ['PT3H', '3h'], ['PT1H', '1h'],
    ['P3M', '3M'], ['PT1M', '1min'], ['PT30S', '30s'], ['PT0.1S', '100ms'],
  ];
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds: [0, 86400000], range: [0, 86400000],
    aggregationLevels: levels.map(([step]) => ({ step: step!, label: step! })),
  } });
  try {
    await flushPromises();
    const chart = charts[0]!;
    chart.listener?.({ ...renderChart(chart.spec!, []), availableAggregationSteps: levels.map(([step]) => step!) });
    await flushPromises();
    const aggregation = wrapper.get('.aggregation-control');
    for (const [step, symbol] of levels) {
      await aggregation.get('select').setValue(step);
      expect(chart.spec!.aggregationStep).toBe(step);
      expect(aggregation.get('svg text').text()).toBe(symbol);
    }
    await aggregation.get('select').setValue('');
    expect(aggregation.find('svg text').exists()).toBe(false);
    expect(aggregation.find('.native-data').exists()).toBe(true);
  } finally { wrapper.unmount(); }
});

it('shows working dots until aggregation finishes, including returning to native and errors', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds: [0, 86400000], range: [0, 86400000],
  } });
  try {
    await flushPromises();
    const chart = charts[0]!;
    const deliver = async (extra: Partial<ChartFrame> = {}) => {
      chart.listener?.({ ...renderChart(chart.spec!, []), availableAggregationSteps: ['P1Y', 'P1M'], ...extra });
      await flushPromises();
    };
    const expectWorking = (working: boolean) => {
      expect(wrapper.find('.loading-dots').exists()).toBe(working);
      expect(wrapper.get('.series-chart').attributes('aria-busy')).toBe(working ? 'true' : undefined);
    };
    expectWorking(true);
    await deliver();
    expectWorking(false);
    const updates = chart.updates;
    chart.working?.();
    await flushPromises();
    expectWorking(true);
    expect(chart.updates).toBe(updates);
    await deliver();
    expectWorking(false);
    await wrapper.get('.aggregation-select').setValue('P1Y');
    expectWorking(true);
    await wrapper.get('.aggregation-select').setValue('P1M');
    expectWorking(true);
    await deliver({ aggregationStep: 'P1M', pending: true });
    expectWorking(true);
    await deliver({ aggregationStep: 'P1M' });
    expectWorking(false);
    await wrapper.get('.aggregation-select').setValue('');
    expectWorking(true);
    await deliver();
    expectWorking(false);
    await wrapper.get('.aggregation-select').setValue('P1Y');
    expectWorking(true);
    await deliver({ aggregationError: 'Aggregation unavailable' });
    expectWorking(false);
    expect(wrapper.get('[role="alert"]').text()).toBe('Aggregation unavailable');
  } finally { wrapper.unmount(); }
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
});
afterEach(() => vi.unstubAllGlobals());

it.each([
  { step: 'P1M', offset: 0, endLabel: false, withMap: false },
  { step: 'P1M', offset: 0, endLabel: false, withMap: true },
  { step: 'PT1H', offset: 120, endLabel: true, withMap: false },
  { step: 'PT1H', offset: 120, endLabel: true, withMap: true },
])('highlights only the containing $step interval (map=$withMap, end-labelled=$endLabel)', async ({ step, offset, endLabel, withMap }) => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const axis = regularTimeAxis({ origin: Date.UTC(2020, 0, 1) - offset * 60000, step, timezoneOffsetMinutes: offset }, 3);
  const bounds = [axis.bounds!.start[0]!, axis.bounds!.end[2]!] as const;
  const firstMiddle = (axis.bounds!.start[0]! + axis.bounds!.end[0]!) / 2;
  const timeProps = (time: number) => withMap ? { mapTime: time } : { cursorTime: time };
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds, range: bounds, drawingMode: 'columns',
    rasterYears: withMap ? [2019, 2020] : undefined, ...timeProps(firstMiddle),
  } });
  try {
    await flushPromises();
    const frame = renderChart(charts[0]!.spec!, [{
      id: 'a', color: '#123456', scale: 'mol', segments: [{
        time: endLabel ? axis.bounds!.end : axis.values, bounds: axis.bounds, values: [1, 2, 3], timezoneOffsetMinutes: offset,
      }],
    }]);
    charts[0]!.listener?.(frame);
    await flushPromises();
    const expectSelected = (index: number) => {
      expect(wrapper.findAll('.selected-column')).toHaveLength(1);
      expect(Number(wrapper.get('.selected-column').attributes('x'))).toBe(frame.columns![index]!.x);
      expect(wrapper.findAll('.annual-target').map(target => target.attributes('aria-pressed')))
        .toEqual([0, 1, 2].map(at => String(at === index)));
    };
    expectSelected(0);
    await wrapper.setProps(timeProps(axis.bounds!.end[0]!));
    expectSelected(1);
    await wrapper.setProps(timeProps(axis.bounds!.end[2]!));
    expect(wrapper.findAll('.selected-column')).toHaveLength(0);
    expect(wrapper.findAll('.annual-target').every(target => target.attributes('aria-pressed') === 'false')).toBe(true);
  } finally { wrapper.unmount(); }
});

it('inserts worker frames, synchronizes wheel zoom, drag pan and cursors, and probes values', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts, render } = fakeClient();
  const initial = [Date.UTC(2020, 0, 1), Date.UTC(2020, 3, 1)] as const;
  const wrapper = mount(defineComponent({
    components: { TimeSeriesChart },
    setup: () => ({ range: ref(initial), bounds: initial, cursor: ref<number>(), client, series: [layer('a')] }),
    template: '<TimeSeriesChart v-for="index in 2" :key="index" v-model:range="range" v-model:cursor-time="cursor" :client="client" :bounds="bounds" :series="series" :variable="{ name: \'flux\' }" />',
  }));
  try {
    await flushPromises();
    expect(charts.map(chart => chart.spec?.range)).toEqual([initial, initial]);
    render();
    await flushPromises();
    expect(wrapper.findAll('.plot-svg svg')).toHaveLength(2);
    const toggle = wrapper.get('.chart-toggle');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect((wrapper.get('.chart-content').element as HTMLElement).style.display).toBe('none');
    await toggle.trigger('click');
    const { plot } = renderChart(charts[0]!.spec!, []);
    const hit = wrapper.get('.hit').element;
    const pointer = (type: string, x: number) => hit.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: plot.left + x }));
    hit.dispatchEvent(new WheelEvent('wheel', { bubbles: true, cancelable: true, ctrlKey: true, deltaY: -Math.log(2) / 0.002, clientX: plot.left + plot.width / 2 }));
    await flushPromises();
    const span = initial[1] - initial[0];
    for (const chart of charts) expect(chart.spec!.range).toEqual([initial[0] + span / 4, initial[1] - span / 4]);
    // Pan from the live range even while the previous worker frame is still displayed.
    pointer('pointerdown', plot.width / 4);
    pointer('pointermove', plot.width / 2);
    pointer('pointerup', plot.width / 2);
    await flushPromises();
    const zoomed = [initial[0] + span / 8, initial[0] + span * 5 / 8];
    for (const chart of charts) expect(chart.spec!.range.map(Math.round)).toEqual(zoomed.map(Math.round));
    expect(wrapper.find('.selection').exists()).toBe(false);
    for (const section of wrapper.findAll('.series-chart')) expect(Number(section.attributes('data-range-end'))).toBeCloseTo(zoomed[1]!);
    render();
    await flushPromises();
    pointer('pointermove', plot.width / 2);
    await new Promise(resolve => setTimeout(resolve, 5));
    await flushPromises();
    const sections = wrapper.findAll('.series-chart');
    expect(Number(sections[0]!.attributes('data-cursor-time'))).toBeCloseTo(zoomed[0]! + (zoomed[1]! - zoomed[0]!) / 2);
    expect(sections[1]!.attributes('data-cursor-time')).toBe(sections[0]!.attributes('data-cursor-time'));
    expect(charts.every(chart => chart.probes.length > 0)).toBe(true);
    expect(wrapper.findAll('.cursor-point')).toHaveLength(2);
    expect(sections[0]!.get('output').text()).toContain('1.5 mol');
    expect(sections[0]!.get('output').text()).toContain('QC: 0');
    // Only the hovered chart floats a readout, although both charts share the cursor.
    const tooltips = document.body.querySelectorAll('.chart-tooltip');
    expect(tooltips).toHaveLength(1);
    expect(tooltips[0]!.textContent).toContain('1.5');
    expect(tooltips[0]!.textContent).toContain('QC: 0');
    expect(wrapper.text()).not.toContain('samples');
    hit.dispatchEvent(new MouseEvent('pointerleave', { bubbles: true }));
    await flushPromises();
    expect(document.body.querySelector('.chart-tooltip')).toBeNull();
    hit.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    await flushPromises();
    expect(charts[1]!.spec!.range).toEqual(initial);
  } finally { wrapper.unmount(); }
  expect(charts.every(chart => chart.disposed)).toBe(true);
});

it('pinch-zooms at the pointer (Ctrl+wheel or Safari gestures), pans with horizontal scrolling, leaves vertical scrolling to the page and preserves the span at both bounds', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts, render } = fakeClient();
  const range = ref<readonly [number, number]>([0, 10000]);
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds: [0, 10000], range: range.value,
    'onUpdate:range': value => { range.value = value; void wrapper.setProps({ range: value }); },
  } });
  try {
    await flushPromises();
    render();
    await flushPromises();
    const { plot } = renderChart(charts[0]!.spec!, []);
    const wheel = async (options: WheelEventInit) => {
      const event = new WheelEvent('wheel', { bubbles: true, cancelable: true, clientX: plot.left + plot.width / 4, ...options });
      wrapper.get('.hit').element.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
      await flushPromises();
    };
    const feedback = wrapper.getComponent(RangeBoundaryFeedback);
    expect(wrapper.get('.plot').element.firstElementChild).toBe(wrapper.get('.plot-grid').element);
    expect(wrapper.get('.plot-grid').element.nextElementSibling).toBe(feedback.element);
    expect(feedback.element.nextElementSibling).toBe(wrapper.get('.plot-svg').element);
    expect(wrapper.get('.plot-grid .grid').attributes('d')).toBe(renderChart(charts[0]!.spec!, []).gridPath);
    expect(wrapper.get('.plot-grid .grid').attributes('d')).not.toBe('');
    expect(feedback.props('pulses')).toEqual([0, 0]);
    await wheel({ deltaY: -Math.log(2) / 0.002, ctrlKey: true });
    expect(range.value).toEqual([1250, 6250]);
    await wheel({ deltaX: plot.width / 4 });
    expect(range.value).toEqual([2500, 7500]);
    await wheel({ deltaY: plot.width / 4, shiftKey: true });
    expect(range.value).toEqual([3750, 8750]);
    expect(feedback.props('pulses')).toEqual([0, 0]);
    await wheel({ deltaX: 10000 });
    expect(range.value).toEqual([5000, 10000]);
    expect(feedback.props('pulses')).toEqual([0, 1]);
    const endPulse = wrapper.get('.boundary-end').element;
    await wheel({ deltaX: 10000 });
    expect(wrapper.get('.boundary-end').element).toBe(endPulse);
    await wheel({ deltaX: -10000 });
    expect(range.value).toEqual([0, 5000]);
    expect(feedback.props('pulses')).toEqual([1, 1]);
    await wheel({ deltaX: 1, deltaMode: 2 });
    expect(range.value).toEqual([5000, 10000]);
    await wheel({ deltaY: 10000, ctrlKey: true });
    expect(range.value).toEqual([0, 10000]);
    expect(feedback.props('pulses')).toEqual([2, 2]);
    for (let index = 0; index < 8; index++) await wheel({ deltaY: -10000, deltaMode: 1, ctrlKey: true });
    // Without displayed samples, zooming in stops at 1/1000 of the full range rather than collapsing towards zero.
    expect(range.value[1] - range.value[0]).toBe(10);
    expect(range.value.every(Number.isInteger)).toBe(true);
    await wrapper.get('[aria-label="Reset zoom"]').trigger('click');
    expect(range.value).toEqual([0, 10000]);
    // With samples, it stops at two of the finest displayed sample intervals (here 10000 / 50 = 200 ms), and reports it.
    charts[0]!.listener!({ ...renderChart(charts[0]!.spec!, []), samples: 50 });
    await flushPromises();
    expect(wrapper.emitted('minimumSpan')?.at(-1)).toEqual([400]);
    for (let index = 0; index < 8; index++) await wheel({ deltaY: -10000, deltaMode: 1, ctrlKey: true });
    expect(range.value[1] - range.value[0]).toBe(400);
    await wrapper.get('[aria-label="Reset zoom"]').trigger('click');
    expect(range.value).toEqual([0, 10000]);
    // A trackpad pinch (small Ctrl+wheel deltas) zooms proportionally: Δy = −100·ln 2 in total halves the span.
    for (let index = 0; index < 10; index++) await wheel({ deltaY: -10 * Math.log(2), ctrlKey: true });
    expect(Math.abs(range.value[0] - 1250)).toBeLessThanOrEqual(5);
    expect(Math.abs(range.value[1] - range.value[0] - 5000)).toBeLessThanOrEqual(5);
    await wrapper.get('[aria-label="Reset zoom"]').trigger('click');
    expect(range.value).toEqual([0, 10000]);
    // The mouse wheel zooms time like Ctrl+wheel: a notch of Δy = −ln 2 / 0.002 halves the span around the pointer.
    await wheel({ deltaY: -Math.log(2) / 0.002 });
    expect(range.value).toEqual([1250, 6250]);
    await wrapper.get('[aria-label="Reset zoom"]').trigger('click');
    // Vertical two-finger trackpad scrolling zooms too. The gesture's axis is decided after 6px of travel (the first,
    // partly sideways deltas do nothing yet) and kept, so later sideways deltas still zoom instead of panning.
    await wheel({ deltaY: 2000, ctrlKey: true });
    await wheel({ deltaX: 3, deltaY: -2 });
    expect(range.value).toEqual([0, 10000]);
    await wheel({ deltaX: 1, deltaY: -4 });
    await wheel({ deltaX: 30, deltaY: -1 });
    const duration = 10000 * Math.exp(-0.01);
    expect(Math.abs(range.value[1] - range.value[0] - duration)).toBeLessThanOrEqual(2);
    expect(Math.abs(range.value[0] - (10000 - duration) / 4)).toBeLessThanOrEqual(2);
    await wrapper.get('[aria-label="Reset zoom"]').trigger('click');
    expect(range.value).toEqual([0, 10000]);
    // Safari trackpad pinches arrive as gesture events with a cumulative scale.
    const gesture = (type: string, scale: number) => {
      const event = Object.assign(new Event(type, { bubbles: true, cancelable: true }), { scale, clientX: plot.left + plot.width / 4 });
      wrapper.get('.plot-overlay').element.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    };
    gesture('gesturestart', 1);
    gesture('gesturechange', 2);
    await flushPromises();
    expect(range.value).toEqual([1250, 6250]);
    gesture('gesturechange', 4);
    await flushPromises();
    expect(range.value).toEqual([1875, 4375]);
    gesture('gestureend', 4);

    // Wheel, pinch, drag, and dblclick in the axis margins (left y-axis, right margin, bottom x-axis) do not intercept
    // scrolling or alter the zoomed time range.
    const hostEl = wrapper.get('.plot').element as HTMLDivElement;
    vi.spyOn(hostEl, 'getBoundingClientRect').mockReturnValue({
      x: 0, y: 0, left: 0, top: 0, right: 300, bottom: 260, width: 300, height: 260, toJSON: () => ({}),
    });
    const overlayEl = wrapper.get('.plot-overlay').element;
    for (const [cx, cy] of [
      [plot.left - 10, plot.top + 40],                 // left y-axis margin
      [plot.left + plot.width + 4, plot.top + 40],     // right axis margin
      [plot.left + 40, plot.top + plot.height + 10],   // bottom x-axis tick margin
    ] as const) {
      const axisWheel = new WheelEvent('wheel', { bubbles: true, cancelable: true, deltaY: -120, clientX: cx, clientY: cy });
      overlayEl.dispatchEvent(axisWheel);
      expect(axisWheel.defaultPrevented).toBe(false);

      const axisPinch = Object.assign(new Event('gesturestart', { bubbles: true, cancelable: true }), { scale: 2, clientX: cx, clientY: cy });
      overlayEl.dispatchEvent(axisPinch);
      expect(axisPinch.defaultPrevented).toBe(false);

      overlayEl.dispatchEvent(new MouseEvent('dblclick', { bubbles: true, cancelable: true, clientX: cx, clientY: cy }));
    }
    await flushPromises();
    expect(range.value).toEqual([1875, 4375]);
  } finally { wrapper.unmount(); }
});

it('pinches and drags horizontally with captured touch pointers, rebases after lifting, and cleans up cancellation', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts, render } = fakeClient();
  const range = ref<readonly [number, number]>([0, 10000]);
  const wrapper = mount(TimeSeriesChart, { props: {
    client, variable: { name: 'flux' }, series: [layer('a')], bounds: [0, 10000], range: range.value,
    'onUpdate:range': value => { range.value = value; void wrapper.setProps({ range: value }); },
  } });
  try {
    await flushPromises();
    render();
    await flushPromises();
    const { plot } = renderChart(charts[0]!.spec!, []);
    const overlay = wrapper.get('.plot-overlay');
    const feedback = wrapper.getComponent(RangeBoundaryFeedback);
    const capture = vi.fn();
    Object.assign(overlay.element, { setPointerCapture: capture });
    const pointer = async (type: string, id: number, fraction: number, y = 0) => {
      const event = new MouseEvent(type, { bubbles: true, button: 0, clientX: plot.left + plot.width * fraction, clientY: y });
      Object.defineProperties(event, { pointerId: { value: id }, pointerType: { value: 'touch' } });
      overlay.element.dispatchEvent(event);
      await flushPromises();
    };
    await pointer('pointerdown', 1, 0.25);
    await pointer('pointerdown', 2, 0.75);
    expect(capture.mock.calls).toEqual([[1], [2]]);
    await pointer('pointermove', 1, 0);
    await pointer('pointermove', 2, 1);
    expect(range.value).toEqual([2500, 7500]);
    expect(feedback.props('pulses')).toEqual([0, 0]);
    expect(overlay.classes()).toContain('panning');
    expect(wrapper.find('.selection').exists()).toBe(false);
    await pointer('pointerup', 2, 1);
    await pointer('pointermove', 1, 0.25);
    expect(range.value).toEqual([1250, 6250]);
    await pointer('pointermove', 1, 2);
    expect(range.value).toEqual([0, 5000]);
    expect(feedback.props('pulses')).toEqual([1, 0]);
    await pointer('pointermove', 1, -2);
    expect(range.value).toEqual([5000, 10000]);
    expect(feedback.props('pulses')).toEqual([1, 1]);
    await pointer('pointercancel', 1, -2);
    expect(overlay.classes()).not.toContain('panning');
    await pointer('pointermove', 1, 0.5);
    expect(range.value).toEqual([5000, 10000]);
    await pointer('pointerdown', 3, 0.5);
    await pointer('pointermove', 3, 0.5, 100);
    expect(range.value).toEqual([5000, 10000]);
    await pointer('lostpointercapture', 3, 0.5);
    await pointer('pointermove', 3, 0);
    expect(range.value).toEqual([5000, 10000]);
    await wrapper.get('[aria-label="Reset zoom"]').trigger('click');
    await pointer('pointerdown', 4, 0.25);
    await pointer('pointerdown', 5, 0.75);
    await pointer('pointermove', 4, 0.4);
    expect(range.value).toEqual([0, 10000]);
    expect(feedback.props('pulses')).toEqual([2, 2]);
    await pointer('pointerup', 4, 0.4);
    await pointer('pointerup', 5, 0.75);
  } finally { wrapper.unmount(); }
});

it('updates sample dots during continuous movement and coalesces delayed probes without reviving stale cursors', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const replies: (() => void)[] = [];
  const { client, charts, render } = fakeClient(time => new Promise(resolve => {
    replies.push(() => resolve({ time, layers: [{ id: 'first', value: time, quality: {}, y: time / 100 }] }));
  }));
  const bounds = [0, 10000] as const;
  const series = [layer('first')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds, range: bounds } });
  try {
    render();
    await wrapper.setProps({ cursorTime: 1000 });
    const { plot } = renderChart(charts[0]!.spec!, []);
    for (const time of [2000, 3000, 4000]) {
      await wrapper.setProps({ cursorTime: time - 500 });
      await wrapper.setProps({ cursorTime: time });
      expect(charts[0]!.probes.at(-1)).toBe(time - 1000);
      replies.shift()!();
      await flushPromises();
      expect(Number(wrapper.get('.cursor-point').attributes('cx'))).toBeCloseTo(plot.left + plot.width * (time - 1000) / 10000);
      expect(Number(wrapper.get('.cursor-point').attributes('cy'))).toBe((time - 1000) / 100);
      expect(charts[0]!.probes.at(-1)).toBe(time);
      expect(replies).toHaveLength(1);
    }
    expect(charts[0]!.probes).toEqual([1000, 2000, 3000, 4000]);
    await wrapper.setProps({ cursorTime: undefined });
    expect(wrapper.find('.cursor-point').exists()).toBe(false);
    replies.shift()!();
    await flushPromises();
    expect(wrapper.find('.cursor-point').exists()).toBe(false);
    await wrapper.setProps({ cursorTime: 5000 });
    await wrapper.setProps({ range: [0, 8000] });
    render();
    replies.shift()!();
    await flushPromises();
    expect(wrapper.find('.cursor-point').exists()).toBe(false);
    replies.shift()!();
    await flushPromises();
    expect(wrapper.find('.cursor-point').exists()).toBe(true);
    await wrapper.setProps({ cursorTime: 6000 });
    await wrapper.setProps({ cursorTime: 7000 });
  } finally { wrapper.unmount(); }
  const requests = charts[0]!.probes.length;
  replies.shift()!();
  await flushPromises();
  expect(charts[0]!.probes).toHaveLength(requests);
  expect(replies).toHaveLength(0);
});

it('selects raster years from annual columns without zooming, rejects unavailable years and suppresses clicks after panning', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const bounds = [Date.UTC(2019, 0, 1), Date.UTC(2023, 0, 1)] as const;
  const series = [layer('annual')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds, range: bounds, drawingMode: 'columns', rasterYears: [2019, 2020, 2021], mapTime: Date.UTC(2020, 0, 1) } });
  try {
    await flushPromises();
    const frame = renderChart(charts[0]!.spec!, [{ id: 'annual', color: '#2166ac', scale: 'mol', annual: true, segments: [{ time: Float64Array.from([2019, 2020, 2021, 2022].map(year => Date.UTC(year, 0, 1))), values: [-2, 3, -4, 5] }] }]);
    charts[0]!.listener!(frame);
    await flushPromises();
    const targets = wrapper.findAll('.annual-target');
    expect(targets).toHaveLength(4);
    expect(wrapper.findAll('.series-column')).toHaveLength(4);
    expect(targets[1]!.attributes('aria-pressed')).toBe('true');
    expect(wrapper.findAll('.selected-column')).toHaveLength(1);
    await targets[0]!.trigger('click');
    expect(wrapper.emitted('selectYear')).toEqual([[2019]]);
    expect(wrapper.emitted('update:range')).toBeUndefined();
    // Pointer capture retargets a real tap's click to the stable overlay.
    targets[0]!.element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    wrapper.get('.plot-overlay').element.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0 }));
    await wrapper.get('.plot-overlay').trigger('click');
    expect(wrapper.emitted('selectYear')).toEqual([[2019], [2019]]);
    await targets[0]!.trigger('keydown', { key: 'ArrowRight' });
    await targets[2]!.trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('selectYear')).toEqual([[2019], [2019], [2020], [2021]]);
    expect(targets[3]!.attributes('aria-disabled')).toBe('true');
    await targets[3]!.trigger('click');
    expect(wrapper.emitted('selectYear')).toHaveLength(4);
    await wrapper.setProps({ range: [Date.UTC(2020, 0, 1), Date.UTC(2022, 0, 1)] });
    const target = targets[1]!.element;
    for (const [type, offset] of [['pointerdown', 30], ['pointermove', 80], ['pointerup', 80]] as const) target.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: frame.plot.left + offset }));
    await targets[1]!.trigger('click');
    expect(wrapper.emitted('update:range')).toHaveLength(1);
    expect(wrapper.emitted('selectYear')).toHaveLength(4);
  } finally { wrapper.unmount(); }
});

it('offers an information button only with an info slot, opening the host panel below the header and closing back to the button', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client } = fakeClient();
  const series = [layer('first')];
  const props = { client, variable: series[0]!.definition, series, bounds: [0, 10] as const, range: [0, 10] as const, infoLabel: 'Layer information' };
  const plain = mount(TimeSeriesChart, { props });
  try { await flushPromises(); expect(plain.find('.chart-info-button').exists()).toBe(false); } finally { plain.unmount(); }
  const wrapper = mount(TimeSeriesChart, { props, slots: { info: '<template #info="{ close }"><section class="host-panel"><button class="host-close" @click="close">x</button></section></template>' }, attachTo: document.body });
  try {
    await flushPromises();
    const button = wrapper.get('.chart-info-button');
    expect(button.attributes('aria-label')).toBe('Layer information');
    expect(button.attributes('aria-expanded')).toBe('false');
    await button.trigger('click');
    expect(button.attributes('aria-expanded')).toBe('true');
    // Floats freely (teleported to the page), not inside the chart.
    expect(wrapper.find('.host-panel').exists()).toBe(false);
    expect(document.body.querySelector('.chart-info .host-panel')).not.toBeNull();
    (document.body.querySelector('.host-close') as HTMLButtonElement).click();
    await flushPromises();
    expect(document.body.querySelector('.host-panel')).toBeNull();
    expect(document.activeElement).toBe(button.element);
  } finally { wrapper.unmount(); }
});
it('shows a host disclaimer above the plot as a note', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client } = fakeClient();
  const series = [layer('first')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds: [0, 10] as const, range: [0, 10] as const, notice: 'Computed on the fly.' } });
  try {
    await flushPromises();
    expect(wrapper.get('.chart-notice[role="note"]').text()).toBe('Computed on the fly.');
    await wrapper.setProps({ notice: undefined });
    expect(wrapper.find('.chart-notice').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('marks today with a line and calendar-check icon only while it is within the chart range', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, render } = fakeClient();
  const today = Date.now();
  const bounds = [today - 1e10, today + 3e10] as const;
  const series = [layer('first')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds, range: bounds } });
  try {
    await flushPromises();
    render();
    await flushPromises();
    const marker = wrapper.get('.today-marker');
    expect(marker.find('.lucide-calendar-check').exists()).toBe(true);
    expect(marker.find('title').text()).toMatch(/^Today: /);
    const x = Number(marker.get('line').attributes('x1'));
    expect(Number.isFinite(x)).toBe(true);
    await wrapper.setProps({ range: [bounds[0], today - 1e9] });
    render();
    await flushPromises();
    expect(wrapper.find('.today-marker').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('shows a separate map-time line and icon without reloading the chart or moving its hover cursor', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts, render } = fakeClient();
  const bounds = [0, 10000] as const;
  const series = [layer('first')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds, range: bounds, mapTime: 2500 } });
  try {
    await flushPromises();
    render();
    await flushPromises();
    const { plot } = renderChart(charts[0]!.spec!, []);
    expect(Number(wrapper.get('.map-time-marker line').attributes('x1'))).toBeCloseTo(plot.left + plot.width / 4);
    expect(wrapper.get('.map-time-marker line').attributes('stroke-dasharray')).toBe('5 4');
    expect(wrapper.find('.map-time-marker .lucide-map').exists()).toBe(true);
    charts[0]!.listener!({ ...renderChart(charts[0]!.spec!, []), samples: 1234567 });
    await flushPromises();
    expect(wrapper.get('.plot').attributes('aria-label')).toContain('1\u202f234\u202f567 samples');
    expect(wrapper.get('output').text()).not.toContain('samples');
    const updates = charts[0]!.updates;
    await wrapper.setProps({ mapTime: 7500, cursorTime: 1000 });
    await flushPromises();
    expect(Number(wrapper.get('.map-time-marker line').attributes('x1'))).toBeCloseTo(plot.left + plot.width * 0.75);
    expect(Number(wrapper.get('.cursor').attributes('x1'))).toBeCloseTo(plot.left + plot.width * 0.1);
    expect(charts[0]!.updates).toBe(updates);
    await wrapper.setProps({ mapTime: 10000 });
    expect(wrapper.find('.map-time-marker line').exists()).toBe(false);
    expect(wrapper.find('.map-time-marker .lucide-map').exists()).toBe(true);
    expect(wrapper.find('.map-time-outside').exists()).toBe(true);
    await wrapper.setProps({ mapTime: undefined });
    expect(wrapper.find('.map-time-marker').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('formats unit labels and cursor readouts without merging raw unit scale identities', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts, render } = fakeClient();
  const bounds = [0, 3600000] as const;
  const series = [layer('first', 'mol m-2 year-1'), layer('second', 'mol / (m² year)')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds, range: bounds } });
  try {
    await flushPromises();
    expect(charts[0]!.spec!.scales).toEqual([
      { key: 'mol m-2 year-1', label: 'mol m⁻² year⁻¹' },
      { key: 'mol / (m² year)', label: 'mol m⁻² year⁻¹' },
    ]);
    expect(wrapper.get('header').text()).toContain('mol m⁻² year⁻¹');
    expect(wrapper.findAll('.series-legend li').every(entry => entry.text().includes('mol m⁻² year⁻¹'))).toBe(true);
    render();
    await wrapper.setProps({ cursorTime: 1000 });
    await flushPromises();
    expect(wrapper.get('output').text()).toContain('1.5 mol m⁻² year⁻¹');
    expect(series[0]!.definition.metadata?.unit).toBe('mol m-2 year-1');
  } finally { wrapper.unmount(); }
});

it.each([false, true])('keeps legends below plots and only re-renders when the chart specification changes (dark %s)', async dark => {
  vi.stubGlobal('matchMedia', () => ({ matches: dark, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const bounds = [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 2)] as const;
  const series = [layer('first'), layer('second', 'mmol')];
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: series[0]!.definition, series, bounds, range: bounds } });
  try {
    await flushPromises();
    expect(wrapper.get('.plot').element.nextElementSibling).toBe(wrapper.get('.series-legend').element);
    expect(wrapper.findAll('.series-legend li').map(entry => entry.text())).toEqual(['first station: flux (mol)', 'second station: flux (mmol)']);
    expect(charts[0]!.spec!.scales.map(scale => scale.key)).toEqual(['mol', 'mmol']);
    expect(charts[0]!.spec!.layers.map(layer => layer.color)).toEqual([layerColor('first', dark), layerColor('second', dark)]);
    const expectedStyle = document.createElement('span').style;
    expectedStyle.backgroundColor = layerColor('first', dark);
    expect((wrapper.get('.series-swatch').element as HTMLElement).style.backgroundColor).toBe(expectedStyle.backgroundColor);
    const updates = charts[0]!.updates;
    await wrapper.setProps({ series: series.map(entry => ({ ...entry })) });
    await flushPromises();
    expect(charts[0]!.updates).toBe(updates);
    await wrapper.setProps({ series: series.slice(0, 1) });
    await flushPromises();
    expect(charts[0]!.updates).toBe(updates + 1);
    expect(wrapper.findAll('.series-legend li').map(entry => entry.text())).toEqual(['first station']);
    await wrapper.setProps({ series: [{ ...series[0]!, sourceTitle: '' }] });
    expect(wrapper.get('.series-legend li').text()).toBe('first');
    expect(charts).toHaveLength(1);
    await wrapper.setProps({ loading: true, loadingLabel: 'Ladataan...' });
    expect(wrapper.get('.series-chart').attributes('aria-busy')).toBe('true');
    expect(wrapper.get('.loading[role="status"]').text()).toBe('Ladataan...');
    expect(wrapper.findAll('.loading-dots circle')).toHaveLength(3);
    const updatesWhileLoading = charts[0]!.updates;
    await wrapper.setProps({ loading: false });
    charts[0]!.listener!({ ...renderChart(charts[0]!.spec!, []), pending: true });
    await flushPromises();
    expect(wrapper.find('.loading').exists()).toBe(true);
    charts[0]!.listener!({ ...renderChart(charts[0]!.spec!, []), pending: false });
    await flushPromises();
    expect(wrapper.find('.loading').exists()).toBe(false);
    expect(wrapper.get('.series-chart').attributes('aria-busy')).toBeUndefined();
    expect(charts[0]!.updates).toBe(updatesWhileLoading);
  } finally { wrapper.unmount(); }
});

it('shows a collapsed icon-only uncertainty display control and formats probe readouts across uncertainty formats A–D', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient(async time => ({
    time,
    layers: [{ id: 'a', value: 1.23456, uncertainty: 0.1234, uncertaintyComponents: { u_ran: 0.0996, u_sys: 0.0728 }, quality: {}, y: 40 }],
  }));
  const bounds = [0, 10000] as const;
  const wrapper = mount(TimeSeriesChart, { props: { client, variable: { name: 'ch4' }, series: [layer('a', 'ppb')], bounds, range: bounds } });
  try {
    charts[0]!.listener!({ ...renderChart(charts[0]!.spec!, []), hasUncertainty: true, uncertaintyMode: 'band' });
    await flushPromises();
    const control = wrapper.get('.uncertainty-control');
    expect(control.attributes('data-uncertainty-display')).toBe('band');
    expect(control.classes()).not.toContain('active');
    const select = wrapper.get('[data-uncertainty-mode]');
    expect(select.attributes('aria-label')).toBe('Uncertainty display: Auto (band or error bars)');
    await select.setValue('bars');
    expect(control.attributes('data-uncertainty-display')).toBe('bars');
    expect(control.classes()).toContain('active');
    expect(select.attributes('aria-label')).toBe('Uncertainty display: Error bars (±1σ)');
    await select.setValue('hidden');
    expect(control.attributes('data-uncertainty-display')).toBe('hidden');
    expect(control.classes()).toContain('active');
    await wrapper.setProps({ cursorTime: 5000 });
    await flushPromises();
    // Default Option A ('separate')
    const readoutA = wrapper.get('output').text();
    expect(readoutA).toContain('1.23 ppb (u = 0.12 ppb)');
    expect(readoutA).toContain('u_ran: 0.10 ppb');
    expect(readoutA).toContain('u_sys: 0.073 ppb');
    // Option B ('parenthetical')
    await wrapper.setProps({ uncertaintyFormat: 'parenthetical' });
    await flushPromises();
    expect(wrapper.get('output').text()).toContain('1.23(12) ppb');
    // Option C ('plus-minus-1sigma')
    await wrapper.setProps({ uncertaintyFormat: 'plus-minus-1sigma' });
    await flushPromises();
    expect(wrapper.get('output').text()).toContain('(1.23 ± 0.12) ppb (1σ)');
    // Option D ('expanded-2sigma') updates both readout and chart coverage factor
    await wrapper.setProps({ uncertaintyFormat: 'expanded-2sigma' });
    expect(charts[0]!.spec?.uncertaintyCoverageFactor).toBe(2);
    charts[0]!.listener!({ ...renderChart(charts[0]!.spec!, []), hasUncertainty: true, uncertaintyMode: 'hidden' });
    await flushPromises();
    expect(wrapper.get('output').text()).toContain('(1.23 ± 0.25) ppb (2σ)');
    expect(wrapper.get('output').text()).toContain('u_ran: 0.20 ppb');
  } finally { wrapper.unmount(); }
});

it('labels differing, subset-combined, and all-series descriptions under the legend while keeping per-legend-item info buttons', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client } = fakeClient();
  const sharedSource = { text: 'ICOS atmospheric methane network.', baseHref: 'https://example.org/icos.json' };
  const sodankylaDesc = { text: 'Sodankylä tall tower at [100 m](./tower).' };
  const pallasDesc = { text: 'Pallas Sammaltunturi fell station.' };

  const s1: ChartLayer = {
    ...layer('s1', 'ppbv'),
    sourceTitle: 'Sodankylä',
    variable: 'ch4',
    baseHref: 'https://example.org/sodankyla/item.json',
    descriptions: [sharedSource, sodankylaDesc],
  };
  const s1Trend: ChartLayer = {
    ...layer('t1', 'ppbv'),
    computed: true,
    sourceTitle: 'DLM trend level',
    variable: 'DLM trend level',
    baseHref: 'https://example.org/sodankyla/item.json',
    descriptions: [sharedSource, sodankylaDesc],
  };
  const s2: ChartLayer = {
    ...layer('s2', 'ppbv'),
    sourceTitle: 'Pallas',
    variable: 'ch4',
    baseHref: 'https://example.org/pallas/item.json',
    descriptions: [sharedSource, pallasDesc],
  };

  const wrapper = mount(TimeSeriesChart, {
    attachTo: document.body,
    props: {
      client,
      variable: s1.definition,
      series: [s1, s1Trend, s2],
      chartTitle: 'dry_atmosphere_mole_fraction_of_methane',
      chartDescriptions: [{ text: 'Custom Observatory service note.', scope: 'all' }],
      bounds: [0, 100],
      range: [0, 100],
      infoLabel: 'Layer information',
    },
    slots: {
      info: '<template #info="{ layer, close }"><section class="host-panel" :data-inspected="layer?.id"><button class="host-close" @click="close">x</button></section></template>',
    },
  });

  try {
    await flushPromises();
    const groups = wrapper.findAll('.description-group');
    // 3 groups: All series (custom service note + shared ICOS description), combined [Sodankylä: ch4, DLM trend level], and [Pallas: ch4]
    expect(groups).toHaveLength(3);
    expect(groups[0]!.get('.description-group-label').text()).toBe('All series');
    expect(groups[0]!.get('.description-group-body').text()).toContain('Custom Observatory service note.');
    expect(groups[0]!.get('.description-group-body').text()).toContain('ICOS atmospheric methane network.');

    expect(groups[1]!.get('.description-group-label').text()).toBe('Sodankylä: ch4, DLM trend level');
    expect(groups[1]!.get('.description-group-body').text()).toContain('Sodankylä tall tower at 100 m.');
    expect(groups[1]!.get('a').attributes('href')).toBe('https://example.org/sodankyla/tower');

    expect(groups[2]!.get('.description-group-label').text()).toBe('Pallas: ch4');
    expect(groups[2]!.get('.description-group-body').text()).toContain('Pallas Sammaltunturi fell station.');

    // Per-legend-item (i) buttons pass the clicked item's layer to #info and restore focus to that item's button.
    expect(wrapper.find('header .chart-info-button').exists()).toBe(false);
    const infoButtons = wrapper.findAll('.series-legend .legend-info-button');
    expect(infoButtons).toHaveLength(3);
    expect(infoButtons.map(b => b.attributes('aria-label'))).toEqual([
      'Layer information: Sodankylä: ch4',
      'Layer information: DLM trend level',
      'Layer information: Pallas: ch4',
    ]);
    await infoButtons[1]!.trigger('click');
    expect(document.body.querySelector('.chart-info .host-panel')?.getAttribute('data-inspected')).toBe('t1');
    (document.body.querySelector('.host-close') as HTMLButtonElement).click();
    await flushPromises();
    expect(document.activeElement).toBe(infoButtons[1]!.element);
  } finally {
    wrapper.unmount();
  }
});

it('clicks anywhere on dense long-axis plots to select map time and drags the dashed map-time marker without panning', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  // 2000 daily observations across a narrow 240px plot: visibleCounts > area.width so frame.columns is empty.
  const day = 86_400_000;
  const start = Date.UTC(2018, 0, 1);
  const count = 2000;
  const times = Float64Array.from({ length: count }, (_, i) => start + i * day);
  const values = Float64Array.from({ length: count }, (_, i) => Math.sin(i / 50));
  const bounds = [start, start + count * day] as const;
  const series = [layer('dense')];
  const wrapper = mount(TimeSeriesChart, {
    props: { client, variable: series[0]!.definition, series, bounds, range: bounds, mapTime: start + 500 * day },
  });
  try {
    await flushPromises();
    const frame = renderChart(charts[0]!.spec!, [{ id: 'dense', color: '#2166ac', scale: 'mol', segments: [{ time: times, values }] }]);
    expect(frame.columns).toHaveLength(0);
    charts[0]!.listener!(frame);
    await flushPromises();

    // Clicking in the plot selects the clicked instant even when frame.columns is empty.
    const hit = wrapper.get('.hit').element;
    const clickX = frame.plot.left + frame.plot.width * 0.6;
    hit.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0, clientX: clickX }));
    hit.dispatchEvent(new MouseEvent('pointerup', { bubbles: true, button: 0, clientX: clickX }));
    hit.dispatchEvent(new MouseEvent('click', { bubbles: true, button: 0, clientX: clickX }));
    await flushPromises();
    const clickedTimes = wrapper.emitted<[number]>('selectTime') ?? [];
    expect(clickedTimes).toHaveLength(1);
    expect(clickedTimes[0]![0]).toBeCloseTo(bounds[0] + (bounds[1] - bounds[0]) * 0.6, -2);
    expect(wrapper.emitted('update:range')).toBeUndefined();

    // Dragging the map-time marker moves map time continuously without panning the chart range.
    const markerHit = wrapper.get('.map-time-hit').element;
    const dragStart = frame.plot.left + frame.plot.width * 0.25;
    const dragEnd = frame.plot.left + frame.plot.width * 0.8;
    const ptr = (type: string, x: number) => {
      const ev = new MouseEvent(type, { bubbles: true, button: 0, clientX: x, clientY: frame.plot.top + 20 });
      Object.defineProperty(ev, 'pointerId', { value: 7 });
      return ev;
    };
    markerHit.dispatchEvent(ptr('pointerdown', dragStart));
    wrapper.get('.plot-overlay').element.dispatchEvent(ptr('pointermove', dragEnd));
    wrapper.get('.plot-overlay').element.dispatchEvent(ptr('pointerup', dragEnd));
    await flushPromises();
    expect(wrapper.emitted('update:range')).toBeUndefined();
    expect(wrapper.emitted<[number]>('selectTime')!.at(-1)![0]).toBeCloseTo(bounds[0] + (bounds[1] - bounds[0]) * 0.8, -2);
  } finally {
    wrapper.unmount();
  }
});

it('toggles chart full-screen overlay mode with dynamic plot height and exits on Escape', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts, render } = fakeClient();
  const bounds = [0, 10000] as const;
  const series = [layer('first')];
  const wrapper = mount(TimeSeriesChart, { attachTo: document.body, props: { client, variable: series[0]!.definition, series, bounds, range: bounds } });
  try {
    await flushPromises();
    render();
    await flushPromises();
    const hostEl = wrapper.get('.plot').element as HTMLDivElement;
    vi.spyOn(hostEl, 'clientHeight', 'get').mockReturnValue(640);
    const fsBtn = wrapper.get('.chart-fullscreen');
    expect(fsBtn.attributes('aria-label')).toBe('Full screen');
    expect(fsBtn.attributes('aria-pressed')).toBe('false');
    expect(charts[0]!.spec!.height).toBe(260);

    // Collapse first, then enter full screen: automatically expands and updates plot height.
    await wrapper.get('.chart-toggle').trigger('click');
    expect(wrapper.get('.chart-toggle').attributes('aria-expanded')).toBe('false');
    await fsBtn.trigger('click');
    await flushPromises();
    expect(wrapper.classes()).toContain('is-fullscreen');
    expect(wrapper.get('.chart-toggle').attributes('aria-expanded')).toBe('true');
    expect(fsBtn.attributes('aria-label')).toBe('Exit full screen');
    expect(fsBtn.attributes('aria-pressed')).toBe('true');
    expect(charts[0]!.spec!.height).toBe(640);

    // Escape exits full screen and restores normal plot height.
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flushPromises();
    expect(wrapper.classes()).not.toContain('is-fullscreen');
    expect(fsBtn.attributes('aria-pressed')).toBe('false');
    expect(charts[0]!.spec!.height).toBe(260);
  } finally {
    wrapper.unmount();
  }
});

it('highlights hovered legend series in the plot and forces attachment download on CSV export', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { client, charts } = fakeClient();
  const bounds = [0, 20] as const;
  const times = Float64Array.from([0, 10, 20]);
  const series = [layer('a', 'ppbv'), layer('b', 'ppbv')];
  const wrapper = mount(TimeSeriesChart, {
    attachTo: document.body,
    props: { client, variable: series[0]!.definition, series, draggableSeries: ['a', 'b'], bounds, range: bounds },
  });
  let capturedBlob: Blob | undefined;
  let capturedAttached = false;
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const revokeSpy = vi.fn();
  URL.createObjectURL = vi.fn((blob: Blob) => { capturedBlob = blob; return 'blob:chart-csv'; });
  URL.revokeObjectURL = revokeSpy;
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    capturedAttached = document.body.contains(this);
  });
  try {
    await flushPromises();
    expect(wrapper.find('.legend-grip, .title-grip').exists()).toBe(false);
    charts[0]!.listener!(renderChart(charts[0]!.spec!, [
      { id: 'a', color: '#2166ac', scale: 'ppbv', segments: [{ time: times, values: [1, 2, 3], uncertainty: [0.1, 0.1, 0.1] }] },
      { id: 'b', color: '#b2182b', scale: 'ppbv', segments: [{ time: times, values: [4, 5, 6] }] },
    ]));
    await flushPromises();

    const itemA = wrapper.get('[data-legend-layer-id="a"]');
    await itemA.trigger('pointerenter');
    await flushPromises();
    expect(wrapper.get('g[data-series-layer="a"]').classes()).toContain('is-series-highlighted');
    expect(wrapper.find('g[data-series-layer="a"] path.series-uncertainty-band').exists()).toBe(true);
    expect(wrapper.get('g[data-series-layer="b"]').classes()).toContain('is-series-dimmed');

    await itemA.trigger('pointerleave');
    await flushPromises();
    expect(wrapper.get('g[data-series-layer="a"]').classes()).not.toContain('is-series-highlighted');
    expect(wrapper.get('g[data-series-layer="b"]').classes()).not.toContain('is-series-dimmed');

    await wrapper.get('[aria-label="Download loaded samples"]').trigger('click');
    await flushPromises();
    expect(capturedBlob?.type).toBe('application/octet-stream');
    expect(capturedAttached).toBe(true);
    expect(revokeSpy).not.toHaveBeenCalled();

    // External highlightedIds prop (from ViewerLayers hover) highlights the matching series and dims siblings,
    // and hovering a legend item emits @highlight.
    await wrapper.setProps({ chartId: 'c1', highlightedIds: ['b'] });
    await flushPromises();
    expect(wrapper.get('g[data-series-layer="b"]').classes()).toContain('is-series-highlighted');
    expect(wrapper.get('g[data-series-layer="a"]').classes()).toContain('is-series-dimmed');
    expect(wrapper.emitted('highlight')?.[0]).toEqual([['a']]);
    expect(wrapper.emitted('highlight')?.[1]).toEqual([[]]);

    // Keyboard ArrowRight on legend item 'a' emits intra-chart reorder after 'b'.
    await wrapper.get('[data-legend-layer-id="a"]').trigger('keydown', { key: 'ArrowRight' });
    expect(wrapper.emitted('legend-drag-end')?.at(-1)).toEqual([{ kind: 'chart', chartId: 'c1', afterLayerId: 'b' }]);
  } finally {
    clickSpy.mockRestore();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    wrapper.unmount();
  }
});

it('switches between 1σ, 2σ, and dual 1σ+2σ on charts and exposes per-item overrides and temporal autocorrelation in (i)', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const { ref } = await import('vue');
  const LayerInfoPanel = (await import('../src/components/LayerInfoPanel.vue')).default;
  const { defaultLayerInfoLabels, defaultViewerLabels } = await import('../src/labels');
  const { client, charts } = fakeClient(async time => ({
    time,
    layers: [{ id: 'a', value: 10.0, uncertainty: 0.5, quality: {}, y: 40 }],
  }));
  const bounds = [0, 10000] as const;
  const cursor = ref<number | undefined>();
  const sA = layer('a', 'ppb');
  const wrapper = mount({
    components: { TimeSeriesChart, LayerInfoPanel },
    setup() {
      return {
        client,
        sA,
        bounds,
        cursor,
        infoLabels: defaultLayerInfoLabels,
        computeLabels: defaultViewerLabels.addLayer,
      };
    },
    template: `
      <TimeSeriesChart
        v-model:cursor-time="cursor"
        chart-id="ch1"
        :client="client"
        :variable="sA.definition"
        :series="[sA]"
        :bounds="bounds"
        :range="bounds"
      >
        <template #info="{ anchorEl, close, chartItemContext, updateChartItemOptions }">
          <LayerInfoPanel
            :editable="false"
            :anchor-el="anchorEl"
            :row="{ id: 'a', raster: false, geometry: false, layers: [{ id: 'a', featureId: 'f', variable: 'ch4' }] }"
            title="ch4"
            :layers="[{ id: 'a', featureId: 'f', variable: 'ch4' }]"
            :inputs="[]"
            :details="{}"
            :labels="infoLabels"
            :compute-labels="computeLabels"
            :chart-item-context="chartItemContext"
            @update:chart-item-options="updateChartItemOptions"
            @close="close"
          />
        </template>
      </TimeSeriesChart>
    `,
  }, { attachTo: document.body });

  try {
    await flushPromises();
    const chartVm = wrapper.getComponent(TimeSeriesChart);
    charts[0]!.listener!({
      ...renderChart(charts[0]!.spec!, []),
      hasUncertainty: true,
      uncertaintyMode: 'band',
      availableAggregationSteps: ['P1D'],
      layerAvailableAggregationSteps: { a: ['P1D'] },
      needsTemporalCorrelation: true,
      layerNeedsTemporalCorrelation: { a: true },
      needsTemporalCorrelationPrompt: true,
      missingTemporalCorrelationLayers: ['a'],
    });
    await flushPromises();

    // Temporal correlation selector is no longer in the chart header; instead the prompt button opens the item's (i) panel.
    expect(chartVm.find('.chart-actions [data-temporal-correlation]').exists()).toBe(false);
    const sigmaSelect = chartVm.get('[data-uncertainty-sigma]');
    await sigmaSelect.setValue('1+2');
    charts[0]!.listener!({
      ...renderChart(charts[0]!.spec!, []),
      hasUncertainty: true,
      uncertaintyMode: 'band',
    });
    cursor.value = 5000;
    await flushPromises();
    expect(charts[0]!.spec?.uncertaintySigma).toBe('1+2');
    // Dual readout shows both 1σ and 2σ expanded uncertainty.
    expect(chartVm.get('output').text()).toContain('Expanded uncertainty (2σ, k = 2): 1.0 ppb');

    // Clicking the inline button on the correlation prompt opens the item's (i) LayerInfoPanel.
    charts[0]!.listener!({
      ...renderChart(charts[0]!.spec!, []),
      hasUncertainty: true,
      uncertaintyMode: 'band',
      availableAggregationSteps: ['P1D'],
      layerAvailableAggregationSteps: { a: ['P1D'] },
      needsTemporalCorrelation: true,
      layerNeedsTemporalCorrelation: { a: true },
      needsTemporalCorrelationPrompt: true,
      missingTemporalCorrelationLayers: ['a'],
    });
    await flushPromises();
    await chartVm.get('.open-correlation-info').trigger('click');
    await flushPromises();
    const panel = document.body.querySelector('.layer-info-panel')!;
    expect(panel).toBeTruthy();

    // Set per-item drawing mode, uncertainty mode/sigma, aggregation step, and temporal correlation inside (i).
    const drawSel = panel.querySelector<HTMLSelectElement>('[data-series-drawing]')!;
    drawSel.value = 'columns';
    drawSel.dispatchEvent(new Event('change'));
    const uncModeSel = panel.querySelector<HTMLSelectElement>('[data-series-uncertainty-mode]')!;
    uncModeSel.value = 'bars';
    uncModeSel.dispatchEvent(new Event('change'));
    const uncSigmaSel = panel.querySelector<HTMLSelectElement>('[data-series-uncertainty-sigma]')!;
    uncSigmaSel.value = '2';
    uncSigmaSel.dispatchEvent(new Event('change'));
    const aggSel = panel.querySelector<HTMLSelectElement>('[data-series-aggregation-step]')!;
    aggSel.value = 'P1D';
    aggSel.dispatchEvent(new Event('change'));
    const corrSel = panel.querySelector<HTMLSelectElement>('[data-series-temporal-correlation]')!;
    corrSel.value = 'correlated';
    corrSel.dispatchEvent(new Event('change'));
    await flushPromises();

    expect(charts[0]!.spec?.layers[0]).toMatchObject({
      id: 'a',
      drawingMode: 'columns',
      uncertaintyMode: 'bars',
      uncertaintySigma: '2',
      aggregationStep: 'P1D',
      temporalCorrelation: 'correlated',
    });
  } finally {
    wrapper.unmount();
  }
});

it('stacks multi-series tooltip values in an aligned grid (± when available, decimal otherwise) and exports a standalone plot SVG', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let includeUncertainty = true;
  const { client, charts } = fakeClient(async time => ({
    time,
    layers: [
      { id: 'a', value: 1865.42, ...(includeUncertainty ? { uncertainty: 12.3 } : {}), quality: { QC: 0 }, y: 30 },
      { id: 'b', value: 94.1, ...(includeUncertainty ? { uncertainty: 3.5 } : {}), quality: {}, y: 80 },
    ],
  }));
  const bounds = [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 3)] as const;
  const times = Float64Array.from([Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 2)]);
  const series = [layer('a', 'ppb'), layer('b', 'ppb')];
  const wrapper = mount(TimeSeriesChart, {
    attachTo: document.body,
    props: {
      client,
      chartTitle: 'Methane mole fraction',
      variable: series[0]!.definition,
      series,
      bounds,
      range: bounds,
    },
  });

  let downloadedParts: BlobPart[] = [];
  let downloadedFilename = '';
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  URL.createObjectURL = vi.fn((blob: Blob) => {
    downloadedParts = [blob];
    return 'blob:chart-svg';
  });
  URL.revokeObjectURL = vi.fn();
  const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    downloadedFilename = this.download;
  });

  try {
    await flushPromises();
    const frame = renderChart(charts[0]!.spec!, [
      { id: 'a', color: '#2166ac', scale: 'ppb', segments: [{ time: times, values: [1865.42, 1870.1], uncertainty: [12.3, 11.8] }] },
      { id: 'b', color: '#b2182b', scale: 'ppb', segments: [{ time: times, values: [94.1, 96.4], uncertainty: [3.5, 3.2] }] },
    ]);
    charts[0]!.listener!(frame);
    await flushPromises();

    // Hover the plot to open the multi-series tooltip.
    const hit = wrapper.get('.hit').element;
    hit.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: frame.plot.left + frame.plot.width / 2, clientY: frame.plot.top + 20 }));
    await new Promise(resolve => setTimeout(resolve, 5));
    await flushPromises();

    const tooltip = document.body.querySelector('.chart-tooltip.is-multi-value')!;
    expect(tooltip).toBeTruthy();
    expect([...tooltip.querySelectorAll('.tooltip-num-lead')].map(el => el.textContent)).toEqual(['(1\u202f865', '(94.1']);
    expect([...tooltip.querySelectorAll('.tooltip-num-pm')].map(el => el.textContent)).toEqual(['±', '±']);
    expect([...tooltip.querySelectorAll('.tooltip-num-tail')].map(el => el.textContent)).toEqual(['12)', '3.5)']);
    expect(tooltip.querySelector('.tooltip-details')?.textContent).toContain('a station: flux · QC: 0');

    // Without uncertainty, switches to decimal-separator alignment while keeping values stacked together.
    includeUncertainty = false;
    hit.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: frame.plot.left + frame.plot.width / 3, clientY: frame.plot.top + 20 }));
    await new Promise(resolve => setTimeout(resolve, 5));
    await flushPromises();
    const decimalTooltip = document.body.querySelector('.chart-tooltip.is-multi-value')!;
    expect([...decimalTooltip.querySelectorAll('.tooltip-num-lead')].map(el => el.textContent)).toEqual(['1\u202f865', '94']);
    expect([...decimalTooltip.querySelectorAll('.tooltip-num-pm')].map(el => el.textContent)).toEqual(['', '']);
    expect([...decimalTooltip.querySelectorAll('.tooltip-num-tail')].map(el => el.textContent)).toEqual(['.42', '.1']);

    // Save plot as SVG: includes title, unit, axes/ticks, series paths, and legend with no unresolved CSS vars.
    const svgBtn = wrapper.get('[aria-label="Save plot as SVG"]');
    expect(svgBtn.find('.lucide-camera').exists()).toBe(true);
    await svgBtn.trigger('click');
    expect(downloadedFilename).toBe('Methane_mole_fraction.svg');
    const svgText = await (downloadedParts[0] as Blob).text();
    expect(svgText).not.toContain('var(--');
    const doc = new DOMParser().parseFromString(svgText, 'image/svg+xml');
    expect(doc.querySelector('parsererror')).toBeNull();
    expect(doc.querySelector('.export-title')?.textContent).toBe('Methane mole fraction');
    expect(doc.querySelector('.export-unit')?.textContent).toBe('ppb');
    expect(doc.querySelectorAll('.export-plot .tick').length).toBeGreaterThan(2);
    expect(doc.querySelector('.export-plot .axes')).not.toBeNull();
    expect(doc.querySelectorAll('.export-plot .series')).toHaveLength(2);
    const legendLabels = [...doc.querySelectorAll('.export-legend-label')].map(el => el.textContent);
    expect(legendLabels).toEqual(['a station: flux (ppb)', 'b station: flux (ppb)']);
  } finally {
    clickSpy.mockRestore();
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
    wrapper.unmount();
  }
});


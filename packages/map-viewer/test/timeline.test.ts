import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BlurHalo } from '@observatory/blur-halo/vue';
import TimeRangeTimeline from '../src/components/TimeRangeTimeline.vue';
import RangeBoundaryFeedback from '../src/components/RangeBoundaryFeedback.vue';
import YearTimeline from '../src/components/YearTimeline.vue';
import * as timeRange from '../src/time-range';

beforeEach(() => vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} }));
afterEach(() => vi.unstubAllGlobals());

it.each([false, true])('flashes at the data boundaries when native handles are dragged past their limits (extended map axis: %s)', async extended => {
  vi.useFakeTimers();
  const day = 86400000;
  const bounds = [10 * day, 20 * day] as const;
  const wrapper = mount(TimeRangeTimeline, { props: {
    bounds, modelValue: bounds, ...(extended ? { mapBounds: [0, 30 * day] as const, mapTime: 15 * day } : {}),
  } });
  try {
    vi.spyOn(wrapper.get('.timeline-track').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 0, 300, 100));
    const feedback = wrapper.getComponent(RangeBoundaryFeedback);
    expect(wrapper.get('.timeline-track').element.firstElementChild).toBe(feedback.element);
    expect(feedback.attributes('aria-hidden')).toBe('true');
    expect(feedback.attributes('data-blur-halo')).toBe('ignore');
    const style = (feedback.element as HTMLElement).style;
    expect(parseFloat(style.left)).toBeCloseTo(extended ? 100 / 3 : 0);
    expect(parseFloat(style.right)).toBeCloseTo(extended ? 100 / 3 : 0);
    const pointer = async (selector: string, type: string, x: number) => {
      wrapper.get(selector).element.dispatchEvent(new MouseEvent(type, { bubbles: true, button: 0, clientX: x }));
      await wrapper.vm.$nextTick();
    };
    await pointer('.range-start', 'pointermove', 90);
    expect(feedback.props('pulses')).toEqual([0, 0]);
    await pointer('.range-start', 'pointerdown', 100);
    await pointer('.range-start', 'pointermove', 101);
    expect(feedback.props('pulses')).toEqual([0, 0]);
    await pointer('.range-start', 'pointermove', 80);
    expect(feedback.props('pulses')).toEqual([1, 0]);
    const pulse = wrapper.get('.boundary-start').element;
    await pointer('.range-start', 'pointermove', 70);
    expect(wrapper.get('.boundary-start').element).toBe(pulse);
    await pointer('.range-start', 'pointercancel', 70);
    await pointer('.range-start', 'pointermove', 500);
    expect(feedback.props('pulses')).toEqual([1, 0]);
    await pointer('.range-end', 'pointerdown', 400);
    await pointer('.range-end', 'pointermove', 401);
    expect(feedback.props('pulses')).toEqual([1, 1]);
    await pointer('.range-end', 'lostpointercapture', 401);
    await pointer('.range-end', 'pointermove', 90);
    expect(feedback.props('pulses')).toEqual([1, 1]);
    // A fresh attempt restarts the cue, and the pointer observers never change the native slider's value.
    await pointer('.range-start', 'pointerdown', 100);
    await pointer('.range-start', 'pointermove', 90);
    expect(feedback.props('pulses')).toEqual([2, 1]);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    await vi.advanceTimersByTimeAsync(400);
    await pointer('.range-start', 'pointermove', 80);
    expect(feedback.props('pulses')).toEqual([2, 1]);
    await vi.advanceTimersByTimeAsync(800);
    await pointer('.range-start', 'pointermove', 70);
    expect(feedback.props('pulses')).toEqual([3, 1]);
    await pointer('.range-start', 'pointerup', 70);
    await wrapper.setProps({ showChartRange: false });
    expect(wrapper.findComponent(RangeBoundaryFeedback).exists()).toBe(false);
  } finally { wrapper.unmount(); vi.useRealTimers(); }
});

it('uses available raster years, selects midyear coordinates and steps across coverage gaps', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const wrapper = mount(YearTimeline, { props: { years: [2015, 2017, 2026], modelValue: '2017-07-02T12:00:00.000Z', showLegend: false } });
  try {
    expect(wrapper.findAll('.year-label').map(label => label.text())).toEqual(['2015', '2017', '2026']);
    expect(wrapper.find('input:checked').element.value).toBe('2017-01-01T00:00:00.000Z');
    expect(wrapper.find('.timeline-track').attributes('style')).toContain('--year-count: 3');
    expect(wrapper.find('legend').exists()).toBe(false);
    await wrapper.find('.year-next').trigger('click');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2026-01-01T00:00:00.000Z']);
    await wrapper.setProps({ modelValue: '2026-07-02T12:00:00.000Z' });
    expect(wrapper.find('.year-next').attributes('disabled')).toBeDefined();
    await wrapper.find('.year-prev').trigger('click');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2017-01-01T00:00:00.000Z']);
    await wrapper.find('input').setValue();
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2015-01-01T00:00:00.000Z']);
    await wrapper.setProps({ years: [2015], modelValue: '2015-01-01T00:00:00.000Z' });
    expect(wrapper.find('.year-prev').attributes('disabled')).toBeDefined();
    expect(wrapper.find('.year-next').attributes('disabled')).toBeDefined();
  } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
});

it('combines the map tick and chart handles on one axis without coupling their selections', async () => {
  const bounds = [Date.UTC(2020, 0, 1), Date.UTC(2024, 0, 1)] as const;
  const mapBounds = [Date.UTC(2015, 0, 1), Date.UTC(2027, 0, 1)] as const;
  const wrapper = mount(TimeRangeTimeline, { props: { bounds, modelValue: bounds, mapBounds, mapTime: Date.UTC(2021, 6, 2), mapTimeLabel: '2021', 'onUpdate:mapTime': () => {} } });
  try {
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('.timeline-track')).toHaveLength(1);
    expect(wrapper.findAll('.chart-handle-icon .lucide-chart-no-axes-column-increasing')).toHaveLength(2);
    expect(wrapper.find('.map-handle-icon .lucide-map').exists()).toBe(true);
    expect(wrapper.findAll('.handle-date input')).toHaveLength(2);
    expect(wrapper.findAll('.handle-date.map-editable-field .editable-pen')).toHaveLength(2);
    expect(wrapper.get('.range-fill').findComponent(BlurHalo).props('source')).toBe(wrapper.get('.range-fill-shape').element);
    for (const handle of wrapper.findAll('.chart-handle-icon')) {
      expect(handle.findComponent(BlurHalo).props('source')).toBe(handle.get('.chart-handle-shape').element);
      expect(handle.get('.chart-handle-shape').attributes()).toHaveProperty('data-blur-halo-source');
    }
    expect(wrapper.findAll('[data-blur-halo="ignore"]').map(element => element.element)).toEqual([wrapper.get('.timeline-boundary-feedback').element]);
    expect(wrapper.findAll('.map-step .lucide-play[fill="currentColor"]')).toHaveLength(2);
    await wrapper.setProps({ mapTimeLabel: '01/01/2021\n12:40:00 UTC' });
    expect(wrapper.get('.map-time-label > span:not([data-blur-halo])').text()).toBe('01/01/2021 12:40:00 UTC');
    expect(wrapper.get('.map-time-label').findComponent(BlurHalo).props('source')).toBe(wrapper.get('.map-time-label > span:not([data-blur-halo])').element);
    expect(wrapper.get('.map-handle-icon').findComponent(BlurHalo).props('source')).toBe(wrapper.get('.map-icon-shape').element);
    expect(wrapper.get('.map-time-tick').findComponent(BlurHalo).props('source')).toBe(wrapper.get('.map-tick-shape').element);
    expect(wrapper.classes()).not.toContain('with-map-clock');
    expect(wrapper.find('.date-fields').exists()).toBe(false);
    expect(wrapper.get('.range-start').attributes('min')).toBe(String(mapBounds[0]));
    for (const year of [2015, 2026]) {
      await wrapper.setProps({ mapTime: Date.UTC(year, 0, 1), mapTimeLabel: String(year) });
      expect((wrapper.get('.map-time-label').element as HTMLElement).style.transform).toBe('');
      await wrapper.get('.map-time-handle').setValue(String(Date.UTC(year, 6, 1)));
      expect((wrapper.get('.map-time-handle').element as HTMLInputElement).value).toBe(String(Date.UTC(year, 0, 1)));
    }
    await wrapper.get('.map-time-handle').setValue(String(Date.UTC(2010, 0, 1)));
    expect(wrapper.emitted('update:mapTime')?.at(-1)).toEqual([mapBounds[0]]);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    await wrapper.get('.map-time-handle').trigger('keydown', { key: 'ArrowRight' });
    expect(wrapper.emitted('step-map-time')?.at(-1)).toEqual([1]);
    await wrapper.get('.range-start').setValue(String(mapBounds[0]));
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([bounds]);
    await wrapper.get('.date-end input').setValue('2022-12-31');
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([bounds]);
    await wrapper.get('.date-end input').trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual([[bounds[0], Date.UTC(2023, 0, 1)]]);
    await wrapper.setProps({ mapTime: undefined, mapBounds: undefined });
    expect(wrapper.find('.map-time-label').exists()).toBe(false);
    expect(wrapper.find('.map-handle-icon').exists()).toBe(false);
    expect(wrapper.findAllComponents(BlurHalo)).toHaveLength(3);
    expect(wrapper.classes()).toContain('chart-only');
    expect(wrapper.find('.map-time-tick').exists()).toBe(false);
    expect(wrapper.findAll('input[type="range"]')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it.each([
  { name: 'yearly', times: [Date.UTC(2019, 0, 1), Date.UTC(2020, 0, 1), Date.UTC(2024, 0, 1)] },
  { name: 'monthly', times: [Date.UTC(2020, 0, 1), Date.UTC(2020, 1, 1), Date.UTC(2020, 2, 1)] },
  { name: 'daily', times: [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 2), Date.UTC(2020, 0, 3)] },
  { name: 'subdaily', times: [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1, 1), Date.UTC(2020, 0, 1, 5, 30)] },
])('uses the shared axis for $name rasters without chart range controls', async ({ times }) => {
  const mapBounds = [times[0]!, times.at(-1)! + 1] as const;
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [0, 1], modelValue: [0, 1], showChartRange: false, mapBounds, mapTimes: times, mapTime: times[1] } });
  try {
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('input')).toHaveLength(1);
    expect(wrapper.find('.handle-date').exists()).toBe(false);
    expect(wrapper.find('.chart-handle-icon').exists()).toBe(false);
    expect(wrapper.find('.range-fill').exists()).toBe(false);
    expect(wrapper.get('.map-time-handle').attributes('min')).toBe(String(mapBounds[0]));
    expect(wrapper.get('.map-time-handle').attributes('max')).toBe(String(mapBounds[1] - 1));
    expect(wrapper.findAll('.raster-availability path')).toHaveLength(1);
    expect(wrapper.get('.raster-availability').findComponent(BlurHalo).props('source')).toBe(wrapper.get('.raster-availability > svg').element);
    expect(wrapper.get('.raster-availability > svg path').attributes('stroke-width')).toBe('10');
    await wrapper.get('[aria-label="Next map frame"]').trigger('click');
    expect(wrapper.emitted('step-map-time')?.at(-1)).toEqual([1]);
    await wrapper.get('.map-time-handle').trigger('keydown', { key: 'ArrowLeft' });
    expect(wrapper.emitted('step-map-time')?.at(-1)).toEqual([-1]);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
    const ticks = wrapper.findAll('.timeline-years span');
    expect(new Set(ticks.map(tick => tick.text())).size).toBe(ticks.length);
    await wrapper.setProps({ showChartRange: true });
    expect(wrapper.findAll('.handle-date')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it('uses full data bounds, emits live handle changes and validates keyboard dates without a calendar', async () => {
  const minimum = Date.UTC(2020, 0, 1);
  const maximum = Date.UTC(2027, 0, 1);
  const initial = [minimum, Date.UTC(2020, 3, 1)] as const;
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [minimum, maximum], modelValue: initial, locale: 'fi-FI' } });
  try {
    const handles = wrapper.findAll('input[type="range"]');
    expect(handles).toHaveLength(2);
    expect(handles[0]!.attributes('min')).toBe(String(minimum));
    expect(handles[1]!.attributes('max')).toBe(String(maximum));
    expect(wrapper.find('input[type="date"]').exists()).toBe(false);
    expect(wrapper.find('button').exists()).toBe(false);
    await handles[0]!.setValue(String(Date.UTC(2020, 1, 1)));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([Date.UTC(2020, 1, 1), initial[1]]);
    const input = wrapper.findAll('input[type="text"]')[0]!;
    const events = wrapper.emitted('update:modelValue')!.length;
    await input.setValue('31.2.2020');
    await input.trigger('blur');
    expect(input.attributes('aria-invalid')).toBe('true');
    expect(wrapper.emitted('update:modelValue')).toHaveLength(events);
    await input.setValue('29.2.2020');
    expect(wrapper.emitted('update:modelValue')).toHaveLength(events);
    expect(input.attributes('aria-invalid')).toBe('false');
    await input.trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([Date.UTC(2020, 1, 29), initial[1]]);
    await handles[0]!.setValue(String(maximum));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([maximum - 86400000, maximum]);
    await handles[1]!.setValue(String(minimum));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([minimum, minimum + 86400000]);
  } finally { wrapper.unmount(); }
});

it('keeps the handles at least the charts\' minimum zoom span apart, pushing the other handle', async () => {
  const minimum = Date.UTC(2015, 0, 1);
  const maximum = Date.UTC(2027, 0, 1);
  const twoYears = Date.UTC(2017, 0, 1) - minimum;
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [minimum, maximum], modelValue: [minimum, maximum], minimumSpan: twoYears } });
  try {
    const handles = wrapper.findAll('input[type="range"]');
    await handles[0]!.setValue(String(Date.UTC(2026, 0, 1)));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([maximum - twoYears, maximum]);
    await wrapper.setProps({ modelValue: [Date.UTC(2020, 0, 1), Date.UTC(2024, 0, 1)] });
    await handles[1]!.setValue(String(Date.UTC(2020, 6, 1)));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([Date.UTC(2020, 6, 1) - twoYears, Date.UTC(2020, 6, 1)]);
    // A minimum below a day still keeps the handles' one-day step apart.
    await wrapper.setProps({ minimumSpan: 3600000, modelValue: [Date.UTC(2020, 0, 1), Date.UTC(2024, 0, 1)] });
    await handles[0]!.setValue(String(Date.UTC(2024, 0, 1)));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 2)]);
  } finally { wrapper.unmount(); }
});

it('anchors year labels to January 1 on the shared time scale and thins them on narrow tracks', async () => {
  let resized = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback; }
    observe() {}
    disconnect() {}
  });
  const bounds = [Date.UTC(2019, 0, 1), Date.UTC(2025, 0, 1)] as const;
  const wrapper = mount(TimeRangeTimeline, { props: { bounds, modelValue: bounds, showChartRange: false, mapBounds: bounds, mapTime: bounds[0] } });
  const assertPositions = (minimum: number, maximum: number) => {
    for (const label of wrapper.findAll('.timeline-years span')) {
      const instant = Date.UTC(Number(label.text()), 0, 1);
      expect(instant).toBeGreaterThanOrEqual(minimum);
      expect(instant).toBeLessThanOrEqual(maximum);
      expect(parseFloat((label.element as HTMLElement).style.left)).toBeCloseTo(100 * (instant - minimum) / (maximum - minimum), 8);
    }
  };
  try {
    expect(wrapper.findAll('.timeline-years span').map(label => label.text())).toEqual(['2019', '2021', '2023', '2025']);
    assertPositions(...bounds);
    Object.defineProperty(wrapper.get('.timeline-track').element, 'clientWidth', { configurable: true, value: 150 });
    resized();
    await wrapper.vm.$nextTick();
    expect(wrapper.findAll('.timeline-years span').map(label => label.text())).toEqual(['2019', '2022', '2025']);
    assertPositions(...bounds);
    const partial = [Date.UTC(2019, 6, 1), Date.UTC(2024, 6, 1)] as const;
    await wrapper.setProps({ bounds: partial, mapBounds: partial });
    expect(wrapper.findAll('.timeline-years span').map(label => label.text())).toEqual(['2020', '2022', '2024']);
    assertPositions(...partial);
  } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
});

it('draws availability with one path and regroups dots into pills when resized', async () => {
  let resized = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resized = callback; }
    observe() {}
    disconnect() {}
  });
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [0, 100], modelValue: [0, 100], mapBounds: [0, 100], mapTime: 0, mapTimes: [0, 1, 2, 50, 100] } });
  try {
    expect(wrapper.findAll('.raster-availability path')).toHaveLength(1);
    expect(wrapper.get('.raster-availability path').attributes('d').match(/M/g)).toHaveLength(5);
    Object.defineProperty(wrapper.get('.timeline-track').element, 'clientWidth', { configurable: true, value: 100 });
    resized();
    await wrapper.vm.$nextTick();
    expect(wrapper.get('.raster-availability path').attributes('d')).toBe('M0.000 6H2.000M50.000 6H50.000M100.000 6H100.000');
    await wrapper.setProps({ mapTime: undefined });
    expect(wrapper.find('.raster-availability').exists()).toBe(false);
  } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
});

it('selects the nearest available date on dots and within pills without changing the chart range', async () => {
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [1000, 1100], modelValue: [1020, 1080], mapBounds: [1000, 1100], mapTime: 1000,
    mapTimes: [1090, 1001, 1000, 1002, 1050, NaN, 500, 1200] } });
  try {
    vi.spyOn(wrapper.get('.timeline-track').element, 'getBoundingClientRect').mockReturnValue({ left: 200, width: 100 } as DOMRect);
    const path = wrapper.get('.raster-availability path');
    for (const [clientX, expected] of [[250, 1050], [201.8, 1002], [200.5, 1000], [197, 1000], [293, 1090]]) {
      await path.trigger('click', { clientX });
      expect(wrapper.emitted('update:mapTime')?.at(-1)).toEqual([expected]);
    }
    vi.spyOn(wrapper.get('.timeline-track').element, 'getBoundingClientRect').mockReturnValue({ left: 50, width: 200 } as DOMRect);
    await path.trigger('click', { clientX: 53.6 });
    expect(wrapper.emitted('update:mapTime')?.at(-1)).toEqual([1002]);
    expect(wrapper.emitted('update:modelValue')).toBeUndefined();
  } finally { wrapper.unmount(); }
});
it('draws colored availability dots per raster layer and rings the selected ones', () => {
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [0, 100], modelValue: [0, 100], mapBounds: [0, 100], mapTime: 0,
    mapTimeLayers: [{ id: 'a', color: '#2166ac', times: [0, 50], selected: 50 }, { id: 'b', color: '#aa5900', times: [50, 100] }] } });
  try {
    const paths = wrapper.findAll('.raster-availability path:not(.selected-dot):not(.selected-dot-ring)');
    expect(paths.map(path => path.attributes('stroke'))).toEqual(['#aa5900', '#2166ac']); // first layer painted last, on top
    expect(paths.map(path => path.attributes('stroke-width'))).toEqual(['10', '10']);
    expect(wrapper.findAll('.selected-dot')).toHaveLength(1);
    expect(wrapper.get('.selected-dot').attributes('stroke')).toBe('#2166ac');
    expect(wrapper.findAll('.selected-dot-ring')).toHaveLength(1);
  } finally { wrapper.unmount(); }
});
it('regroups availability dots only when the times change, not when only the selected time moves', async () => {
  const groups = vi.spyOn(timeRange, 'timelinePointGroups');
  const times = Array.from({ length: 100 }, (_, index) => index);
  const layer = (selected: number, values = times) => ({ id: 'a', color: '#2166ac', times: values, selected });
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [0, 100], modelValue: [0, 100], mapBounds: [0, 100], mapTime: 0, mapTimeLayers: [layer(1)] } });
  try {
    const initial = groups.mock.calls.filter(([points]) => points.length === times.length).length;
    expect(initial).toBeGreaterThan(0);
    for (const selected of [2, 3, 4]) await wrapper.setProps({ mapTime: selected, mapBounds: [0, 100], mapTimeLayers: [layer(selected)] });
    expect(groups.mock.calls.filter(([points]) => points.length === times.length)).toHaveLength(initial);
    expect(wrapper.get('.selected-dot').attributes('d')).toContain('M');
    await wrapper.setProps({ mapTimeLayers: [layer(4, times.slice(0, 50))] });
    expect(groups.mock.calls.some(([points]) => points.length === 50)).toBe(true);
  } finally { wrapper.unmount(); }
});

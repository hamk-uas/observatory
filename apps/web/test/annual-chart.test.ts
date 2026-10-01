import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import AnnualFluxChart from '../src/components/AnnualFluxChart.vue';
import { messages } from '../src/i18n';
import type { AnnualSeriesState } from '../src/viewer/useAnnualCO2Series';

const series: AnnualSeriesState = { status: 'ready', error: '', years: [2021, 2022, 2023, 2024], values: [-80, 60, NaN, 0] };
const descriptionObservers: Array<() => void> = [];
beforeEach(() => {
  descriptionObservers.length = 0;
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { descriptionObservers.push(callback); }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

it('clamps a description only when that saves more room than the toggle takes', async () => {
  const wrapper = mount(AnnualFluxChart, { props: { series, modelValue: '2024-01-01T00:00:00.000Z' } });
  await flushPromises();
  const description = wrapper.find('.chart-description');
  // Three clamped lines of 20px; the toggle would add about two lines.
  Object.defineProperty(description.element, 'clientHeight', { configurable: true, value: 60 });
  const setTextHeight = async (height: number) => {
    Object.defineProperty(description.element, 'scrollHeight', { configurable: true, value: height });
    descriptionObservers.at(-1)!();
    await flushPromises();
  };
  await setTextHeight(80);
  expect(description.classes()).not.toContain('is-clamped');
  expect(wrapper.find('.description-toggle').exists()).toBe(false);
  await setTextHeight(140);
  const toggle = wrapper.find('.description-toggle');
  expect(description.classes()).toContain('is-clamped');
  expect(toggle.text()).toBe(messages.browser.showMore);
  expect(toggle.attributes('aria-controls')).toBe(description.attributes('id'));
  await toggle.trigger('click');
  expect(toggle.attributes('aria-expanded')).toBe('true');
  expect(toggle.text()).toBe(messages.browser.showLess);
  expect(description.classes()).not.toContain('is-clamped');
  await toggle.trigger('click');
  expect(description.classes()).toContain('is-clamped');
  await toggle.trigger('click');
  await wrapper.setProps({ description: 'A short dataset description.' });
  await setTextHeight(60);
  expect(description.text()).toBe('A short dataset description.');
  expect(description.classes()).not.toContain('is-clamped');
  expect(wrapper.find('.description-toggle').exists()).toBe(false);
  wrapper.unmount();
});

it('uses SI digit groups in annual values and axis labels without grouping calendar years', () => {
  const wrapper = mount(AnnualFluxChart, { props: { series: { ...series, values: [12345.67, 20000, NaN, 0] }, modelValue: '2021-01-01T00:00:00.000Z' } });
  try {
    expect(wrapper.get('output').text()).toContain('12\u202f345.67');
    expect(wrapper.get('output strong').text()).toBe('2021');
    expect(wrapper.findAll('.axis text').some(tick => tick.text() === '20\u202f000')).toBe(true);
  } finally { wrapper.unmount(); }
});

it('plots signed totals, preserves gaps, and marks the selected year', async () => {
  const wrapper = mount(AnnualFluxChart, { props: { series, modelValue: '2024-01-01T00:00:00.000Z' } });
  const bars = wrapper.findAll('.bar');
  expect(bars).toHaveLength(3);
  expect(Number(bars[1]!.attributes('x'))).toBeCloseTo(Number(bars[0]!.attributes('x')) + Number(bars[0]!.attributes('width')), 12);
  expect(Number(bars[2]!.attributes('width')) / Number(bars[0]!.attributes('width'))).toBeCloseTo(366 / 365, 12);
  expect(Number(bars[0]!.attributes('y'))).toBe(140);
  expect(Number(bars[1]!.attributes('y'))).toBeLessThan(140);
  expect(wrapper.find('[aria-pressed="true"]').text()).toContain('2024');
  expect(wrapper.findAll('[role="button"]')[2]!.attributes('aria-label')).toContain(messages.chart.missing);
  expect(wrapper.find('.chart-body svg').html()).not.toMatch(/(?:NaN|Infinity)/);
  expect(wrapper.find('.chart-description').text()).toBe(messages.chart.description);
  expect(wrapper.find('.chart-body svg').attributes('aria-describedby')).toBe(wrapper.find('.chart-description').attributes('id'));
  await wrapper.setProps({ description: 'Description supplied by the dataset.' });
  expect(wrapper.find('.chart-description').text()).toBe('Description supplied by the dataset.');
  await wrapper.findAll('[role="button"]')[0]!.trigger('pointerenter');
  expect(wrapper.find('output').text()).toContain('-80');
  await wrapper.find('.chart-body svg').trigger('pointerleave');
  expect(wrapper.find('output').text()).toContain('2024');
  const plot = wrapper.get('.chart-body svg').element;
  await wrapper.get('.chart-toggle').trigger('click');
  expect(wrapper.get('.chart-toggle').attributes('aria-expanded')).toBe('false');
  expect((wrapper.get('.chart-content').element as HTMLElement).style.display).toBe('none');
  await wrapper.get('.chart-toggle').trigger('click');
  expect(wrapper.get('.chart-toggle').attributes('aria-expanded')).toBe('true');
  expect(wrapper.get('.chart-body svg').element).toBe(plot);
  wrapper.unmount();
});

it('selects years with pointer and keyboard and reflects external changes', async () => {
  const wrapper = mount(AnnualFluxChart, { props: { series, modelValue: '2024-01-01T00:00:00.000Z' } });
  await wrapper.findAll('[role="button"]')[0]!.trigger('click');
  expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2021-01-01T00:00:00.000Z']);
  await wrapper.setProps({ modelValue: '2021-01-01T00:00:00.000Z' });
  expect(wrapper.find('[tabindex="0"]').text()).toContain('2021');
  await wrapper.find('[tabindex="0"]').trigger('keydown', { key: 'ArrowRight' });
  expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2022-01-01T00:00:00.000Z']);
  await wrapper.find('[tabindex="0"]').trigger('keydown', { key: 'End' });
  expect(wrapper.emitted('update:modelValue')?.at(-1)).toEqual(['2024-01-01T00:00:00.000Z']);
  wrapper.unmount();
});

it('handles loading, retry, and an all-zero or missing series', async () => {
  const wrapper = mount(AnnualFluxChart, { props: { series: { ...series, status: 'loading' }, modelValue: '2024-01-01T00:00:00.000Z' } });
  expect(wrapper.find('[role="status"]').text()).toBe(messages.chart.loading);
  await wrapper.setProps({ series: { ...series, status: 'error' } });
  await wrapper.find('[role="alert"] button').trigger('click');
  expect(wrapper.emitted('retry')).toHaveLength(1);
  await wrapper.setProps({ series: { ...series, values: [0, NaN, 0, NaN] } });
  expect(wrapper.find('.chart-body svg').html()).not.toMatch(/(?:NaN|Infinity)/);
  wrapper.unmount();
});
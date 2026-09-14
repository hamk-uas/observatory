import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import AnnualFluxChart from '../src/components/AnnualFluxChart.vue';
import { messages } from '../src/i18n';
import type { AnnualSeriesState } from '../src/viewer/useAnnualCO2Series';

const series: AnnualSeriesState = { status: 'ready', error: '', years: [2021, 2022, 2023, 2024], values: [-80, 60, NaN, 0] };

it('plots signed totals, preserves gaps, and marks the selected year', async () => {
  const wrapper = mount(AnnualFluxChart, { props: { series, modelValue: '2024-01-01T00:00:00.000Z' } });
  const bars = wrapper.findAll('.bar');
  expect(bars).toHaveLength(3);
  expect(Number(bars[0]!.attributes('y'))).toBe(140);
  expect(Number(bars[1]!.attributes('y'))).toBeLessThan(140);
  expect(wrapper.find('[aria-pressed="true"]').text()).toContain('2024');
  expect(wrapper.findAll('[role="button"]')[2]!.attributes('aria-label')).toContain(messages.chart.missing);
  expect(wrapper.find('svg').html()).not.toMatch(/(?:NaN|Infinity)/);
  await wrapper.findAll('[role="button"]')[0]!.trigger('pointerenter');
  expect(wrapper.find('output').text()).toContain('-80');
  await wrapper.find('svg').trigger('pointerleave');
  expect(wrapper.find('output').text()).toContain('2024');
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
  await wrapper.find('button').trigger('click');
  expect(wrapper.emitted('retry')).toHaveLength(1);
  await wrapper.setProps({ series: { ...series, values: [0, NaN, 0, NaN] } });
  expect(wrapper.find('svg').html()).not.toMatch(/(?:NaN|Infinity)/);
  wrapper.unmount();
});
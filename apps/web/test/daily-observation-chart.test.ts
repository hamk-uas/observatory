import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import DailyObservationChart from '../src/components/DailyObservationChart.vue';

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { vi.unstubAllGlobals(); });

const variable = { id: 'co2', label: 'CO2', unit: 'ppm', points: [
  { date: '2024-01-01', value: 401.2 },
  { date: '2024-01-02', value: 403.4 },
] };

it('renders a daily CO2 line and reports the hovered observation', async () => {
  const wrapper = mount(DailyObservationChart, { props: { siteName: 'Pallas', variable, series: { status: 'ready', error: '', series: [variable] } } });
  expect(wrapper.find('path.line').attributes('d')).toMatch(/^M/);
  expect(wrapper.find('.chart-description').text()).toContain('AI-generated placeholder');
  expect(wrapper.find('.chart-description').text()).toContain('northern atmospheric station');
  expect(wrapper.findAll('.axis text').map(text => text.text())).toEqual(['400', '500']);
  expect(wrapper.find('output').text()).toContain('2024-01-02');
  await wrapper.findAll('.hit-area')[0]!.trigger('pointerenter');
  expect(wrapper.find('output').text()).toMatch(/401[.,]2/);
  wrapper.unmount();
});

it('explains when Pallas requires ICOS access before retrying', () => {
  const wrapper = mount(DailyObservationChart, { props: {
    siteName: 'Pallas', variable, series: {
      status: 'error', error: 'ICOS data download did not return a ZIP archive', sourceHref: 'https://data.icos-cp.eu/licence_accept', series: [],
    },
  } });
  expect(wrapper.find('[role="alert"]').text()).toContain('requires ICOS Carbon Portal sign-in');
  expect(wrapper.find('a').attributes('href')).toBe('https://data.icos-cp.eu/licence_accept');
  wrapper.unmount();
});

it('places x-axis labels one year apart', () => {
  const longVariable = { ...variable, points: [
    { date: '2024-01-01', value: 401 },
    { date: '2024-07-01', value: 402 },
    { date: '2025-01-01', value: 403 },
  ] };
  const wrapper = mount(DailyObservationChart, { props: { siteName: 'Pallas', variable: longVariable, series: { status: 'ready', error: '', series: [longVariable] } } });
  expect(wrapper.findAll('.x-tick text')).toHaveLength(2);
  expect(wrapper.findAll('.x-tick text').map(text => text.text())).toEqual(['2024', '2025']);
  wrapper.unmount();
});
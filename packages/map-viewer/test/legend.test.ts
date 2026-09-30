import { expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import RasterLegend from '../src/components/RasterLegend.vue';
import type { RasterDisplay } from '../src/viewer/raster-tiles';

vi.mock('@observatory/blur-halo/vue', () => ({ BlurHalo: { template: '<i />' } }));
const raster = { id: 'a', maximum: 15, frame: { asset: { metadata: {} }, variable: { name: 'flux', attrs: { units: 'mol m-2 year-1' } } } } as unknown as RasterDisplay;

it('edits the color scale maximum in place of a separate Scale control', async () => {
  const wrapper = mount(RasterLegend, { props: { raster, locale: 'en' } });
  expect(wrapper.find('details, .scale-settings').exists()).toBe(false);
  const input = wrapper.get('input.legend-maximum');
  expect((input.element as HTMLInputElement).value).toBe('15');
  await input.setValue('30');
  expect(wrapper.emitted('scale')).toEqual([[30]]);
  await input.setValue('-3');
  expect(wrapper.emitted('scale')).toHaveLength(1);
  expect((input.element as HTMLInputElement).value).toBe('15');
  expect(wrapper.findAll('.legend-scale span')[4]!.text()).toBe('-15');
});

it('shows a colored map icon per layer the legend concerns at the start of the title', () => {
  const wrapper = mount(RasterLegend, { props: { raster, locale: 'en', layerColors: ['#2166ac', '#aa5900'] } });
  expect(wrapper.get('.legend-variable').element.firstElementChild!.classList.contains('legend-layers')).toBe(true);
  const icons = wrapper.findAll('.legend-layers svg');
  expect(icons.map(icon => (icon.element as SVGElement).style.color)).toEqual(['rgb(33, 102, 172)', 'rgb(170, 89, 0)']);
  expect(icons).toHaveLength(2);
});

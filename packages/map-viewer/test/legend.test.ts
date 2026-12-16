import { expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import RasterLegend from '../src/components/RasterLegend.vue';
import { dimmedColor, mapDimming, rasterColor, rasterColors, rasterScaleColor, sequentialRasterColor, type RasterDisplay } from '../src/viewer/raster-tiles';

vi.mock('@observatory/blur-halo/vue', () => ({ BlurHalo: { template: '<i />' } }));
const raster = { id: 'a', maximum: 15, frame: { asset: { metadata: {} }, variable: { name: 'flux', attrs: { units: 'mol m-2 year-1' } } } } as unknown as RasterDisplay;

it('edits the color scale maximum in place of a separate Scale control', async () => {
  const wrapper = mount(RasterLegend, { props: { raster, locale: 'en' } });
  expect(wrapper.find('details, .scale-settings').exists()).toBe(false);
  expect(wrapper.findAll('.map-editable-field .editable-pen')).toHaveLength(1);
  const input = wrapper.get('input.legend-maximum');
  expect((input.element as HTMLInputElement).value).toBe('15');
  await input.setValue('30');
  expect(wrapper.emitted('scale')).toEqual([[30]]);
  await input.setValue('-3');
  expect(wrapper.emitted('scale')).toHaveLength(1);
  expect((input.element as HTMLInputElement).value).toBe('15');
  expect(wrapper.findAll('.legend-scale span')[4]!.text()).toBe('−15.0');
});

it('resets the scale with a magnifier button only while editable and changed', async () => {
  const wrapper = mount(RasterLegend, { props: { raster, locale: 'en' } });
  const reset = wrapper.get('button.legend-reset');
  expect(reset.attributes('aria-label')).toBe('Reset color scale');
  expect(reset.find('circle').exists()).toBe(true);
  expect(reset.attributes('disabled')).toBeDefined();
  await wrapper.setProps({ scaleChanged: true });
  await reset.trigger('click');
  expect(wrapper.emitted('reset')).toHaveLength(1);
  await wrapper.setProps({ editable: false });
  expect(wrapper.find('button.legend-reset').exists()).toBe(false);
});

it('shows a colored map icon per layer the legend concerns at the start of the title', () => {
  const wrapper = mount(RasterLegend, { props: { raster, locale: 'en', layerColors: ['#2166ac', '#aa5900'] } });
  expect(wrapper.get('.legend-variable').element.firstElementChild!.classList.contains('legend-layers')).toBe(true);
  const icons = wrapper.findAll('.legend-layers svg');
  expect(icons.map(icon => (icon.element as SVGElement).style.color)).toEqual(['rgb(33, 102, 172)', 'rgb(170, 89, 0)']);
  expect(icons).toHaveLength(2);
});

it('edits sequential minimum and maximum independently and rejects reversed or empty bounds', async () => {
  const wrapper = mount(RasterLegend, { props: { raster: { ...raster, minimum: -2, maximum: 10 }, locale: 'en' } });
  expect(wrapper.findAll('.map-editable-field .editable-pen')).toHaveLength(2);
  const minimum = wrapper.get('input[aria-label="Minimum value"]');
  const maximum = wrapper.get('input[aria-label="Maximum value"]');
  expect(wrapper.findAll('.legend-scale span')[2]?.text()).toBe('4');
  expect(wrapper.get('.legend-bar').attributes('style')).toContain('rgb(62, 1, 76)');
  await minimum.setValue('-5');
  await maximum.setValue('20');
  expect(wrapper.emitted('minimum')).toEqual([[-5]]);
  expect(wrapper.emitted('scale')).toEqual([[20]]);
  await minimum.setValue('10');
  expect(wrapper.emitted('minimum')).toHaveLength(1);
  expect((minimum.element as HTMLInputElement).validationMessage).toContain('less than');
  await maximum.setValue('-2');
  await maximum.setValue('');
  expect(wrapper.emitted('scale')).toHaveLength(1);
  await wrapper.setProps({ raster: { ...raster, minimum: -10, maximum: -2 } });
  await maximum.setValue('-1');
  expect(wrapper.emitted('scale')?.at(-1)).toEqual([-1]);
});

// The map is seen through a black overlay that turns it from 11 down to 10 (Spinal Tap in reverse); the legend matches it.
it('dims the gradient and the above/below-scale caps exactly like the map overlay', async () => {
  expect(mapDimming).toBe(23 / 255);
  expect(Math.abs((1 - mapDimming) - 10 / 11)).toBeLessThan(0.001);
  expect(dimmedColor(rasterColors.clipAbove)).toEqual([232, 195, 0]);
  const rgb = (color: readonly number[]) => `rgb(${dimmedColor(color).join(', ')})`;
  const wrapper = mount(RasterLegend, { props: { raster, locale: 'en' } });
  expect((wrapper.get('.legend-cap.above').element as HTMLElement).style.background).toBe(rgb(rasterColors.clipAbove));
  expect((wrapper.get('.legend-cap.below').element as HTMLElement).style.background).toBe(rgb(rasterColors.clipBelow));
  const bar = wrapper.get('.legend-bar').attributes('style')!;
  for (const value of [-1, 0, 1]) expect(bar).toContain(rgb(rasterColor(value)));
  expect(bar).not.toContain(`rgb(${rasterColor(1).join(', ')})`);
  await wrapper.setProps({ raster: { ...raster, minimum: 0, maximum: 10 } });
  expect((wrapper.get('.legend-cap.above').element as HTMLElement).style.background).toBe(rgb(sequentialRasterColor(1)));
  expect((wrapper.get('.legend-cap.below').element as HTMLElement).style.background).toBe(rgb(sequentialRasterColor(0)));
});

it('renders standalone vector color scales via scale prop and maps values with rasterScaleColor', async () => {
  expect(rasterScaleColor(0, 15)).toEqual(rasterColors.centre);
  expect(rasterScaleColor(-20, 15)).toEqual(rasterColors.clipBelow);
  expect(rasterScaleColor(20, 15)).toEqual(rasterColors.clipAbove);
  expect(rasterScaleColor(Number.NaN, 15)).toBeUndefined();

  const wrapper = mount(RasterLegend, {
    props: { scale: { id: 'prebas', title: 'Net biome emissions', note: 'Per PREBAS forest area', units: 'kg CO2eq ha-1 year-1', maximum: 5000 }, locale: 'en' },
  });
  expect(wrapper.get('.legend-variable').text()).toBe('Net biome emissions');
  expect(wrapper.get('.legend-note').text()).toBe('Per PREBAS forest area');
  expect(wrapper.get('.legend-unit-row').text()).toContain('kg CO2eq ha⁻¹ year⁻¹');
  const input = wrapper.get('input.legend-maximum');
  expect((input.element as HTMLInputElement).value).toBe('5000');
  await input.setValue('8000');
  expect(wrapper.emitted('scale')).toEqual([[8000]]);
});


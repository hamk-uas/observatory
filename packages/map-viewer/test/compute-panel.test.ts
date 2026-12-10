import { afterEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import AddLayerPanel from '../src/components/AddLayerPanel.vue';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import { defaultViewerLabels } from '../src/labels';
import { createViewerContext, viewerContextKey } from '../src/viewer/context';

afterEach(() => vi.unstubAllGlobals());

it('offers a region selector, retains custom names and emits a URL-stable selected builtin', async () => {
  const panel = mount(AddLayerPanel, { props: { labels: defaultViewerLabels.addLayer, layers: [], builtins: [
    { name: 'country', title: 'Finland', kind: 'geometry', definition: 'builtin(country)' },
    { name: 'regions', title: 'Finland regions', kind: 'geometry', definition: 'builtin(regions)', selector: {
      label: 'Region', options: [{ value: '01', title: 'Uusimaa' }, { value: '21', title: 'Ahvenanmaa' }],
    } },
  ] } });
  try {
    expect(panel.find('.builtin-selection').exists()).toBe(false);
    await panel.get('input[value="builtin:regions"]').setValue();
    expect(panel.get('.builtin-selection').text()).toContain('Region');
    expect(panel.get<HTMLInputElement>('.name input').element.value).toBe('Uusimaa');
    await panel.get('.builtin-selection select').setValue('21');
    expect(panel.get<HTMLInputElement>('.name input').element.value).toBe('Ahvenanmaa');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{ geometry: 'builtin(regions,21)' }]);
    await panel.get('.name input').setValue('My region');
    await panel.get('.builtin-selection select').setValue('01');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{ geometry: 'builtin(regions,01)', name: 'My region' }]);
    await panel.get('.builtin-selection select').setValue('');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('input[value="builtin:country"]').setValue();
    expect(panel.find('.builtin-selection').exists()).toBe(false);
  } finally { panel.unmount(); }
});

it('offers conversion presets and editable text fields, permits reduced series and reports invalid factors', async () => {
  const equivalence = { fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' };
  const context = createViewerContext({ unitConversions: [{ id: 'co2', title: 'CO2 to mass', ...equivalence }] });
  const panel = mount(AddLayerPanel, { props: { builtins: [], labels: defaultViewerLabels.addLayer, layers: [
    { id: 'a', title: 'Raster', kind: 'raster' },
    { id: 's', title: 'Spatial sum', kind: 'series', computed: true },
    { id: 't', title: 'Tabular source', kind: 'series' },
  ] }, global: { provide: { [viewerContextKey as symbol]: context } } });
  try {
    await panel.get('select').setValue('convert');
    expect(panel.findAll('[role="combobox"]')).toHaveLength(1);
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.findAll('select')[1]!.setValue('co2');
    expect(panel.get<HTMLInputElement>('[data-conversion="toValue"]').element.value).toBe(equivalence.toValue);
    await panel.get('[role="combobox"]').trigger('click');
    expect(panel.findAll('[role="option"]').map(option => option.text())).toEqual(['Raster', 'Spatial sum']);
    await panel.get('[data-value="s"]').trigger('click');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{ name: 'Computed layer', compute: { kind: 'convert', input: 's', ...equivalence } }]);
    await panel.get('[data-conversion="toValue"]').setValue('Infinity');
    expect(panel.get('[role="alert"]').text()).toContain('positive finite');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('[data-conversion="toValue"]').setValue('2.5');
    await panel.get('[data-conversion="toUnit"]').setValue('kg / year');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{ name: 'Computed layer', compute: { kind: 'convert', input: 's', fromUnit: equivalence.fromUnit, toValue: '2.5', toUnit: 'kg / year' } }]);
  } finally { panel.unmount(); }
});

it('omits URL aliases from computation selector labels while retaining their values', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const wrapper = mount(ViewerLayers, { props: { layers: [
    { id: 'a', featureId: 'f', variable: 'Flux' },
    { id: 'bb', featureId: 'f', variable: 'Area' },
    { id: 'c', compute: { kind: 'multiply', left: 'a', right: 'bb' }, name: 'Product' },
  ], rasters: ['a', 'bb', 'c'], sources: [], label: 'Layers', removeLabel: 'Remove', addLabels: defaultViewerLabels.addLayer } });
  try {
    await wrapper.get('button.add-layer').trigger('click');
    const panel = wrapper.getComponent(AddLayerPanel);
    await panel.findAll('[role="combobox"]')[0]!.trigger('click');
    const options = panel.findAll('[role="option"]');
    expect(options.map(option => option.text())).toEqual(['Flux', 'Area', 'Product']);
    expect(options.map(option => option.attributes('data-value'))).toEqual(['a', 'bb', 'c']);
    expect(options[0]!.findAll('svg')).toHaveLength(1);
    expect(options[2]!.findAll('svg')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it('offers typed inputs and emits each operation including self multiplication', async () => {
  const panel = mount(AddLayerPanel, { props: { builtins: [], labels: defaultViewerLabels.addLayer, layers: [
    { id: 'a', title: 'Raster', kind: 'raster' }, { id: 'g', title: 'Finland', kind: 'geometry' }, { id: 's', title: 'Series', kind: 'series' },
  ] } });
  try {
    await panel.findAll('[role="combobox"]')[0]!.trigger('click');
    expect(panel.findAll('[role="option"]').map(option => option.text())).toEqual(['Raster']);
    await panel.findAll('[role="combobox"]')[0]!.trigger('keydown', { key: 'Escape' });
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{ name: 'Computed layer', compute: { kind: 'mask', input: 'a', geometry: 'g' } }]);
    await panel.findAll('select')[0]!.setValue('multiply');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{ name: 'Computed layer', compute: { kind: 'multiply', left: 'a', right: 'a' } }]);
    await panel.findAll('select')[0]!.setValue('sum');
    expect(panel.findAll('[role="combobox"]')).toHaveLength(1);
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![2]).toEqual([{ name: 'Computed layer', compute: { kind: 'sum', input: 'a' } }]);
    await panel.findAll('select')[0]!.setValue('area');
    expect(panel.findAll('[role="combobox"]')).toHaveLength(1);
    expect(panel.text()).toContain('Ellipsoidal surface area');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![3]).toEqual([{ name: 'Computed layer', compute: { kind: 'area', input: 'a' } }]);
    for (const [index, kind] of ['mean', 'weighted-sum', 'weighted-mean'].entries()) {
      await panel.findAll('select')[0]!.setValue(kind);
      expect(panel.findAll('[role="combobox"]')).toHaveLength(1);
      await panel.get('form').trigger('submit');
      expect(panel.emitted('add')![4 + index]).toEqual([{ name: 'Computed layer', compute: { kind, input: 'a' } }]);
    }
  } finally { panel.unmount(); }
});

it('prevents removing inputs until dependent compute layers are removed', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const wrapper = mount(ViewerLayers, { props: { layers: [
    { id: 'a', featureId: 'f', variable: 'raster' }, { id: 's', compute: { kind: 'sum', input: 'a' }, name: 'Total' },
  ], rasters: ['a'], sources: [], label: 'Layers', removeLabel: 'Remove', addLabels: defaultViewerLabels.addLayer } });
  try {
    expect(wrapper.get('[data-layer-id="a"] .remove-layer').attributes('disabled')).toBeDefined();
    expect(wrapper.get('[data-layer-id="s"] .remove-layer').attributes('disabled')).toBeUndefined();
    await wrapper.get('[data-layer-id="s"] .remove-layer').trigger('click');
    expect(wrapper.emitted('update:layers')![0]).toEqual([[{ id: 'a', featureId: 'f', variable: 'raster' }]]);
  } finally { wrapper.unmount(); }
});

it('requires an explicit spatial correlation choice when reducing a raster with undeclared spatial correlation', async () => {
  const panel = mount(AddLayerPanel, { props: { builtins: [], labels: defaultViewerLabels.addLayer, layers: [
    { id: 'a', title: 'CH4_column_volume_mixing_ratio_dry_air', kind: 'raster', hasUncertainty: true, needsSpatialCorrelation: true },
  ] } });
  try {
    await panel.get('select').setValue('weighted-mean');
    const corrSelect = panel.get<HTMLSelectElement>('[data-spatial-correlation]');
    expect(corrSelect.element.value).toBe('');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();

    await corrSelect.setValue('independent');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'weighted-mean', input: 'a', spatialCorrelation: 'independent' },
    }]);

    await corrSelect.setValue('correlated');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'weighted-mean', input: 'a', spatialCorrelation: 'correlated' },
    }]);
  } finally { panel.unmount(); }
});


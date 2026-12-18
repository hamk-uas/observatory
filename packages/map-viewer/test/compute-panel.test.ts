import { afterEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import AddLayerPanel from '../src/components/AddLayerPanel.vue';
import LayerInfoPanel from '../src/components/LayerInfoPanel.vue';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import { defaultViewerLabels } from '../src/labels';
import { createViewerContext, viewerContextKey } from '../src/viewer/context';
import { dlmTimeSeriesPlugin } from '../src/viewer/dlm-plugin';

afterEach(() => vi.unstubAllGlobals());

it('offers a region selector, retains custom names and emits a URL-stable selected builtin', async () => {
  const panel = mount(AddLayerPanel, { props: { labels: defaultViewerLabels.addLayer, layers: [], builtins: [
    { name: 'country', title: 'Finland', kind: 'geometry', definition: 'builtin(country)' },
    { name: 'regions', title: 'Finland regions', kind: 'geometry', definition: 'builtin(regions)', selector: {
      label: 'Region', options: [{ value: '01', title: 'Uusimaa' }, { value: '21', title: 'Ahvenanmaa' }],
    } },
  ] } });
  try {
    expect(panel.findAll<HTMLInputElement>('input[type="radio"]').every(radio => !radio.element.checked)).toBe(true);
    expect(panel.find('.options-divider').exists()).toBe(false);
    expect(panel.find('.category-options').exists()).toBe(false);
    expect(panel.find('.builtin-selection').exists()).toBe(false);
    await panel.get('input[value="builtin:regions"]').setValue();
    expect(panel.find('.options-divider').exists()).toBe(true);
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
    await panel.get('input[value="compute"]').setValue(true);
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
    await panel.get('input[value="compute"]').setValue(true);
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
    await panel.get('input[value="compute"]').setValue(true);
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
    await panel.get('input[value="compute"]').setValue(true);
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

it('hides linear-trend unless enabled in ViewerContext, and accepts both tabular and reduced 1D series when enabled', async () => {
  const layers = [
    { id: 'r', title: 'Raster', kind: 'raster' as const },
    { id: 'g', title: 'Region', kind: 'geometry' as const },
    { id: 's', title: 'ROI mean', kind: 'series' as const, computed: true },
    { id: 't', title: 'Station CH4', kind: 'series' as const },
  ];
  const withoutDlm = mount(AddLayerPanel, { props: { builtins: [], labels: defaultViewerLabels.addLayer, layers } });
  try {
    await withoutDlm.get('input[value="compute"]').setValue(true);
    expect(withoutDlm.find('option[value="linear-trend"]').exists()).toBe(false);
    expect(withoutDlm.find('option[value="dlm-trend"]').exists()).toBe(false);
  } finally { withoutDlm.unmount(); }

  const dlmContext = createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin({ worker: false })] });
  const withDlm = mount(AddLayerPanel, {
    props: { builtins: [], labels: defaultViewerLabels.addLayer, layers },
    global: { provide: { [viewerContextKey as symbol]: dlmContext } },
  });
  try {
    await withDlm.get('input[value="compute"]').setValue(true);
    expect(withDlm.find('option[value="linear-trend"]').exists()).toBe(true);
    expect(withDlm.find('option[value="dlm-trend"]').exists()).toBe(true);
    await withDlm.get('select').setValue('linear-trend');
    expect(withDlm.get<HTMLInputElement>('.name input').element.value).toBe('Linear trend (DLM)');

    await withDlm.get('[role="combobox"]').trigger('click');
    expect(withDlm.findAll('[role="option"]').map(opt => opt.text())).toEqual(['ROI mean', 'Station CH4']);
    await withDlm.get('[data-value="t"]').trigger('click');

    await withDlm.get('form').trigger('submit');
    expect(withDlm.emitted('add')![0]).toEqual([{
      name: 'Linear trend (DLM)',
      compute: { kind: 'linear-trend', input: 't' },
    }]);

    // Invalid date disables submission and surfaces an alert.
    await withDlm.get('[data-trend-start]').setValue('2024-02-30');
    expect(withDlm.get('[role="alert"]').text()).toContain('YYYY-MM-DD');
    expect(withDlm.get('.add-button').attributes('disabled')).toBeDefined();

    await withDlm.get('[data-trend-start]').setValue('2020-01-01');
    await withDlm.get('[data-trend-end]').setValue('2023-12-31');
    await withDlm.get('[data-trend-obs-noise]').setValue('residuals');
    expect(withDlm.find('[role="alert"]').exists()).toBe(false);
    await withDlm.get('form').trigger('submit');
    expect(withDlm.emitted('add')![1]).toEqual([{
      name: 'Linear trend (DLM)',
      compute: { kind: 'linear-trend', input: 't', startDate: '2020-01-01', endDate: '2023-12-31', obsNoise: 'residuals' },
    }]);

    // Switch to full DLM trend: updates preset names per output component and validates period/forecast/harmonics.
    await withDlm.get('select').setValue('dlm-trend');
    expect(withDlm.get<HTMLInputElement>('.name input').element.value).toBe('Dynamic linear model (DLM)');

    await withDlm.get('[data-dlm-component]').setValue('slope');
    expect(withDlm.get<HTMLInputElement>('.name input').element.value).toBe('DLM trend slope');

    await withDlm.get('[data-dlm-component]').setValue('level+seasonal');
    expect(withDlm.get<HTMLInputElement>('.name input').element.value).toBe('DLM trend + seasonal');

    // Setting harmonics=0 resets seasonal output back to level.
    await withDlm.get('[data-dlm-harmonics]').setValue('0');
    expect(withDlm.get<HTMLSelectElement>('[data-dlm-component]').element.value).toBe('level');
    expect(withDlm.find('[data-dlm-period]').exists()).toBe(false);

    await withDlm.get('[data-dlm-harmonics]').setValue('1');
    await withDlm.get('[data-dlm-ar]').setValue('0');
    await withDlm.get('[data-dlm-period]').setValue('-5');
    expect(withDlm.get('[role="alert"]').text()).toContain('positive seasonal period');
    expect(withDlm.get('.add-button').attributes('disabled')).toBeDefined();

    await withDlm.get('[data-dlm-period]').setValue('365.25');
    await withDlm.get('[data-dlm-forecast]').setValue('365');
    await withDlm.get('[data-dlm-component]').setValue('slope');
    expect(withDlm.find('[role="alert"]').exists()).toBe(false);
    await withDlm.get('form').trigger('submit');
    expect(withDlm.emitted('add')![2]).toEqual([{
      name: 'DLM trend slope',
      compute: {
        kind: 'dlm-trend',
        input: 't',
        component: 'slope',
        harmonics: 1,
        arOrder: 0,
        periodDays: 365.25,
        forecastDays: 365,
      },
    }]);
  } finally { withDlm.unmount(); }
});

it('supports linear-trend forecasting, fixed scalar obsStd, process grouping, and 1-click DLM parameter transfer', async () => {
  const layers = [
    { id: 's', title: 'Sodankylä CH4 mean', kind: 'series' as const, computed: true },
    { id: 'e', title: 'East Trout Lake CH4 mean', kind: 'series' as const, computed: true },
    { id: 'd', title: 'Sodankylä DLM', kind: 'series' as const, computed: true },
  ];
  const computedMetadata = {
    d: {
      'dlm:summary': {
        kind: 'dlm-trend',
        harmonics: 2,
        arOrder: 1,
        processStd: [0, 0.00174, 0.0951, 0.0951, 0.0951, 0.0951, 18.6],
        arCoefficients: [0.423],
      },
    },
  };
  const dlmContext = createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin({ worker: false })] });
  const panel = mount(AddLayerPanel, {
    props: { builtins: [], labels: defaultViewerLabels.addLayer, layers, computedMetadata },
    global: { provide: { [viewerContextKey as symbol]: dlmContext } },
  });
  try {
    await panel.get('input[value="compute"]').setValue(true);
    // Linear trend with 5-year forecast and fixed scalar observation noise (Figure 4 bottom + CLI fixed obsStd).
    await panel.get('select').setValue('linear-trend');
    await panel.get('[data-dlm-forecast]').setValue('1826');
    await panel.get('[data-trend-obs-noise]').setValue('fixed');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('[data-trend-fixed-obs]').setValue('1.25');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{
      name: 'Linear trend (DLM)',
      compute: { kind: 'linear-trend', input: 's', obsNoise: 'fixed', fixedObsStd: 1.25, forecastDays: 1826 },
    }]);

    // DLM trend: transfer fitted Sodankylä parameters onto East Trout Lake (Figure 9 bottom).
    await panel.get('select').setValue('dlm-trend');
    await panel.get('[role="combobox"]').trigger('click');
    await panel.get('[data-value="e"]').trigger('click');
    await panel.get('[data-dlm-transfer]').setValue('d');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{
      name: 'Dynamic linear model (DLM)',
      compute: {
        kind: 'dlm-trend',
        input: 'e',
        fixedProcessStd: [0, 0.00174, 0.0951, 0.0951, 0.0951, 0.0951, 18.6],
        fixedArCoefficients: 0.423,
      },
    }]);

    // Typing canonical default `0, _, _, _, _, _, _` omits fixedProcessStd cleanly.
    await panel.get('[data-dlm-fixed-process]').setValue('0, _, _, _, _, _, _');
    await panel.get('[data-dlm-fixed-ar]').setValue('');
    await panel.get('[data-dlm-grouping]').setValue('free');
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![2]).toEqual([{
      name: 'Dynamic linear model (DLM)',
      compute: {
        kind: 'dlm-trend',
        input: 'e',
        seasonalProcessGrouping: 'free',
      },
    }]);
  } finally { panel.unmount(); }
});

it('requires multiscale level selection for mask/series/area/mismatched multiply, allows multiscale convert/matching multiply, and offers multiscale GeoTIFF export choices', async () => {
  const msLevels = [
    { level: 0, id: '0', shape: [800, 7200] as const, resolution: [0.05, 0.05] as const, scale: [1, 1] as const, crs: 'EPSG:4326' },
    { level: 1, id: '1', shape: [400, 3600] as const, resolution: [0.1, 0.1] as const, scale: [2, 2] as const, crs: 'EPSG:4326' },
    { level: 2, id: '2', shape: [200, 1800] as const, resolution: [0.2, 0.2] as const, scale: [4, 4] as const, crs: 'EPSG:4326' },
  ];
  const panel = mount(AddLayerPanel, { props: { builtins: [], labels: defaultViewerLabels.addLayer, layers: [
    { id: 'ms', title: 'CH4 multiscales', kind: 'raster', multiscaleLevels: msLevels, hasUncertainty: true, needsSpatialCorrelation: true },
    { id: 'ms2', title: 'CH4 copy', kind: 'raster', multiscaleLevels: msLevels },
    { id: 'single', title: 'Masked CH4', kind: 'raster' },
    { id: 'g', title: 'Finland', kind: 'geometry' },
  ] } });
  try {
    await panel.get('input[value="compute"]').setValue(true);
    await panel.vm.$nextTick();
    // Default operation is `mask` with `ms` selected -> requires `[data-multiscale-level]` with no default.
    const maskLevelSelect = panel.get<HTMLSelectElement>('[data-multiscale-level]');
    expect(maskLevelSelect.element.value).toBe('');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    expect(maskLevelSelect.findAll('option').map(o => o.text())).toEqual([
      'Choose multiscale level…',
      "'0' — 1×1, 0.05° (800 × 7\u202f200)",
      "'1' — 2×2, 0.1° (400 × 3\u202f600)",
      "'2' — 4×4, 0.2° (200 × 1\u202f800)",
    ]);
    await maskLevelSelect.setValue('2');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'mask', input: 'ms', geometry: 'g', multiscaleLevel: 2 },
    }]);

    // Switching input to single-scale `single` hides the selector and clears `multiscaleLevel`.
    await panel.findAll('[role="combobox"]')[0]!.trigger('click');
    await panel.get('[data-value="single"]').trigger('click');
    expect(panel.find('[data-multiscale-level]').exists()).toBe(false);
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'mask', input: 'single', geometry: 'g' },
    }]);

    // Spatial reduction over multiscale `ms` requires both multiscaleLevel and spatialCorrelation.
    await panel.findAll('[role="combobox"]')[0]!.trigger('click');
    await panel.get('[data-value="ms"]').trigger('click');
    await panel.get('select').setValue('weighted-mean');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('[data-multiscale-level]').setValue('1');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('[data-spatial-correlation]').setValue('independent');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![2]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'weighted-mean', input: 'ms', spatialCorrelation: 'independent', multiscaleLevel: 1 },
    }]);

    // `convert` on multiscale `ms` passes multiscales through without asking for a level.
    await panel.get('select').setValue('convert');
    expect(panel.find('[data-multiscale-level]').exists()).toBe(false);
    await panel.get('[data-conversion="fromUnit"]').setValue('ppbv');
    await panel.get('[data-conversion="toValue"]').setValue('0.001');
    await panel.get('[data-conversion="toUnit"]').setValue('ppmv');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![3]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'convert', input: 'ms', fromUnit: 'ppbv', toValue: '0.001', toUnit: 'ppmv' },
    }]);

    // `multiply` of matching pyramids (`ms` × `ms2`) passes multiscales through; `ms` × `single` requires `leftMultiscaleLevel`.
    await panel.get('select').setValue('multiply');
    expect(panel.find('[data-left-multiscale-level]').exists()).toBe(false);
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.findAll('[role="combobox"]')[1]!.trigger('click');
    await panel.findAll('[data-value="single"]').at(-1)!.trigger('click');
    expect(panel.get('[data-left-multiscale-level]').exists()).toBe(true);
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('[data-left-multiscale-level]').setValue('2');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![4]).toEqual([{
      name: 'Computed layer',
      compute: { kind: 'multiply', left: 'ms', right: 'single', leftMultiscaleLevel: 2 },
    }]);
  } finally { panel.unmount(); }

  // Multiscale computed raster offers a GeoTIFF multiscale level picker menu in ViewerLayers.
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const layersHost = mount(ViewerLayers, { props: {
    layers: [
      { id: 'ms', featureId: 'f', variable: 'ch4' },
      { id: 'conv', compute: { kind: 'convert', input: 'ms', fromUnit: 'ppbv', toValue: '0.001', toUnit: 'ppmv' }, name: 'CH4 ppmv' },
    ],
    rasters: ['ms', 'conv'],
    multiscales: { ms: msLevels, conv: msLevels },
    downloadable: ['ms', 'conv'],
    sources: [],
    label: 'Layers',
    removeLabel: 'Remove',
    addLabels: defaultViewerLabels.addLayer,
  } });
  try {
    await layersHost.get('[data-layer-id="ms"] .download-multiscale-layer').trigger('click');
    const sourceOptions = layersHost.findAll('[data-download-level]');
    expect(sourceOptions).toHaveLength(3);
    await sourceOptions[1]!.trigger('click');
    expect(layersHost.emitted('download')![0]).toEqual(['ms', 1]);

    await layersHost.get('[data-layer-id="conv"] .download-multiscale-layer').trigger('click');
    const menuOptions = layersHost.findAll('[data-download-level]');
    expect(menuOptions).toHaveLength(3);
    await menuOptions[2]!.trigger('click');
    expect(layersHost.emitted('download')![1]).toEqual(['conv', 2]);
  } finally { layersHost.unmount(); }
});

it('preserves free-form decimal typing (0.001) and Backspace edits in DLM inputs and validates on apply', async () => {
  const typeInput = async (wrapper: ReturnType<typeof mount>, selector: string, text: string) => {
    const input = wrapper.get<HTMLInputElement>(selector);
    input.element.value = text;
    await input.trigger('input');
    return input.element;
  };

  const dlmContext = createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin({ worker: false })] });
  const layers = [{ id: 's', title: 'CH4 mean', kind: 'series' as const, computed: true }];
  const panel = mount(AddLayerPanel, {
    props: { builtins: [], labels: defaultViewerLabels.addLayer, layers },
    global: { provide: { [viewerContextKey as symbol]: dlmContext } },
  });
  try {
    await panel.get('input[value="compute"]').setValue(true);
    await panel.get('select').setValue('dlm-trend');

    const details = panel.get<HTMLDetailsElement>('[data-dlm-advanced]');
    details.element.open = true;
    await details.trigger('toggle');

    // Keystroke-by-keystroke decimal entry (`0` -> `0.` -> `0.0` -> `0.00` -> `0.001`) must never eat `.0`.
    for (const partial of ['0', '0.', '0.0', '0.00', '0.001']) {
      const el = await typeInput(panel, '[data-dlm-fixed-process]', partial);
      expect(el.value).toBe(partial);
      expect(panel.find('[role="alert"]').exists()).toBe(false);
    }
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();

    // Same free-form decimal typing for fixed obs noise, period, and signed AR coefficient.
    await panel.get('[data-trend-obs-noise]').setValue('fixed');
    for (const partial of ['0', '0.', '0.0', '0.00', '0.001']) {
      const el = await typeInput(panel, '[data-trend-fixed-obs]', partial);
      expect(el.value).toBe(partial);
    }
    for (const partial of ['365', '365.', '365.0', '365.00', '365.001']) {
      const el = await typeInput(panel, '[data-dlm-period]', partial);
      expect(el.value).toBe(partial);
    }
    for (const partial of ['-', '-0', '-0.', '-0.0', '-0.00', '-0.005']) {
      const el = await typeInput(panel, '[data-dlm-fixed-ar]', partial);
      expect(el.value).toBe(partial);
    }
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![0]).toEqual([{
      name: 'Dynamic linear model (DLM)',
      compute: {
        kind: 'dlm-trend',
        input: 's',
        periodDays: 365.001,
        obsNoise: 'fixed',
        fixedObsStd: 0.001,
        fixedProcessStd: 0.001,
        fixedArCoefficients: -0.005,
      },
    }]);

    // Mid-vector Backspace (`0.001` -> `0.00` -> `0.0` -> `0.` -> `_`) and clearing must neither rewrite text nor close <details>.
    await typeInput(panel, '[data-dlm-fixed-process]', '0, 0.001, _, _, _, _, _');
    for (const step of [
      '0, 0.00, _, _, _, _, _',
      '0, 0.0, _, _, _, _, _',
      '0, 0., _, _, _, _, _',
      '0, _, _, _, _, _, _',
      '',
    ]) {
      const el = await typeInput(panel, '[data-dlm-fixed-process]', step);
      expect(el.value).toBe(step);
      expect(details.element.open).toBe(true);
    }

    // Incomplete vector stays editable without premature alert while focused, then validates on blur/apply.
    await typeInput(panel, '[data-dlm-fixed-process]', '0, 0.001, ');
    expect(panel.find('[role="alert"]').exists()).toBe(false);
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await panel.get('[data-dlm-fixed-process]').trigger('blur');
    expect(panel.get('[role="alert"]').text()).toBe(defaultViewerLabels.addLayer.invalidDlmOptions);

    // Underscore `_` is accepted as free (MLE) for Fixed AR coefficients on both AR(1) and AR(2), and as scalar all-free on Fixed process σ.
    await panel.get('[data-trend-obs-noise]').setValue('auto');
    await typeInput(panel, '[data-dlm-period]', '');
    expect(panel.get<HTMLInputElement>('[data-dlm-fixed-ar]').attributes('placeholder')).toBe('_');
    const ar1El = await typeInput(panel, '[data-dlm-fixed-ar]', '_');
    expect(ar1El.value).toBe('_');
    await typeInput(panel, '[data-dlm-fixed-process]', '_');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![1]).toEqual([{
      name: 'Dynamic linear model (DLM)',
      compute: {
        kind: 'dlm-trend',
        input: 's',
        fixedProcessStd: [null, null, null, null, null, null, null],
      },
    }]);

    await panel.get('[data-dlm-ar]').setValue('2');
    expect(panel.get<HTMLInputElement>('[data-dlm-fixed-ar]').attributes('placeholder')).toBe('_, _');
    await typeInput(panel, '[data-dlm-fixed-process]', '');
    await typeInput(panel, '[data-dlm-fixed-ar]', '_');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![2]).toEqual([{
      name: 'Dynamic linear model (DLM)',
      compute: {
        kind: 'dlm-trend',
        input: 's',
        arOrder: 2,
      },
    }]);

    await typeInput(panel, '[data-dlm-fixed-ar]', '0.5, _');
    expect(panel.get('.add-button').attributes('disabled')).toBeUndefined();
    await panel.get('form').trigger('submit');
    expect(panel.emitted('add')![3]).toEqual([{
      name: 'Dynamic linear model (DLM)',
      compute: {
        kind: 'dlm-trend',
        input: 's',
        arOrder: 2,
        fixedArCoefficients: [0.5, null],
      },
    }]);
  } finally { panel.unmount(); }

  // LayerInfoPanel preserves in-progress DLM drafts across parent layer-array clones and saves `0.001` cleanly.
  const dlmLayer = {
    id: 'dlm',
    name: 'CH4 DLM',
    compute: { kind: 'dlm-trend' as const, input: 's', fixedProcessStd: [0, 0.00174, null, null, null, null, null] },
  };
  const baseLayers = [{ id: 'r', featureId: 'f', variable: 'ch4' }, { id: 's', compute: { kind: 'mean' as const, input: 'r' } }];
  const info = mount(LayerInfoPanel, {
    props: {
      row: { id: 'dlm', raster: false, geometry: false, layers: [dlmLayer] },
      title: 'CH4 DLM',
      layers: [...baseLayers, dlmLayer],
      inputs: [{ id: 'r', title: 'Raster', kind: 'raster' }, ...layers],
      details: {},
      labels: defaultViewerLabels.layerInfo,
      computeLabels: defaultViewerLabels.addLayer,
      editable: true,
    },
    global: { provide: { [viewerContextKey as symbol]: dlmContext } },
  });
  try {
    expect(info.get<HTMLDetailsElement>('[data-dlm-advanced]').element.open).toBe(true);
    expect(info.get<HTMLInputElement>('[data-dlm-fixed-process]').element.value).toBe('0, 0.00174, _, _, _, _, _');

    const el = await typeInput(info, '[data-dlm-fixed-process]', '0, 0.00, _, _, _, _, _');
    // Parent re-passing a cloned layers array with unchanged compute must not clobber the user's mid-edit draft.
    const clonedLayer = { ...dlmLayer, compute: { ...dlmLayer.compute, fixedProcessStd: [...dlmLayer.compute.fixedProcessStd] } };
    await info.setProps({
      row: { id: 'dlm', raster: false, geometry: false, layers: [clonedLayer] },
      layers: [...baseLayers, clonedLayer],
    });
    expect(el.value).toBe('0, 0.00, _, _, _, _, _');

    await typeInput(info, '[data-dlm-fixed-process]', '0, 0.001, _, _, _, _, _');
    await info.get('form').trigger('submit');
    const saved = info.emitted('save')![0]![0] as Array<{ id: string; compute?: unknown }>;
    expect(saved.find(l => l.id === 'dlm')?.compute).toEqual({
      kind: 'dlm-trend',
      input: 's',
      fixedProcessStd: [0, 0.001, null, null, null, null, null],
    });
  } finally { info.unmount(); }
});



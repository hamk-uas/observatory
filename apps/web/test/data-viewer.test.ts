import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { thematics } from '../src/thematics';
import { messages } from '../src/i18n';
import DataViewerView from '../src/views/DataViewerView.vue';
import MapOverlayLayout from '../src/viewer/MapOverlayLayout';
import TimeSeriesChart from '@observatory/map-viewer/components/TimeSeriesChart.vue';
import TimeRangeTimeline from '@observatory/map-viewer/components/TimeRangeTimeline.vue';

vi.mock('@observatory/map-viewer/components/CatalogMap.vue', () => ({ __esModule: true, default: { name: 'CatalogMap', props: ['rasters', 'padding', 'selectedKeys', 'selectionMode', 'viewOptions', 'interactionOptions'], emits: ['select'], template: '<div class="map" />' } }));
vi.mock('@observatory/map-viewer/components/TimeSeriesChart.vue', () => ({ default: {
  props: ['variable', 'series', 'mapTime', 'range', 'bounds', 'rasterYears', 'aggregationLevels', 'aggregationLabels', 'columnColors', 'notice', 'fullDescription'],
  emits: ['selectYear', 'selectTime', 'update:range'],
  template: '<div class="series-chart">{{ variable.name }}</div>',
} }));
vi.mock('../src/viewer/useNationalCarbonBalance', async () => {
  const { computed, ref } = await import('vue');
  const { finlandRegionOptions } = await import('../src/viewer/builtin-geometries');
  return { useNationalCarbonBalance: (method: { value: string | undefined }, date: { value: string }, titles: Record<string, string>) => {
    const requested = ref('FI');
    const nationalOnly = computed(() => method.value === 'rf-mip-oco2');
    const region = computed({ get: () => nationalOnly.value ? 'FI' : requested.value, set: (value: string) => { if (!nationalOnly.value) requested.value = value; } });
    const regionOptions = computed(() => (nationalOnly.value ? finlandRegionOptions.slice(0, 1) : finlandRegionOptions)
      .map(option => ({ ...option, disabled: method.value === 'prebas-nbe' && option.value === '21' })));
    const selectedRegion = computed(() => finlandRegionOptions.find(option => option.value === region.value)!);
    const chartTitle = computed(() => titles[method.value ?? 'jsbach-himmeli-co2']!.replace('{region}', selectedRegion.value.title));
    const grid = computed(() => method.value === 'jsbach-himmeli-co2' || method.value === 'cif-flexpart-co2');
    return {
    region, selectedRegion, regionOptions, nationalOnly, chartTitle, prebasClimate: ref('RCP4.5'), prebasHarvest: ref('BaseHarv'),
    selectRegion(keys: string[]) { region.value = finlandRegionOptions.find(option => keys.includes(option.key))!.value; },
    series: {}, charts: computed(() => method.value ? [{ id: 'mass', layers: [{ id: 'mass',
      descriptions: [{ text: 'Collection method and citation.', baseHref: 'https://example.org/collection.json' }],
      definition: { name: chartTitle.value, metadata: { units: 'Mt / year', description: 'Variable description.' } },
    }] }] : []),
    rasters: computed(() => grid.value ? [{ id: 'flux', maximum: 15, frame: {
      variable: { name: 'CO2_flux_net', attrs: { units: 'mol m-2 year-1' } },
      asset: { metadata: {} },
    } }] : []),
    mapRecords: ref([]), timeRange: ref([Date.UTC(2015, 0, 1), Date.UTC(2025, 0, 1)]),
    timeBounds: ref([Date.UTC(2015, 0, 1), Date.UTC(2025, 0, 1)]), cursorTime: ref(),
    mapTime: computed(() => Date.parse(date.value)), years: ref([2015, 2024]), mapTimes: ref([Date.UTC(2015, 0, 1), Date.UTC(2024, 0, 1)]),
    errors: ref([]), warnings: computed(() => method.value ? ['Test metadata warning'] : []), loading: ref(false), colorMaximum: {}, colorMinimum: {}, colorDefaults: {}, resetColorScale: vi.fn(),
    rasterBounds: ref([Date.UTC(2015, 0, 1), Date.UTC(2025, 0, 1)]), extent: ref([19, 59, 32, 71]), retry: vi.fn(),
  }; } };
});

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  { desktop: false, overlay: false },
  { desktop: true, overlay: false },
  { desktop: true, overlay: true },
])('uses persistent selectors with desktop=$desktop and overlay=$overlay', async ({ desktop, overlay }) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  let changeChartLayout: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query.includes('1070px') ? overlay : desktop,
    addEventListener: vi.fn((_event, callback) => { if (query.includes('1070px')) changeChartLayout = callback; }),
    removeEventListener: vi.fn(),
  })));
  const resizeCallbacks: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resizeCallbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/data/', name: 'data', component: { template: '<div />' } },
    { path: '/data/:thematicId/', name: 'data-viewer', component: DataViewerView },
  ] });
  await router.push('/data/national-carbon-balance/');
  const wrapper = mount(DataViewerView, { global: { plugins: [router] } });
  try {
    await flushPromises();
    expect(warn).toHaveBeenCalledWith('Test metadata warning');
    expect(wrapper.find('.data-notices').exists()).toBe(false);
    expect(wrapper.findComponent(MapOverlayLayout).props('items').some((item: { id: string }) => item.id === 'notices')).toBe(false);
    const map = wrapper.findComponent({ name: 'CatalogMap' });
    map.vm.$emit('raster-error', 'Test raster failure');
    await flushPromises();
    expect(wrapper.get('.data-notices [role="alert"]').text()).toBe('Test raster failure');
    expect(wrapper.find('.data-notices details').exists()).toBe(false);
    await wrapper.get('.data-notices button').trigger('click');
    expect(wrapper.find('.data-notices').exists()).toBe(false);
    expect(wrapper.find('.strip').element.scrollTo).toHaveBeenCalled();
    expect(wrapper.find('.viewer-layout').classes().includes('chart-overlay')).toBe(overlay);
    expect(wrapper.find('.map-resizer').exists()).toBe(desktop);
    wrapper.findComponent(MapOverlayLayout).vm.$emit('padding', [20, 80, 120, 400]);
    await flushPromises();
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('padding')).toEqual([20, 80, 120, 400]);
    const legend = wrapper.find('.raster-legend');
    expect(legend.text()).toContain('CO2_flux_net');
    expect(legend.text()).not.toContain('2024');
    expect(legend.find('input').element).toHaveProperty('value', '15');
    expect(legend.find('.legend-bar').attributes('style')).toContain('linear-gradient(to top');
    expect(wrapper.find('.grid-status').exists()).toBe(false);
    expect(legend.classes()).toContain('map-control');
    if (overlay) {
      const layout = wrapper.find('.viewer-layout');
      const chartElement = wrapper.find('.series-chart').element;
      const existingMap = wrapper.find('.map').element;
      expect(wrapper.find('.overlay-charts-right > .align-center .series-chart').exists()).toBe(true);
      changeChartLayout({ matches: false });
      await flushPromises();
      expect(layout.classes()).not.toContain('chart-overlay');
      expect(wrapper.find('.overlay-below .series-chart').exists()).toBe(true);
      expect((layout.element as HTMLElement).style.getPropertyValue('--section-peek')).toBe('48px');
      changeChartLayout({ matches: true });
      await flushPromises();
      expect(wrapper.find('.overlay-charts-right > .align-center .series-chart').exists()).toBe(true);
      expect(wrapper.find('.series-chart').element).toBe(chartElement);
      expect(wrapper.find('.map').element).toBe(existingMap);
    }
    const mapElement = wrapper.find('.map').element;
    const thematicToggle = wrapper.find('.panel[aria-current="page"] .thematic-toggle');
    expect(thematicToggle.attributes('aria-expanded')).toBe('true');
    expect((wrapper.find('.thematic-content').element as HTMLElement).style.display).not.toBe('none');
    const closeThematic = wrapper.find('.thematic-close');
    expect(closeThematic.classes()).toContain('close-button');
    expect(closeThematic.attributes('aria-label')).toBe(messages.closeThematic);
    expect(closeThematic.attributes('title')).toBe(messages.closeThematic);
    const restoreFocus = vi.spyOn(thematicToggle.element as HTMLButtonElement, 'focus');
    await closeThematic.trigger('click');
    expect(restoreFocus).toHaveBeenCalledOnce();
    expect(thematicToggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.thematic-content').isVisible()).toBe(false);
    await thematicToggle.trigger('click');
    expect(thematicToggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.thematic-content').attributes('style')).not.toContain('display: none');
    expect(wrapper.find('.thematic-content').text()).toContain('HIKET');
    const timeToggle = wrapper.find('.time-disclosure .selector-toggle');
    const methodToggle = wrapper.find('.method-disclosure .selector-toggle');
    expect(timeToggle.attributes('aria-expanded')).toBe('false');
    // The national view opens with its methods listed.
    expect(methodToggle.attributes('aria-expanded')).toBe('true');
    expect(timeToggle.text()).toContain('Time');
    expect(timeToggle.text()).toContain('2024');
    expect(wrapper.find('.method-selector input:checked + span').text()).toBe('JSBACH-HIMMELI CO2');
    expect(wrapper.find('.method-selector input:checked').element).toHaveProperty('value', 'jsbach-himmeli-co2');
    const regionControl = wrapper.get('.region-disclosure select');
    expect(regionControl.findAll('option')).toHaveLength(20);
    expect(regionControl.element).toHaveProperty('value', 'FI');
    await regionControl.setValue('01');
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('selectedKeys')).toEqual(['region-01']);
    expect(wrapper.find('.series-chart').text()).toContain('Uusimaa');
    wrapper.findComponent({ name: 'CatalogMap' }).vm.$emit('select', ['finland']);
    await flushPromises();
    expect(regionControl.element).toHaveProperty('value', 'FI');
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('selectionMode')).toBe('cycle');
    // The national map does not rotate, like the generic Data Viewer.
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('viewOptions')).toEqual({ enableRotation: false });
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('interactionOptions')).toEqual({ altShiftDragRotate: false, pinchRotate: false });
    await wrapper.get('.region-disclosure .selector-toggle').trigger('click');
    expect(wrapper.get('.region-disclosure .selector-toggle').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.series-chart').text()).toContain('calculated from JSBACH-HIMMELI CO2');
    const chart = wrapper.findComponent(TimeSeriesChart);
    expect(chart.props('notice')).toBe(messages.chart.computedNotice);
    expect(chart.props('fullDescription')).toBe(true);
    expect(chart.props('columnColors')).toEqual({ positive: '#c80000', negative: '#0000c8', zero: '#dcdcdc' });
    expect(chart.props('variable').metadata).toMatchObject({ units: 'Mt / year', description: 'Variable description.' });
    expect(chart.props('series')[0].descriptions).toEqual([
      { text: 'Collection method and citation.', baseHref: 'https://example.org/collection.json' },
      { text: messages.chart.description },
    ]);
    expect(chart.props('rasterYears')).toEqual([2015, 2024]);
    expect(chart.props('aggregationLevels')).toContainEqual({ step: 'P1Y', label: 'Yearly' });
    expect(wrapper.find('.time-disclosure .selector-content').isVisible()).toBe(false);
    await timeToggle.trigger('click');
    expect(timeToggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('.region-disclosure .selector-toggle').attributes('aria-expanded')).toBe(desktop ? 'true' : 'false');
    if (desktop) await wrapper.get('.region-disclosure .selector-toggle').trigger('click');
    const timeline = wrapper.findComponent(TimeRangeTimeline);
    timeline.vm.$emit('update:mapTime', Date.UTC(2015, 0, 1));
    await flushPromises();
    expect(chart.props('mapTime')).toBe(Date.UTC(2015, 0, 1));
    chart.vm.$emit('selectYear', 2024);
    await flushPromises();
    expect(timeline.props('mapTime')).toBe(Date.UTC(2024, 0, 1));
    chart.vm.$emit('selectYear', 2015);
    chart.vm.$emit('update:range', [Date.UTC(2016, 0, 1), Date.UTC(2025, 0, 1)]);
    await flushPromises();
    expect(timeline.props('modelValue')).toEqual([Date.UTC(2016, 0, 1), Date.UTC(2025, 0, 1)]);
    expect(timeToggle.text()).not.toContain('2015');
    // On desktop Method is still expanded; on phones opening another selector collapsed it.
    if (methodToggle.attributes('aria-expanded') !== 'true') await methodToggle.trigger('click');
    expect(timeToggle.attributes('aria-expanded')).toBe(String(desktop));
    expect(methodToggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.findAll('.method-selector .method-option span').map(option => option.text())).toEqual(['JSBACH-HIMMELI CO2', 'Random Forest OCO-2 MIP', 'CIF-FLEXPART total posterior CO2', 'PREBAS NBE']);
    for (const method of ['rf-mip-oco2', 'cif-flexpart-co2', 'prebas-nbe', 'jsbach-himmeli-co2']) {
      await wrapper.find(`.method-selector input[value="${method}"]`).setValue();
      await flushPromises();
      expect(wrapper.find('.method-selector input:checked').element).toHaveProperty('value', method);
      const hasGrid = method === 'jsbach-himmeli-co2' || method === 'cif-flexpart-co2', hasData = hasGrid || method === 'rf-mip-oco2' || method === 'prebas-nbe';
      expect(wrapper.find('.series-chart').exists()).toBe(hasData);
      if (hasData) expect(wrapper.findComponent(TimeSeriesChart).props('notice')).toBe(method === 'rf-mip-oco2' ? undefined : messages.chart.computedNotice);
      expect(wrapper.find('.raster-legend').exists()).toBe(hasGrid);
      expect(wrapper.find('.map-fade').exists()).toBe(hasData && !overlay);
      expect(wrapper.findComponent({ name: 'CatalogMap' }).props('rasters')).toHaveLength(hasGrid ? 1 : 0);
      expect(wrapper.find('.map').element).toBe(mapElement);
      expect(wrapper.findAll('.method-selector input')).toHaveLength(4);
      expect(wrapper.findAll('.scenario-disclosure')).toHaveLength(method === 'prebas-nbe' ? 2 : 0);
      expect(wrapper.find('.region-disclosure p').exists()).toBe(false);
      expect(wrapper.find('.scenario-disclosure p').exists()).toBe(false);
      if (method === 'prebas-nbe') {
        const climate = wrapper.get(`select[aria-label="${messages.prebas.climate}"]`);
        const harvest = wrapper.get(`select[aria-label="${messages.prebas.harvest}"]`);
        expect(climate.element).toHaveProperty('value', 'RCP4.5');
        expect(harvest.element).toHaveProperty('value', 'BaseHarv');
        expect(climate.findAll('option')).toHaveLength(3);
        expect(harvest.findAll('option')).toHaveLength(4);
        await climate.setValue('RCP2.6');
        await harvest.setValue('NoHarv');
        expect(climate.element).toHaveProperty('value', 'RCP2.6');
        expect(harvest.element).toHaveProperty('value', 'NoHarv');
        expect(wrapper.get('.region-disclosure option[value="21"]').attributes('disabled')).toBeDefined();
      }
      const regionSelect = wrapper.get('.region-disclosure select');
      expect(regionSelect.attributes('disabled') !== undefined).toBe(method === 'rf-mip-oco2');
      expect(regionSelect.element).toHaveProperty('value', 'FI');
      expect(regionSelect.findAll('option')).toHaveLength(method === 'rf-mip-oco2' ? 1 : 20);
      if (method === 'rf-mip-oco2') {
        expect(wrapper.find('.series-chart').text()).toBe(messages.chart.rfMipTitle);
        const rfChart = wrapper.findComponent(TimeSeriesChart);
        expect(rfChart.props('columnColors')).toEqual({ positive: '#c80000', negative: '#0000c8', zero: '#dcdcdc' });
        expect(rfChart.props('mapTime')).toBeUndefined();
        expect(rfChart.props('rasterYears')).toBeUndefined();
        expect(rfChart.props('variable').metadata.description).toBe('Variable description.');
        expect(rfChart.props('series')[0].descriptions).toEqual([
          { text: 'Collection method and citation.', baseHref: 'https://example.org/collection.json' },
          { text: messages.chart.rfMipDescription },
        ]);
        const timeSelector = wrapper.get('.time-disclosure .selector-toggle');
        if (timeSelector.attributes('aria-expanded') === 'true') await timeSelector.trigger('click');
        expect(timeSelector.text()).toContain('2016–2024');
        expect(wrapper.findComponent(TimeRangeTimeline).props('mapBounds')).toBeUndefined();
        expect(wrapper.find('.year-timeline').exists()).toBe(false);
      } else {
        if (method === 'cif-flexpart-co2') {
          expect(wrapper.find('.series-chart').text()).toBe('CIF-FLEXPART total posterior CO2 · Finland');
          const monthly = wrapper.findComponent(TimeSeriesChart);
          expect(monthly.props('aggregationLevels')).toEqual([{ step: 'P1Y', label: 'Yearly', method: 'sum', partial: 'reject', unit: 'Mt / year' }]);
          expect(monthly.props('aggregationLabels').native).toBe('Native (monthly)');
          expect(monthly.props('rasterYears')).toBeUndefined();
          monthly.vm.$emit('selectTime', Date.UTC(2024, 1, 1));
          await flushPromises();
          expect(monthly.props('mapTime')).toBe(Date.UTC(2024, 1, 1));
          expect(monthly.props('series')[0].descriptions).toEqual([
            { text: 'Collection method and citation.', baseHref: 'https://example.org/collection.json' },
          ]);
        }
      }
    }
    expect(methodToggle.text()).not.toContain('JSBACH-HIMMELI CO2');
    await wrapper.find('.method-selector input:checked').trigger('keydown', { key: 'Escape' });
    expect(methodToggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.method-selector input:checked + span').text()).toBe('JSBACH-HIMMELI CO2');
    expect(wrapper.find('.method-disclosure .selector-content').isVisible()).toBe(false);
    for (const thematic of thematics) {
      await router.push(`/data/${thematic.id}/`);
      await flushPromises();
      expect(wrapper.find('.viewer').classes()).toContain('viewer-workspace');
      expect(wrapper.find('.raster-legend').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.series-chart').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.region-disclosure').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.map-fade').exists()).toBe(thematic.id === 'national-carbon-balance' && !overlay);
      expect(wrapper.find('.section-scroll').exists()).toBe(false);
      expect(wrapper.find('.thematic-content').text()).toContain(thematic.description.en);
      const panel = wrapper.find('.panel[aria-current="page"]');
      expect(panel.find('.panel-title').text()).toContain(thematic.title.en);
      expect(panel.find('.panel-image').attributes('src')).toContain(thematic.image.replace(/^\//, ''));
      expect(panel.find('.ai-watermark').text()).toBe('AI');
      expect(panel.find('.case-chip').exists()).toBe(!thematic.featured);
      if (thematic.id !== 'national-carbon-balance') expect(wrapper.find('.year-timeline input:checked').element).toHaveProperty('value', '2024-01-01T00:00:00.000Z');
      expect(wrapper.findAll('.map')).toHaveLength(1);
      expect(wrapper.find('.map').element).toBe(mapElement);
      expect(wrapper.findAll('.year-timeline')).toHaveLength(thematic.id === 'national-carbon-balance' ? 0 : 1);
      expect(wrapper.find('.theme-controller .arrow-next').exists()).toBe(true);
      expect(wrapper.findAll('.theme-controller .dot')).toHaveLength(thematics.length);
      expect(wrapper.find('.back-link').exists()).toBe(false);
      expect(panel.find('.panel-title .thematic-toggle').exists()).toBe(true);
      expect(wrapper.find('.theme-controller > .thematic-content.map-control-surface').exists()).toBe(true);
      expect(panel.find('.thematic-toggle').attributes('tabindex')).toBe('0');
      expect(wrapper.find('.method-selector input:checked').element).toHaveProperty('value', thematic.id === 'national-carbon-balance' ? 'jsbach-himmeli-co2' : 'inverse-modeling');
      expect(wrapper.findAll('.method-selector input').map(input => input.attributes('value'))).toEqual(thematic.id === 'national-carbon-balance'
        ? ['jsbach-himmeli-co2', 'rf-mip-oco2', 'cif-flexpart-co2', 'prebas-nbe']
        : ['inverse-modeling', 'ai', 'upscaling']);
    }
    expect(wrapper.find('.arrow-next').attributes('disabled')).toBeDefined();
    await wrapper.find('.arrow-prev').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.params.thematicId).toBe(thematics.at(-2)!.id);
    await wrapper.find('.dot').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.params.thematicId).toBe(thematics[0]!.id);
    expect(wrapper.find('.arrow-prev').attributes('disabled')).toBeDefined();
    await wrapper.find('.strip').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(router.currentRoute.value.params.thematicId).toBe(thematics[1]!.id);
    expect(wrapper.find('.map').element).toBe(mapElement);
    await wrapper.find('.thematic-content').trigger('keydown', { key: 'Escape' });
    expect(thematicToggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.thematic-content').isVisible()).toBe(false);
  } finally {
    wrapper.unmount();
    if (scrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  }
});
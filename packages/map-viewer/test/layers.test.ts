import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { canonicalizeChartGroups, groupLayerCharts, groupLayerRows, moveChartLayer, reorderLayerRows, reorderLayers, type ChartLayer, type ViewerLayer } from '../src/viewer/layers';
import { createViewerContext } from '../src/viewer/context';
import { resolveLayerSemantics, type VariableSemanticsResolver } from '../src/viewer/variable-semantics';
import { flushPromises, mount } from '@vue/test-utils';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import MapDataViewer from '../src/MapDataViewer.vue';
import { DataCollection, DataFeature, STACCollection, STACFeature } from '@observatory/data';
import { assignLayerColors, layerColor } from '../src/viewer/series-data';
import { createFeatureSource, unsupportedDataMessage } from '../src/viewer/feature-source';
import type { useLayerViewer } from '../src/viewer/useLayerViewer';

vi.mock('../src/components/TimeSeriesChart.vue', () => ({ default: { name: 'ChartStub', props: ['series', 'drawingMode', 'drawingLabels'], template: '<div />' } }));
beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
afterEach(() => vi.unstubAllGlobals());

const layer = (id: string, featureId: string, standardName?: string, unit = 'mol'): ChartLayer => ({
  id, featureId, variable: 'flux', definition: { name: 'flux', metadata: { 'cf:standard_name': standardName, unit } }, sourceTitle: featureId, source: featureId, order: 0,
});

it('persists modes independently for grouped charts, including hidden members, without modifying layers', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const feature = new DataFeature(new STACFeature({ id: 'station', sourceHref: 'https://example.org/modes.json', geometry: null,
    properties: {}, assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'] } } }));
  const source = createFeatureSource();
  const variables = [layer('b', 'a', 'carbon_flux').definition, { ...layer('c', 'a', 'carbon_flux').definition, name: 'flux2' },
    { ...layer('d', 'a', 'temperature').definition, name: 'temperature' }];
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'data', document: { header: ['time', 'flux', 'flux2', 'temperature'], rows: [] },
    loadDocument: vi.fn(), variables, sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 3600000 }, warnings: [] });
  const definitions = variables.map((variable, index) => ({ id: ['b', 'c', 'd'][index]!, featureId: 'a', variable: variable.name, ...(index === 1 ? { hidden: true } : {}) }));
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: definitions, source, columnLayers: ['c'] },
    global: { stubs: { CatalogMap: true } } });
  try {
    await vi.waitFor(() => expect(wrapper.findAllComponents({ name: 'ChartStub' })).toHaveLength(2));
    const charts = () => wrapper.findAllComponents({ name: 'ChartStub' });
    expect(charts().map(chart => chart.props('drawingMode'))).toEqual(['columns', 'stepped-line']);
    expect(charts()[0]!.props('series').map((track: ChartLayer) => track.id)).toEqual(['b']);
    charts()[0]!.vm.$emit('update:drawingMode', 'stepped-line');
    await flushPromises();
    expect(wrapper.emitted('update:columnLayers')!.at(-1)).toEqual([[]]);
    await wrapper.setProps({ columnLayers: [] });
    charts()[0]!.vm.$emit('update:drawingMode', 'columns');
    await flushPromises();
    expect(wrapper.emitted('update:columnLayers')!.at(-1)).toEqual([['b', 'c']]);
    await wrapper.setProps({ columnLayers: ['b', 'c'] });
    charts()[1]!.vm.$emit('update:drawingMode', 'columns');
    await flushPromises();
    expect(wrapper.emitted('update:columnLayers')!.at(-1)).toEqual([['b', 'c', 'd']]);
    await wrapper.setProps({ columnLayers: ['b', 'c', 'd'] });
    charts()[0]!.vm.$emit('update:drawingMode', 'stepped-line');
    await flushPromises();
    expect(wrapper.emitted('update:columnLayers')!.at(-1)).toEqual([['d']]);
    await wrapper.setProps({ columnLayers: ['d'], layers: definitions.map(layer => ({ ...layer, hidden: false })) });
    expect(charts().map(chart => chart.props('drawingMode'))).toEqual(['stepped-line', 'columns']);
    expect(charts()[0]!.props('series')).toHaveLength(2);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    expect(source.loadViewerFeature).toHaveBeenCalledTimes(1);
    expect(source.inspectFeatureCSV).toHaveBeenCalledTimes(1);
  } finally { wrapper.unmount(); vi.restoreAllMocks(); }
});

it.each([undefined, 'Item-specific description'])('retains inherited chart context with item description %s without changing variable metadata', async description => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const collection = new DataCollection(new STACCollection({
    id: 'collection', sourceHref: 'https://example.org/collection.json', description: 'Collection method and [citation](./citation).',
  }));
  const feature = new DataFeature(new STACFeature({
    id: 'item', sourceHref: 'https://example.org/yearly/item.json', geometry: null,
    properties: description === undefined ? {} : { description },
    links: [{ rel: 'collection', href: '../collection.json' }],
    assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'] } },
  }), collection.effectiveProperties);
  const variables = [{ name: 'flux', metadata: { description: '', unit: 'mol' } },
    { name: 'area', metadata: { description: 'Variable-specific description', unit: 'm2' } }];
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'data', document: { header: ['time', 'flux', 'area'], rows: [] },
    loadDocument: vi.fn(), variables,
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 3600000 }, warnings: [] });
  const before = JSON.stringify({ variables, stac: feature.stac.raw });
  const wrapper = mount(MapDataViewer, { props: {
    features: [{ id: 'a', href: feature.href }],
    layers: variables.map(variable => ({ id: variable.name, featureId: 'a', variable: variable.name })), source,
  }, global: { stubs: { CatalogMap: true } } });
  try {
    const viewer = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    await vi.waitFor(() => expect(viewer.chartLayers.value).toHaveLength(2));
    for (const [index, chart] of viewer.chartLayers.value.entries()) {
      expect(chart.definition).toEqual(variables[index]);
      expect(chart.descriptions).toEqual([{ text: description ?? collection.effectiveProperties.description,
        baseHref: description === undefined ? collection.href : feature.href }]);
    }
    expect(JSON.stringify({ variables, stac: feature.stac.raw })).toBe(before);
  } finally { wrapper.unmount(); vi.restoreAllMocks(); }
});

it('retains a shared tabular footprint while any visible variable still requests it', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const feature = new DataFeature(new STACFeature({ id: 'station', sourceHref: 'https://example.org/footprint.json',
    geometry: { type: 'Point', coordinates: [25, 60] }, properties: {},
    assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'data', document: { header: ['time', 'flux', 'area'], rows: [] },
    loadDocument: vi.fn(), variables: [{ name: 'flux' }, { name: 'area' }],
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 3600000 }, warnings: [] });
  const definitions = [{ id: 'b', featureId: 'a', variable: 'flux', hideFootprint: true, hideLabel: true, skipFit: true }, { id: 'c', featureId: 'a', variable: 'area' }];
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: definitions, source },
    global: { stubs: { CatalogMap: { name: 'CatalogMap', props: ['highlightedKeys'], template: '<div />' } } } });
  try {
    const viewer = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    await vi.waitFor(() => expect(viewer.mapRecords.value).toHaveLength(1));
    expect(viewer.mapRecords.value[0]!.hideFootprint).toBeFalsy();
    expect(viewer.mapRecords.value[0]!.skipFit).toBeFalsy();
    expect(viewer.mapRecords.value[0]).toMatchObject({ label: 'station', labelOrder: 1 });
    expect(viewer.mapRecords.value[0]!.hideLabel).toBeFalsy();
    await wrapper.setProps({ layers: definitions.map(layer => ({ ...layer, hideLabel: true, skipFit: true })) });
    expect(viewer.mapRecords.value[0]!.hideLabel).toBe(true);
    expect(viewer.mapRecords.value[0]!.skipFit).toBe(true);
    await wrapper.setProps({ layers: definitions });
    await wrapper.getComponent(ViewerLayers).get('.selector-toggle').trigger('click');
    await wrapper.get('[data-layer-id]').trigger('pointerenter');
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('highlightedKeys')).toEqual(['b', 'c']);
    expect(viewer.mapRecords.value[0]!.key).toBe('b');
    await wrapper.get('[data-layer-id]').trigger('pointerleave');
    expect(wrapper.findComponent({ name: 'CatalogMap' }).props('highlightedKeys')).toEqual([]);
    await wrapper.setProps({ layers: definitions.map(layer => ({ ...layer, hideFootprint: true })) });
    expect(viewer.mapRecords.value[0]!.hideFootprint).toBe(true);
    await wrapper.setProps({ layers: definitions.map(layer => layer.id === 'c' ? { ...layer, hidden: true } : layer) });
    expect(viewer.mapRecords.value[0]!.hideFootprint).toBe(true);
    expect(viewer.mapRecords.value[0]!.skipFit).toBe(true);
    await wrapper.setProps({ layers: definitions });
    expect(viewer.mapRecords.value[0]!.hideFootprint).toBeFalsy();
    expect(viewer.mapRecords.value[0]!.skipFit).toBeFalsy();
  } finally { wrapper.unmount(); vi.restoreAllMocks(); }
});

it('groups explicit CF definitions across features in layer order, retaining different units', () => {
  const layers = [layer('b', 'a', 'carbon_flux'), layer('d', 'c', 'temperature'), layer('e', 'c', 'carbon_flux', 'mmol')];
  expect(groupLayerCharts(layers).map(chart => chart.layers.map(layer => layer.id))).toEqual([['b', 'e'], ['d']]);
  expect(groupLayerCharts(reorderLayers(layers, 'd', 'b').map(entry => layers.find(layer => layer.id === entry.id)!)).map(chart => chart.id)).toEqual(['cf:temperature', 'cf:carbon_flux']);
});

it('highlights every member of a grouped row and clears on leave, cancellation, removal, collapse and unmount', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const highlights: string[][] = [];
  const wrapper = mount(ViewerLayers, { props: {
    layers: [layer('b', 'a'), layer('c', 'a'), { id: 'g', geometry: 'builtin(finland)' }, layer('r', 'a')],
    rasters: ['r'], sources: [], label: 'Layers', removeLabel: 'Remove layer',
    onHighlight: (ids: string[]) => highlights.push(ids),
  } });
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    const rows = wrapper.findAll('[data-layer-id]');
    await rows[0]!.trigger('pointerenter');
    expect(highlights.at(-1)).toEqual(['b', 'c']);
    expect(rows[0]!.classes()).toContain('is-highlighted');
    expect(rows[0]!.get('.layer-highlight').attributes('data-blur-halo')).toBe('ignore');
    expect(rows[0]!.attributes('data-blur-halo')).toBeUndefined();
    await rows[0]!.trigger('pointerleave');
    expect(highlights.at(-1)).toEqual([]);
    expect(wrapper.find('.is-highlighted').exists()).toBe(false);
    await wrapper.get('[data-layer-id="g"]').trigger('pointerenter');
    expect(highlights.at(-1)).toEqual(['g']);
    await wrapper.get('[data-layer-id="g"]').trigger('pointercancel');
    expect(highlights.at(-1)).toEqual([]);
    await wrapper.get('[data-layer-id="r"]').trigger('pointerenter');
    expect(highlights.at(-1)).toEqual(['r']);
    await wrapper.get('.selector-toggle').trigger('click');
    expect(highlights.at(-1)).toEqual([]);
    expect(wrapper.find('.is-highlighted').exists()).toBe(false);
    await wrapper.get('.selector-toggle').trigger('click');
    await wrapper.get('[data-layer-id="r"]').trigger('pointerenter');
    await wrapper.setProps({ layers: [layer('b', 'a')] });
    expect(highlights.at(-1)).toEqual([]);
    await wrapper.get('[data-layer-id]').trigger('pointerenter');
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    expect(wrapper.emitted('update:hidden')).toBeUndefined();
  } finally { wrapper.unmount(); }
  expect(highlights.at(-1)).toEqual([]);
});

it('does not group by variable name or infer missing CF definitions', () => {
  expect(groupLayerCharts([layer('b', 'a'), layer('d', 'c'), layer('e', 'c', 'carbon_flux')])).toHaveLength(3);
});

it('marks global sources after the title in the row color without replacing the layer type icon', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const wrapper = mount(ViewerLayers, { props: {
    layers: [layer('global', 'a'), layer('regional', 'b')], rasters: ['global', 'regional'],
    sources: [{ id: 'a', title: 'Global', global: true }, { id: 'b', title: 'Regional' }],
    label: 'Layers', removeLabel: 'Remove layer',
  } });
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    const globe = wrapper.get('[data-layer-id="global"] .layer-global');
    expect(globe.element.previousElementSibling?.tagName).toBe('STRONG');
    expect((globe.element as SVGElement).style.color).toBe((wrapper.get('[data-layer-id="global"] .layer-icon-raster').element as SVGElement).style.color);
    expect(wrapper.find('[data-layer-id="regional"] .layer-global').exists()).toBe(false);
    await wrapper.setProps({ hidden: ['global'] });
    expect(wrapper.find('[data-layer-id="global"] .layer-global').exists()).toBe(true);
    // Hovering a global layer marks its globe in the control green instead of tinting the whole map.
    const row = wrapper.get('[data-layer-id="global"]');
    await row.trigger('pointerenter');
    expect((wrapper.get('[data-layer-id="global"] .layer-global').element as SVGElement).style.color).toBe('var(--control-active)');
    await row.trigger('pointerleave');
    expect((wrapper.get('[data-layer-id="global"] .layer-global').element as SVGElement).style.color).not.toBe('var(--control-active)');
  } finally { wrapper.unmount(); }
});

it('reorders without mutating or losing layer identities', () => {
  const layers = [layer('b', 'a'), layer('d', 'c'), layer('e', 'c')];
  expect(reorderLayers(layers, 'b', 'e').map(layer => layer.id)).toEqual(['d', 'e', 'b']);
  expect(layers.map(layer => layer.id)).toEqual(['b', 'd', 'e']);
  expect(reorderLayers(layers, 'missing', 'e')).toEqual(layers);
});

it('expands like other map controls, retaining row reordering, removal and Escape dismissal', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const layers = [layer('b', 'a'), layer('d', 'c')];
  const wrapper = mount(ViewerLayers, { attachTo: document.body, props: { layers, sources: [{ id: 'a', title: 'First' }, { id: 'c', title: 'Second' }], label: 'Layers', removeLabel: 'Remove layer' } });
  try {
    const toggle = wrapper.get('.selector-toggle');
    expect(wrapper.classes()).toContain('map-control');
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.get('.selector-value').text()).toBe('2');
    expect((wrapper.get('.selector-content').element as HTMLElement).style.display).toBe('none');
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect((wrapper.get('.selector-content').element as HTMLElement).style.display).toBe('');
    await wrapper.get('[data-layer-id="b"]').trigger('keydown', { key: 'ArrowDown' });
    expect(wrapper.emitted('update:layers')?.[0]?.[0]).toEqual([layers[1], layers[0]]);
    expect(wrapper.get('[data-layer-id="b"]').attributes()).toHaveProperty('data-overlay-drag-ignore');
    await wrapper.get('[data-layer-id="d"] .remove-layer').trigger('click');
    expect(wrapper.emitted('update:layers')?.[1]?.[0]).toEqual([layers[0]]);
    await wrapper.get('[data-layer-id="b"]').trigger('keydown', { key: 'Escape' });
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle.element);
    expect(wrapper.emitted('update:layers')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it('toggles layer visibility without removing, reordering or dragging the row', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const layers = [layer('b', 'a'), layer('d', 'c')];
  const wrapper = mount(ViewerLayers, { props: { layers, sources: [], label: 'Layers', removeLabel: 'Remove layer' } });
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    const checkbox = wrapper.get('[data-layer-id="b"] input[type="checkbox"]');
    expect((checkbox.element as HTMLInputElement).checked).toBe(true);
    checkbox.element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    expect(wrapper.find('.is-dragging').exists()).toBe(false);
    await checkbox.setValue(false);
    expect(wrapper.emitted('update:hidden')).toEqual([[['b']]]);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    await wrapper.setProps({ hidden: ['b'] });
    await checkbox.setValue(true);
    expect(wrapper.emitted('update:hidden')?.[1]).toEqual([[]]);
    expect(wrapper.findAll('[data-layer-id]')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it.each([
  { from: 'b', to: 'e', after: true, expected: ['d', 'e', 'b'] },
  { from: 'e', to: 'b', after: false, expected: ['e', 'b', 'd'] },
])('shows the insertion marker on the correct side when dragging $from to $to', async ({ from, to, after, expected }) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const layers = [layer('b', 'a'), layer('d', 'c'), layer('e', 'f')];
  const wrapper = mount(ViewerLayers, { props: { layers, sources: [], label: 'Layers', removeLabel: 'Remove layer' } });
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    const source = wrapper.get(`[data-layer-id="${from}"]`);
    const target = wrapper.get(`[data-layer-id="${to}"]`);
    await source.trigger('pointerenter');
    expect(wrapper.emitted('highlight')!.at(-1)).toEqual([[from]]);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target.element });
    source.element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    source.element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 20 }));
    await flushPromises();
    expect(wrapper.emitted('highlight')!.at(-1)).toEqual([[]]);
    expect(wrapper.find('.is-highlighted').exists()).toBe(false);
    expect(target.classes()).toContain('is-target');
    expect(target.classes().includes('is-target-after')).toBe(after);
    await source.trigger('pointerup');
    expect((wrapper.emitted('update:layers')?.[0]?.[0] as ChartLayer[]).map(layer => layer.id)).toEqual(expected);
    expect(wrapper.find('.is-target').exists()).toBe(false);
  } finally {
    wrapper.unmount();
    if (original) Object.defineProperty(document, 'elementFromPoint', original);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

it('groups tabular layers of a feature into one row and keeps raster layers separate', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const layers = [layer('a1', 'a'), layer('r1', 'a'), layer('b1', 'c'), layer('a2', 'a'), layer('r2', 'a')];
  expect(groupLayerRows(layers, new Set(['r1', 'r2'])).map(row => [row.id, row.raster, row.layers.map(layer => layer.id)])).toEqual([['a1', false, ['a1', 'a2']], ['r1', true, ['r1']], ['b1', false, ['b1']], ['r2', true, ['r2']]]);
  expect(reorderLayerRows(groupLayerRows(layers, new Set(['r1', 'r2'])), 'a1', 'b1').map(layer => layer.id)).toEqual(['r1', 'b1', 'a1', 'a2', 'r2']);
  const wrapper = mount(ViewerLayers, { props: { layers, rasters: ['r1', 'r2'], hidden: ['a2'], sources: [{ id: 'a', title: 'First' }], label: 'Layers', removeLabel: 'Remove layer' } });
  try {
    expect(wrapper.get('.selector-value').text()).toBe('4');
    await wrapper.get('.selector-toggle').trigger('click');
    expect(wrapper.findAll('[data-layer-id]').map(row => row.attributes('data-layer-id'))).toEqual(['a1', 'r1', 'b1', 'r2']);
    expect(wrapper.find('.layer-swatch').exists()).toBe(false);
    expect(wrapper.findAll('[data-layer-id="a1"] .lucide-chart-no-axes-column-increasing')).toHaveLength(1);
    expect(wrapper.findAll('[data-layer-id="a1"] .layer-variable')).toHaveLength(2);
    expect(wrapper.get('[data-layer-id="a1"] .layer-title strong').text()).toBe('First');
    const probe = document.createElement('i');
    probe.style.color = layerColor('a');
    expect((wrapper.get('[data-layer-id="a1"] .layer-icon').element as SVGElement).style.color).toBe(probe.style.color);
    expect(wrapper.findAll('[data-layer-id="r1"] .lucide-map')).toHaveLength(1);
    expect(wrapper.findAll('[data-layer-id="a1"] .layer-variable.is-hidden')).toHaveLength(1);
    const checkbox = wrapper.get('[data-layer-id="a1"] input[type="checkbox"]').element as HTMLInputElement;
    expect([checkbox.checked, checkbox.indeterminate]).toEqual([false, true]);
    await wrapper.get('[data-layer-id="a1"] input[type="checkbox"]').setValue(true);
    expect(wrapper.emitted('update:hidden')?.[0]?.[0]).toEqual([]);
    await wrapper.get('[data-layer-id="a1"] .remove-layer').trigger('click');
    expect((wrapper.emitted('update:layers')?.[0]?.[0] as ChartLayer[]).map(layer => layer.id)).toEqual(['r1', 'b1', 'r2']);
  } finally { wrapper.unmount(); }
});

it('summarizes sampling blockers without expanding Layers or repeating diagnostic details', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const feature = new DataFeature(new STACFeature({ id: 'annual', sourceHref: 'https://example.org/annual.json', properties: { start_datetime: '2019-01-01T00:00:00Z', end_datetime: '2025-12-31T23:59:59Z' }, assets: { annual: { href: 'annual.csv', type: 'text/csv', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'annual', document: { header: ['time', 'flux'], rows: [] }, loadDocument: vi.fn(), variables: [{ name: 'flux' }],
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 0 }, warnings: ['Annual CSV sampling inferred from year-only labels.'] });
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href, catalogHref: '/catalog/?node=annual' }], layers: [{ id: 'b', featureId: 'a', variable: 'flux' }], source }, global: { stubs: { CatalogMap: true } } });
  try {
    await vi.waitFor(() => expect(wrapper.get('.source-notice[role="alert"]').text()).toContain('Some data could not be loaded for this viewer session. Published STAC is unchanged.'));
    expect(wrapper.get('.source-notice strong').text()).toBe('annual:');
    expect(wrapper.get('.source-notice').text()).not.toContain('Annual CSV sampling inferred');
    expect(wrapper.get('.source-notice').findAll('p')).toHaveLength(1);
    expect(wrapper.get('.source-notice a').attributes('href')).toBe('/catalog/?node=annual');
    expect(wrapper.find('.viewer-workspace > .map-messages > .viewer-notices').exists()).toBe(true);
    expect(wrapper.get('.viewer-notices').classes()).toContain('map-control-surface');
    expect(wrapper.getComponent({ name: 'MapOverlayLayout' }).props('items').map((item: { id: string }) => item.id)).not.toContain('notices');
    expect(wrapper.get('.viewer-layers .selector-toggle').attributes('aria-expanded')).toBe('false');
    const state = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    state.sessions.value[0]!.state.warnings.push('Late warning after initial load');
    await flushPromises();
    expect(wrapper.get('.viewer-notices').text()).not.toContain('Late warning after initial load');
    await wrapper.get('button[aria-label="Close warnings"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('.viewer-notices').exists()).toBe(false);
    expect(wrapper.getComponent({ name: 'MapOverlayLayout' }).props('items').map((item: { id: string }) => item.id)).not.toContain('notices');
    state.sessions.value[0]!.state.warnings.push('Late raster date warning');
    state.mapTime.value = Date.UTC(2021, 0, 1);
    await wrapper.setProps({ layers: [{ id: 'b', featureId: 'a', variable: 'flux' }] });
    await flushPromises();
    expect(wrapper.find('.viewer-notices').exists()).toBe(false);
    await wrapper.getComponent(ViewerLayers).vm.$emit('update:hidden', ['b']);
    await flushPromises();
    await wrapper.getComponent(ViewerLayers).vm.$emit('update:hidden', []);
    await flushPromises();
    expect(wrapper.find('.viewer-notices').exists()).toBe(false);
    await wrapper.setProps({ features: [{ id: 'a', href: feature.href, catalogHref: '/catalog/?node=annual' }, { id: 'c', href: 'https://example.org/another.json', catalogHref: '/catalog/?node=another' }],
      layers: [{ id: 'b', featureId: 'a', variable: 'flux' }, { id: 'd', featureId: 'c', variable: 'flux' }] });
    await vi.waitFor(() => expect(wrapper.find('.viewer-notices').exists()).toBe(true));
    expect(wrapper.findAll('.source-notice')).toHaveLength(1);
    expect(wrapper.get('.source-notice a').attributes('href')).toBe('/catalog/?node=another');
    expect(wrapper.get('.viewer-notices').text()).not.toContain('Late raster date warning');
    await wrapper.get('button[aria-label="Close warnings"]').trigger('click');
    await wrapper.setProps({ layers: [{ id: 'd', featureId: 'c', variable: 'flux' }, { id: 'b', featureId: 'a', variable: 'flux' }] });
    await flushPromises();
    expect(wrapper.find('.viewer-notices').exists()).toBe(false);
    await wrapper.setProps({ layers: [{ id: 'd', featureId: 'c', variable: 'flux' }, { id: 'b', featureId: 'a', variable: 'flux' }, { id: 'e', featureId: 'a', variable: 'another-flux' }] });
    await vi.waitFor(() => expect(wrapper.find('.viewer-notices').exists()).toBe(true));
    expect(wrapper.findAll('.source-notice')).toHaveLength(1);
    expect(wrapper.get('.source-notice a').attributes('href')).toBe('/catalog/?node=annual');
  } finally { wrapper.unmount(); }
});

it.each([
  { warnings: ['Emergency sampling fix for this viewer session: Annual CSV sampling inferred from year-only labels.'], message: 'Emergency metadata fix applied' },
  { warnings: ['Sampling period is taken from the first timestamp interval; every loaded row is checked against it.', 'CSV timestamps have no timezone; UTC is assumed.'], message: 'Emergency metadata fix applied' },
  { warnings: ['Some selected catalog variables are absent from the CSV.'], message: 'Data warnings were reported' },
])('summarizes source warnings as "$message" with one titled details link', async ({ warnings, message }) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const feature = new DataFeature(new STACFeature({ id: 'station', sourceHref: 'https://example.org/station.json', properties: { title: 'Station flux', start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T23:59:59Z' }, assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'data', document: { header: ['time', 'flux'], rows: [] }, loadDocument: vi.fn(), variables: [{ name: 'flux' }],
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 3600000 }, warnings });
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href, catalogHref: '/catalog/?node=station' }], layers: [], source }, global: { stubs: { CatalogMap: true } } });
  try {
    await vi.waitFor(() => expect(wrapper.get('.source-notice').text()).toContain(message));
    const notice = wrapper.get('.source-notice');
    expect(wrapper.findAll('.source-notice')).toHaveLength(1);
    expect(notice.get('strong').text()).toBe('Station flux:');
    expect(notice.get('p').text()).toBe(`Station flux: ${message} for this viewer session. Published STAC is unchanged.`);
    expect(notice.findAll('svg')).toHaveLength(1);
    expect(notice.findAll('a')).toHaveLength(1);
    expect(notice.get('a').text()).toBe('View details in STAC Browser');
    expect(notice.get('a').attributes('href')).toBe('/catalog/?node=station');
    expect(notice.find('details, pre').exists()).toBe(false);
    for (const warning of warnings) expect(notice.text()).not.toContain(warning);
  } finally { wrapper.unmount(); }
});

it.each([true, false])('docks Layers in the outer-right control region with desktop=%s', async desktop => {
  vi.stubGlobal('matchMedia', () => ({ matches: desktop, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  // A nonempty view keeps the viewport-dependent default; empty views always expand Layers.
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: [{ id: 'g', geometry: 'builtin(dock_test)' }] }, global: { stubs: { CatalogMap: true } } });
  try {
    await flushPromises();
    const control = wrapper.get('.overlay-right > .align-start .viewer-layers');
    expect(control.get('.selector-toggle').attributes('aria-expanded')).toBe(String(desktop));
    expect(control.element.closest('.overlay-item')?.getAttribute('data-kind')).toBe('control');
    expect(wrapper.find('.overlay-below .viewer-layers').exists()).toBe(false);
    expect(wrapper.find('.overlay-charts-right .viewer-layers').exists()).toBe(false);
    expect(wrapper.getComponent({ name: 'MapOverlayLayout' }).props('items').find((item: { id: string }) => item.id === 'time').grow).toBe(desktop);
    expect(wrapper.getComponent({ name: 'MapOverlayLayout' }).props('items').map((item: { id: string }) => item.id)).not.toContain('source');
    expect(wrapper.find('.source-control').exists()).toBe(false);
    expect(wrapper.find('.sources select').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('keeps colors distinct where hashed colors would collide', () => {
  const keys = ['c', 'h', 'f', 'b'];
  expect(new Set(keys.map(key => layerColor(key))).size).toBeLessThan(4);
  const assigned = assignLayerColors(keys);
  expect(new Set(keys.map(key => layerColor(key, false, assigned))).size).toBe(4);
});

it('shows no kind icon for layers whose kind is still unknown', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const wrapper = mount(ViewerLayers, { props: { layers: [layer('r1', 'a')], pending: ['r1'], sources: [], label: 'Layers', removeLabel: 'Remove layer' } });
  try {
    expect(wrapper.find('svg.layer-icon').exists()).toBe(false);
    expect(wrapper.find('span.layer-icon').exists()).toBe(true);
    await wrapper.setProps({ pending: [], rasters: ['r1'] });
    expect(wrapper.find('.lucide-map').exists()).toBe(true);
  } finally { wrapper.unmount(); }
});

it('names the data assets it cannot open instead of claiming the Item has none', async () => {
  const feature = new DataFeature(new STACFeature({ id: 'prebas', sourceHref: 'https://example.org/prebas.json', properties: {}, assets: {
    data: { href: 'NBE.xlsx', type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', roles: ['data'] },
    report: { href: 'report.pdf', roles: ['data'] },
  } }));
  const message = 'The Data viewer cannot open this Item\'s data assets: data (application/vnd.openxmlformats-officedocument.spreadsheetml.sheet), report. It reads CSV tables and GeoTIFF, NetCDF and Zarr rasters.';
  expect(unsupportedDataMessage(feature)).toBe(message);
  await expect(createFeatureSource().inspectFeatureCSV(feature)).rejects.toThrow(message);
  const empty = new DataFeature(new STACFeature({ id: 'empty', sourceHref: 'https://example.org/empty.json', properties: {}, assets: {} }));
  expect(unsupportedDataMessage(empty)).toBe('This Item has no data assets. The Data viewer reads CSV tables and GeoTIFF, NetCDF and Zarr rasters.');
});

it('re-lays out a list that shows a scrollbar so a stale one is dropped once the rows fit without it', async () => {
  // Every observer (child controls create their own) is tracked; notify() reports to those watching the list.
  const observers: { callback: (entries: { target: Element }[]) => void; targets: Set<Element> }[] = [];
  vi.stubGlobal('ResizeObserver', class {
    readonly entry: { callback: (entries: { target: Element }[]) => void; targets: Set<Element> };
    constructor(callback: (entries: { target: Element }[]) => void) { this.entry = { callback, targets: new Set() }; observers.push(this.entry); }
    observe(element: Element) { this.entry.targets.add(element); } unobserve(element: Element) { this.entry.targets.delete(element); } disconnect() { this.entry.targets.clear(); } });
  const listObserver = () => observers.find(observer => [...observer.targets].some(target => target.tagName === 'OL'))!;
  const observed = { has: (element: Element) => listObserver().targets.has(element), rows: () => [...listObserver().targets].filter(element => element.tagName === 'LI') };
  const notify = () => { const observer = listObserver(); observer.callback([...observer.targets].map(target => ({ target }))); };
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { callback(0); return 1; });
  const wrapper = mount(ViewerLayers, { attachTo: document.body, props: { layers: [layer('b', 'a'), layer('c', 'a')], sources: [], label: 'Layers', removeLabel: 'Remove layer' } });
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    const list = wrapper.get('ol').element as HTMLOListElement;
    expect(observed.has(list)).toBe(true);
    expect(observed.rows()).toHaveLength(1);
    const overflowAtMeasure: string[] = [];
    Object.defineProperty(list, 'scrollHeight', { configurable: true, get: () => { overflowAtMeasure.push(list.style.overflowY); return 170; } });
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 369 });
    Object.defineProperty(list, 'offsetWidth', { configurable: true, value: 384 });
    notify();
    // Measured once without a scrollbar, then back to the stylesheet's overflow.
    expect(overflowAtMeasure).toEqual(['hidden']);
    expect(list.style.overflowY).toBe('');
    Object.defineProperty(list, 'clientWidth', { configurable: true, value: 384 });
    notify();
    expect(overflowAtMeasure).toHaveLength(1);
  } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
});
it('lists the layers visible after history navigation in view mode, while view-mode hiding keeps a layer listed', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const props = { rasters: ['a', 'b'], sources: [], label: 'Layers', removeLabel: 'Remove layer', editable: false };
  const before = [layer('a', 'f'), { ...layer('b', 'g'), hidden: true }];
  const wrapper = mount(ViewerLayers, { props: { ...props, layers: before, hidden: ['b'] } });
  const listed = () => wrapper.findAll('[data-layer-id]').map(row => row.attributes('data-layer-id'));
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    expect(listed()).toEqual(['a']);
    await wrapper.setProps({ hidden: ['a', 'b'] });
    expect(listed()).toEqual(['a']);
    await wrapper.setProps({ layers: [{ ...layer('a', 'f'), hidden: true }, layer('b', 'g')], hidden: ['a'] });
    expect(listed()).toEqual(['b']);
  } finally { wrapper.unmount(); }
});

it('combines charts across CF standard_name, STAC sem:concepts, and custom context resolvers, and propagates semantics through computations', () => {
  const cfLayer: ChartLayer = layer('b', 's1', 'dry_atmosphere_mole_fraction_of_methane', 'ppbv');
  const nercConceptLayer: ChartLayer = {
    id: 'c', featureId: 's2', variable: 'xch4', sourceTitle: 's2', source: 's2', order: 1,
    definition: {
      name: 'xch4',
      metadata: {
        unit: 'ppbv',
        'sem:concepts': [
          { uri: 'http://vocab.nerc.ac.uk/standard_name/dry_atmosphere_mole_fraction_of_methane/', role: 'variable' },
        ],
      },
    },
  };
  const qudtLayerA: ChartLayer = {
    id: 'd', featureId: 's1', variable: 'refl_1', sourceTitle: 's1', source: 's1', order: 2,
    definition: {
      name: 'refl_1',
      metadata: {
        unit: '1',
        'sem:concepts': [
          { uri: 'http://purl.obolibrary.org/obo/ENVO_00002005', role: 'matrix' }, // ignored (not variable)
          { uri: 'http://qudt.org/vocab/quantitykind/Reflectance', role: 'variable', match: 'broad' }, // ignored (broad)
          { uri: 'https://example.org/vocab/ndvi', role: 'variable', title: 'NDVI', description: 'Normalized difference vegetation index.' },
        ],
      },
    },
  };
  const qudtLayerB: ChartLayer = {
    ...qudtLayerA,
    id: 'e', featureId: 's2', variable: 'refl_2', order: 3,
  };

  const grouped = groupLayerCharts([cfLayer, nercConceptLayer, qudtLayerA, qudtLayerB]);
  expect(grouped.map(c => [c.id, c.layers.map(l => l.id)])).toEqual([
    ['cf:dry_atmosphere_mole_fraction_of_methane', ['b', 'c']],
    ['sem:https://example.org/vocab/ndvi', ['d', 'e']],
  ]);
  expect(grouped[1]!.title).toBe('NDVI');
  expect(grouped[1]!.descriptions).toEqual([{ text: 'Normalized difference vegetation index.', scope: 'all', label: 'NDVI' }]);

  // Custom VariableSemanticsResolver configured on ViewerContext
  const customResolver: VariableSemanticsResolver = {
    name: 'test:icos-code',
    resolve: meta => typeof meta['icos:code'] === 'string' ? { key: `icos:${meta['icos:code']}`, title: `ICOS ${meta['icos:code']}` } : undefined,
  };
  const ctx = createViewerContext({ variableSemantics: [customResolver] });
  const icosA: ChartLayer = { id: 'x', featureId: 's1', variable: 'v1', sourceTitle: 's1', source: 's1', order: 0, definition: { name: 'v1', metadata: { 'icos:code': 'CH4_100M', unit: 'ppbv' } } };
  const icosB: ChartLayer = { id: 'y', featureId: 's2', variable: 'v2', sourceTitle: 's2', source: 's2', order: 1, definition: { name: 'v2', metadata: { 'icos:code': 'CH4_100M', unit: 'ppbv' } } };
  expect(groupLayerCharts([icosA, icosB], { resolvers: ctx.variableSemantics }).map(c => c.id)).toEqual(['icos:CH4_100M']);

  // DAG semantic propagation: level & level+seasonal share input key; slope and seasonal get derived keys; weighted-sum gets area-sum key.
  const dag: ViewerLayer[] = [
    { id: 'r', featureId: 'a', variable: 'data::ch4' },
    { id: 'g', geometry: 'builtin(roi)' },
    { id: 'm', compute: { kind: 'mask', input: 'r', geometry: 'g' } },
    { id: 'wm', compute: { kind: 'weighted-mean', input: 'm' } },
    { id: 'ws', compute: { kind: 'weighted-sum', input: 'm' } },
    { id: 'lt', compute: { kind: 'linear-trend', input: 'wm' } },
    { id: 'dlmL', compute: { kind: 'dlm-trend', input: 'wm', component: 'level' } },
    { id: 'dlmLS', compute: { kind: 'dlm-trend', input: 'wm', component: 'level+seasonal' } },
    { id: 'dlmSl', compute: { kind: 'dlm-trend', input: 'wm', component: 'slope' } },
    { id: 'dlmSe', compute: { kind: 'dlm-trend', input: 'wm', component: 'seasonal' } },
  ];
  const resolveVar = () => ({ definition: { name: 'data::ch4', metadata: { 'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane', unit: 'ppbv' } } });
  expect(resolveLayerSemantics('wm', dag, resolveVar).semantic?.key).toBe('cf:dry_atmosphere_mole_fraction_of_methane');
  expect(resolveLayerSemantics('lt', dag, resolveVar).semantic?.key).toBe('cf:dry_atmosphere_mole_fraction_of_methane');
  expect(resolveLayerSemantics('dlmL', dag, resolveVar).semantic?.key).toBe('cf:dry_atmosphere_mole_fraction_of_methane');
  expect(resolveLayerSemantics('dlmLS', dag, resolveVar).semantic?.key).toBe('cf:dry_atmosphere_mole_fraction_of_methane');
  expect(resolveLayerSemantics('dlmSl', dag, resolveVar)).toMatchObject({ semantic: { key: 'dlm-slope:cf:dry_atmosphere_mole_fraction_of_methane' }, unit: 'ppbv year^-1' });
  expect(resolveLayerSemantics('dlmSe', dag, resolveVar)).toMatchObject({ semantic: { key: 'dlm-seasonal:cf:dry_atmosphere_mole_fraction_of_methane' }, unit: 'ppbv' });
  expect(resolveLayerSemantics('ws', dag, resolveVar).semantic?.key).toBe('area-sum:cf:dry_atmosphere_mole_fraction_of_methane');

  // moveChartLayer & canonicalizeChartGroups
  const seriesList: ChartLayer[] = [
    layer('b', 's1', 'air_temperature', 'K'),
    layer('c', 's2', 'air_temperature', 'K'),
    layer('d', 's3', undefined, 'K'),
    layer('e', 's3', undefined, 'ppbv'),
  ];
  // Split auto-grouped [b, c] -> [['b'], ['c']]
  const split = moveChartLayer(seriesList, undefined, 'c', { kind: 'new', afterChartId: 'cf:air_temperature' });
  expect(split).toEqual([['b'], ['c']]);
  expect(groupLayerCharts(seriesList, { chartGroups: split }).map(c => c.layers.map(l => l.id))).toEqual([['b'], ['c'], ['d'], ['e']]);
  // Reject moving 'e' (ppbv) onto 'b' (K)
  expect(moveChartLayer(seriesList, split, 'e', { kind: 'chart', chartId: 'cf:air_temperature' })).toBeUndefined();
  // Re-combine 'c' onto 'b' returns canonical [] (matching auto-grouping!)
  const recombined = moveChartLayer(seriesList, split, 'c', { kind: 'chart', chartId: 'cf:air_temperature' });
  expect(recombined).toEqual([]);
  expect(canonicalizeChartGroups([['b', 'c'], ['d'], ['e']], seriesList)).toEqual([]);

  // Reordering drawing order within [b, c]: moving 'b' after 'c' produces [['c', 'b']], and moving 'c' after 'b' restores canonical [].
  const reordered = moveChartLayer(seriesList, undefined, 'b', { kind: 'chart', chartId: 'cf:air_temperature', afterLayerId: 'c' });
  expect(reordered).toEqual([['c', 'b']]);
  expect(groupLayerCharts(seriesList, { chartGroups: reordered }).map(c => c.layers.map(l => l.id))).toEqual([['c', 'b'], ['d'], ['e']]);
  const restored = moveChartLayer(seriesList, reordered, 'c', { kind: 'chart', chartId: 'cf:air_temperature', afterLayerId: 'b' });
  expect(restored).toEqual([]);
});


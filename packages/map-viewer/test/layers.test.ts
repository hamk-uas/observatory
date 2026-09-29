import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { groupLayerCharts, reorderLayers, type ChartLayer } from '../src/viewer/layers';
import { flushPromises, mount } from '@vue/test-utils';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import MapDataViewer from '../src/MapDataViewer.vue';
import { DataFeature, STACFeature } from '@observatory/data';
import { createFeatureSource } from '../src/viewer/feature-source';

vi.mock('../src/components/TimeSeriesChart.vue', () => ({ default: { template: '<div />' } }));
beforeEach(() => vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} })));
afterEach(() => vi.unstubAllGlobals());

const layer = (id: string, featureId: string, standardName?: string, unit = 'mol'): ChartLayer => ({
  id, featureId, variable: 'flux', definition: { name: 'flux', metadata: { 'cf:standard_name': standardName, unit } }, sourceTitle: featureId, source: featureId, order: 0,
});

it('groups explicit CF definitions across features in layer order, retaining different units', () => {
  const layers = [layer('b', 'a', 'carbon_flux'), layer('d', 'c', 'temperature'), layer('e', 'c', 'carbon_flux', 'mmol')];
  expect(groupLayerCharts(layers).map(chart => chart.layers.map(layer => layer.id))).toEqual([['b', 'e'], ['d']]);
  expect(groupLayerCharts(reorderLayers(layers, 'd', 'b').map(entry => layers.find(layer => layer.id === entry.id)!)).map(chart => chart.id)).toEqual(['cf:temperature', 'cf:carbon_flux']);
});

it('does not group by variable name or infer missing CF definitions', () => {
  expect(groupLayerCharts([layer('b', 'a'), layer('d', 'c'), layer('e', 'c', 'carbon_flux')])).toHaveLength(3);
});

it('reorders without mutating or losing layer identities', () => {
  const layers = [layer('b', 'a'), layer('d', 'c'), layer('e', 'c')];
  expect(reorderLayers(layers, 'b', 'e').map(layer => layer.id)).toEqual(['d', 'e', 'b']);
  expect(layers.map(layer => layer.id)).toEqual(['b', 'd', 'e']);
  expect(reorderLayers(layers, 'missing', 'e')).toEqual(layers);
});

it('expands like other map controls, retaining row reordering, removal and Escape dismissal', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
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
    await wrapper.get('[data-layer-id="d"] button').trigger('click');
    expect(wrapper.emitted('update:layers')?.[1]?.[0]).toEqual([layers[0]]);
    await wrapper.get('[data-layer-id="b"]').trigger('keydown', { key: 'Escape' });
    expect(toggle.attributes('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(toggle.element);
    expect(wrapper.emitted('update:layers')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it('toggles layer visibility without removing, reordering or dragging the row', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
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
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const layers = [layer('b', 'a'), layer('d', 'a'), layer('e', 'a')];
  const wrapper = mount(ViewerLayers, { props: { layers, sources: [], label: 'Layers', removeLabel: 'Remove layer' } });
  const original = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  try {
    await wrapper.get('.selector-toggle').trigger('click');
    const source = wrapper.get(`[data-layer-id="${from}"]`);
    const target = wrapper.get(`[data-layer-id="${to}"]`);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => target.element });
    source.element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, button: 0 }));
    source.element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 20 }));
    await flushPromises();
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

it('shows sampling blockers and annual assumptions without expanding Layers', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const feature = new DataFeature(new STACFeature({ id: 'annual', sourceHref: 'https://example.org/annual.json', properties: { start_datetime: '2019-01-01T00:00:00Z', end_datetime: '2025-12-31T23:59:59Z' }, assets: { annual: { href: 'annual.csv', type: 'text/csv', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'annual', document: { header: ['time', 'flux'], rows: [] }, loadDocument: vi.fn(), variables: [{ name: 'flux' }],
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 0 }, warnings: ['Annual CSV sampling inferred from year-only labels.'] });
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href, catalogHref: '/catalog/?node=annual' }], layers: [{ id: 'b', featureId: 'a', variable: 'flux' }], source }, global: { stubs: { CatalogMap: true } } });
  try {
    await vi.waitFor(() => expect(wrapper.get('.source-notice[role="alert"]').text()).toContain('Data loading blocked'));
    expect(wrapper.get('.source-notice').text()).toContain('Annual CSV sampling inferred');
    expect(wrapper.get('.source-notice a').attributes('href')).toBe('/catalog/?node=annual');
    expect(wrapper.get('.viewer-layers .selector-toggle').attributes('aria-expanded')).toBe('false');
    await wrapper.get('button[aria-label="Close warnings"]').trigger('click');
    await flushPromises();
    expect(wrapper.find('.viewer-notices').exists()).toBe(false);
    expect(wrapper.getComponent({ name: 'MapOverlayLayout' }).props('items').map((item: { id: string }) => item.id)).not.toContain('notices');
    await wrapper.setProps({ features: [{ id: 'a', href: 'https://example.org/another.json', catalogHref: '/catalog/?node=another' }] });
    await vi.waitFor(() => expect(wrapper.find('.viewer-notices').exists()).toBe(true));
    expect(wrapper.get('.source-notice a').attributes('href')).toBe('/catalog/?node=another');
  } finally { wrapper.unmount(); }
});

it.each([true, false])('docks Layers in the outer-right control region with desktop=%s', async desktop => {
  vi.stubGlobal('matchMedia', () => ({ matches: desktop, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: [] }, global: { stubs: { CatalogMap: true } } });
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
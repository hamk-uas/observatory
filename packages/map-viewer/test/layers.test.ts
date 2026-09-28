import { afterEach, expect, it, vi } from 'vitest';
import { groupLayerCharts, reorderLayers, type ChartLayer } from '../src/viewer/layers';
import { alignLayerSamples } from '../src/viewer/series-data';
import { flushPromises, mount } from '@vue/test-utils';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import MapDataViewer from '../src/MapDataViewer.vue';

vi.mock('../src/components/TimeSeriesChart.vue', () => ({ default: { template: '<div />' } }));
afterEach(() => vi.unstubAllGlobals());

const layer = (id: string, featureId: string, standardName?: string, unit = 'mol'): ChartLayer => ({
  id, featureId, variable: 'flux', definition: { name: 'flux', metadata: { 'cf:standard_name': standardName, unit } }, sourceTitle: featureId, chunks: [], order: 0,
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

it('aligns different feature timestamps without mixing values or quality flags', () => {
  const first = { ...layer('b', 'a'), chunks: [{ id: 'one', start: 1000, end: 4000, time: new Float64Array([1000, 3000]), values: new Map([['flux', new Float64Array([1, NaN])], ['QC', new Float64Array([0, 2])]]), related: new Map([['flux', ['QC']]]) }] };
  const second = { ...layer('d', 'c'), chunks: [{ id: 'one', start: 2000, end: 5000, time: new Float64Array([2000, 3000]), values: new Map([['flux', new Float64Array([8, 9])]]), related: new Map() }] };
  const samples = alignLayerSamples([first, second]);
  expect(samples.time).toEqual([1, 2, 3]);
  expect(samples.series.map(series => series.values)).toEqual([[1, undefined, null], [undefined, 8, 9]]);
  expect(samples.series[0]?.quality[2]).toEqual({ QC: 2 });
  expect(samples.series[1]?.quality[2]).toEqual({});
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

it.each([true, false])('docks Layers in the outer-right control region with desktop=%s', async desktop => {
  vi.stubGlobal('matchMedia', () => ({ matches: desktop, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: [] }, global: { stubs: { CatalogMap: true } } });
  try {
    await flushPromises();
    const control = wrapper.get('.overlay-right > .align-start .viewer-layers');
    expect(control.element.closest('.overlay-item')?.getAttribute('data-kind')).toBe('control');
    expect(wrapper.find('.overlay-below .viewer-layers').exists()).toBe(false);
    expect(wrapper.find('.overlay-charts-right .viewer-layers').exists()).toBe(false);
    expect(wrapper.getComponent({ name: 'MapOverlayLayout' }).props('items').map((item: { id: string }) => item.id)).not.toContain('source');
    expect(wrapper.find('.source-control').exists()).toBe(false);
    expect(wrapper.find('.sources select').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});
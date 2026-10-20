import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import MapDataViewer from '../src/MapDataViewer.vue';
import { GeometryLibrary, parseGeometryDefinition } from '../src/viewer/geometry';
import { createViewerContext } from '../src/viewer/context';
import { groupLayerRows, reorderLayerRows, type ViewerLayer } from '../src/viewer/layers';
import type { useLayerViewer } from '../src/viewer/useLayerViewer';

vi.mock('../src/components/TimeSeriesChart.vue', () => ({ default: { template: '<div />' } }));
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

const square = { type: 'Polygon', coordinates: [[[24, 60], [25, 60], [25, 61], [24, 61], [24, 60]]] };
const collection = { type: 'FeatureCollection', features: [
  { type: 'Feature', properties: { country_code: 'FI' }, geometry: { type: 'MultiPolygon', coordinates: [square.coordinates] } },
  { type: 'Feature', properties: {}, geometry: square },
  { type: 'Feature', properties: {}, geometry: null },
] };

it('parses builtin geometry definitions only', () => {
  expect(parseGeometryDefinition('builtin(finland_administrative)')).toEqual({ type: 'builtin', name: 'finland_administrative' });
  expect(parseGeometryDefinition('builtin(finland_regions,01)')).toEqual({ type: 'builtin', name: 'finland_regions', selection: '01' });
  for (const value of ['builtin()', 'builtin(a b)', 'builtin(a)(b)', 'other(finland)', 'a.flux', 'builtin(a', 'builtin(a,)', 'builtin(a,01,02)', 'builtin(a,../01)']) expect(parseGeometryDefinition(value)).toBeUndefined();
  expect(() => new GeometryLibrary({ 'bad name': { load: () => square } })).toThrow();
});

it('validates selections, caches each separately per library, and identifies its libraries in cache keys', async () => {
  const selector = { label: 'Region', options: [{ value: '01', title: 'First' }, { value: '02', title: 'Second' }] };
  const load = vi.fn(async (selection?: string) => ({ type: 'Feature', geometry: square, properties: { code: selection } }));
  const builtin = { selector, title: 'Regions', load, metadata: { license: 'CC-BY-4.0' }, href: 'https://example.org/regions' };
  const library = new GeometryLibrary({ test_regions: builtin, test_unselected: { load: () => square } });
  expect(library.list().find(option => option.name === 'test_regions')?.selector).toEqual(selector);
  expect(library.title('builtin(test_regions,01)')).toBe('First');
  expect(library.source('builtin(test_regions,02)')).toMatchObject({ href: builtin.href, metadata: builtin.metadata });
  await Promise.all([library.load('builtin(test_regions,01)'), library.load('builtin(test_regions,01)'), library.load('builtin(test_regions,02)')]);
  expect(load.mock.calls).toEqual([['01'], ['02']]);
  for (const definition of ['builtin(test_regions)', 'builtin(test_regions,99)']) await expect(library.load(definition)).rejects.toThrow('Invalid selection');
  await expect(library.load('builtin(test_unselected,01)')).rejects.toThrow('Invalid selection');
  // Another library with the same names loads its own features and is told apart in derived-result keys.
  const other = new GeometryLibrary({ test_regions: builtin });
  await Promise.all([other.load('builtin(test_regions,01)'), other.load('builtin(test_regions,02)')]);
  expect(load).toHaveBeenCalledTimes(4);
  expect(other.revision('builtin(test_regions,01)')).not.toBe(library.revision('builtin(test_regions,01)'));
  expect(library.revision('builtin(missing)')).toBe(0);
  for (const options of [[], [{ value: 'x,y', title: 'Bad' }], [{ value: '01', title: '' }], [selector.options[0]!, selector.options[0]!]]) {
    expect(() => new GeometryLibrary({ bad_selector: { load, selector: { label: 'Region', options } } })).toThrow('Invalid built-in geometry selector');
  }
});

it('loads GeoJSON once, normalizing collections, features and bare geometries', async () => {
  const load = vi.fn(async () => collection);
  const library = new GeometryLibrary({ test_collection: { title: 'Test area', load }, test_geometry: { load: () => square } });
  const [first, second] = await Promise.all([library.load('builtin(test_collection)'), library.load('builtin(test_collection)')]);
  expect(load).toHaveBeenCalledTimes(1);
  expect(first.title).toBe('Test area');
  expect(first.features.map(feature => feature.geometry.type)).toEqual(['MultiPolygon', 'Polygon']);
  expect(second.features).toBe(first.features);
  expect((await library.load('builtin(test_geometry)')).features).toEqual([{ type: 'Feature', geometry: square, properties: null }]);
  expect(library.title('builtin(test_geometry)')).toBe('test_geometry');
  await expect(library.load('builtin(missing)')).rejects.toThrow('Unknown built-in geometry: missing');
  await expect(library.load('other(x)')).rejects.toThrow('Invalid geometry definition');
});

it('retries a builtin load after failure', async () => {
  const load = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue(square);
  const library = new GeometryLibrary({ test_retry: { load } });
  await expect(library.load('builtin(test_retry)')).rejects.toThrow('offline');
  await expect(library.load('builtin(test_retry)')).resolves.toMatchObject({ features: [{ geometry: square }] });
  expect(load).toHaveBeenCalledTimes(2);
});

it('keeps each geometry layer in its own Layers row', () => {
  const layers: ViewerLayer[] = [{ id: 'b', featureId: 'a', variable: 'NEE' }, { id: 'g', geometry: 'builtin(x)' }, { id: 'c', featureId: 'a', variable: 'CO2' }, { id: 'h', geometry: 'builtin(x)' }];
  const rows = groupLayerRows(layers);
  expect(rows.map(row => [row.id, row.geometry, row.layers.map(layer => layer.id)])).toEqual([['b', false, ['b', 'c']], ['g', true, ['g']], ['h', true, ['h']]]);
  expect(reorderLayerRows(rows, 'h', 'b').map(layer => layer.id)).toEqual(['h', 'b', 'c', 'g']);
});

it('draws a geometry-only view in layer color, listed with its title and hidden without removal', async () => {
  let resolve!: (value: unknown) => void;
  const context = createViewerContext({ geometries: { test_viewer: { title: 'Region', load: () => new Promise(done => { resolve = done; }) } } });
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: [{ id: 'g', geometry: 'builtin(test_viewer)' }], context }, global: { stubs: { CatalogMap: true } } });
  try {
    const viewer = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    await flushPromises();
    expect(viewer.geometryLoading.value).toBe(true);
    expect(wrapper.getComponent({ name: 'CatalogMap' }).attributes('fit-ready')).toBe('false');
    expect(wrapper.find('[data-layer-id="g"] span.layer-icon').exists()).toBe(true);
    resolve(collection);
    await flushPromises();
    expect(viewer.geometryLoading.value).toBe(false);
    expect(viewer.mapRecords.value.every(record => record.label === 'Region')).toBe(true);
    expect(wrapper.getComponent({ name: 'CatalogMap' }).attributes('fit-ready')).toBe('true');
    expect(viewer.mapRecords.value.map(record => [record.key, record.colorKey, record.raster, (record.record as { geometry: { type: string } }).geometry.type])).toEqual([['g', 'g', false, 'MultiPolygon'], ['g', 'g', false, 'Polygon']]);
    const row = wrapper.get('[data-layer-id="g"]');
    expect(row.get('.layer-title strong').text()).toBe('Region');
    expect(row.attributes('aria-label')).toBe('Region');
    expect(row.findAll('.lucide-pentagon')).toHaveLength(1);
    expect(row.find('.layer-variable').exists()).toBe(false);
    await wrapper.setProps({ layers: [{ id: 'g', geometry: 'builtin(test_viewer)', hideFootprint: true }] });
    expect(viewer.mapRecords.value).toHaveLength(2);
    expect(viewer.mapRecords.value.every(record => record.hideFootprint)).toBe(true);
    expect(viewer.geometries.value['builtin(test_viewer)']?.features).toHaveLength(2);
    await wrapper.setProps({ layers: [{ id: 'g', geometry: 'builtin(test_viewer)', name: 'Named region', hideLabel: true }] });
    expect(viewer.mapRecords.value.every(record => record.label === 'Named region' && record.hideLabel && !record.hideFootprint)).toBe(true);
    await row.get('input[type="checkbox"]').setValue(false);
    expect(viewer.mapRecords.value).toEqual([]);
    expect(wrapper.find('[data-layer-id="g"]').exists()).toBe(true);
    expect(viewer.charts.value).toEqual([]);
    expect(viewer.rasterLayers.value).toEqual([]);
  } finally { wrapper.unmount(); }
});

it('reports geometry load errors in Layers', async () => {
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: [{ id: 'g', geometry: 'builtin(not_registered)' }] }, global: { stubs: { CatalogMap: true } } });
  try {
    await flushPromises();
    expect(wrapper.get('.layer-controls [role="alert"]').text()).toBe('not_registered: Unknown built-in geometry: not_registered');
  } finally { wrapper.unmount(); }
});

it('opens an empty viewer with Layers expanded and adds a named builtin on top through the plus panel', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const context = createViewerContext({ geometries: { test_panel: { title: 'Panel area', load: () => square } } });
  const openCatalog = vi.fn((event: MouseEvent) => event.preventDefault());
  const wrapper = mount(MapDataViewer, { attachTo: document.body, props: { features: [], layers: [], catalogHref: '/catalog/', onOpenCatalog: openCatalog, context }, global: { stubs: { CatalogMap: true } } });
  try {
    await flushPromises();
    expect(wrapper.getComponent({ name: 'CatalogMap' }).attributes('fit-ready')).toBe('true');
    const layers = wrapper.get('.viewer-layers');
    expect(layers.get('.selector-toggle').attributes('aria-expanded')).toBe('true');
    expect(layers.find('ol').exists()).toBe(false);
    await layers.get('.add-layer').trigger('click');
    expect(layers.classes()).toContain('has-floating-content');
    let panel = wrapper.get('.add-layer-panel');
    expect(panel.classes()).toEqual(expect.arrayContaining(['map-floating-panel', 'map-control-surface']));
    expect(panel.get('.catalog-link').attributes('href')).toBe('/catalog/');
    await panel.get('.catalog-link').trigger('click');
    expect(openCatalog).toHaveBeenCalledTimes(1);
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
    expect(layers.classes()).not.toContain('has-floating-content');
    await layers.get('.add-layer').trigger('click');
    panel = wrapper.get('.add-layer-panel');
    const option = panel.findAll('.option').find(label => label.text() === 'Panel area')!;
    await option.get('input').setValue(true);
    const name = panel.get('.name input');
    expect((name.element as HTMLInputElement).value).toBe('Panel area');
    await panel.findAll('.option').find(label => label.text() === 'Compute from layers')!.get('input').setValue(true);
    expect((name.element as HTMLInputElement).value).toBe('Computed layer');
    expect(panel.get('.pending').text()).toContain('remove x/y');
    expect(panel.get('.add-button').attributes('disabled')).toBeDefined();
    await option.get('input').setValue(true);
    expect((name.element as HTMLInputElement).value).toBe('Panel area');
    await panel.get('form').trigger('submit');
    expect(wrapper.emitted('update:layers')?.at(-1)?.[0]).toEqual([{ id: 'layer-1', geometry: 'builtin(test_panel)' }]);
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
    await wrapper.setProps({ layers: [{ id: 'g', geometry: 'builtin(test_panel)' }] });
    await layers.get('.add-layer').trigger('click');
    await wrapper.findAll('.add-layer-panel .option').find(label => label.text() === 'Panel area')!.get('input').setValue(true);
    await wrapper.get('.add-layer-panel .name input').setValue('My region');
    await wrapper.get('.add-layer-panel .panel-close').trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
    expect(layers.get('.selector-toggle').attributes('aria-expanded')).toBe('true');
    await layers.get('.add-layer').trigger('click');
    await wrapper.findAll('.add-layer-panel .option').find(label => label.text() === 'Panel area')!.get('input').setValue(true);
    await wrapper.get('.add-layer-panel .name input').setValue('My region');
    await wrapper.get('.add-layer-panel form').trigger('submit');
    expect(wrapper.emitted('update:layers')?.at(-1)?.[0]).toEqual([{ id: 'layer-1', geometry: 'builtin(test_panel)', name: 'My region' }, { id: 'g', geometry: 'builtin(test_panel)' }]);
    await wrapper.setProps({ layers: [{ id: 'h', geometry: 'builtin(test_panel)', name: 'My region' }] });
    await flushPromises();
    expect(wrapper.get('[data-layer-id="h"] .layer-title strong').text()).toBe('My region');
  } finally { wrapper.unmount(); }
});

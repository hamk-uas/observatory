import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import MapDataViewer from '../src/MapDataViewer.vue';
import { exportGeometryGeoJSON, GeometryLibrary, parseGeometryDefinition } from '../src/viewer/geometry';
import { isCoveredByPolygons, normalizeCustomPolygons, signedArea2, toRfcOgcPolygons, type PolygonRings } from '../src/viewer/polygon-normalize';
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

it('parses builtin and inline polygon/multipolygon geometry definitions', async () => {
  expect(parseGeometryDefinition('builtin(finland_administrative)')).toEqual({ type: 'builtin', name: 'finland_administrative' });
  expect(parseGeometryDefinition('builtin(finland_regions,01)')).toEqual({ type: 'builtin', name: 'finland_regions', selection: '01' });
  expect(parseGeometryDefinition('rect(20,60,30,65)')).toEqual({
    type: 'rect',
    bounds: [20, 60, 30, 65],
  });
  expect(parseGeometryDefinition('rect(30,60,20,65)')).toBeUndefined();
  expect(parseGeometryDefinition('polygon(20,60,30,60,30,65,20,65)')).toEqual({
    type: 'polygon',
    polygons: [[[[20, 60], [30, 60], [30, 65], [20, 65]]]],
  });
  expect(parseGeometryDefinition('polygon(20,60,30,60,30,65,20,65;22,61,28,61,28,64,22,64)')).toEqual({
    type: 'polygon',
    polygons: [[[[20, 60], [30, 60], [30, 65], [20, 65]], [[22, 61], [28, 61], [28, 64], [22, 64]]]],
  });
  expect(parseGeometryDefinition('multipolygon(20,60,25,60,25,65,20,65|26,60,30,60,30,65,26,65)')).toEqual({
    type: 'polygon',
    polygons: [
      [[[20, 60], [25, 60], [25, 65], [20, 65]]],
      [[[26, 60], [30, 60], [30, 65], [26, 65]]],
    ],
  });
  for (const value of [
    'builtin()', 'builtin(a b)', 'builtin(a)(b)', 'other(finland)', 'a.flux', 'builtin(a', 'builtin(a,)', 'builtin(a,01,02)', 'builtin(a,../01)',
    'polygon()', 'polygon(20,60,30,60)', 'polygon(20,60,30,60,30)', 'polygon(200,60,30,60,30,65)', 'polygon(20,95,30,60,30,65)', 'polygon(20,60,20,60,20,65)',
    'multipolygon()', 'multipolygon(20,60,25,60,25,65|)',
  ]) expect(parseGeometryDefinition(value)).toBeUndefined();
  expect(() => new GeometryLibrary({ 'bad name': { load: () => square } })).toThrow();

  const library = new GeometryLibrary();
  const definition = 'polygon(20,60,30,60,30,65,20,65)';
  expect(library.revision(definition)).toBe(1);
  expect(library.source(definition)).toBeUndefined();
  const loaded = await library.load(definition);
  expect(loaded.features).toEqual([{
    type: 'Feature',
    geometry: { type: 'Polygon', coordinates: [[[20, 60], [30, 60], [30, 65], [20, 65], [20, 60]]] },
    properties: null,
  }]);
  const multi = await library.load('multipolygon(20,60,25,60,25,65|26,60,30,60,30,65)');
  expect(multi.features[0]!.geometry.type).toBe('MultiPolygon');

  const urlDef = 'geojson(https%3A%2F%2Fexample.org%2Fregions%2Fnorth.geojson)';
  expect(parseGeometryDefinition(urlDef)).toEqual({ type: 'geojson', href: 'https://example.org/regions/north.geojson' });
  expect(parseGeometryDefinition('geojson(javascript%3Aalert(1))')).toBeUndefined();
  expect(parseGeometryDefinition('geojson(file%3A%2F%2F%2Fetc%2Fpasswd)')).toBeUndefined();
  expect(library.revision(urlDef)).toBe(1);
  expect(library.title(urlDef)).toBe('north');
  expect(library.source(urlDef)).toEqual({ href: 'https://example.org/regions/north.geojson' });
  const fetcher = vi.fn(async () => new Response(JSON.stringify({ type: 'Feature', geometry: square, properties: {} })));
  vi.stubGlobal('fetch', fetcher);
  const fetched = await library.load(urlDef);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetched.features[0]!.geometry).toEqual(square);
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

it('creates a custom WGS84 rectangle with min/max bounds, live preview, map drag sync, and rename', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const CatalogMapStub = { name: 'CatalogMap', props: ['drawMode', 'polygonPreview'], emits: ['draw-rectangle'], template: '<div />' };
  const wrapper = mount(MapDataViewer, { attachTo: document.body, props: { features: [], layers: [] }, global: { stubs: { CatalogMap: CatalogMapStub } } });
  try {
    await flushPromises();
    const layers = wrapper.get('.viewer-layers');
    await layers.get('.add-layer').trigger('click');
    const panel = wrapper.get('.add-layer-panel');
    const mapStub = wrapper.getComponent({ name: 'CatalogMap' });
    expect(panel.text()).toContain('Custom geometry');
    expect(panel.findAll<HTMLInputElement>('input[type="radio"]').every(radio => !radio.element.checked)).toBe(true);
    expect(panel.find('.options-divider').exists()).toBe(false);
    expect(panel.find('.name input').exists()).toBe(false);
    expect(mapStub.props('drawMode')).toBeUndefined();

    // Selecting Rectangle immediately expands bounds inline beneath a divider and activates map rectangle drawing.
    await panel.get('input[value="custom:rectangle"]').setValue(true);
    expect(panel.find('.options-divider').exists()).toBe(true);
    expect(panel.text()).toContain('drag a rectangle on the map');
    expect((panel.get('.name input').element as HTMLInputElement).value).toBe('Custom rectangle');
    expect(mapStub.props('drawMode')).toBe('rectangle');

    // Switching to another category clears map drawing mode; switching back restores it.
    await panel.get('input[value="compute"]').setValue(true);
    expect(mapStub.props('drawMode')).toBeUndefined();
    expect(mapStub.props('polygonPreview')).toBeUndefined();
    await panel.get('input[value="custom:rectangle"]').setValue(true);
    expect(mapStub.props('drawMode')).toBe('rectangle');

    // Typing min lon and min lat previews that corner point immediately.
    await panel.get('[data-bound="minLon"]').setValue('20');
    await panel.get('[data-bound="minLat"]').setValue('60');
    expect(mapStub.props('polygonPreview')).toEqual({ mode: 'rectangle', points: [[20, 60]] });

    // Completing max lon and max lat previews all 4 corners and the rectangle polygon.
    await panel.get('[data-bound="maxLon"]').setValue('30');
    await panel.get('[data-bound="maxLat"]').setValue('65');
    expect(mapStub.props('polygonPreview')).toEqual({
      mode: 'rectangle',
      points: [[20, 65], [30, 65], [30, 60], [20, 60]],
      polygons: [[[[20, 60], [30, 60], [30, 65], [20, 65]]]],
    });

    // Dragging a rectangle on the map updates all 4 bound fields.
    mapStub.vm.$emit('draw-rectangle', [21.5, 64.25, 25.5, 61.25]);
    await flushPromises();
    expect((panel.get('[data-bound="minLon"]').element as HTMLInputElement).value).toBe('21.5');
    expect((panel.get('[data-bound="maxLon"]').element as HTMLInputElement).value).toBe('25.5');
    expect((panel.get('[data-bound="minLat"]').element as HTMLInputElement).value).toBe('61.25');
    expect((panel.get('[data-bound="maxLat"]').element as HTMLInputElement).value).toBe('64.25');

    // Rename and submit -> emits rect(...) so editing reopens rectangle mode.
    await panel.get('.name input').setValue('Study box');
    await panel.get('form').trigger('submit');
    expect(wrapper.emitted('update:layers')?.at(-1)?.[0]).toEqual([
      { id: 'layer-1', geometry: 'rect(21.5,61.25,25.5,64.25)', name: 'Study box' },
    ]);
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
    expect(mapStub.props('drawMode')).toBeUndefined();
    expect(mapStub.props('polygonPreview')).toBeUndefined();

    // Reopen the created rectangle via LayerInfoPanel -> Edit geometry opens rectangle mode with saved bounds.
    await wrapper.setProps({ layers: [{ id: 'layer-1', geometry: 'rect(21.5,61.25,25.5,64.25)', name: 'Study box' }] });
    await flushPromises();
    expect(wrapper.find('[data-layer-id="layer-1"] .download-layer').exists()).toBe(true);
    await wrapper.get('[data-layer-id="layer-1"] .layer-info').trigger('click');
    await wrapper.get('.edit-geometry-button').trigger('click');
    const editDialog = wrapper.get('.custom-polygon-dialog');
    expect(mapStub.props('drawMode')).toBe('rectangle');
    expect((editDialog.get('[data-bound="minLon"]').element as HTMLInputElement).value).toBe('21.5');
    expect((editDialog.get('[data-bound="maxLat"]').element as HTMLInputElement).value).toBe('64.25');
    await editDialog.get('[data-bound="maxLon"]').setValue('26.5');
    await editDialog.get('form').trigger('submit');
    expect(wrapper.emitted('update:layers')?.at(-1)?.[0]).toEqual([
      { id: 'layer-1', geometry: 'rect(21.5,61.25,26.5,64.25)', name: 'Study box' },
    ]);
  } finally { wrapper.unmount(); }
});

it('creates and edits a freeform WGS84 multipolygon with hover preview, edge-click insertion, nested part/hole pills, and rename', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const CatalogMapStub = { name: 'CatalogMap', props: ['drawMode', 'polygonPreview'], emits: ['draw-rectangle', 'draw-point', 'draw-move-point', 'draw-hover', 'draw-hover-target', 'draw-edge-click'], template: '<div />' };
  const wrapper = mount(MapDataViewer, { attachTo: document.body, props: { features: [], layers: [] }, global: { stubs: { CatalogMap: CatalogMapStub } } });
  try {
    await flushPromises();
    const layers = wrapper.get('.viewer-layers');
    await layers.get('.add-layer').trigger('click');
    const dialog = wrapper.get('.add-layer-panel');
    await dialog.get('input[value="custom:polygon"]').setValue(true);

    const mapStub = wrapper.getComponent({ name: 'CatalogMap' });
    expect(dialog.find('.options-divider').exists()).toBe(true);
    expect(mapStub.props('drawMode')).toBe('polygon');
    expect(dialog.findAll('[data-vertex$="-lon"]')).toHaveLength(3);

    // Polygon info button opens the semantics note; Escape closes only the note, keeping the panel open.
    await dialog.get('.panel-info').trigger('click');
    expect(dialog.get('.polygon-info-note').text()).toContain('non-zero winding');
    await dialog.trigger('keydown', { key: 'Escape' });
    expect(dialog.find('.polygon-info-note').exists()).toBe(false);
    expect(wrapper.find('.add-layer-panel').exists()).toBe(true);

    // Typing vertex 1 previews point 1; hovering the map previews the edge to the cursor.
    await dialog.get('[data-vertex="0-lon"]').setValue('20');
    await dialog.get('[data-vertex="0-lat"]').setValue('60');
    mapStub.vm.$emit('draw-hover', [23, 62]);
    await flushPromises();
    expect(mapStub.props('polygonPreview')).toEqual({
      mode: 'polygon',
      points: [[20, 60]],
      hoverRing: [[20, 60], [23, 62]],
      hoverIsHole: false,
    });
    mapStub.vm.$emit('draw-hover', undefined);
    await flushPromises();

    // Map clicks 1-3 create a 4-vertex square.
    for (const pt of [[26, 60], [26, 66], [20, 66]]) {
      mapStub.vm.$emit('draw-point', pt);
      await flushPromises();
    }
    expect(dialog.findAll('[data-vertex$="-lon"]')).toHaveLength(4);

    // Clicking edge 0 moves the "+ Add corner" button between corner 1 and corner 2; next clicks insert above it.
    mapStub.vm.$emit('draw-edge-click', 0);
    await flushPromises();
    expect(dialog.get('.add-corner-button').attributes('data-add-slot')).toBe('1');
    mapStub.vm.$emit('draw-point', [23, 59]);
    await flushPromises();
    expect(dialog.findAll('[data-vertex$="-lon"]')).toHaveLength(5);
    expect((dialog.get('[data-vertex="1-lon"]').element as HTMLInputElement).value).toBe('23');
    expect((dialog.get('[data-vertex="1-lat"]').element as HTMLInputElement).value).toBe('59');
    // Subsequent click continues inserting above the button (index 2).
    mapStub.vm.$emit('draw-point', [24, 59]);
    await flushPromises();
    expect((dialog.get('[data-vertex="2-lon"]').element as HTMLInputElement).value).toBe('24');

    // Dragging an existing corner on the map updates its fields live.
    mapStub.vm.$emit('draw-move-point', { index: 1, point: [23.5, 58.5] });
    await flushPromises();
    expect((dialog.get('[data-vertex="1-lon"]').element as HTMLInputElement).value).toBe('23.5');
    expect((dialog.get('[data-vertex="1-lat"]').element as HTMLInputElement).value).toBe('58.5');

    // Hovering a corner or edge on the map highlights the corresponding row(s) in the dialogue.
    mapStub.vm.$emit('draw-hover-target', { kind: 'corner', index: 1 });
    await flushPromises();
    expect(dialog.get('[data-vertex-row="1"]').classes()).toContain('is-map-hovered');
    mapStub.vm.$emit('draw-hover-target', { kind: 'edge', index: 0 });
    await flushPromises();
    expect(dialog.get('[data-vertex-row="0"]').classes()).toContain('is-map-hovered');
    expect(dialog.get('[data-vertex-row="1"]').classes()).toContain('is-map-hovered');
    mapStub.vm.$emit('draw-hover-target', undefined);
    await flushPromises();

    // Hovering a corner row highlights that corner on the map preview.
    await dialog.get('[data-vertex-row="1"]').trigger('pointerenter');
    expect(mapStub.props('polygonPreview')?.highlightedPoint).toEqual([23.5, 58.5]);
    await dialog.get('[data-vertex-row="1"]').trigger('pointerleave');
    expect(mapStub.props('polygonPreview')?.highlightedPoint).toBeUndefined();

    // Add a hole extending outside Part 1 -> normalized preview polygons exclude the outside area,
    // while holeOutlines & activeIsHole keep the hole rendered in a distinct color even with no hover cursor.
    await dialog.get('.add-hole-button').trigger('click');
    expect(dialog.find('.part-group-pill .hole-pill').exists()).toBe(true);
    for (const pt of [[22, 62], [28, 62], [28, 64], [22, 64]]) {
      mapStub.vm.$emit('draw-point', pt);
      await flushPromises();
    }
    const holePreview = mapStub.props('polygonPreview');
    expect(holePreview?.activeIsHole).toBe(true);
    expect(holePreview?.holeOutlines).toEqual([[[22, 62], [28, 62], [28, 64], [22, 64]]]);
    expect(isCoveredByPolygons([27, 63], holePreview?.polygons ?? [], 'nonzero')).toBe(false);
    expect(isCoveredByPolygons([24, 63], holePreview?.polygons ?? [], 'nonzero')).toBe(false);
    expect(isCoveredByPolygons([21, 63], holePreview?.polygons ?? [], 'nonzero')).toBe(true);

    // Add a second disjoint part.
    await dialog.get('.add-part-button').trigger('click');
    for (const pt of [[28, 60], [30, 60], [30, 62]]) {
      mapStub.vm.$emit('draw-point', pt);
      await flushPromises();
    }

    // Rename and submit -> preserves authored multipolygon with hole on part 1 and disjoint part 2.
    await dialog.get('.name input').setValue('Watershed');
    await dialog.get('form').trigger('submit');
    const added = wrapper.emitted('update:layers')?.at(-1)?.[0] as ViewerLayer[];
    expect(added).toHaveLength(1);
    expect(added[0]).toMatchObject({ id: 'layer-1', name: 'Watershed' });
    const parsed = parseGeometryDefinition((added[0] as { geometry: string }).geometry);
    expect(parsed?.type).toBe('polygon');
    if (parsed?.type === 'polygon') {
      expect(parsed.polygons).toHaveLength(2);
      expect(parsed.polygons[0]).toHaveLength(2);
    }
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('removes uninformative interior segments (pentagram & Star of David) without altering coverage', () => {
  const assertSameCoverage = (before: readonly PolygonRings[], after: readonly PolygonRings[], bounds: [number, number, number, number]) => {
    const [minX, minY, maxX, maxY] = bounds;
    const steps = 41;
    let insideCount = 0;
    for (let ix = 0; ix < steps; ix++) {
      for (let iy = 0; iy < steps; iy++) {
        const pt: [number, number] = [minX + (ix + 0.37) / steps * (maxX - minX), minY + (iy + 0.61) / steps * (maxY - minY)];
        const a = isCoveredByPolygons(pt, before);
        const b = isCoveredByPolygons(pt, after);
        expect(b, `point ${pt.join(',')}`).toBe(a);
        if (a) insideCount++;
      }
    }
    expect(insideCount).toBeGreaterThan(20);
  };

  // Pentagram: 5-pointed star drawn in one self-intersecting stroke -> 10-vertex simple boundary.
  const pentagram: PolygonRings[] = [[Array.from({ length: 5 }, (_, k) => {
    const angle = Math.PI / 2 + (k * 4 * Math.PI) / 5;
    return [25 + 4 * Math.cos(angle), 63 + 4 * Math.sin(angle)] as const;
  })]];
  const cleanPentagram = normalizeCustomPolygons(pentagram);
  expect(cleanPentagram).toHaveLength(1);
  expect(cleanPentagram[0]).toHaveLength(1);
  expect(cleanPentagram[0]![0]).toHaveLength(10);
  assertSameCoverage(pentagram, cleanPentagram, [20, 58, 30, 68]);

  // Star of David: two overlapping equilateral triangles -> single 12-vertex simple boundary.
  const triUp = Array.from({ length: 3 }, (_, k) => {
    const angle = Math.PI / 2 + (k * 2 * Math.PI) / 3;
    return [25 + 4 * Math.cos(angle), 63 + 4 * Math.sin(angle)] as const;
  });
  const triDown = Array.from({ length: 3 }, (_, k) => {
    const angle = -Math.PI / 2 + (k * 2 * Math.PI) / 3;
    return [25 + 4 * Math.cos(angle), 63 + 4 * Math.sin(angle)] as const;
  });
  const starOfDavid: PolygonRings[] = [[[...triUp]], [[...triDown]]];
  const cleanStar = normalizeCustomPolygons(starOfDavid);
  expect(cleanStar).toHaveLength(1);
  expect(cleanStar[0]).toHaveLength(1);
  expect(cleanStar[0]![0]).toHaveLength(12);
  assertSameCoverage(starOfDavid, cleanStar, [20, 58, 30, 68]);

  // GDAL even-odd rule on a pentagram turns its doubly-wound center into a hole and flags selfIntersecting.
  const evenOddPentagram = toRfcOgcPolygons(pentagram, 'evenodd');
  expect(evenOddPentagram.selfIntersecting).toBe(true);
  expect(isCoveredByPolygons([25, 63], evenOddPentagram.polygons, 'nonzero')).toBe(false);
});

it('creates a geometry layer from an uploaded GeoJSON file or a direct GeoJSON URL', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  const CatalogMapStub = { name: 'CatalogMap', props: ['drawMode', 'polygonPreview'], template: '<div />' };
  const geojsonDoc = {
    type: 'FeatureCollection',
    features: [{ type: 'Feature', properties: {}, geometry: square }],
  };
  vi.stubGlobal('fetch', vi.fn(async (href: string) =>
    href === 'https://example.org/study-area.geojson'
      ? new Response(JSON.stringify(geojsonDoc), { status: 200 })
      : new Response(JSON.stringify({ type: 'Point', coordinates: [24, 60] }), { status: 200 })));

  const wrapper = mount(MapDataViewer, { attachTo: document.body, props: { features: [], layers: [] }, global: { stubs: { CatalogMap: CatalogMapStub } } });
  try {
    await flushPromises();
    const layers = wrapper.get('.viewer-layers');
    await layers.get('.add-layer').trigger('click');
    const dialog = wrapper.get('.add-layer-panel');
    await dialog.get('input[value="custom:geojson"]').setValue(true);
    expect(dialog.find('.options-divider').exists()).toBe(true);
    const mapStub = wrapper.getComponent({ name: 'CatalogMap' });

    // Direct URL without polygon geometries shows validation error.
    await dialog.get('[data-geojson-url]').setValue('https://example.org/point-only.geojson');
    await dialog.get('[data-geojson-load]').trigger('click');
    await flushPromises();
    expect(dialog.get('[role="alert"]').text()).toContain('Polygon or MultiPolygon');
    expect(dialog.get('.add-button').attributes('disabled')).toBeDefined();

    // Valid direct URL previews polygon, derives default name, and emits geojson(...) layer.
    await dialog.get('[data-geojson-url]').setValue('https://example.org/study-area.geojson');
    await dialog.get('[data-geojson-load]').trigger('click');
    await flushPromises();
    expect(mapStub.props('polygonPreview')?.polygons).toEqual([[[[24, 60], [25, 60], [25, 61], [24, 61]]]]);
    expect((dialog.get('.name input').element as HTMLInputElement).value).toBe('study-area');
    await dialog.get('form').trigger('submit');
    expect(wrapper.emitted('update:layers')?.at(-1)?.[0]).toEqual([
      { id: 'layer-1', geometry: 'geojson(https%3A%2F%2Fexample.org%2Fstudy-area.geojson)', name: 'study-area' },
    ]);

    // Upload a local GeoJSON file -> previews polygon, derives name, and emits inline polygon(...) layer.
    await layers.get('.add-layer').trigger('click');
    const uploadDialog = wrapper.get('.add-layer-panel');
    await uploadDialog.get('input[value="custom:geojson"]').setValue(true);
    const fileInput = uploadDialog.get('[data-geojson-file]').element as HTMLInputElement;
    const file = new File([JSON.stringify(geojsonDoc)], 'my-basin.geojson', { type: 'application/geo+json' });
    Object.defineProperty(file, 'text', { value: async () => JSON.stringify(geojsonDoc) });
    Object.defineProperty(fileInput, 'files', { value: [file], configurable: true });
    await uploadDialog.get('[data-geojson-file]').trigger('change');
    await flushPromises();
    expect((uploadDialog.get('.name input').element as HTMLInputElement).value).toBe('my-basin');
    await uploadDialog.get('form').trigger('submit');
    expect(wrapper.emitted('update:layers')?.at(-1)?.[0]).toEqual([
      { id: 'layer-1', geometry: 'polygon(24,60,25,60,25,61,24,61)', name: 'my-basin' },
    ]);
  } finally { wrapper.unmount(); }
});

it('exports built-in and custom geometry layers as RFC 7946 + OGC Simple Features GeoJSON following winding rules', async () => {
  // Shapefile-style wrong winding (CW outer, CCW lake hole) plus an island inside the lake hole.
  const cwOuter = [[20, 60], [20, 66], [30, 66], [30, 60], [20, 60]];
  const ccwHole = [[22, 61], [28, 61], [28, 65], [22, 65], [22, 61]];
  const cwIsland = [[24, 62], [24, 64], [26, 64], [26, 62], [24, 62]];
  const lakeWithIsland = {
    type: 'Feature',
    crs: { type: 'name', properties: { name: 'EPSG:4326' } },
    properties: { NATCODE: '21', NAMESWE: 'Åland' },
    geometry: {
      type: 'MultiPolygon',
      coordinates: [[cwOuter, ccwHole], [cwIsland]],
    },
  };

  // Self-intersecting pentagram from an external built-in source -> canonicalized with even-odd rule.
  const pentagramClosed = [
    ...Array.from({ length: 5 }, (_, k) => {
      const angle = Math.PI / 2 + (k * 4 * Math.PI) / 5;
      return [25 + 4 * Math.cos(angle), 63 + 4 * Math.sin(angle)];
    }),
  ];
  pentagramClosed.push(pentagramClosed[0]!);

  const context = createViewerContext({
    geometries: {
      lake_island: { title: 'Åland', load: () => lakeWithIsland },
      pentagram_ext: { title: 'External star', load: () => ({ type: 'Polygon', coordinates: [pentagramClosed] }) },
    },
  });

  const downloads: { filename: string; blob: Blob }[] = [];
  const blobs = new Map<string, Blob>();
  let urlSeq = 0;
  vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
    const url = `blob:geojson-${++urlSeq}`;
    blobs.set(url, blob as Blob);
    return url;
  });
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    const blob = blobs.get(this.href);
    if (blob) downloads.push({ filename: this.download, blob });
  });

  const userPentagramCoords = pentagramClosed.slice(0, -1).flatMap(([lon, lat]) => [lon!.toFixed(5), lat!.toFixed(5)]).join(',');
  const wrapper = mount(MapDataViewer, {
    props: {
      features: [],
      layers: [
        { id: 'b1', geometry: 'builtin(lake_island)' },
        { id: 'b2', geometry: 'builtin(pentagram_ext)' },
        { id: 'u1', geometry: `polygon(${userPentagramCoords})`, name: 'Drawn star' },
      ],
      context,
    },
    global: { stubs: { CatalogMap: true } },
  });
  try {
    await flushPromises();
    for (const id of ['b1', 'b2', 'u1']) {
      const btn = wrapper.get(`[data-layer-id="${id}"] .download-geometry-layer`);
      expect((btn.element as HTMLButtonElement).disabled).toBe(false);
      await btn.trigger('click');
      await flushPromises();
    }
    await vi.waitFor(() => expect(downloads).toHaveLength(3));
    const parsedDownloads = await Promise.all(downloads.map(async d => ({
      filename: d.filename,
      json: JSON.parse(await d.blob.text()) as Record<string, unknown>,
    })));

    // 1. Built-in MultiPolygon with hole + island: preserves exact vertices, strips legacy `crs`,
    //    sets `bbox`, orients exterior rings CCW (> 0) and hole rings CW (< 0).
    const [d1, d2, d3] = parsedDownloads;
    expect(d1!.filename).toBe('Aland.geojson');
    expect(d1!.json.crs).toBeUndefined();
    expect(d1!.json.bbox).toEqual([20, 60, 30, 66]);
    expect(d1!.json.properties).toMatchObject({ NATCODE: '21', NAMESWE: 'Åland', name: 'Åland' });
    const geom1 = d1!.json.geometry as { type: string; coordinates: [number, number][][][] };
    expect(geom1.type).toBe('MultiPolygon');
    expect(geom1.coordinates).toHaveLength(2);
    expect(signedArea2(geom1.coordinates[0]![0]!.slice(0, -1))).toBeGreaterThan(0);
    expect(signedArea2(geom1.coordinates[0]![1]!.slice(0, -1))).toBeLessThan(0);
    expect(signedArea2(geom1.coordinates[1]![0]!.slice(0, -1))).toBeGreaterThan(0);

    // 2. Non-conformant built-in pentagram uses even-odd rule: doubly-wound center is excluded,
    //    splitting the 5 star tips into an OGC Simple Features MultiPolygon of 5 CCW triangles.
    expect(d2!.filename).toBe('External-star.geojson');
    const geom2 = d2!.json.geometry as { type: string; coordinates: [number, number][][][] };
    expect(geom2.type).toBe('MultiPolygon');
    expect(geom2.coordinates).toHaveLength(5);
    for (const part of geom2.coordinates) {
      expect(part).toHaveLength(1);
      expect(signedArea2(part[0]!.slice(0, -1))).toBeGreaterThan(0);
    }

    // 3. User-drawn freeform pentagram uses non-zero rule (single 10-vertex CCW outer ring, no hole).
    expect(d3!.filename).toBe('Drawn-star.geojson');
    const geom3 = d3!.json.geometry as { type: string; coordinates: [number, number][][] };
    expect(geom3.type).toBe('Polygon');
    expect(geom3.coordinates).toHaveLength(1);
    expect(geom3.coordinates[0]).toHaveLength(11);
    expect(signedArea2(geom3.coordinates[0]!.slice(0, -1))).toBeGreaterThan(0);

    // Nested overlapping features in a multi-feature built-in dissolve into a single OGC Simple Feature.
    const nested = exportGeometryGeoJSON({
      title: 'Nested',
      features: [
        { type: 'Feature', properties: { a: 1 }, geometry: { type: 'Polygon', coordinates: [cwOuter] } },
        { type: 'Feature', properties: { b: 2 }, geometry: { type: 'Polygon', coordinates: [cwIsland] } },
      ],
    });
    expect(nested.type).toBe('Feature');
    expect((nested.geometry as { type: string }).type).toBe('Polygon');
  } finally {
    wrapper.unmount();
  }
});

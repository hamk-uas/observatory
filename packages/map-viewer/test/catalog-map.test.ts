import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import View from 'ol/View';
import { containsExtent } from 'ol/extent';
import { transformExtent } from 'ol/proj';
import CatalogMap from '../src/components/CatalogMap.vue';
import { finlandExtent } from '../src/catalog/spatial';
import VectorSource from 'ol/source/Vector';
import VectorLayer from 'ol/layer/Vector';
import type BaseLayer from 'ol/layer/Base';
import * as spatial from '../src/catalog/spatial';
import type Feature from 'ol/Feature';

const mapHandlers: Record<string, (event: unknown) => void> = {};
let mapSize: number[] | undefined;
let hitFeatures: Feature[] = [];
let mapLayers: BaseLayer[] = [];
vi.mock('ol/Map', () => ({ default: class {
  constructor(private options: { view: View; target?: HTMLElement }) {
    if (mapSize) options.view.setViewportSize(mapSize);
  }
  on(type: string, handler: (event: unknown) => void) { mapHandlers[type] = handler; }
  un() {}
  render() {}
  forEachFeatureAtPixel(_pixel: number[], callback: (feature: Feature) => unknown) {
    for (const feature of hitFeatures) {
      const result = callback(feature);
      if (result) return result;
    }
  }
  updateSize() {}
  addLayer(layer: BaseLayer) { mapLayers.push(layer); }
  getSize() { return mapSize; }
  getView() { return this.options.view; }
  setView(view: View) { this.options.view = view; }
  getTarget() { return this.options.target; }
  setTarget(target?: HTMLElement) { this.options.target = target; }
  dispose() {}
} }));
vi.mock('ol/control/Attribution', () => ({ default: class { setMap() {} setTarget() {} } }));

let intersect: (visible: boolean) => void;
let resizeElement: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { intersect = visible => callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resizeElement = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => { mapSize = undefined; hitFeatures = []; mapLayers = []; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const record = { type: 'Feature', geometry: { type: 'Point', coordinates: [25, 65] }, properties: {} };

it('retains boundary projection cache entries across twelve metadata updates, invalidating changed geometries and CRSs', async () => {
  const project = vi.spyOn(spatial, 'projectGeometry');
  const boundaries = Array.from({ length: 20 }, (_, index) => ({
    key: `region-${index}`, record: { type: 'Feature', properties: {}, geometry: { type: 'Polygon',
      coordinates: [[[24, 60 + index / 10], [25, 60 + index / 10], [25, 61 + index / 10], [24, 60 + index / 10]]] } },
  }));
  const wrapper = mount(CatalogMap, { props: {
    label: 'Map', interactive: true, projection: 'EPSG:3067', records: boundaries, selectedKeys: ['region-0'], selectionMode: 'cycle',
  } });
  const draw = () => {
    for (const layer of mapLayers) if (layer instanceof VectorLayer) {
      for (const feature of layer.getSource()!.getFeatures()) layer.getStyleFunction()!(feature, 1000);
    }
  };
  try {
    intersect(true);
    draw();
    expect(project).toHaveBeenCalledTimes(20);
    const source = (mapLayers.find(layer => layer instanceof VectorLayer) as VectorLayer<VectorSource>).getSource()!;
    const original = source.getFeatures();
    const changed = vi.spyOn(source, 'changed');
    for (let year = 2015; year <= 2026; year++) {
      await wrapper.setProps({ records: [...boundaries.map(entry => ({ ...entry })), {
        key: 'mass', record: { type: 'Feature', geometry: null, bbox: [19, 59, 32, 71], properties: { year } }, hideFootprint: true,
      }], selectedKeys: ['region-0'] });
      draw();
    }
    expect(project).toHaveBeenCalledTimes(20);
    expect(source.getFeatures()).toEqual(original);
    expect(changed).not.toHaveBeenCalled();

    boundaries[0]!.record.geometry.coordinates[0]![1]![0] = 25.5;
    await wrapper.setProps({ records: [...boundaries] });
    draw();
    expect(project).toHaveBeenCalledTimes(21);
    await wrapper.setProps({ selectedKeys: ['region-1'] });
    draw();
    expect(project).toHaveBeenCalledTimes(21);
    await wrapper.setProps({ projection: 'EPSG:3857' });
    draw();
    expect(project).toHaveBeenCalledTimes(41);
  } finally { wrapper.unmount(); }
});

it('cycles all hit keys in stable record order, independent of drawing order and duplicate geometries', async () => {
  const add = vi.spyOn(VectorSource.prototype, 'addFeature');
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, selectionMode: 'cycle', selectedKeys: ['country'],
    records: [{ key: 'one', record }, { key: 'two', record }, { key: 'country', record }, { key: 'country', record }] } });
  try {
    intersect(true);
    hitFeatures = add.mock.calls.map(([feature]) => feature).reverse();
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')).toEqual([[['one']]]);
    await wrapper.setProps({ selectedKeys: ['one'] });
    hitFeatures.reverse();
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')!.at(-1)).toEqual([['two']]);
    await wrapper.setProps({ selectedKeys: ['two'] });
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')!.at(-1)).toEqual([['country']]);
    hitFeatures = hitFeatures.filter(feature => feature.get('nodeKey') !== 'two');
    mapHandlers.singleclick!({ pixel: [11, 10] });
    expect(wrapper.emitted('select')!.at(-1)).toEqual([['one']]);
    hitFeatures = [];
    mapHandlers.singleclick!({ pixel: [0, 0] });
    expect(wrapper.emitted('select')).toHaveLength(4);
  } finally { wrapper.unmount(); }
});

it('retains default selection of all records sharing the topmost geometry', () => {
  const add = vi.spyOn(VectorSource.prototype, 'addFeature');
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true,
    records: [{ key: 'one', record }, { key: 'duplicate', record },
      { key: 'different', record: { ...record, geometry: { type: 'Point', coordinates: [26, 65] } } }] } });
  try {
    intersect(true);
    hitFeatures = add.mock.calls.map(([feature]) => feature);
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')).toEqual([[['one', 'duplicate']]]);
  } finally { wrapper.unmount(); }
});
it('omits hidden outlines from rendering and hit detection, retaining their extent for fitting', async () => {
  mapSize = [800, 600];
  const fit = vi.spyOn(View.prototype, 'fit');
  const add = vi.spyOn(VectorSource.prototype, 'addFeature');
  const region = { type: 'Feature', geometry: null, bbox: [4, 40, 8, 46], properties: {} };
  const wrapper = mount(CatalogMap, { props: { label: 'Map', projection: 'EPSG:4326', interactive: true,
    records: [{ key: 'hidden', record: region, raster: true, hideFootprint: true }] } });
  try {
    intersect(true);
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(add).not.toHaveBeenCalled();
    expect(fit.mock.calls[0]![0]).toEqual([4, 40, 8, 46]);
    await wrapper.setProps({ records: [{ key: 'hidden', record: region, raster: true }] });
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]![0].get('nodeKey')).toBe('hidden');
    add.mockClear();
    await wrapper.setProps({ records: [{ key: 'hidden', record: region, raster: true, hideFootprint: true }] });
    expect(add).not.toHaveBeenCalled();
    expect(fit).toHaveBeenCalledTimes(1);
  } finally { wrapper.unmount(); }
});

it.each([[390, 600], [1440, 800]])('fits all of Finland in an empty %i by %i viewer', async (width, height) => {
  mapSize = [width, height];
  const fit = vi.spyOn(View.prototype, 'fit');
  const padding = [24, 100, 40, 24];
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, projection: 'EPSG:3067', records: [], padding } });
  try {
    intersect(true);
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    const extent = transformExtent(finlandExtent, 'EPSG:4326', 'EPSG:3067', 16);
    expect(fit).toHaveBeenCalledExactlyOnceWith(extent, { padding, maxZoom: 8, nearest: false });
    const view = fit.mock.contexts[0]!;
    expect(containsExtent(view.calculateExtent(mapSize), extent)).toBe(true);
    await wrapper.setProps({ records: [{ key: 'added', record }] });
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(fit).toHaveBeenCalledTimes(1);
  } finally { wrapper.unmount(); }
});

it('fits the viewer only after initial readiness and browser resize, not data or layout updates', async () => {
  const fit = vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, fitReady: false, records: [{ key: 'first', record }] } });
  try {
    intersect(true);
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(fit).not.toHaveBeenCalled();
    await wrapper.setProps({ fitReady: true, padding: [20, 30, 40, 300] });
    await vi.advanceTimersByTimeAsync(200);
    expect(fit).toHaveBeenCalledTimes(1);
    expect(fit.mock.calls[0]![1]?.padding).toEqual([20, 30, 40, 300]);
    await wrapper.setProps({ padding: [60, 90, 100, 400], records: [] });
    resizeElement();
    intersect(false);
    intersect(true);
    await wrapper.setProps({ fitReady: false });
    await wrapper.setProps({ fitReady: true, records: [{ key: 'added', record: { ...record, geometry: { type: 'Point', coordinates: [10, 50] } } }] });
    await vi.advanceTimersByTimeAsync(200);
    expect(fit).toHaveBeenCalledTimes(1);
    window.dispatchEvent(new Event('resize'));
    await wrapper.setProps({ padding: [25, 50, 70, 150] });
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(fit).toHaveBeenCalledTimes(2);
    expect(fit.mock.calls[1]![1]?.padding).toEqual([25, 50, 70, 150]);
    window.dispatchEvent(new Event('resize'));
  } finally { wrapper.unmount(); }
  await vi.advanceTimersByTimeAsync(200);
  expect(fit).toHaveBeenCalledTimes(2);
});

it('keeps the top edge of the interactive map fixed when layout changes its height', async () => {
  vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, fitReady: false, records: [{ key: 'first', record }] } });
  try {
    intersect(true);
    const centerOn = vi.spyOn(View.prototype, 'centerOn');
    mapSize = [800, 600];
    mapHandlers['change:size']!({ oldValue: [800, 400] });
    expect(centerOn).toHaveBeenCalledOnce();
    expect(centerOn.mock.calls[0]!.slice(1)).toEqual([[800, 600], [400, 200]]);
    mapHandlers['change:size']!({ oldValue: [1000, 600] });
    mapHandlers['change:size']!({ oldValue: undefined });
    expect(centerOn).toHaveBeenCalledOnce();
  } finally { wrapper.unmount(); mapSize = undefined; }
});

it('continues fitting noninteractive catalog previews when records change', async () => {
  const fit = vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const wrapper = mount(CatalogMap, { props: { label: 'Preview', record } });
  try {
    intersect(true);
    const initial = fit.mock.calls.length;
    await wrapper.setProps({ record: { ...record, geometry: { type: 'Point', coordinates: [10, 50] } } });
    expect(fit.mock.calls.length).toBeGreaterThan(initial);
  } finally { wrapper.unmount(); }
});

it('suppresses global footprints only in the Data Viewer, retaining regional outlines and catalog previews', async () => {
  vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const add = vi.spyOn(VectorSource.prototype, 'addFeature');
  const global = { type: 'Collection', extent: { spatial: { bbox: [[-180, -90, 180, 90]] } } };
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, records: [
    { key: 'world', record: global, raster: true, order: 0 }, { key: 'local', record, raster: true, order: 1 },
  ] } });
  try {
    intersect(true);
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[0].get('nodeKey')).toBe('local');
    add.mockClear();
    await wrapper.setProps({ interactive: false, records: [{ key: 'world', record: global }] });
    expect(add).toHaveBeenCalledTimes(1);
    expect(add.mock.calls[0]?.[0].get('nodeKey')).toBe('world');
  } finally { wrapper.unmount(); }
});
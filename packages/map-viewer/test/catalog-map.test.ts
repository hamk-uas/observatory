import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import View from 'ol/View';
import { containsExtent } from 'ol/extent';
import { transform, transformExtent } from 'ol/proj';
import CatalogMap from '../src/components/CatalogMap.vue';
import type { RasterDisplay } from '../src/viewer/raster-tiles';
import { finlandExtent } from '../src/catalog/spatial';
import VectorSource from 'ol/source/Vector';
import VectorLayer from 'ol/layer/Vector';
import type BaseLayer from 'ol/layer/Base';
import * as spatial from '../src/catalog/spatial';
import type Feature from 'ol/Feature';
import { Circle, Style } from 'ol/style';
import { asArray } from 'ol/color';
import Point from 'ol/geom/Point';
import Polygon from 'ol/geom/Polygon';
import MultiPolygon from 'ol/geom/MultiPolygon';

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
  forEachFeatureAtPixel(_pixel: number[], callback: (feature: Feature) => unknown, options?: { layerFilter?: (layer: BaseLayer) => boolean }) {
    for (const feature of hitFeatures) {
      if (!mapLayers.some(layer => layer instanceof VectorLayer && layer.getSource()?.hasFeature(feature) && (!options?.layerFilter || options.layerFilter(layer)))) continue;
      const result = callback(feature);
      if (result) return result;
    }
  }
  updateSize() {}
  addLayer(layer: BaseLayer) { mapLayers.push(layer); }
  removeLayer(layer: BaseLayer) { const index = mapLayers.indexOf(layer); if (index >= 0) mapLayers.splice(index, 1); }
  getEventPixel(event: MouseEvent) { return [event.clientX, event.clientY]; }
  getCoordinateFromPixel(pixel: number[]) { return pixel; }
  getInteractions() { return { getArray: () => [] }; }
  getSize() { return mapSize; }
  getView() { return this.options.view; }
  setView(view: View) { this.options.view = view; }
  getTarget() { return this.options.target; }
  setTarget(target?: HTMLElement) { this.options.target = target; }
  dispose() {}
} }));
vi.mock('ol/control/Attribution', () => ({ default: class {
  private target?: HTMLElement;
  private element = Object.assign(document.createElement('div'), {
    className: 'ol-attribution ol-unselectable ol-control ol-collapsed',
    innerHTML: '<button type="button"><span>i</span></button><ul><li>Credit</li></ul>',
  });
  setMap(map: { getTarget: () => HTMLElement | undefined } | null) {
    this.element.remove();
    if (!map) return;
    const host = this.target ?? map.getTarget();
    if (!host) return;
    let container = host.querySelector<HTMLElement>('.ol-overlaycontainer-stopevent');
    if (!container && host === map.getTarget()) {
      container = Object.assign(document.createElement('div'), { className: 'ol-overlaycontainer-stopevent' });
      host.appendChild(container);
    }
    (container ?? host).appendChild(this.element);
  }
  setTarget(target?: HTMLElement) { this.target = target; }
} }));

let intersect: (visible: boolean) => void;
let resizeElement: () => void;
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('IntersectionObserver', class {
    constructor(callback: IntersectionObserverCallback) { intersect = visible => callback([{ isIntersecting: visible } as IntersectionObserverEntry], this as unknown as IntersectionObserver); }
    observe() {}
    disconnect() {}
  });
  const resizeCallbacks = new Set<() => void>();
  resizeElement = () => resizeCallbacks.forEach(cb => cb());
  vi.stubGlobal('ResizeObserver', class {
    constructor(private callback: () => void) { resizeCallbacks.add(callback); }
    observe() {}
    disconnect() { resizeCallbacks.delete(this.callback); }
  });
});
afterEach(() => { mapSize = undefined; hitFeatures = []; mapLayers = []; vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const record = { type: 'Feature', geometry: { type: 'Point', coordinates: [25, 65] }, properties: {} };
const highlight = () => mapLayers.find(layer => layer.getClassName() === 'catalog-highlight') as VectorLayer<VectorSource>;
const highlightedKeys = () => highlight().getSource()!.getFeatures().map(feature => feature.get('nodeKey'));
const labels = () => (mapLayers.find(layer => layer.getClassName() === 'catalog-labels') as VectorLayer<VectorSource>).getSource()!.getFeatures();

it('grays unavailable labels and excludes their geometries from click cycles and hover', async () => {
  const records = [
    { key: 'unavailable', record, label: 'Åland', selectable: false },
    { key: 'country', record: { ...record, geometry: { type: 'Point', coordinates: [26, 65] } }, label: 'Finland' },
  ];
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, records, selectionMode: 'cycle' } });
  try {
    intersect(true);
    await vi.runOnlyPendingTimersAsync();
    const label = labels().find(feature => feature.get('nodeKey') === 'unavailable')!;
    expect((label.getStyle() as Style).getText()!.getText()).toBe('Åland');
    expect((label.getStyle() as Style).getText()!.getFill()!.getColor()).toBe('#888');
    hitFeatures = mapLayers.filter(layer => layer.getClassName() === 'catalog-footprints')
      .flatMap(layer => (layer as VectorLayer<VectorSource>).getSource()!.getFeatures())
      .filter(feature => feature.get('nodeKey') === 'unavailable');
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')).toBeUndefined();
    mapHandlers.pointermove!({ pixel: [10, 10], dragging: false });
    expect(highlightedKeys()).toEqual([]);
    await wrapper.setProps({ records: records.map(entry => ({ ...entry, selectable: true })) });
    await vi.runOnlyPendingTimersAsync();
    expect((labels().find(feature => feature.get('nodeKey') === 'unavailable')!.getStyle() as Style).getText()!.getText()).toBe('Åland');
    expect((labels().find(feature => feature.get('nodeKey') === 'unavailable')!.getStyle() as Style).getText()!.getFill()!.getColor()).toBe('#fff');
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')?.at(-1)).toEqual([['unavailable']]);
  } finally { wrapper.unmount(); }
});

it('shows the pointer cursor over geometries only when the host handles selection', async () => {
  const records = [{ key: 'point', record: { ...record, geometry: { type: 'Point', coordinates: [26, 65] } }, label: 'Station' }];
  for (const handles of [false, true]) {
    const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, records, ...(handles ? { onSelect: () => {} } : {}) } });
    try {
      intersect(true);
      await vi.runOnlyPendingTimersAsync();
      hitFeatures = mapLayers.filter(layer => layer.getClassName() === 'catalog-footprints')
        .flatMap(layer => (layer as VectorLayer<VectorSource>).getSource()!.getFeatures());
      expect(hitFeatures).not.toHaveLength(0);
      mapHandlers.pointermove!({ pixel: [10, 10], dragging: false });
      expect((wrapper.get('.catalog-map').element as HTMLElement).style.cursor).toBe(handles ? 'pointer' : '');
    } finally { wrapper.unmount(); hitFeatures = []; mapLayers = []; }
  }
});

it('uses control green for cycle selection and emphasizes its label without rebuilding label anchors', async () => {
  const anchor = vi.spyOn(spatial, 'geometryLabelPoint');
  const records = [
    { key: 'one', record, label: 'One' },
    { key: 'two', record: { ...record, geometry: { type: 'Point', coordinates: [26, 65] } }, label: 'Two' },
    { key: 'finland', record, label: 'Finland', hideLabel: true },
  ];
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, records, selectionMode: 'cycle', selectedKeys: ['one'] } });
  try {
    intersect(true);
    const first = labels().find(feature => feature.get('nodeKey') === 'one')!;
    const second = labels().find(feature => feature.get('nodeKey') === 'two')!;
    const text = (feature: Feature) => (feature.getStyle() as Style).getText()!;
    expect(text(first).getFill()!.getColor()).toBe('#d1f5a7');
    expect(text(first).getFont()).toBe('700 13px system-ui, sans-serif');
    expect(text(second).getFill()!.getColor()).toBe('#fff');
    const vectors = mapLayers[0] as VectorLayer<VectorSource>;
    const feature = vectors.getSource()!.getFeatures().find(feature => feature.get('nodeKey') === 'one')!;
    expect((vectors.getStyleFunction()!(feature, 1000) as Style).getStroke()!.getColor()).toBe('#d1f5a7');
    await wrapper.setProps({ selectedKeys: ['two'] });
    expect(text(first).getFill()!.getColor()).toBe('#fff');
    expect(text(first).getFont()).toBe('600 12px system-ui, sans-serif');
    expect(text(second).getFill()!.getColor()).toBe('#d1f5a7');
    const labelLayer = mapLayers.find(layer => layer.getClassName() === 'catalog-labels') as VectorLayer<VectorSource>;
    expect(labelLayer.getRenderOrder()!(second, first)).toBeLessThan(0);
    expect(anchor).toHaveBeenCalledTimes(2);
    await wrapper.setProps({ records: records.map(entry => entry.key === 'two' ? { ...entry, label: 'Renamed' } : entry) });
    expect(text(second).getText()).toBe('Renamed');
    expect(text(second).getFill()!.getColor()).toBe('#d1f5a7');
    await wrapper.setProps({ selectedKeys: ['finland'] });
    expect(labels()).toHaveLength(2);
    expect(labels().some(feature => feature.get('labelSelected'))).toBe(false);
    await wrapper.setProps({ selectedKeys: ['one'], selectionMode: 'geometry' });
    expect(text(first).getFill()!.getColor()).toBe('#fff');
    expect((vectors.getStyleFunction()!(feature, 1000) as Style).getStroke()!.getColor()).toBe('#ffd600');
  } finally { wrapper.unmount(); }
});

it('labels identical point geometries once using the topmost label-enabled layer, independently of outlines', async () => {
  const records = [
    { key: 'lower', record, label: 'Lower station', order: 2 },
    { key: 'upper', record, label: 'Upper station', order: 0, hideFootprint: true },
  ];
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, records, projection: 'EPSG:4326' } });
  try {
    intersect(true);
    expect(labels()).toHaveLength(1);
    const label = labels()[0]!;
    expect(label.get('labelText')).toBe('Upper station');
    expect(label.getGeometry()).toBeInstanceOf(Point);
    expect((label.getGeometry() as Point).getCoordinates()).toEqual([25, 65]);
    const text = (label.getStyle() as Style).getText()!;
    expect(text.getOffsetY()).toBeLessThan(0);
    expect(text.getTextBaseline()).toBe('bottom');
    hitFeatures = labels();
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')).toBeUndefined();
    await wrapper.setProps({ records: records.map(entry => entry.key === 'upper' ? { ...entry, hideLabel: true } : entry) });
    expect(labels()).toHaveLength(1);
    expect(labels()[0]).toBe(label);
    expect(label.get('labelText')).toBe('Lower station');
    await wrapper.setProps({ records: records.map(entry => ({ ...entry, hideLabel: true })) });
    expect(labels()).toEqual([]);
    expect((mapLayers[0] as VectorLayer<VectorSource>).getSource()!.getFeatures()).toHaveLength(1);
    await wrapper.setProps({ records: records.map(entry => ({ ...entry, labelOrder: entry.key === 'lower' ? 0 : 2 })) });
    expect(labels()[0]!.get('labelText')).toBe('Lower station');
    await wrapper.setProps({ records: [] });
    expect(labels()).toEqual([]);
  } finally { wrapper.unmount(); }
});

it('keeps label anchors cached on metadata and title updates, but reprojects them when the map CRS changes', async () => {
  const anchor = vi.spyOn(spatial, 'geometryLabelPoint');
  const polygon = { type: 'Feature', geometry: null, bbox: [24, 60, 28, 64], properties: {} };
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, projection: 'EPSG:3067',
    records: [{ key: 'area', record: polygon, label: 'Area', hideFootprint: true }] } });
  try {
    intersect(true);
    const original = labels()[0]!;
    expect(anchor).toHaveBeenCalledTimes(1);
    for (let year = 2015; year <= 2026; year++) {
      await wrapper.setProps({ records: [{ key: 'area', record: { ...polygon, properties: { year } }, label: `Area ${year}`, hideFootprint: true }] });
      expect(labels()[0]).toBe(original);
      expect(labels()[0]!.get('labelText')).toBe(`Area ${year}`);
    }
    expect(anchor).toHaveBeenCalledTimes(1);
    const layer = mapLayers.find(layer => layer.getClassName() === 'catalog-labels') as VectorLayer<VectorSource>;
    expect(layer.getZIndex()).toBeGreaterThan((mapLayers[0] as VectorLayer<VectorSource>).getZIndex()!);
    expect(layer.getDeclutter()).toBeTruthy();
    await wrapper.setProps({ projection: 'EPSG:4326' });
    expect(anchor).toHaveBeenCalledTimes(2);
    expect(labels()[0]).not.toBe(original);
    expect((labels()[0]!.getGeometry() as Point).getCoordinates().slice(0, 2)).toEqual([26, 62]);
    await wrapper.setProps({ records: [{ key: 'area', record: { ...polygon, bbox: [20, 60, 24, 64] }, label: 'Changed area' }] });
    expect(anchor).toHaveBeenCalledTimes(3);
    expect((labels()[0]!.getGeometry() as Point).getCoordinates().slice(0, 2)).toEqual([22, 62]);
  } finally { wrapper.unmount(); }
});

it('anchors area labels inside concave polygons and outside holes, choosing the largest multipart area', () => {
  const polygon = new Polygon([
    [[0, 0], [8, 0], [8, 8], [0, 8], [0, 0]],
    [[2, 2], [6, 2], [6, 6], [2, 6], [2, 2]],
  ]);
  expect(polygon.intersectsCoordinate(spatial.geometryLabelPoint(polygon).getCoordinates())).toBe(true);
  const concave = new Polygon([[[0, 0], [8, 0], [8, 2], [2, 2], [2, 8], [0, 8], [0, 0]]]);
  expect(concave.intersectsCoordinate(spatial.geometryLabelPoint(concave).getCoordinates())).toBe(true);
  const island = new Polygon([[[20, 20], [21, 20], [21, 21], [20, 21], [20, 20]]]);
  const multi = new MultiPolygon([island.getCoordinates(), polygon.getCoordinates()]);
  expect(polygon.intersectsCoordinate(spatial.geometryLabelPoint(multi).getCoordinates())).toBe(true);
});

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

    boundaries[0]!.record.geometry = { ...boundaries[0]!.record.geometry, coordinates: [[[24, 60], [25.5, 60], [25, 61], [24, 60]]] };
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
it('previews all regions in the click cycle, refreshing under a stationary pointer and clearing on leave or drag', async () => {
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, selectionMode: 'cycle', selectedKeys: ['country'],
    records: [{ key: 'one', record }, { key: 'two', record }, { key: 'country', record }, { key: 'country', record }] } });
  try {
    intersect(true);
    hitFeatures = (mapLayers[0] as VectorLayer<VectorSource>).getSource()!.getFeatures().reverse();
    const move = (dragging = false) => mapHandlers.pointermove!({ pixel: [10, 10], dragging });
    const cycle = new Set(['one', 'two', 'country']);
    move();
    await vi.advanceTimersByTimeAsync(160);
    expect(new Set(highlightedKeys())).toEqual(cycle);
    expect(wrapper.emitted('select')).toBeUndefined();
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')!.at(-1)).toEqual([['one']]);
    await wrapper.setProps({ selectedKeys: ['one'] });
    await vi.advanceTimersByTimeAsync(160);
    expect(new Set(highlightedKeys())).toEqual(cycle);
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')!.at(-1)).toEqual([['two']]);
    await wrapper.setProps({ selectedKeys: ['two'] });
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')!.at(-1)).toEqual([['country']]);
    hitFeatures = hitFeatures.filter(feature => feature.get('nodeKey') !== 'one');
    await wrapper.setProps({ selectedKeys: ['country'] });
    await vi.advanceTimersByTimeAsync(160);
    expect(new Set(highlightedKeys())).toEqual(new Set(['two', 'country']));
    move(true);
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual([]);
    move();
    await vi.advanceTimersByTimeAsync(160);
    await wrapper.get('.catalog-map').trigger('pointerleave');
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual([]);
    move();
    await vi.advanceTimersByTimeAsync(160);
    mapHandlers.movestart!({});
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual([]);
    hitFeatures = [];
    move();
    expect(highlightedKeys()).toEqual([]);
  } finally { wrapper.unmount(); }
});

it('raises hovered geometry above the stack, sharing projection work without changing selection or fitting', async () => {
  const project = vi.spyOn(spatial, 'projectGeometry');
  const fit = vi.spyOn(View.prototype, 'fit');
  const polygon = { type: 'Feature', geometry: null, bbox: [24, 60, 28, 64], properties: {} };
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, projection: 'EPSG:3067',
    records: [{ key: 'top', record, order: 0 }, { key: 'under', record: polygon, order: 1 }] } });
  try {
    intersect(true);
    await vi.advanceTimersByTimeAsync(160);
    fit.mockClear();
    const footprints = mapLayers[0] as VectorLayer<VectorSource>;
    const feature = footprints.getSource()!.getFeatures().find(feature => feature.get('nodeKey') === 'under')!;
    footprints.getStyleFunction()!(feature, 1000);
    expect(project).toHaveBeenCalledTimes(1);
    await wrapper.setProps({ highlightedKeys: ['under'] });
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual(['under']);
    expect(highlight().getSource()!.getFeatures()[0]).toBe(feature);
    expect(highlight().getZIndex()).toBeGreaterThan(footprints.getZIndex()!);
    const style = highlight().getStyleFunction()!(feature, 1000);
    expect(style).toBeInstanceOf(Style);
    if (!(style instanceof Style)) throw new Error('Expected a single highlight style');
    expect(style.getStroke()).toBeNull();
    expect(style.getFill()?.getColor()).toBe('rgb(255 243 106 / 18%)');
    const image = style.getImage();
    expect(image).toBeInstanceOf(Circle);
    if (!(image instanceof Circle)) throw new Error('Expected a point highlight');
    expect(image.getStroke()).toBeNull();
    expect(image.getFill()?.getColor()).toBe('rgb(255 243 106 / 35%)');
    expect(project).toHaveBeenCalledTimes(1);
    highlight().getStyleFunction()!(feature, 500);
    footprints.getStyleFunction()!(feature, 500);
    expect(project).toHaveBeenCalledTimes(2);
    expect(fit).not.toHaveBeenCalled();
    expect(wrapper.emitted('select')).toBeUndefined();
    await wrapper.setProps({ highlightedKeys: [] });
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual([]);
    expect(footprints.getSource()!.hasFeature(feature)).toBe(true);
    await wrapper.setProps({ highlightedKeys: ['under'] });
    await wrapper.setProps({ records: [{ key: 'top', record }] });
    expect(highlightedKeys()).toEqual([]);
  } finally { wrapper.unmount(); }
});

it('temporarily previews suppressed bounding boxes without making the overlay selectable', async () => {
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, selectionMode: 'cycle',
    records: [{ key: 'box', record: { type: 'Feature', geometry: null, bbox: [24, 60, 28, 64] }, hideFootprint: true }],
    highlightedKeys: ['box'] } });
  try {
    intersect(true);
    expect(highlightedKeys()).toEqual(['box']);
    hitFeatures = highlight().getSource()!.getFeatures();
    mapHandlers.singleclick!({ pixel: [10, 10] });
    mapHandlers.pointermove!({ pixel: [10, 10], dragging: false });
    expect(wrapper.emitted('select')).toBeUndefined();
    expect((wrapper.get('.catalog-map').element as HTMLElement).style.cursor).toBe('');
    await wrapper.setProps({ highlightedKeys: [] });
    expect(highlightedKeys()).toEqual([]);
    expect((mapLayers[0] as VectorLayer<VectorSource>).getSource()!.getFeatures()).toEqual([]);
  } finally { wrapper.unmount(); }
});

it.each([false, true])('fades and crossfades highlights even with reduced-motion=%s, reversing smoothly on re-entry', async reduced => {
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: reduced && query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }));
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true,
    records: [{ key: 'one', record }, { key: 'two', record }] } });
  const alpha = (key: string) => {
    const feature = highlight().getSource()!.getFeatures().find(feature => feature.get('nodeKey') === key)!;
    const style = highlight().getStyleFunction()!(feature, 1000);
    if (!(style instanceof Style)) throw new Error('Expected a single highlight style');
    const color = style.getFill()!.getColor();
    if (typeof color !== 'string' && !Array.isArray(color)) throw new Error('Expected a solid fill');
    return asArray(color)[3]!;
  };
  try {
    intersect(true);
    await wrapper.setProps({ highlightedKeys: ['one'] });
    expect(alpha('one')).toBe(0);
    await vi.advanceTimersByTimeAsync(70);
    expect(alpha('one')).toBeGreaterThan(0);
    expect(alpha('one')).toBeLessThan(0.18);
    await vi.advanceTimersByTimeAsync(90);
    expect(alpha('one')).toBe(0.18);
    await wrapper.setProps({ highlightedKeys: ['two'] });
    expect(highlightedKeys()).toEqual(['one', 'two']);
    expect(alpha('one')).toBe(0.18);
    expect(alpha('two')).toBe(0);
    await vi.advanceTimersByTimeAsync(70);
    const fading = alpha('one');
    expect(fading).toBeGreaterThan(0);
    expect(fading).toBeLessThan(0.18);
    await wrapper.setProps({ highlightedKeys: ['one'] });
    expect(alpha('one')).toBe(fading);
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual(['one']);
    expect(alpha('one')).toBe(0.18);
    await wrapper.setProps({ highlightedKeys: [] });
    expect(highlightedKeys()).toEqual(['one']);
    await vi.advanceTimersByTimeAsync(160);
    expect(highlightedKeys()).toEqual([]);
    await wrapper.setProps({ highlightedKeys: ['one'] });
  } finally { wrapper.unmount(); }
  await vi.advanceTimersByTimeAsync(160);
  expect(highlight().getSource()).toBeNull();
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
    expect(fit).toHaveBeenCalledTimes(2);
  } finally { wrapper.unmount(); }
});

it('excludes skipFit records from map fitting and automatic projection while keeping outlines, labels and selection', async () => {
  mapSize = [800, 600];
  const fit = vi.spyOn(View.prototype, 'fit');
  const wide = { type: 'Feature', geometry: null, bbox: [-180, 45, 180, 85], properties: {} };
  const target = { type: 'Feature', geometry: null, bbox: [15, 78, 17, 79], properties: {} };
  const wrapper = mount(CatalogMap, { props: { label: 'Map', projection: 'EPSG:4326', interactive: true, onSelect: () => {},
    records: [
      { key: 'wide', record: wide, raster: true, label: 'Arctic raster', skipFit: true },
      { key: 'roi', record: target, label: 'Svalbard ROI' },
    ] } });
  try {
    intersect(true);
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(fit.mock.calls.at(-1)![0]).toEqual([15, 78, 17, 79]);
    // Both outlines and labels remain rendered and selectable even when wide skips fitting.
    const features = mapLayers.filter(layer => layer.getClassName() === 'catalog-footprints')
      .flatMap(layer => (layer as VectorLayer<VectorSource>).getSource()!.getFeatures());
    expect(features.map(feature => feature.get('nodeKey'))).toEqual(expect.arrayContaining(['wide', 'roi']));
    expect(labels().map(feature => feature.get('labelText'))).toEqual(expect.arrayContaining(['Arctic raster', 'Svalbard ROI']));
    hitFeatures = features.filter(feature => feature.get('nodeKey') === 'wide');
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')?.at(-1)).toEqual([['wide']]);
  } finally { wrapper.unmount(); }

  fit.mockClear();
  hitFeatures = [];
  mapLayers = [];
  // When every record sets skipFit (and projection is omitted), spatialFrame falls back to the Finland frame.
  const allSkipped = mount(CatalogMap, { props: { label: 'Map', interactive: true,
    records: [{ key: 'wide', record: wide, raster: true, skipFit: true }] } });
  try {
    intersect(true);
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(fit.mock.contexts.at(-1)!.getProjection().getCode()).toBe('EPSG:3067');
    expect(fit.mock.calls.at(-1)![0]).toEqual(transformExtent(finlandExtent, 'EPSG:4326', 'EPSG:3067', 16));
  } finally { allSkipped.unmount(); }
});

it('starts an interactive map fitted to Finland before the data is ready, instead of the placeholder view', async () => {
  mapSize = [1440, 800];
  const fit = vi.spyOn(View.prototype, 'fit');
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, projection: 'EPSG:3067', fitReady: false, records: [] } });
  try {
    intersect(true);
    const extent = transformExtent(finlandExtent, 'EPSG:4326', 'EPSG:3067', 16);
    expect(fit).toHaveBeenCalledExactlyOnceWith(extent, { padding: [18, 24, 18, 24], maxZoom: 8, nearest: false });
    expect(containsExtent(fit.mock.contexts[0]!.calculateExtent(mapSize), extent)).toBe(true);
    await vi.advanceTimersByTimeAsync(200);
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
    // The initial fit uses the default padding; the debounced fit applies the layout padding.
    expect(fit).toHaveBeenCalledTimes(2);
    expect(fit).toHaveBeenLastCalledWith(extent, { padding, maxZoom: 8, nearest: false });
    const view = fit.mock.contexts[1]!;
    expect(containsExtent(view.calculateExtent(mapSize), extent)).toBe(true);
    await wrapper.setProps({ records: [{ key: 'added', record }] });
    resizeElement();
    await vi.advanceTimersByTimeAsync(200);
    expect(fit).toHaveBeenCalledTimes(2);
  } finally { wrapper.unmount(); }
});

it('fits the viewer only after initial readiness, not data, layout or browser resize updates', async () => {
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
    expect(fit).toHaveBeenCalledTimes(1);
  } finally { wrapper.unmount(); }
  await vi.advanceTimersByTimeAsync(200);
  expect(fit).toHaveBeenCalledTimes(1);
});

it('measures the map only after element, window or visibility changes, not on data or padding updates', async () => {
  vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const { default: OLMap } = await import('ol/Map');
  const updateSize = vi.spyOn(OLMap.prototype, 'updateSize');
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, records: [{ key: 'first', record }] } });
  try {
    intersect(true);
    updateSize.mockClear();
    await wrapper.setProps({ records: [{ key: 'second', record: { ...record, geometry: { type: 'Point', coordinates: [10, 50] } } }], padding: [10, 10, 10, 10] });
    await wrapper.setProps({ fitReady: false });
    expect(updateSize).not.toHaveBeenCalled();
    resizeElement();
    expect(updateSize).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event('resize'));
    expect(updateSize).toHaveBeenCalledTimes(2);
    await wrapper.setProps({ padding: [20, 20, 20, 20] });
    expect(updateSize).toHaveBeenCalledTimes(2);
  } finally { wrapper.unmount(); }
});

it('keeps the center of the interactive map fixed when its size changes vertically or horizontally', async () => {
  vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, fitReady: false, records: [{ key: 'first', record }] } });
  try {
    intersect(true);
    const centerOn = vi.spyOn(View.prototype, 'centerOn');
    mapSize = [800, 600];
    mapHandlers['change:size']!({ oldValue: [800, 400] });
    mapHandlers['change:size']!({ oldValue: [1000, 600] });
    mapHandlers['change:size']!({ oldValue: undefined });
    expect(centerOn).not.toHaveBeenCalled();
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

it('does not tint the map for highlighted global layers, restore world outlines or change map selection', async () => {
  const global = { type: 'Collection', extent: { spatial: { bbox: [[-180, -90, 180, 90]] } } };
  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true,
    records: [{ key: 'world', record: global, hideFootprint: true, label: 'Global data' }, { key: 'local', record }] } });
  try {
    intersect(true);
    await wrapper.setProps({ highlightedKeys: ['world'] });
    expect(wrapper.get('.catalog-map').classes()).toEqual(['catalog-map', 'interactive-map']);
    expect(labels()).toEqual([]);
    expect(highlightedKeys()).toEqual([]);
    mapHandlers.singleclick!({ pixel: [10, 10] });
    expect(wrapper.emitted('select')).toBeUndefined();
    await wrapper.setProps({ highlightedKeys: ['local'] });
    expect(highlightedKeys()).toEqual(['local']);
  } finally { wrapper.unmount(); }
});

it('replaces a raster STAC footprint with the true rectangle in the raster CRS once the raster is known', async () => {
  const project = vi.spyOn(spatial, 'projectGeometry');
  const extent = [60000, 6600000, 740000, 7770000] as const;
  const corners = [[extent[0], extent[1]], [extent[2], extent[1]], [extent[2], extent[3]], [extent[0], extent[3]], [extent[0], extent[1]]]
    .map(point => transform(point, 'EPSG:3067', 'EPSG:4326'));
  const item = { type: 'Feature', geometry: { type: 'Polygon', coordinates: [corners] }, properties: {} };
  const makeRaster = (id: string, footprint?: number[] | null): RasterDisplay => ({
    id, maximum: 1, minimum: 0,
    frame: {
      asset: { key: 'tiff', href: `https://example.test/${id}.tif`, start: 0, end: 1, metadata: {} },
      variable: { name: 'band_1', dims: ['y', 'x'], shape: [2, 2], chunks: [2, 2], dtype: 'float32', attrs: {} },
      info: {
        projection: 'EPSG:3067',
        coords: [
          { name: 'x', dim: 'x', values: new Float64Array([230000, 570000]), attrs: { axis: 'X' } },
          { name: 'y', dim: 'y', values: new Float64Array([6892500, 7477500]), attrs: { axis: 'Y' } },
        ],
        variables: [],
      },
      axes: { x: 1, y: 0, time: -1 },
      times: [], timeIndex: 0, selection: 'tiff::band_1', footprint,
      client: { inspect: async () => { throw new Error('unused'); }, chunk: async () => { throw new Error('unused'); }, dispose() {} },
    },
  });
  const footprintFeatures = () => mapLayers.filter(layer => layer.getClassName() === 'catalog-footprints')
    .flatMap(layer => (layer as VectorLayer<VectorSource>).getSource()!.getFeatures());
  const footprintLayerOf = (feature: Feature) => mapLayers.find(layer => layer.getClassName() === 'catalog-footprints'
    && (layer as VectorLayer<VectorSource>).getSource()!.hasFeature(feature)) as VectorLayer<VectorSource>;

  const wrapper = mount(CatalogMap, { props: { label: 'Map', interactive: true, projection: 'EPSG:3067',
    records: [{ key: 'b', record: item, raster: true, order: 0 }] } });
  try {
    intersect(true);
    // Before the raster loads, the STAC WGS84 polygon is projected to EPSG:3067.
    const initial = footprintFeatures()[0]!;
    expect(initial.get('sourceProjection')).toBe('EPSG:4326');
    footprintLayerOf(initial).getStyleFunction()!(initial, 1000);
    expect(project).toHaveBeenCalledTimes(1);

    // Once the EPSG:3067 raster frame is known, the footprint is the exact EPSG:3067 rectangle.
    project.mockClear();
    await wrapper.setProps({ rasters: [makeRaster('b')] });
    const native = footprintFeatures().find(feature => feature.get('nodeKey') === 'b')!;
    expect(native.get('sourceProjection')).toBe('EPSG:3067');
    expect((native.getGeometry() as Polygon).getExtent()).toEqual([...extent]);
    footprintLayerOf(native).getStyleFunction()!(native, 1000);
    expect(project).not.toHaveBeenCalled();

    // In a different map CRS (WGS84), the EPSG:3067 rectangle edges are refined from EPSG:3067.
    await wrapper.setProps({ projection: 'EPSG:4326' });
    const reprojected = footprintFeatures().find(feature => feature.get('nodeKey') === 'b')!;
    expect(reprojected.get('sourceProjection')).toBe('EPSG:3067');
    const style = footprintLayerOf(reprojected).getStyleFunction()!(reprojected, 0.01) as Style;
    expect(project).toHaveBeenCalledWith(reprojected.get('sourceGeometry'), 'EPSG:4326', 0.01, 'EPSG:3067');
    expect((style.getGeometry() as Polygon).getCoordinates()[0]!.length).toBeGreaterThan(5);

    // Hidden footprints still highlight with the true raster CRS rectangle.
    project.mockClear();
    await wrapper.setProps({ records: [{ key: 'b', record: item, raster: true, order: 0, hideFootprint: true }] });
    await wrapper.setProps({ highlightedKeys: ['b'] });
    const preview = highlight().getSource()!.getFeatures().find(feature => feature.get('nodeKey') === 'b')!;
    expect(preview.get('sourceProjection')).toBe('EPSG:3067');
    highlight().getStyleFunction()!(preview, 0.01);
    expect(project).toHaveBeenCalledWith(preview.get('sourceGeometry'), 'EPSG:4326', 0.01, 'EPSG:3067');

    // A computed raster with its own masked footprint keeps that footprint instead of expanding to the full grid.
    const maskedRecord = { type: 'Feature', geometry: null, bbox: [24, 62, 26, 64], properties: {} };
    await wrapper.setProps({
      projection: 'EPSG:3067', highlightedKeys: [],
      records: [{ key: 'm', record: maskedRecord, raster: true, order: 0 }],
      rasters: [makeRaster('m', [24, 62, 26, 64])],
    });
    const masked = footprintFeatures().find(feature => feature.get('nodeKey') === 'm')!;
    expect(masked.get('sourceProjection')).toBe('EPSG:4326');

    // Multiple tiles of one Collection mosaic dissolve into a single outer boundary in the raster CRS.
    const tile = (x0: number, x1: number, y0: number, y1: number): RasterDisplay => ({
      ...makeRaster('mosaic'),
      frame: {
        ...makeRaster('mosaic').frame,
        asset: { key: 'tiff', href: `https://example.test/mosaic-${x0}-${y0}.tif`, start: 0, end: 1, metadata: {} },
        info: {
          projection: 'EPSG:3067',
          coords: [
            { name: 'x', dim: 'x', values: new Float64Array([x0 + (x1 - x0) / 4, x1 - (x1 - x0) / 4]), attrs: { axis: 'X' } },
            { name: 'y', dim: 'y', values: new Float64Array([y0 + (y1 - y0) / 4, y1 - (y1 - y0) / 4]), attrs: { axis: 'Y' } },
          ],
          variables: [],
        },
      },
    });
    await wrapper.setProps({
      projection: 'EPSG:3067',
      records: [{ key: 'mosaic', record: { type: 'Collection', extent: { spatial: { bbox: [[20, 60, 30, 70]] } } }, raster: true, order: 0 }],
      rasters: [tile(300000, 400000, 6700000, 6800000), tile(400000, 500000, 6700000, 6800000), tile(300000, 400000, 6800000, 6900000)],
    });
    const mosaicFeatures = footprintFeatures().filter(feature => feature.get('nodeKey') === 'mosaic');
    expect(mosaicFeatures).toHaveLength(1);
    expect(mosaicFeatures[0]!.get('sourceProjection')).toBe('EPSG:3067');
    const dissolved = mosaicFeatures[0]!.getGeometry() as Polygon;
    expect(dissolved.getCoordinates()[0]).toHaveLength(7);
    expect(dissolved.getArea()).toBe(3e10);
  } finally { wrapper.unmount(); }
});

it('repaints choropleth polygon fills on fillColor changes while preserving cached boundary projections', async () => {
  const project = vi.spyOn(spatial, 'projectGeometry');
  const polygon = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[24, 60], [25, 60], [25, 61], [24, 60]]] },
  };
  const wrapper = mount(CatalogMap, {
    props: {
      label: 'Map',
      interactive: true,
      projection: 'EPSG:3067',
      selectionMode: 'cycle',
      selectedKeys: ['region-01'],
      records: [{ key: 'region-01', record: polygon, fillColor: 'rgb(50 80 200)' }],
    },
  });
  try {
    intersect(true);
    const layer = mapLayers.find(candidate => candidate instanceof VectorLayer) as VectorLayer<VectorSource>;
    const source = layer.getSource()!;
    const feature = source.getFeatures()[0]!;
    const firstStyle = layer.getStyleFunction()!(feature, 1000) as Style;
    expect(firstStyle.getFill()?.getColor()).toBe('rgb(50 80 200)');
    expect(firstStyle.getStroke()?.getColor()).toBe('#d1f5a7');
    expect(project).toHaveBeenCalledTimes(1);

    const changed = vi.spyOn(source, 'changed');
    // Unchanged fillColor (even with updated inspection metadata) does not invalidate the vector source.
    await wrapper.setProps({
      records: [{
        key: 'region-01',
        record: polygon,
        fillColor: 'rgb(50 80 200)',
        inspection: { title: 'Uusimaa', value: -2400, units: 'kg CO2eq ha-1 year-1' },
      }],
    });
    expect(changed).not.toHaveBeenCalled();

    // Updating fillColor invalidates the vector source to repaint without reprojecting the polygon.
    await wrapper.setProps({
      records: [{ key: 'region-01', record: polygon, fillColor: 'rgb(200 40 40)' }],
    });
    expect(changed).toHaveBeenCalledOnce();
    const updatedStyle = layer.getStyleFunction()!(feature, 1000) as Style;
    expect(updatedStyle.getFill()?.getColor()).toBe('rgb(200 40 40)');
    expect(project).toHaveBeenCalledTimes(1);
  } finally {
    wrapper.unmount();
  }
});

it('mounts the shared map-control attribution styling on noninteractive STAC Browser previews', async () => {
  vi.spyOn(View.prototype, 'fit').mockImplementation(() => {});
  const wrapper = mount(CatalogMap, { props: { label: 'Preview', record }, attachTo: document.body });
  try {
    intersect(true);
    const attr = wrapper.element.querySelector('.ol-overlaycontainer-stopevent > .ol-attribution');
    expect(attr).not.toBeNull();
    expect(attr!.classList.contains('map-control')).toBe(true);
    expect(attr!.querySelector('[data-blur-halo="layer"]')).not.toBeNull();
  } finally {
    wrapper.unmount();
  }
});

it('stacks multiple map tooltip values on top of each other aligned by ± or decimal separator', async () => {
  vi.useRealTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 0));
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
  const polygon = {
    type: 'Feature',
    properties: {},
    geometry: { type: 'Polygon', coordinates: [[[24, 60], [26, 60], [26, 62], [24, 62], [24, 60]]] },
  };
  const wrapper = mount(CatalogMap, {
    attachTo: document.body,
    props: {
      label: 'Map',
      interactive: true,
      projection: 'EPSG:4326',
      records: [
        { key: 'r1', record: polygon, inspection: { title: 'Uusimaa', variable: 'flux', value: 1865.4, uncertainty: 12.3, units: 'ppb' } },
        { key: 'r2', record: polygon, inspection: { title: 'Pirkanmaa', variable: 'flux', value: 94.2, uncertainty: 3.5, units: 'ppb', note: 'Preliminary' } },
      ],
    },
  });
  try {
    intersect(true);
    const mapEl = wrapper.get('.catalog-map').element as HTMLElement;
    mapEl.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} });
    hitFeatures = mapLayers.filter(layer => layer.getClassName() === 'catalog-footprints')
      .flatMap(layer => (layer as VectorLayer<VectorSource>).getSource()!.getFeatures());

    mapEl.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 100, clientY: 100 }));
    await new Promise(resolve => setTimeout(resolve, 10));

    const tooltip = document.body.querySelector('.raster-tooltip.is-multi-value')!;
    expect(tooltip).toBeTruthy();
    expect([...tooltip.querySelectorAll('.tooltip-row-label')].map(el => el.textContent?.trim())).toEqual([
      'Uusimaa: flux',
      'Pirkanmaa: flux',
    ]);
    expect([...tooltip.querySelectorAll('.tooltip-num-lead')].map(el => el.textContent)).toEqual(['(1\u202f865', '(94.2']);
    expect([...tooltip.querySelectorAll('.tooltip-num-pm')].map(el => el.textContent)).toEqual(['±', '±']);
    expect([...tooltip.querySelectorAll('.tooltip-num-tail')].map(el => el.textContent)).toEqual(['12)', '3.5)']);
    expect(tooltip.querySelector('.tooltip-details')?.textContent).toContain('Pirkanmaa: flux · Preliminary');

    // Update records without uncertainty: aligns on decimal separator instead.
    await wrapper.setProps({
      records: [
        { key: 'r1', record: polygon, inspection: { title: 'Uusimaa', variable: 'flux', value: 1865.42, units: 'ppb' } },
        { key: 'r2', record: polygon, inspection: { title: 'Pirkanmaa', variable: 'flux', value: 940, units: 'ppb' } },
      ],
    });
    hitFeatures = mapLayers.filter(layer => layer.getClassName() === 'catalog-footprints')
      .flatMap(layer => (layer as VectorLayer<VectorSource>).getSource()!.getFeatures());
    mapEl.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: 105, clientY: 100 }));
    await new Promise(resolve => setTimeout(resolve, 10));

    const decimalTooltip = document.body.querySelector('.raster-tooltip.is-multi-value')!;
    expect([...decimalTooltip.querySelectorAll('.tooltip-num-lead')].map(el => el.textContent)).toEqual(['1\u202f865', '940']);
    expect([...decimalTooltip.querySelectorAll('.tooltip-num-pm')].map(el => el.textContent)).toEqual(['', '']);
    expect([...decimalTooltip.querySelectorAll('.tooltip-num-tail')].map(el => el.textContent)).toEqual(['.42', '']);
  } finally {
    wrapper.unmount();
  }
});
import { mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import View from 'ol/View';
import CatalogMap from '../src/components/CatalogMap.vue';

const mapHandlers: Record<string, (event: unknown) => void> = {};
let mapSize: number[] | undefined;
vi.mock('ol/Map', () => ({ default: class {
  constructor(private options: { view: View; target?: HTMLElement }) {}
  on(type: string, handler: (event: unknown) => void) { mapHandlers[type] = handler; }
  un() {}
  render() {}
  updateSize() {}
  addLayer() {}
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
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });
const record = { type: 'Feature', geometry: { type: 'Point', coordinates: [25, 65] }, properties: {} };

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
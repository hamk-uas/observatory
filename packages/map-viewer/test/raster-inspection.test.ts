import { mount } from '@vue/test-utils';
import { defineComponent, ref, shallowRef } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type Map from 'ol/Map';
import Interaction from 'ol/interaction/Interaction';
import { createRasterProbe, createRasterUncertaintyProbe, rasterOverviewFrame, rasterOverviewLevelForView, type RasterDisplay } from '../src/viewer/raster-tiles';
import { useRasterInspection } from '../src/viewer/useRasterInspection';

vi.mock('../src/viewer/raster-tiles', () => ({
  createRasterProbe: vi.fn(),
  createRasterUncertaintyProbe: vi.fn(),
  rasterOverviewFrame: vi.fn((frame: unknown, level: number) => ({ ...(frame as object), level })),
  rasterOverviewLevelForView: vi.fn(() => 0),
}));
const display = (id: string) => ({ id, frame: {}, maximum: 1 }) as RasterDisplay;
const wrappers: ReturnType<typeof mount>[] = [];
function setup() {
  const active = new Interaction();
  const inactive = new Interaction();
  inactive.setActive(false);
  const rasters = shallowRef([display('first')]);
  const map = {
    getEventPixel: (event: MouseEvent) => [event.clientX, event.clientY],
    getCoordinateFromPixel: (pixel: number[]) => pixel,
    getView: () => ({ getProjection: () => 'EPSG:4326' }),
    getInteractions: () => ({ getArray: () => [active, inactive] }),
  } as unknown as Map;
  const error = vi.fn();
  let inspection!: ReturnType<typeof useRasterInspection>;
  const wrapper = mount(defineComponent({
    setup() {
      const target = ref<HTMLElement>();
      inspection = useRasterInspection(target, () => map, () => rasters.value, () => undefined, error);
      return { target };
    },
    template: '<div ref="target" />',
  }), { attachTo: document.body });
  wrappers.push(wrapper);
  const element = wrapper.element as HTMLElement;
  element.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} });
  element.setPointerCapture = vi.fn();
  element.hasPointerCapture = vi.fn(() => false);
  const pointer = (type: string, x = 24, options: { touch?: boolean; id?: number; primary?: boolean; buttons?: number } = {}) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX: x, clientY: 60, buttons: options.buttons ?? 0 });
    Object.defineProperties(event, { pointerType: { value: options.touch ? 'touch' : 'mouse' }, pointerId: { value: options.id ?? 1 }, isPrimary: { value: options.primary ?? true } });
    element.dispatchEvent(event);
  };
  return { pointer, rasters, inspection, active, inactive, error, wrapper };
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => setTimeout(() => callback(0), 1));
  vi.stubGlobal('cancelAnimationFrame', (handle: number) => clearTimeout(handle));
  vi.mocked(createRasterProbe).mockReset().mockImplementation(() => async coordinate => coordinate[0]);
  vi.mocked(createRasterUncertaintyProbe).mockReset().mockReturnValue(undefined);
});
afterEach(() => {
  wrappers.splice(0).forEach(wrapper => wrapper.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it('waits for a hold, samples while held, pins after release and dismisses on the next press anywhere', async () => {
  const { pointer, inspection, active, inactive } = setup();
  pointer('pointerdown', 24, { touch: true });
  await vi.advanceTimersByTimeAsync(549);
  const beforeHold = new Event('touchmove', { cancelable: true });
  window.dispatchEvent(beforeHold);
  expect(beforeHold.defaultPrevented).toBe(false);
  expect(inspection.samples.value).toEqual([]);
  expect(active.getActive()).toBe(true);
  await vi.advanceTimersByTimeAsync(3);
  expect(inspection.samples.value[0]?.value).toBe(24);
  expect(active.getActive()).toBe(false);
  pointer('pointermove', 25, { touch: true });
  const duringHold = new Event('touchmove', { cancelable: true });
  window.dispatchEvent(duringHold);
  expect(duringHold.defaultPrevented).toBe(true);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value[0]?.value).toBe(25);
  pointer('pointerup', 25, { touch: true });
  pointer('pointerleave', 25, { touch: true });
  expect(inspection.samples.value[0]?.value).toBe(25);
  expect(active.getActive()).toBe(true);
  expect(inactive.getActive()).toBe(false);
  const afterHold = new Event('touchmove', { cancelable: true });
  window.dispatchEvent(afterHold);
  expect(afterHold.defaultPrevented).toBe(false);
  const press = new MouseEvent('pointerdown', { bubbles: true, clientX: 300, clientY: 400 });
  Object.defineProperties(press, { pointerType: { value: 'touch' }, pointerId: { value: 3 }, isPrimary: { value: true } });
  document.body.dispatchEvent(press);
  expect(inspection.samples.value).toEqual([]);
  expect(inspection.consumeDismissal({ clientX: 302, clientY: 401 })).toBe(true);
  expect(inspection.consumeDismissal({ clientX: 302, clientY: 401 })).toBe(false);
});

it('does not inspect quick taps or normal pan gestures and cancels on a second touch', async () => {
  const { pointer, inspection, active } = setup();
  pointer('pointerdown', 24, { touch: true });
  pointer('pointerup', 24, { touch: true });
  await vi.advanceTimersByTimeAsync(600);
  expect(createRasterProbe).not.toHaveBeenCalled();
  pointer('pointerdown', 24, { touch: true });
  pointer('pointermove', 34, { touch: true });
  await vi.advanceTimersByTimeAsync(600);
  expect(createRasterProbe).not.toHaveBeenCalled();
  pointer('pointerup', 34, { touch: true });
  pointer('pointerdown', 24, { touch: true });
  await vi.advanceTimersByTimeAsync(552);
  pointer('pointerdown', 26, { touch: true, id: 2, primary: false });
  expect(inspection.samples.value).toEqual([]);
  expect(active.getActive()).toBe(true);
});

it('discards stale reads after moving, leaving or replacing the raster frame', async () => {
  const pending = Promise.withResolvers<number | undefined>();
  const read = vi.fn().mockReturnValueOnce(pending.promise).mockResolvedValue(2);
  vi.mocked(createRasterProbe).mockReturnValue(read);
  const { pointer, inspection, rasters } = setup();
  pointer('pointermove', 24);
  await vi.advanceTimersByTimeAsync(2);
  pointer('pointermove', 25);
  pending.resolve(1);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value[0]?.value).toBe(2);
  expect(read).toHaveBeenCalledTimes(2);
  const next = Promise.withResolvers<number | undefined>();
  read.mockReturnValueOnce(next.promise);
  rasters.value = [display('next-year')];
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value).toEqual([]);
  pointer('pointerleave');
  next.resolve(3);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value).toEqual([]);
});

it('lists every finite raster in display order and hides outside the map or during mouse dragging', async () => {
  vi.mocked(createRasterProbe).mockImplementation(frame => async () => frame === rasters.value[1]?.frame ? undefined : 7);
  const { pointer, inspection, rasters } = setup();
  rasters.value = [display('bottom'), display('middle'), display('top')];
  pointer('pointermove');
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value.map(sample => sample.raster.id)).toEqual(['bottom', 'top']);
  pointer('pointermove', 24, { buttons: 1 });
  expect(inspection.samples.value).toEqual([]);
  pointer('pointermove', 900);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value).toEqual([]);
});

it('cleans up held gestures and ignores late results on unmount', async () => {
  const pending = Promise.withResolvers<number | undefined>();
  vi.mocked(createRasterProbe).mockReturnValue(() => pending.promise);
  const { pointer, inspection, active, wrapper, error } = setup();
  pointer('pointerdown', 24, { touch: true });
  await vi.advanceTimersByTimeAsync(552);
  expect(active.getActive()).toBe(false);
  wrapper.unmount();
  expect(active.getActive()).toBe(true);
  pending.reject(new Error('Disposed worker'));
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value).toEqual([]);
  expect(error).not.toHaveBeenCalled();
});

it('includes standard uncertainty and multi-component breakdown when hovering rasters with uncertainty', async () => {
  const { pointer, inspection, rasters } = setup();
  const single = display('single');
  const multi = display('multi');
  const plain = display('plain');
  rasters.value = [single, multi, plain];
  vi.mocked(createRasterProbe).mockImplementation(frame => async () => frame === single.frame ? 1865.4 : frame === multi.frame ? 1870 : 42);
  vi.mocked(createRasterUncertaintyProbe).mockImplementation(frame => {
    if (frame === single.frame) return async () => ({ uncertainty: 12.3 });
    if (frame === multi.frame) return async () => ({ uncertainty: 5, components: { u_ran: 4, u_sys: 3 } });
    return undefined;
  });
  pointer('pointermove', 24);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value).toEqual([
    { raster: single, value: 1865.4, uncertainty: 12.3 },
    { raster: multi, value: 1870, uncertainty: 5, uncertaintyComponents: { u_ran: 4, u_sys: 3 } },
    { raster: plain, value: 42 },
  ]);
});

it('probes the multiscale overview level matching the current map zoom and refreshes when zoom changes', async () => {
  let resolution = 0.4;
  const active = new Interaction();
  const levelFrames = new Map<number, unknown>();
  vi.mocked(rasterOverviewFrame).mockImplementation((frame: unknown, level: number) => {
    if (!level) return frame as never;
    let ov = levelFrames.get(level);
    if (!ov) levelFrames.set(level, ov = { ...(frame as object), level });
    return ov as never;
  });
  vi.mocked(rasterOverviewLevelForView).mockImplementation((_frame, _coord, _proj, res) => res >= 0.3 ? 3 : res >= 0.08 ? 1 : 0);
  vi.mocked(createRasterProbe).mockImplementation(frame => async () => {
    const lvl = (frame as { level?: number }).level ?? 0;
    return 1850 + lvl;
  });
  vi.mocked(createRasterUncertaintyProbe).mockImplementation(frame => async () => {
    const lvl = (frame as { level?: number }).level ?? 0;
    return { uncertainty: 8 / 2 ** lvl };
  });

  const msRaster = {
    id: 'ch4',
    frame: { info: { overviews: [{}, {}, {}] } },
    maximum: 2100,
  } as unknown as RasterDisplay;
  const rasters = shallowRef([msRaster]);
  const map = {
    getEventPixel: (event: MouseEvent) => [event.clientX, event.clientY],
    getCoordinateFromPixel: (pixel: number[]) => pixel,
    getView: () => ({ getProjection: () => 'EPSG:4326', getResolution: () => resolution }),
    getInteractions: () => ({ getArray: () => [active] }),
  } as unknown as Map;

  let inspection!: ReturnType<typeof useRasterInspection>;
  const wrapper = mount(defineComponent({
    setup() {
      const target = ref<HTMLElement>();
      inspection = useRasterInspection(target, () => map, () => rasters.value, () => undefined, vi.fn());
      return { target };
    },
    template: '<div ref="target" />',
  }), { attachTo: document.body });
  wrappers.push(wrapper);
  const element = wrapper.element as HTMLElement;
  element.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} });
  const moveEvent = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: 25, clientY: 65 });
  Object.defineProperties(moveEvent, { pointerType: { value: 'mouse' }, pointerId: { value: 1 }, isPrimary: { value: true } });
  element.dispatchEvent(moveEvent);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value[0]).toMatchObject({ value: 1853, uncertainty: 1 });

  // Zooming in updates the resolution; refresh() re-probes at the finer multiscale level.
  resolution = 0.04;
  inspection.refresh();
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value[0]).toMatchObject({ value: 1850, uncertainty: 8 });
});

it('inspects vector records with attached inspection data even when no rasters are present', async () => {
  const active = new Interaction();
  let currentValue = -1.42;
  const map = {
    getEventPixel: (event: MouseEvent) => [event.clientX, event.clientY],
    getInteractions: () => ({ getArray: () => [active] }),
  } as unknown as Map;

  let inspection!: ReturnType<typeof useRasterInspection>;
  const wrapper = mount(defineComponent({
    setup() {
      const target = ref<HTMLElement>();
      inspection = useRasterInspection(
        target,
        () => map,
        () => [],
        () => undefined,
        vi.fn(),
        pixel => pixel[0]! < 100
          ? [{ id: 'region-01', inspection: { title: 'Uusimaa', variable: 'Net biome emissions', subtitle: '2024 · RCP4.5 · BaseHarv', value: currentValue, units: 'Mt / year' } }]
          : [],
        () => true,
      );
      return { target };
    },
    template: '<div ref="target" />',
  }), { attachTo: document.body });
  wrappers.push(wrapper);
  const element = wrapper.element as HTMLElement;
  element.getBoundingClientRect = () => ({ left: 0, top: 0, right: 800, bottom: 600, width: 800, height: 600, x: 0, y: 0, toJSON() {} });
  const move = (x: number) => {
    const event = new MouseEvent('pointermove', { bubbles: true, cancelable: true, clientX: x, clientY: 60 });
    Object.defineProperties(event, { pointerType: { value: 'mouse' }, pointerId: { value: 1 }, isPrimary: { value: true } });
    element.dispatchEvent(event);
  };
  move(40);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.samples.value).toEqual([]);
  expect(inspection.recordSamples.value).toEqual([
    { id: 'region-01', inspection: { title: 'Uusimaa', variable: 'Net biome emissions', subtitle: '2024 · RCP4.5 · BaseHarv', value: -1.42, units: 'Mt / year' } },
  ]);

  currentValue = -2.15;
  inspection.refresh();
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.recordSamples.value[0]?.inspection.value).toBe(-2.15);

  move(200);
  await vi.advanceTimersByTimeAsync(2);
  expect(inspection.recordSamples.value).toEqual([]);
});

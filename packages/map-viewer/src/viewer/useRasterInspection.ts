import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue';
import type Map from 'ol/Map';
import type Interaction from 'ol/interaction/Interaction';
import { transform } from 'ol/proj';
import { createRasterProbe, createRasterUncertaintyProbe, rasterOverviewFrame, rasterOverviewLevelForView, type RasterDisplay } from './raster-tiles';

export interface MapInspectionInterval {
  readonly label?: string;
  readonly coverage?: number;
  readonly lower: number;
  readonly upper: number;
}

export interface RasterSample {
  raster: RasterDisplay;
  value: number;
  uncertainty?: number;
  uncertaintyComponents?: Readonly<Record<string, number>>;
  uncertaintyIntervals?: readonly MapInspectionInterval[];
}

export interface MapRecordInspection {
  readonly title: string;
  readonly variable?: string;
  readonly subtitle?: string;
  readonly note?: string;
  readonly value: number;
  readonly units?: string;
  readonly uncertainty?: number;
  readonly uncertaintyComponents?: Readonly<Record<string, number>>;
  readonly uncertaintyIntervals?: readonly MapInspectionInterval[];
  readonly pdfShape?: string;
  readonly iconColor?: string;
}

export interface RecordInspectionSample {
  readonly id: string;
  readonly inspection: MapRecordInspection;
}
/** Caret size and the gap between its tip and the inspected pixel, which stays visible. */
const CARET = 6;
const CARET_GAP = 4;

export function useRasterInspection(target: Ref<HTMLElement | undefined>, getMap: () => Map | undefined,
  rasters: () => readonly RasterDisplay[] | undefined, padding: () => number[] | undefined, onError: (message: string) => void,
  inspectRecords?: (pixel: number[]) => readonly RecordInspectionSample[], hasInspectableRecords?: () => boolean) {
  const tooltip = ref<HTMLElement>();
  // Every raster or vector record with a value at the point, in display order.
  const samples = shallowRef<RasterSample[]>([]);
  const recordSamples = shallowRef<RecordInspectionSample[]>([]);
  const canInspect = () => Boolean(rasters()?.length || hasInspectableRecords?.());
  const position = ref({ left: '0px', top: '0px', visibility: 'hidden' as 'visible' | 'hidden' });
  // A touch inspection stays pinned after the finger lifts, with a caret on the tooltip edge pointing at the pixel.
  const caret = ref<{ side: 'top' | 'bottom'; x: number }>();
  const probes = new WeakMap<RasterDisplay['frame'], ReturnType<typeof createRasterProbe>>();
  const uncertaintyProbes = new WeakMap<RasterDisplay['frame'], ReturnType<typeof createRasterUncertaintyProbe>>();
  let point: { x: number; y: number; touch: boolean } | undefined;
  let pinned = false;
  let dismissal: { x: number; y: number; time: number } | undefined;
  let origin: { id: number; x: number; y: number } | undefined;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let held = false;
  let interactions: Interaction[] = [];
  const touches = new Set<number>();
  let revision = 0;
  let animation = 0;
  let running = false;
  let disposed = false;

  function hide() {
    point = undefined;
    pinned = false;
    caret.value = undefined;
    samples.value = [];
    recordSamples.value = [];
    revision++;
    cancelAnimationFrame(animation);
    animation = 0;
  }
  async function place() {
    await nextTick();
    if (!point || !tooltip.value || !target.value || (!samples.value.length && !recordSamples.value.length)) return;
    const bounds = target.value.getBoundingClientRect();
    const [top = 0, right = 0, bottom = 0, left = 0] = padding() ?? [];
    const width = tooltip.value.offsetWidth;
    const height = tooltip.value.offsetHeight;
    const minX = Math.max(8, bounds.left + left + 8);
    const maxX = Math.min(window.innerWidth - 8, bounds.right - right - 8);
    const minY = Math.max(8, bounds.top + top + 8);
    const maxY = Math.min(window.innerHeight - 8, bounds.bottom - bottom - 8);
    let x = point.x + 18;
    let y = point.y + 24;
    let side: 'top' | 'bottom' | undefined;
    if (pinned) {
      // Above the point when there is room, else below; the caret tip stops just short of the pixel.
      x = point.x - width / 2;
      const offset = CARET + CARET_GAP;
      side = point.y - offset - height >= minY ? 'bottom' : 'top';
      y = side === 'bottom' ? point.y - offset - height : point.y + offset;
    } else if (point.touch) {
      x = (minX + maxX - width) / 2;
      y = point.y > (minY + maxY) / 2 ? minY : maxY - height;
    } else {
      if (x + width > maxX) x = point.x - width - 18;
      if (y + height > maxY) y = point.y - height - 24;
    }
    const placedLeft = Math.max(8, Math.min(window.innerWidth - width - 8, Math.max(minX, Math.min(maxX - width, x))));
    position.value = {
      left: `${placedLeft}px`,
      top: `${side ? Math.max(8, Math.min(window.innerHeight - height - 8, y)) : Math.max(8, Math.min(window.innerHeight - height - 8, Math.max(minY, Math.min(maxY - height, y))))}px`,
      visibility: 'visible',
    };
    caret.value = side ? { side, x: Math.max(CARET + 4, Math.min(width - CARET - 4, point.x - placedLeft)) } : undefined;
  }
  function schedule() {
    if (!running && !animation && !disposed && point) animation = requestAnimationFrame(() => { animation = 0; void probe(); });
  }
  async function probe() {
    const map = getMap();
    const current = point;
    if (!map || !current || running || disposed) return;
    const request = revision;
    running = true;
    try {
      const pixel = map.getEventPixel({ clientX: current.x, clientY: current.y } as MouseEvent);
      const list = rasters() ?? [];
      let results: (RasterSample | undefined)[] = [];
      if (list.length) {
        const view = map.getView();
        const viewProj = view.getProjection();
        const viewRes = typeof view.getResolution === 'function' ? view.getResolution() : undefined;
        const mapCoord = map.getCoordinateFromPixel(pixel);
        const coordinate = transform(mapCoord, viewProj, 'EPSG:4326');
        results = await Promise.all(list.map(async raster => {
          const level = raster.frame.info?.overviews?.length && viewRes !== undefined
            ? rasterOverviewLevelForView(raster.frame, mapCoord, viewProj, viewRes)
            : 0;
          const activeFrame = level ? rasterOverviewFrame(raster.frame, level) : raster.frame;
          let read = probes.get(activeFrame);
          if (!read) { read = createRasterProbe(activeFrame); probes.set(activeFrame, read); }
          let readUnc = uncertaintyProbes.get(activeFrame);
          if (readUnc === undefined && !uncertaintyProbes.has(activeFrame)) {
            readUnc = createRasterUncertaintyProbe(activeFrame);
            uncertaintyProbes.set(activeFrame, readUnc);
          }
          const [value, unc] = await Promise.all([read(coordinate), readUnc ? readUnc(coordinate) : Promise.resolve(undefined)]);
          return value === undefined ? undefined : {
            raster: level ? { ...raster, frame: activeFrame } : raster,
            value,
            ...(unc !== undefined ? { uncertainty: unc.uncertainty, ...(unc.components ? { uncertaintyComponents: unc.components } : {}) } : {}),
          } satisfies RasterSample;
        }));
      }
      const nextRecords = inspectRecords ? [...inspectRecords(pixel)] : [];
      if (request !== revision || disposed) return;
      samples.value = results.filter((entry): entry is RasterSample => entry !== undefined);
      recordSamples.value = nextRecords;
      if (samples.value.length || recordSamples.value.length) await place();
    } catch (error) {
      if (request === revision && !disposed) { samples.value = []; recordSamples.value = []; onError(error instanceof Error ? error.message : String(error)); }
    } finally {
      running = false;
      if (request !== revision) schedule();
    }
  }
  function inspect(x: number, y: number, touch: boolean) {
    const bounds = target.value?.getBoundingClientRect();
    if (!bounds || !canInspect() || x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) { hide(); return; }
    point = { x, y, touch };
    pinned = false;
    caret.value = undefined;
    revision++;
    samples.value = [];
    recordSamples.value = [];
    schedule();
  }
  function cancelHold() { clearTimeout(holdTimer); holdTimer = undefined; }
  /** Ends a touch gesture; a completed hold keeps (pins) its inspection, anything else hides it. */
  function release(keep: boolean) {
    cancelHold();
    const pointerId = origin?.id;
    origin = undefined;
    const wasHeld = held;
    held = false;
    if (pointerId !== undefined && target.value?.hasPointerCapture(pointerId)) target.value.releasePointerCapture(pointerId);
    interactions.forEach(interaction => interaction.setActive(true));
    interactions = [];
    if (keep && wasHeld && point) {
      pinned = true;
      void place();
    } else hide();
  }
  function finish() { release(false); }
  // Any press anywhere dismisses a pinned inspection; a tap there must not also act on the map.
  function dismiss(event: PointerEvent) {
    if (!pinned) return;
    dismissal = { x: event.clientX, y: event.clientY, time: performance.now() };
    hide();
  }
  /** True once for the map click produced by the tap that dismissed a pinned inspection. */
  function consumeDismissal(event: { clientX: number; clientY: number } | undefined) {
    const recent = !!dismissal && !!event && performance.now() - dismissal.time < 1500
      && Math.hypot(event.clientX - dismissal.x, event.clientY - dismissal.y) < 12;
    dismissal = undefined;
    return recent;
  }
  function down(event: PointerEvent) {
    if (event.pointerType !== 'touch') { hide(); return; }
    touches.add(event.pointerId);
    if (touches.size !== 1 || !event.isPrimary) { finish(); return; }
    if (!canInspect() || (event.target as Element).closest('.ol-control')) return;
    hide();
    origin = { id: event.pointerId, x: event.clientX, y: event.clientY };
    holdTimer = setTimeout(() => {
      if (!origin || !getMap()) return;
      held = true;
      interactions = getMap()!.getInteractions().getArray().filter(interaction => interaction.getActive());
      interactions.forEach(interaction => interaction.setActive(false));
      target.value?.setPointerCapture(origin.id);
      inspect(origin.x, origin.y, true);
    }, 550);
  }
  function move(event: PointerEvent) {
    if (event.pointerType === 'touch') {
      if (event.pointerId !== origin?.id) return;
      if (held) { event.preventDefault(); inspect(event.clientX, event.clientY, true); }
      else if (Math.hypot(event.clientX - origin.x, event.clientY - origin.y) > 8) { cancelHold(); origin = undefined; }
      return;
    }
    if (event.buttons || !target.value?.contains(event.target as Node) || (event.target as Element).closest('.ol-control')) { hide(); return; }
    inspect(event.clientX, event.clientY, false);
  }
  function up(event: PointerEvent) {
    touches.delete(event.pointerId);
    if (event.pointerId === origin?.id) release(event.type === 'pointerup');
  }
  function lost(event: PointerEvent) { if (event.pointerId === origin?.id) finish(); }
  function leave() { if (!held && !pinned) hide(); }
  function context(event: Event) { if (origin || held) event.preventDefault(); }
  function preventTouchScroll(event: TouchEvent) { if (held && event.cancelable) event.preventDefault(); }
  function reset() { touches.clear(); finish(); }
  function key(event: KeyboardEvent) { if (event.key === 'Escape') reset(); }
  watch(rasters, () => { samples.value = []; revision++; schedule(); });
  watch(padding, place);
  onMounted(() => {
    target.value?.addEventListener('pointerdown', down, true);
    target.value?.addEventListener('pointerleave', leave);
    target.value?.addEventListener('contextmenu', context);
    target.value?.addEventListener('lostpointercapture', lost);
    document.addEventListener('pointerdown', dismiss, true);
    document.addEventListener('pointermove', move, { capture: true, passive: false });
    document.addEventListener('pointerup', up, true);
    document.addEventListener('pointercancel', up, true);
    document.addEventListener('keydown', key);
    window.addEventListener('blur', reset);
    window.addEventListener('touchmove', preventTouchScroll, { passive: false });
    window.addEventListener('resize', reset);
    window.addEventListener('scroll', reset, true);
  });
  onBeforeUnmount(() => {
    disposed = true;
    reset();
    target.value?.removeEventListener('pointerdown', down, true);
    target.value?.removeEventListener('pointerleave', leave);
    target.value?.removeEventListener('contextmenu', context);
    target.value?.removeEventListener('lostpointercapture', lost);
    document.removeEventListener('pointerdown', dismiss, true);
    document.removeEventListener('pointermove', move, true);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', up, true);
    document.removeEventListener('keydown', key);
    window.removeEventListener('blur', reset);
    window.removeEventListener('touchmove', preventTouchScroll);
    window.removeEventListener('resize', reset);
    window.removeEventListener('scroll', reset, true);
  });
  return { tooltip, samples, recordSamples, position, caret, hide, consumeDismissal, refresh: () => { if (point) { revision++; schedule(); } } };
}
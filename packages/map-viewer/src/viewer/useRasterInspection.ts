import { nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch, type Ref } from 'vue';
import type Map from 'ol/Map';
import type Interaction from 'ol/interaction/Interaction';
import { transform } from 'ol/proj';
import { createRasterProbe, type RasterDisplay } from './raster-tiles';

export function useRasterInspection(target: Ref<HTMLElement | undefined>, getMap: () => Map | undefined,
  rasters: () => readonly RasterDisplay[] | undefined, padding: () => number[] | undefined, onError: (message: string) => void) {
  const tooltip = ref<HTMLElement>();
  const sample = shallowRef<{ raster: RasterDisplay; value: number }>();
  const position = ref({ left: '0px', top: '0px', visibility: 'hidden' as 'visible' | 'hidden' });
  const probes = new WeakMap<RasterDisplay['frame'], ReturnType<typeof createRasterProbe>>();
  let point: { x: number; y: number; touch: boolean } | undefined;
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
    sample.value = undefined;
    revision++;
    cancelAnimationFrame(animation);
    animation = 0;
  }
  async function place() {
    await nextTick();
    if (!point || !tooltip.value || !target.value || !sample.value) return;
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
    if (point.touch) {
      x = (minX + maxX - width) / 2;
      y = point.y > (minY + maxY) / 2 ? minY : maxY - height;
    } else {
      if (x + width > maxX) x = point.x - width - 18;
      if (y + height > maxY) y = point.y - height - 24;
    }
    position.value = {
      left: `${Math.max(8, Math.min(window.innerWidth - width - 8, Math.max(minX, Math.min(maxX - width, x))))}px`,
      top: `${Math.max(8, Math.min(window.innerHeight - height - 8, Math.max(minY, Math.min(maxY - height, y))))}px`,
      visibility: 'visible',
    };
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
      const coordinate = transform(map.getCoordinateFromPixel(map.getEventPixel({ clientX: current.x, clientY: current.y } as MouseEvent)), map.getView().getProjection(), 'EPSG:4326');
      for (const raster of [...(rasters() ?? [])].reverse()) {
        let read = probes.get(raster.frame);
        if (!read) { read = createRasterProbe(raster.frame); probes.set(raster.frame, read); }
        const value = await read(coordinate);
        if (request !== revision || disposed) return;
        if (value !== undefined) {
          sample.value = { raster, value };
          await place();
          return;
        }
      }
      if (request === revision) sample.value = undefined;
    } catch (error) {
      if (request === revision && !disposed) { sample.value = undefined; onError(error instanceof Error ? error.message : String(error)); }
    } finally {
      running = false;
      if (request !== revision) schedule();
    }
  }
  function inspect(x: number, y: number, touch: boolean) {
    const bounds = target.value?.getBoundingClientRect();
    if (!bounds || !rasters()?.length || x < bounds.left || x >= bounds.right || y < bounds.top || y >= bounds.bottom) { hide(); return; }
    point = { x, y, touch };
    revision++;
    sample.value = undefined;
    schedule();
  }
  function cancelHold() { clearTimeout(holdTimer); holdTimer = undefined; }
  function finish() {
    cancelHold();
    const pointerId = origin?.id;
    origin = undefined;
    held = false;
    if (pointerId !== undefined && target.value?.hasPointerCapture(pointerId)) target.value.releasePointerCapture(pointerId);
    interactions.forEach(interaction => interaction.setActive(true));
    interactions = [];
    hide();
  }
  function down(event: PointerEvent) {
    if (event.pointerType !== 'touch') { hide(); return; }
    touches.add(event.pointerId);
    if (touches.size !== 1 || !event.isPrimary) { finish(); return; }
    if (!rasters()?.length || (event.target as Element).closest('.ol-control')) return;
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
    if (event.pointerId === origin?.id) finish();
  }
  function leave() { if (!held) hide(); }
  function context(event: Event) { if (origin || held) event.preventDefault(); }
  function preventTouchScroll(event: TouchEvent) { if (held && event.cancelable) event.preventDefault(); }
  function reset() { touches.clear(); finish(); }
  function key(event: KeyboardEvent) { if (event.key === 'Escape') reset(); }
  watch(rasters, () => { sample.value = undefined; revision++; schedule(); });
  watch(padding, place);
  onMounted(() => {
    target.value?.addEventListener('pointerdown', down, true);
    target.value?.addEventListener('pointerleave', leave);
    target.value?.addEventListener('contextmenu', context);
    target.value?.addEventListener('lostpointercapture', finish);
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
    target.value?.removeEventListener('lostpointercapture', finish);
    document.removeEventListener('pointermove', move, true);
    document.removeEventListener('pointerup', up, true);
    document.removeEventListener('pointercancel', up, true);
    document.removeEventListener('keydown', key);
    window.removeEventListener('blur', reset);
    window.removeEventListener('touchmove', preventTouchScroll);
    window.removeEventListener('resize', reset);
    window.removeEventListener('scroll', reset, true);
  });
  return { tooltip, sample, position, hide };
}
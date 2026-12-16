<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowReactive, watch } from 'vue';
import { GripVertical } from '@lucide/vue';
import { HALO_ATTRIBUTE } from '@observatory/blur-halo';
import { allowedOverlayRegions, centeredGroupSpacing, chartColumnExtension, columnExtension, defaultOverlayLabels, dropAlignment, findOverlayInsertion, overlayAlignments, OverlayItemProvider, reorderOverlayIds, resolveOverlayCrossAlignment, roiPadding, samePadding, type OverlayInsertion, type OverlayItem, type OverlayLabels, type OverlayPlacement, type OverlayRegion } from './overlay-layout';
import '../components/map-controls.css';

const props = defineProps<{ items: OverlayItem[]; resizable?: boolean; resizeLabel?: string; labels?: OverlayLabels }>();
const labels = computed(() => props.labels ?? defaultOverlayLabels);
const emit = defineEmits<{ padding: [value: number[] | undefined] }>();
const viewport = ref<HTMLElement>();
const roi = ref<HTMLElement>();
const board = ref<HTMLElement>();
const below = ref<HTMLElement>();
const targets = shallowReactive<Record<string, HTMLElement>>({});
const placements = ref<Record<string, OverlayPlacement>>({});
const itemElements = shallowReactive<Record<string, HTMLElement>>({});
const itemOrder = ref<string[]>([]);
watch(() => props.items.map(item => item.id), ids => {
  itemOrder.value = [...itemOrder.value.filter(id => ids.includes(id)), ...ids.filter(id => !itemOrder.value.includes(id))];
}, { immediate: true, flush: 'sync' });
const orderedIds = computed(() => [
  ...itemOrder.value.filter(id => props.items.some(item => item.id === id)),
  ...props.items.filter(item => !itemOrder.value.includes(item.id)).map(item => item.id),
]);
// Charts move below the map only on narrow screens; otherwise they stay over the map and their lanes scroll.
const chartQuery = window.matchMedia('(min-width: 1070px)');
const desktopQuery = window.matchMedia('(min-width: 56.501rem)');
const wide = ref(chartQuery.matches);
const desktop = ref(desktopQuery.matches);
const hasCharts = computed(() => props.items.some(item => item.kind === 'chart'));
const chartOverlay = computed(() => hasCharts.value && wide.value);
const hasBelowCharts = computed(() => props.items.some(item => item.kind === 'chart' && (!chartOverlay.value || placement(item).region === 'below')));
const chartHeights = new Map<string, number>();
const peek = computed(() => hasBelowCharts.value ? 48 : 0);
const viewerTop = ref(0);
const mapHeight = ref<number>();
const mapMinimum = ref(352);
const mapResizeMinimum = ref(352);
const moving = ref<string>();
const movingItem = computed(() => props.items.find(item => item.id === moving.value));
const dropRegions = computed(() => movingItem.value ? allowedOverlayRegions(movingItem.value) : []);
const candidate = ref<OverlayPlacement>();
const insertion = ref<OverlayInsertion>();
const insertionMarker = ref<{ left: string; top: string; width: string; height: string }>();
const resizing = ref(false);
const announcement = ref('');
const visibleGrip = ref<string>();
let gripElement: HTMLElement | undefined;
let gripAnchor: HTMLElement | undefined;
let hideGripTimer: ReturnType<typeof setTimeout> | undefined;
let holdTimer: ReturnType<typeof setTimeout> | undefined;
let touchOrigin: { id: number; x: number; y: number; element: HTMLElement; item: OverlayItem } | undefined;
let titleDrag: { id: number; x: number; y: number; element: HTMLElement; item: OverlayItem; started: boolean } | undefined;
let touchDragging = false;
let pointerDragging = false;
let suppressClickUntil = 0;
let suppressClickItem: string | undefined;
let resizeOrigin = 0;
let resizeHeight = 0;
let observer: ResizeObserver | undefined;
let mutationObserver: MutationObserver | undefined;
let frame = 0;
let previousPadding: number[] | undefined;
let disposed = false;

function placement(item: OverlayItem): OverlayPlacement {
  const dock = item.fixed ? item : placements.value[item.id] ?? item;
  const regions = allowedOverlayRegions(item);
  return regions.includes(dock.region) ? dock : { region: regions[0]!, alignment: dock.alignment };
}
function describePlacement(dock: OverlayPlacement) { return `${labels.value.regions[dock.region]}, ${labels.value.alignments[dock.alignment]}`; }
function target(item: OverlayItem) {
  if (item.kind === 'chart' && (!chartOverlay.value || placement(item).region === 'below')) return below.value;
  const dock = placement(item);
  return targets[`${dock.region}-${dock.alignment}`];
}
function bindTarget(key: string, element: unknown) {
  if (element instanceof HTMLElement) targets[key] = element;
  else delete targets[key];
}
// A chart lane's minimum height counts a chart only through its [data-overlay-fit-end] element (title, plot and
// legend), so an expanded description scrolls within the lane. The 1rem stands for the chart's bottom padding.
function chartFitHeight(element: HTMLElement, rootSize: number) {
  const rect = element.getBoundingClientRect();
  const end = element.querySelector('[data-overlay-fit-end]');
  if (!end || !end.getClientRects().length) return rect.height;
  return Math.min(rect.height, end.getBoundingClientRect().bottom - rect.top + rootSize);
}
function groupMinWidth(region: OverlayRegion, alignment: OverlayPlacement['alignment']) {
  const widths = props.items.filter(item => item.minWidth && placement(item).region === region && placement(item).alignment === alignment)
    .map(item => item.minWidth);
  return widths.length ? `min(100%, max(${widths.join(', ')}))` : undefined;
}
// A wrapping center group would otherwise claim the full row and push the side groups (e.g. the attribution)
// onto their own line; reserving their minimum width on both sides keeps the center group centered.
function centerMaxWidth(region: 'top' | 'bottom') {
  const widths = props.items.filter(item => item.minWidth && placement(item).region === region && placement(item).alignment !== 'center')
    .map(item => item.minWidth);
  return widths.length ? `var(--overlay-center-max, max(50%, calc(100% - 2 * (min(100%, max(${widths.join(', ')})) + var(--overlay-gap)))))` : undefined;
}
function measure() {
  if (disposed) return;
  positionGrip();
  const map = viewport.value?.getBoundingClientRect();
  const region = roi.value?.getBoundingClientRect();
  if (!map || !region) return;
  viewerTop.value = map.top + window.scrollY;
  const padding = roiPadding(map, region);
  if (!samePadding(previousPadding, padding)) {
    previousPadding = padding;
    emit('padding', padding);
  }
  const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const rows = Array.from(board.value?.querySelectorAll<HTMLElement>(':scope > .overlay-region') ?? []);
  const rowHeight = rows.reduce((sum, row) => sum + row.getBoundingClientRect().height, 0);
  const gap = board.value ? parseFloat(getComputedStyle(board.value).gap) || 0 : 0;
  const columns = Array.from(board.value?.querySelectorAll<HTMLElement>('.overlay-middle > .overlay-region') ?? []);
  for (const column of columns) {
    column.style.removeProperty('--center-leading');
    column.style.removeProperty('--center-trailing');
  }
  const explicitBelow = props.items.some(item => item.kind === 'chart' && placement(item).region === 'below');
  const reserved = rowHeight + 2 * gap + rootSize + (explicitBelow ? 48 : 0);
  const availableHeight = Math.min(mapHeight.value ?? Infinity, window.innerHeight - viewerTop.value) - reserved;
  // Middle columns (charts and side controls) extend into the top and bottom rows where no control there is above or
  // below them. Chart columns do so only while charts are over the map.
  const extensions = new Map<string, number>();
  const middle = board.value?.querySelector<HTMLElement>('.overlay-middle')?.getBoundingClientRect();
  const boardBox = board.value?.getBoundingClientRect();
  const boardStyle = board.value ? getComputedStyle(board.value) : undefined;
  const controls = (region: string) => Array.from(board.value?.querySelectorAll<HTMLElement>(`.overlay-${region} .overlay-item`) ?? [])
    .map(item => item.getBoundingClientRect());
  const topControls = controls('top'), bottomControls = controls('bottom');
  const isChartColumn = (column: HTMLElement) => column.classList.contains('overlay-charts') || column.classList.contains('overlay-charts-right');
  for (const column of columns) {
    const board = boardBox && { top: boardBox.top + (parseFloat(boardStyle!.paddingTop) || 0), bottom: boardBox.bottom - (parseFloat(boardStyle!.paddingBottom) || 0) };
    const groups = Array.from(column.children).filter((group): group is HTMLElement => !!group.querySelector(':scope > .overlay-item')).map(group => ({
      extents: Array.from(group.querySelectorAll<HTMLElement>(':scope > .overlay-item')).map(item => item.getBoundingClientRect()),
      height: group.getBoundingClientRect().height,
      align: group.classList.contains('align-start') ? 'start' as const : group.classList.contains('align-end') ? 'end' as const : 'center' as const,
    }));
    const [up, down] = !middle || !board || !groups.length ? [0, 0]
      : isChartColumn(column) ? (chartOverlay.value ? chartColumnExtension(column.getBoundingClientRect(), middle, board, topControls, bottomControls, gap) : [0, 0])
      : columnExtension(groups, middle, board, topControls, bottomControls, gap);
    column.style.setProperty('--region-extend-top', `${up}px`);
    column.style.setProperty('--region-extend-bottom', `${down}px`);
    extensions.set(column.dataset.region!, up + down);
  }
  for (const chartRegion of ['charts', 'charts-right'] as const) {
    const requirements: { alignment: typeof overlayAlignments[number]; minimum: number }[] = [];
    for (const alignment of overlayAlignments) {
      const items = props.items.filter(item => item.kind === 'chart' && placement(item).region === chartRegion && placement(item).alignment === alignment)
        .sort((first, second) => (first.order ?? orderedIds.value.indexOf(first.id)) - (second.order ?? orderedIds.value.indexOf(second.id)));
      for (const item of items) {
        const element = itemElements[item.id];
        const height = element ? chartFitHeight(element, rootSize) : 0;
        if (height > 0 && (element?.closest('.overlay-middle') || !chartHeights.has(item.id))) chartHeights.set(item.id, height);
      }
      const firstHeight = items[0] ? chartHeights.get(items[0].id) ?? 0 : 0;
      const minimum = firstHeight ? firstHeight + (items.length > 1 ? gap + 48 : 0) : 0;
      targets[`${chartRegion}-${alignment}`]?.style.setProperty('--chart-group-min', `${minimum}px`);
      if (items.length) requirements.push({ alignment, minimum });
    }
    const total = requirements.reduce((sum, group) => sum + group.minimum, 0);
    const groupSpace = Math.max(0, availableHeight + (extensions.get(chartRegion) ?? 0) - Math.max(0, requirements.length - 1) * gap);
    const scale = total > 0 ? Math.min(1, groupSpace / total) : 1;
    for (const group of requirements) targets[`${chartRegion}-${group.alignment}`]?.style.setProperty('--chart-group-min', `${group.minimum * scale}px`);
  }
  for (const column of columns) {
    const groups = Array.from(column.children).filter(group => group.querySelector('.overlay-item'));
    if (column.classList.contains('overlay-charts') || column.classList.contains('overlay-charts-right')) {
      for (const group of groups) (group as HTMLElement).style.setProperty('--chart-scrollbar', group.scrollHeight > group.clientHeight + 1 ? 'thin' : 'none');
    }
    const center = groups.find(group => group.classList.contains('align-center'));
    if (!center) continue;
    const start = groups.find(group => group.classList.contains('align-start'));
    const end = groups.find(group => group.classList.contains('align-end'));
    const [leading, trailing] = centeredGroupSpacing(column.getBoundingClientRect(), center.getBoundingClientRect().height,
      start?.getBoundingClientRect().height, end?.getBoundingClientRect().height, gap, map.top + map.height / 2);
    column.style.setProperty('--center-leading', `${leading}px`);
    column.style.setProperty('--center-trailing', `${trailing}px`);
  }
  const sideColumns = columns.filter(column => !column.classList.contains('overlay-charts') && !column.classList.contains('overlay-charts-right'));
  const baseline = Math.max(22 * rootSize, window.innerHeight - viewerTop.value - 32);
  const baselineMiddle = baseline - rowHeight - 2 * gap - rootSize - peek.value;
  // Shrinkable items count at their minimum height; a column that still cannot fit in the unextended map puts them side by side.
  const groupMinimum = (group: Element, wide: boolean) => {
    const items = Array.from(group.querySelectorAll(':scope > .overlay-item'));
    if (!items.some(item => item.hasAttribute('data-shrink'))) return group.getBoundingClientRect().height;
    const minimums = items.map(item => item.hasAttribute('data-shrink') ? parseFloat(getComputedStyle(item).minHeight) || 0 : item.getBoundingClientRect().height);
    return wide ? Math.max(...minimums) : minimums.reduce((sum, height) => sum + height, 0) + (items.length - 1) * gap;
  };
  const columnMinimum = (column: HTMLElement, wide: boolean) => {
    const groups = Array.from(column.children).filter(group => group.querySelector('.overlay-item'));
    return groups.reduce((sum, group) => sum + groupMinimum(group, wide), 0) + Math.max(0, groups.length - 1) * gap;
  };
  for (const column of sideColumns) {
    const wide = !!column.querySelector('[data-shrink]') && columnMinimum(column, false) > baselineMiddle;
    if (wide) column.setAttribute('data-wide', ''); else column.removeAttribute('data-wide');
    // Blur halos overflow their controls, so a group scrolls only once its items are at their minimum and still do not fit.
    for (const group of Array.from(column.children).filter(child => child.querySelector(':scope > [data-shrink]'))) {
      // A shrinking group stops at its items' minimums (e.g. a legend never shrinks below its readable minimum).
      (group as HTMLElement).style.setProperty('--group-min', `${groupMinimum(group, wide)}px`);
      const heights = Array.from(group.children).filter(child => child.classList.contains('overlay-item')).map(item => item.getBoundingClientRect().height);
      const content = wide ? Math.max(0, ...heights) : heights.reduce((sum, height) => sum + height, 0) + Math.max(0, heights.length - 1) * gap;
      if (content > group.clientHeight + 1) group.setAttribute('data-scroll', ''); else group.removeAttribute('data-scroll');
    }
  }
  const middleHeight = Math.max(8 * rootSize, ...sideColumns.map(column => columnMinimum(column, column.hasAttribute('data-wide'))));
  mapMinimum.value = Math.max(baseline, rowHeight + middleHeight + 2 * gap + rootSize + peek.value);
  // Resizing may shrink the map until the whole footer is in view, though never below what the controls need.
  const footer = document.querySelector('.site-footer')?.getBoundingClientRect().height ?? 0;
  mapResizeMinimum.value = Math.min(mapMinimum.value, Math.max(rowHeight + middleHeight + 2 * gap + rootSize + peek.value,
    window.innerHeight - viewerTop.value - footer));
  const panelGap = rootSize / 2;
  const panelTop = Math.max(0, document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0) + panelGap;
  for (const panel of board.value?.querySelectorAll<HTMLElement>('.has-floating-content .map-floating-panel') ?? []) {
    const bounds = panel.getBoundingClientRect();
    const opensUp = panel.closest('.overlay-bottom, :is(.overlay-left, .overlay-right) > .align-end');
    // A panel inside a scrolling lane (e.g. a chart's information panel) is clipped by it, so it ends at the lane's visible bottom.
    let scroller = panel.parentElement;
    while (scroller && scroller !== board.value && !/(auto|scroll)/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
    const visibleBottom = scroller && scroller !== board.value ? Math.min(window.innerHeight, scroller.getBoundingClientRect().bottom) : window.innerHeight;
    const available = opensUp ? bounds.bottom - panelTop : visibleBottom - panelGap - bounds.top;
    panel.style.setProperty('--map-floating-max-height', `${Math.max(0, Math.min(window.innerHeight - panelTop - panelGap, available))}px`);
    const previousShift = parseFloat(panel.style.getPropertyValue('--map-floating-shift')) || 0;
    const naturalLeft = bounds.left - previousShift;
    const shift = Math.max(panelGap - naturalLeft, Math.min(0, document.documentElement.clientWidth - panelGap - naturalLeft - bounds.width));
    panel.style.setProperty('--map-floating-shift', `${shift}px`);
  }
}
function scheduleMeasure() {
  if (frame || disposed) return;
  frame = requestAnimationFrame(() => { frame = 0; measure(); });
}
let observed: Element[] = [];
/**
 * Observes the layout's elements and schedules a measurement. Content mutations (such as chart re-renders while a
 * series streams) only re-observe when the observed set changed; size changes are reported by the observer itself.
 */
function observeLayout(onlyIfChanged = false) {
  const elements = [viewport.value, board.value, roi.value, below.value,
    document.querySelector('.site-header'), document.querySelector('.site-footer'),
    ...Object.values(itemElements),
    ...Array.from(board.value?.querySelectorAll('.overlay-group, .overlay-item, .overlay-region, .map-floating-panel') ?? [])]
    .filter((element): element is Element => !!element);
  if (onlyIfChanged && elements.length === observed.length && elements.every((element, index) => element === observed[index])) return;
  observed = elements;
  observer?.disconnect();
  for (const element of elements) observer?.observe(element);
  scheduleMeasure();
}
function updateWide(event: MediaQueryListEvent) { wide.value = event.matches; }
function updateDesktop(event: MediaQueryListEvent) { desktop.value = event.matches; }
watch([() => props.items, wide, placements], async () => { await nextTick(); observeLayout(); }, { deep: true });

function positionGrip() {
  if (!gripElement || !gripAnchor) return;
  const bounds = titleBounds(gripAnchor) ?? gripAnchor.getBoundingClientRect();
  gripElement.style.left = `${Math.max(4, Math.min(window.innerWidth - 40, bounds.right - 18))}px`;
  gripElement.style.top = `${Math.max(4, bounds.top - 38)}px`;
}
// The grip sits just above the end of the control's title text (marked data-overlay-title), so it stays next to
// the title rather than at the corner of a wide box; controls without a title fall back to the box corner.
function titleBounds(anchor: HTMLElement) {
  const title = Array.from(anchor.querySelectorAll<HTMLElement>('[data-overlay-title]')).find(element => element.getClientRects().length);
  if (!title) return undefined;
  const range = document.createRange();
  range.selectNodeContents(title);
  const text = range.getBoundingClientRect();
  return text.width || text.height ? text : title.getBoundingClientRect();
}
function showGrip(item: OverlayItem, element: HTMLElement) {
  clearTimeout(hideGripTimer);
  const anchor = element.closest<HTMLElement>('.overlay-item');
  const grip = anchor?.querySelector<HTMLElement>('.overlay-grip');
  if (!grip || !anchor) return;
  if (gripElement !== grip) hideGrip();
  visibleGrip.value = item.id;
  gripElement = grip;
  gripAnchor = anchor;
  positionGrip();
  if (grip.showPopover && !grip.hasAttribute('popover')) {
    grip.setAttribute('popover', 'manual');
    grip.showPopover();
  }
}
function hideGrip() {
  clearTimeout(hideGripTimer);
  if (gripElement?.hasAttribute('popover')) {
    gripElement.hidePopover?.();
    gripElement.removeAttribute('popover');
  }
  visibleGrip.value = undefined;
  gripElement = undefined;
  gripAnchor = undefined;
}
function deferHideGrip() {
  clearTimeout(hideGripTimer);
  hideGripTimer = setTimeout(() => {
    if (!moving.value && document.activeElement !== gripElement) hideGrip();
  }, 180);
}
function keepGripVisible() { clearTimeout(hideGripTimer); }
function isTitleDragTarget(item: OverlayItem, itemEl: HTMLElement, target: Element | null) {
  if (item.fixed || !target) return false;
  if (target.closest('.overlay-grip, input, textarea, select, [contenteditable="true"], [data-overlay-drag-ignore]')) return false;
  const handles = Array.from(itemEl.querySelectorAll<HTMLElement>('[data-overlay-drag-handle], [data-overlay-title]'))
    .filter(el => el.isConnected && getComputedStyle(el).display !== 'none');
  return handles.length ? handles.some(handle => handle.contains(target)) : true;
}
function clearTitleDrag() {
  titleDrag = undefined;
  window.removeEventListener('pointermove', onWindowTitleMove);
  window.removeEventListener('pointerup', onWindowTitleUp);
  window.removeEventListener('pointercancel', onWindowTitleCancel);
}
function startTitleDrag(item: OverlayItem, event: PointerEvent) {
  if (item.fixed || event.pointerType === 'touch' || event.button !== 0 || moving.value) return;
  const element = event.currentTarget as HTMLElement;
  if (!isTitleDragTarget(item, element, event.target as Element | null)) return;
  clearTitleDrag();
  titleDrag = { id: event.pointerId, x: event.clientX, y: event.clientY, element, item, started: false };
  window.addEventListener('pointermove', onWindowTitleMove);
  window.addEventListener('pointerup', onWindowTitleUp);
  window.addEventListener('pointercancel', onWindowTitleCancel);
}
function onWindowTitleMove(event: PointerEvent) {
  if (!titleDrag || event.pointerId !== titleDrag.id) return;
  if (!titleDrag.started) {
    if (Math.hypot(event.clientX - titleDrag.x, event.clientY - titleDrag.y) < 4) return;
    titleDrag.started = true;
    pointerDragging = true;
    suppressClickUntil = Number.POSITIVE_INFINITY;
    suppressClickItem = titleDrag.item.id;
    startMove(titleDrag.item);
    titleDrag.element.setPointerCapture?.(event.pointerId);
  }
  trackMove(event);
}
function finishTitleDrag(event: PointerEvent, cancel: boolean) {
  if (!titleDrag || event.pointerId !== titleDrag.id) return;
  const { element, id, item, started } = titleDrag;
  clearTitleDrag();
  if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
  if (started) {
    suppressClickUntil = Date.now() + 500;
    suppressClickItem = item.id;
    finishMove(cancel);
  }
}
function onWindowTitleUp(event: PointerEvent) { finishTitleDrag(event, false); }
function onWindowTitleCancel(event: PointerEvent) { finishTitleDrag(event, true); }
function cancelHold() {
  clearTimeout(holdTimer);
  touchOrigin = undefined;
}
function holdToMove(item: OverlayItem, event: PointerEvent) {
  if (item.fixed) return;
  if (event.pointerType !== 'touch' || !event.isPrimary || moving.value) return;
  if ((event.target as Element).closest('input, textarea, select, [contenteditable="true"], [data-overlay-drag-ignore]')) return;
  cancelHold();
  const element = event.currentTarget as HTMLElement;
  touchOrigin = { id: event.pointerId, x: event.clientX, y: event.clientY, element, item };
  holdTimer = setTimeout(() => {
    if (!touchOrigin) return;
    touchDragging = true;
    suppressClickUntil = Number.POSITIVE_INFINITY;
    suppressClickItem = item.id;
    showGrip(item, element);
    startMove(item);
    element.setPointerCapture?.(event.pointerId);
  }, 550);
}
function trackTouch(event: PointerEvent) {
  if (event.pointerType !== 'touch' || event.pointerId !== touchOrigin?.id) return;
  if (touchDragging) trackMove(event);
  else if (Math.hypot(event.clientX - touchOrigin.x, event.clientY - touchOrigin.y) > 8) cancelHold();
}
function endTouch(cancel = false) {
  cancelHold();
  if (touchDragging) finishMove(cancel);
}
function preventTouchScroll(event: TouchEvent) {
  if (touchDragging && event.cancelable) event.preventDefault();
}
function preventHeldClick(item: OverlayItem, event: MouseEvent) {
  if (Date.now() < suppressClickUntil && (!suppressClickItem || suppressClickItem === item.id)) {
    event.preventDefault();
    event.stopImmediatePropagation();
    if (Number.isFinite(suppressClickUntil)) {
      suppressClickUntil = 0;
      suppressClickItem = undefined;
    }
  }
}
function startMove(item: OverlayItem, event?: PointerEvent) {
  if (item.fixed) return;
  pointerDragging = !!event || touchDragging;
  moving.value = item.id;
  candidate.value = { ...placement(item) };
  insertion.value = undefined;
  insertionMarker.value = undefined;
  if (event) (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
}
function trackMove(event: PointerEvent) {
  if (!moving.value) return;
  insertion.value = undefined;
  insertionMarker.value = undefined;
  const neighbors = props.items.filter(item => item.id !== moving.value && dropRegions.value.includes(placement(item).region))
    .flatMap(item => {
      const element = itemElements[item.id];
      if (!element || (element.closest('.overlay-below') && movingItem.value?.kind !== 'chart')) return [];
      return [{ id: item.id, ...placement(item), bounds: element.getBoundingClientRect() }];
    });
  const nextInsertion = findOverlayInsertion(neighbors, event.clientX, event.clientY);
  const neighbor = neighbors.find(item => item.id === nextInsertion?.id);
  if (nextInsertion && neighbor) {
    insertion.value = nextInsertion;
    candidate.value = { region: neighbor.region, alignment: neighbor.alignment };
    const horizontal = neighbor.region === 'top' || neighbor.region === 'bottom';
    insertionMarker.value = {
      left: `${neighbor.bounds.left + (horizontal && nextInsertion.after ? neighbor.bounds.width : 0) - (horizontal ? 1 : 0)}px`,
      top: `${neighbor.bounds.top + (!horizontal && nextInsertion.after ? neighbor.bounds.height : 0) - (horizontal ? 0 : 1)}px`,
      width: horizontal ? '2px' : `${neighbor.bounds.width}px`,
      height: horizontal ? `${neighbor.bounds.height}px` : '2px',
    };
    return;
  }
  const element = document.elementFromPoint?.(event.clientX, event.clientY)?.closest<HTMLElement>('[data-drop-region]');
  if (!element) { candidate.value = undefined; return; }
  const region = element.dataset.dropRegion as OverlayRegion;
  if (!dropRegions.value.includes(region)) { candidate.value = undefined; return; }
  candidate.value = { region, alignment: dropAlignment(region, element.getBoundingClientRect(), event.clientX, event.clientY) };
}
function finishMove(cancel = false) {
  const id = moving.value;
  const wasPointerDrag = pointerDragging;
  const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
  if (!cancel && id && candidate.value && dropRegions.value.includes(candidate.value.region)) {
    placements.value = { ...placements.value, [id]: { ...candidate.value } };
    if (insertion.value) itemOrder.value = reorderOverlayIds(orderedIds.value, id, insertion.value);
    announcement.value = `${props.items.find(item => item.id === id)?.label}: ${describePlacement(candidate.value)}`;
  }
  moving.value = undefined;
  candidate.value = undefined;
  insertion.value = undefined;
  insertionMarker.value = undefined;
  pointerDragging = false;
  if (touchDragging) {
    touchDragging = false;
    suppressClickUntil = Date.now() + 500;
    suppressClickItem = id;
  }
  if (wasPointerDrag) hideGrip();
  if (id && !wasPointerDrag && active?.classList.contains('overlay-grip')) void nextTick(() => active.focus({ preventScroll: true }));
}
function moveKey(item: OverlayItem, event: KeyboardEvent) {
  if (event.key === 'Escape') { event.preventDefault(); finishMove(true); return; }
  if (event.key === 'Enter' || event.key === ' ') {
    event.preventDefault();
    if (moving.value === item.id) finishMove();
    else startMove(item);
    return;
  }
  if (moving.value !== item.id || !candidate.value) return;
  insertion.value = undefined;
  insertionMarker.value = undefined;
  const regions = allowedOverlayRegions(item);
  const regionIndex = regions.indexOf(candidate.value.region);
  const alignmentIndex = overlayAlignments.indexOf(candidate.value.alignment);
  if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
    candidate.value = { ...candidate.value, region: regions[(regionIndex + (event.key === 'ArrowDown' ? 1 : regions.length - 1)) % regions.length]! };
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    candidate.value = { ...candidate.value, alignment: overlayAlignments[(alignmentIndex + (event.key === 'ArrowRight' ? 1 : 2)) % 3]! };
  } else if (event.key === 'Home' || event.key === 'End') {
    candidate.value = { ...candidate.value, alignment: event.key === 'Home' ? 'start' : 'end' };
  } else return;
  event.preventDefault();
  announcement.value = describePlacement(candidate.value);
}
function startResize(event: PointerEvent) {
  resizing.value = true;
  resizeOrigin = event.clientY;
  resizeHeight = viewport.value?.getBoundingClientRect().height ?? 0;
  (event.currentTarget as HTMLElement).setPointerCapture?.(event.pointerId);
}
function trackResize(event: PointerEvent) {
  if (resizing.value) mapHeight.value = resizeHeight + event.clientY - resizeOrigin;
}
function nudgeResize(delta: number) { mapHeight.value = (viewport.value?.getBoundingClientRect().height ?? 0) + delta; }
function cancelMove(event: KeyboardEvent) {
  if (event.key !== 'Escape') return;
  if (titleDrag) {
    const { element, id, started } = titleDrag;
    clearTitleDrag();
    if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
    if (started) suppressClickUntil = Date.now() + 500;
  }
  finishMove(true);
}
function resetLayout() {
  if (titleDrag) {
    const { element, id } = titleDrag;
    clearTitleDrag();
    if (element.hasPointerCapture?.(id)) element.releasePointerCapture(id);
  }
  finishMove(true);
  placements.value = {};
  itemOrder.value = props.items.map(item => item.id);
  mapHeight.value = undefined;
  scheduleMeasure();
}
defineExpose({ resetLayout });

onMounted(() => {
  observer = new ResizeObserver(measure);
  mutationObserver = new MutationObserver(records => {
    if (records.some(record => !(record.target instanceof Element) || !record.target.closest(`[${HALO_ATTRIBUTE}]`))) observeLayout(true);
  });
  if (board.value) mutationObserver.observe(board.value, { childList: true, subtree: true });
  observeLayout();
  chartQuery.addEventListener('change', updateWide);
  desktopQuery.addEventListener('change', updateDesktop);
  window.addEventListener('resize', scheduleMeasure);
  window.addEventListener('keydown', cancelMove, true);
  window.addEventListener('scroll', scheduleMeasure, true);
  window.addEventListener('touchmove', preventTouchScroll, { passive: false });
});
onBeforeUnmount(() => {
  disposed = true;
  clearTitleDrag();
  cancelHold();
  hideGrip();
  cancelAnimationFrame(frame);
  observer?.disconnect();
  mutationObserver?.disconnect();
  chartQuery.removeEventListener('change', updateWide);
  desktopQuery.removeEventListener('change', updateDesktop);
  window.removeEventListener('resize', scheduleMeasure);
  window.removeEventListener('keydown', cancelMove, true);
  window.removeEventListener('scroll', scheduleMeasure, true);
  window.removeEventListener('touchmove', preventTouchScroll);
});
</script>

<template>
  <div class="viewer-layout overlay-layout" :class="{ 'chart-overlay': chartOverlay, 'is-moving': moving }"
    :style="{ '--viewer-top': `${viewerTop}px`, '--section-peek': `${peek}px`, '--map-height': mapHeight === undefined ? '100svh' : `${mapHeight}px`, '--map-min': `${mapMinimum}px`, '--map-resize-min': `${mapResizeMinimum}px` }">
    <section ref="viewport" class="viewer viewer-workspace" :class="{ 'has-chart': hasCharts }" tabindex="-1">
      <div class="overlay-map"><slot name="map" /></div>
      <div v-if="hasBelowCharts" class="map-fade" aria-hidden="true"></div>
      <div ref="board" class="overlay-board">
        <div class="overlay-region overlay-top" data-region="top">
          <div v-for="alignment in overlayAlignments" :key="alignment" :ref="element => bindTarget(`top-${alignment}`, element)" class="overlay-group" :class="`align-${alignment}`" :style="{ minWidth: groupMinWidth('top', alignment), maxWidth: alignment === 'center' ? centerMaxWidth('top') : undefined }"></div>
        </div>
        <div class="overlay-middle">
          <template v-for="region in ['left', 'charts', 'charts-right', 'right']" :key="region">
            <div v-if="region === 'charts-right'" :ref="element => { roi = element as HTMLElement; }" class="overlay-roi"><slot name="map-status" /></div>
            <div class="overlay-region" :class="`overlay-${region}`" :data-region="region">
              <div v-for="alignment in overlayAlignments" :key="alignment" :ref="element => bindTarget(`${region}-${alignment}`, element)" class="overlay-group" :class="`align-${alignment}`"></div>
              <div v-if="movingItem?.kind === 'chart' && (region === 'charts' || region === 'charts-right')" :data-drop-region="region" class="overlay-drop-region overlay-chart-drop">
                <div v-for="alignment in overlayAlignments" :key="alignment" class="overlay-drop-alignment" :class="{ 'is-candidate': candidate?.region === region && candidate.alignment === alignment }"></div>
              </div>
            </div>
          </template>
        </div>
        <div class="overlay-region overlay-bottom" data-region="bottom">
          <div v-for="alignment in overlayAlignments" :key="alignment" :ref="element => bindTarget(`bottom-${alignment}`, element)" class="overlay-group" :class="`align-${alignment}`" :style="{ minWidth: groupMinWidth('bottom', alignment), maxWidth: alignment === 'center' ? centerMaxWidth('bottom') : undefined }"></div>
        </div>
      </div>
      <slot name="map-overlay" />
      <div v-if="moving" class="overlay-drop-surface">
        <div v-for="region in dropRegions.filter(region => region !== 'charts' && region !== 'charts-right' && region !== 'below')" :key="region" :data-drop-region="region" class="overlay-drop-region" :class="`drop-${region}`">
          <div v-for="alignment in overlayAlignments" :key="alignment" class="overlay-drop-alignment" :class="{ 'is-candidate': candidate?.region === region && candidate.alignment === alignment }"></div>
        </div>
      </div>
      <div v-if="movingItem?.kind === 'chart'" data-drop-region="below" class="overlay-below-drop" :class="{ 'is-candidate': candidate?.region === 'below' }" :aria-label="labels.regions.below"></div>
      <div v-if="resizable && hasCharts && desktop" class="map-resizer map-control" :class="{ 'is-resizing': resizing }"
        role="separator" aria-orientation="horizontal" tabindex="0" :aria-label="resizeLabel" :title="resizeLabel"
        @pointerdown.prevent="startResize" @pointermove="trackResize" @pointerup="resizing = false" @pointercancel="resizing = false"
        @keydown.up.prevent="nudgeResize(-32)" @keydown.down.prevent="nudgeResize(32)"></div>
    </section>
    <div ref="below" class="overlay-below" :class="{ 'has-content': hasBelowCharts }" :data-drop-region="movingItem?.kind === 'chart' ? 'below' : undefined"></div>
    <div v-if="insertionMarker" class="overlay-insertion-marker" :style="insertionMarker" aria-hidden="true"></div>
    <template v-for="item in items" :key="item.id">
      <Teleport v-if="target(item)" :to="target(item)!">
        <div class="overlay-item" :class="{ 'item-grow': item.grow, 'item-moving': moving === item.id }" :data-overlay-id="item.id" :data-fixed="item.fixed ? '' : undefined" :data-kind="item.kind ?? 'control'" :data-shrink="item.minHeight ? '' : undefined" :ref="element => { if (element) itemElements[item.id] = element as HTMLElement; else delete itemElements[item.id]; }"
          :style="{ alignSelf: resolveOverlayCrossAlignment(placement(item).region), order: item.order ?? orderedIds.indexOf(item.id),
            minWidth: item.minWidth ? `min(100%, ${item.minWidth})` : undefined,
            maxWidth: item.maxWidth ? `min(100%, ${item.maxWidth})` : undefined, maxHeight: item.maxHeight, minHeight: item.minHeight }"
          @pointerdown="startTitleDrag(item, $event)"
          @pointerdown.capture="holdToMove(item, $event)" @pointermove="trackTouch" @pointerup="endTouch()" @pointercancel="endTouch(true)"
          @click.capture="preventHeldClick(item, $event)" @contextmenu="(touchOrigin || touchDragging) && $event.preventDefault()">
          <button v-if="!item.fixed" type="button" class="overlay-grip map-control" :aria-label="`${labels.move} ${item.label}`" :title="`${labels.move} ${item.label}`" :aria-description="labels.keyboard" :aria-pressed="moving === item.id"
            :data-visible="visibleGrip === item.id"
            @focus="showGrip(item, $event.currentTarget as HTMLElement)" @blur="deferHideGrip"
            @pointerenter="keepGripVisible" @pointerleave="deferHideGrip"
            @pointerdown.stop="event => { if (event.pointerType !== 'touch') { event.preventDefault(); startMove(item, event); } }"
            @pointermove="$event.pointerType !== 'touch' && trackMove($event)" @pointerup="$event.pointerType !== 'touch' && finishMove()" @pointercancel="finishMove(true)" @keydown="moveKey(item, $event)">
            <GripVertical :size="16" aria-hidden="true" />
          </button>
          <OverlayItemProvider :draggable="!item.fixed" :moving="moving === item.id">
            <slot :name="item.id" />
          </OverlayItemProvider>
        </div>
      </Teleport>
    </template>
    <span class="overlay-announcement" aria-live="polite">{{ announcement }}</span>
  </div>
</template>

<style scoped>
.overlay-layout { --overlay-gap: 0.75rem; display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.viewer-workspace { position: relative; flex: 1; min-width: 0; min-height: var(--map-min, 22rem); overflow: clip; background: #020615; }
.viewer-workspace:has(.has-floating-content) { overflow-y: visible; }
.viewer-workspace.has-chart { flex: none; min-height: var(--map-resize-min, var(--map-min, 22rem)); height: clamp(min(var(--map-resize-min, var(--map-min)), calc(100svh - var(--viewer-top))), var(--map-height), calc(100svh - var(--viewer-top))); }
.overlay-map { position: absolute; inset: 0; }
.overlay-board { position: absolute; inset: 0 0 var(--section-peek); display: flex; flex-direction: column; gap: var(--overlay-gap); padding: 0.5rem; pointer-events: none; z-index: 2; }
.overlay-board:has(.has-floating-content, .ol-attribution:not(.ol-collapsed)) { z-index: 8; }
.overlay-region, .overlay-group { display: flex; gap: var(--overlay-gap); min-width: 0; }
.overlay-region { flex: 0 0 auto; }
.overlay-top, .overlay-bottom { flex-wrap: wrap; }
.overlay-group { flex-wrap: wrap; align-items: center; }
.overlay-group:not(:has(> .overlay-item)) { display: none; }
.overlay-region:not(:has(.overlay-item)) { display: none; }
.overlay-top > .overlay-group, .overlay-bottom > .overlay-group { flex: 0 1 auto; max-width: 100%; }
.overlay-top > .align-center, .overlay-bottom > .align-center { margin-inline: auto; justify-content: center; }
.overlay-top > .align-end, .overlay-bottom > .align-end { margin-left: auto; justify-content: flex-end; }
.overlay-top > .align-start, .overlay-bottom > .align-start { justify-content: flex-start; }
.overlay-top > .overlay-group:has(.item-grow), .overlay-bottom > .overlay-group:has(.item-grow) { flex: 1 1 20rem; }
.overlay-top:has(> .align-center > .overlay-item):not(:has(.item-grow)) > .align-start,
.overlay-top:has(> .align-center > .overlay-item):not(:has(.item-grow)) > .align-end,
.overlay-bottom:has(> .align-center > .overlay-item):not(:has(.item-grow)) > .align-start,
.overlay-bottom:has(> .align-center > .overlay-item):not(:has(.item-grow)) > .align-end { display: flex; flex: 1 1 0; margin-inline: 0; }
.overlay-top:has(> .align-center > .overlay-item) > .align-center,
.overlay-bottom:has(> .align-center > .overlay-item) > .align-center { margin-inline: 0; }
.overlay-middle { display: flex; flex: 1 1 0; min-height: 8rem; min-width: 0; gap: var(--overlay-gap); }
.overlay-middle > .overlay-region { position: relative; flex-direction: column; max-width: 28%; }
.overlay-middle > .overlay-charts, .overlay-middle > .overlay-charts-right { flex: 0 1 42%; max-width: 40rem; }
/* Negative margins stretch middle columns into free parts of the top and bottom rows (measured in measure()). */
.overlay-middle > .overlay-region { margin-block: calc(-1 * var(--region-extend-top, 0px)) calc(-1 * var(--region-extend-bottom, 0px)); }
.overlay-middle > :is(.overlay-charts, .overlay-charts-right):has(.overlay-chart-drop):not(:has(.overlay-item)) { display: flex; flex: 0 0 16%; }
.overlay-middle .overlay-group { flex-direction: column; flex-wrap: nowrap; align-items: stretch; flex-shrink: 0; }
.overlay-middle .align-center { margin-block: var(--center-leading, auto) var(--center-trailing, auto); }
.overlay-middle .align-end { margin-top: auto; }
.overlay-middle > .overlay-region:has(> .align-center > .overlay-item) > .align-end { margin-top: 0; }
/* Groups whose content stretches (e.g. a raster legend sets --overlay-group-shrink) give up space before fixed lists do. */
.overlay-middle > :is(.overlay-left, .overlay-right) > .overlay-group:has(> [data-shrink]) { flex-shrink: var(--overlay-group-shrink, 1); min-height: var(--group-min, 0px); }
.overlay-middle > :is(.overlay-left, .overlay-right) > .overlay-group[data-scroll] { overflow-y: auto; overflow-x: hidden; scrollbar-width: thin; pointer-events: auto; }
.overlay-middle > :is(.overlay-left, .overlay-right)[data-wide] { max-width: 60%; }
.overlay-middle > :is(.overlay-left, .overlay-right)[data-wide] > .overlay-group:has(> [data-shrink]) { flex-direction: row; align-items: flex-end; }
.overlay-middle > .overlay-right[data-wide] > .overlay-group:has(> [data-shrink]) { flex-direction: row-reverse; }
.overlay-middle > :is(.overlay-left, .overlay-right)[data-wide] > .overlay-group > [data-shrink] { flex: none; max-height: 100%; }
.overlay-middle > :is(.overlay-charts, .overlay-charts-right) { min-height: 0; }
.overlay-middle > :is(.overlay-charts, .overlay-charts-right) > .overlay-group { flex-shrink: 1; min-height: var(--chart-group-min, 0px); overflow-y: auto; overflow-x: hidden; pointer-events: auto; overscroll-behavior-x: contain; scrollbar-width: var(--chart-scrollbar, none); }
/* Scrolling chains to the page (no overscroll containment): a lane that fits, or has reached its end, lets wheel and
   two-finger scrolling over a chart scroll the page; the browser keeps one gesture on the lane while it can scroll. */
.overlay-middle > :is(.overlay-charts, .overlay-charts-right) > .overlay-group > .overlay-item { flex: none; }
.overlay-roi { position: relative; flex: 1 1 0; min-width: 20%; min-height: 1px; margin: 0.5rem; }
.overlay-item { position: relative; flex: 0 1 auto; min-width: 0; max-width: 100%; box-sizing: border-box; pointer-events: auto; }
/* An item's minHeight is how far it may shrink in a side column; rows do not limit height, so it must not enlarge items there. */
:is(.overlay-top, .overlay-bottom) .overlay-item[data-shrink] { min-height: 0 !important; }
/* Transparent map controls let the map receive touches in their voids; map-controls.css re-enables content boxes. */
.overlay-item[data-kind="control"] { pointer-events: none; }
.overlay-item.item-grow { flex: 1 1 20rem; }
.overlay-item:has(.has-floating-content, .ol-attribution:not(.ol-collapsed)) { z-index: 10; }
.overlay-item:has(.has-floating-content, .ol-attribution:not(.ol-collapsed)):focus-within { z-index: 11; }
.overlay-middle .overlay-item.item-grow { flex: 0 0 auto; }
.overlay-grip { position: fixed; inset: auto; z-index: 20; display: grid; place-items: center; width: 2.25rem; height: 2.25rem; margin: 0; padding: 0; overflow: visible; border: 1px solid rgb(255 255 255 / 35%); border-radius: 50%; background: rgb(2 6 21 / 92%); box-shadow: 0 3px 10px rgb(0 0 0 / 35%); cursor: grab; touch-action: none; opacity: 0; pointer-events: none; }
.overlay-grip[data-visible="true"] { opacity: 1; pointer-events: auto; }
.overlay-grip::backdrop { background: transparent; pointer-events: none; }
.overlay-grip:active { cursor: grabbing; }
.overlay-below { position: relative; z-index: 2; display: flex; flex-direction: column; align-items: center; gap: 1rem; background: #020615; }
.overlay-below.has-content { margin-top: calc(-1 * var(--section-peek)); padding: 0 0.75rem 1rem; background: linear-gradient(to bottom, transparent var(--section-peek), #020615 var(--section-peek)); }
.overlay-below > .overlay-item { width: 100%; }
.overlay-below-drop { position: absolute; inset: auto 0.5rem 0; height: 48px; z-index: 7; box-sizing: border-box; border: 1px dashed rgb(209 245 167 / 60%); background: rgb(2 6 21 / 25%); }
.overlay-below-drop.is-candidate { background: rgb(209 245 167 / 35%); outline: 2px solid #d1f5a7; outline-offset: -2px; }
.map-fade { position: absolute; inset: auto 0 0; z-index: 1; height: var(--section-peek); background: linear-gradient(to bottom, transparent, #020615); pointer-events: none; }
.map-resizer { position: absolute; inset: auto 0 var(--section-peek); z-index: 4; height: 0.5rem; cursor: ns-resize; touch-action: none; }
.map-resizer::after { content: ''; position: absolute; top: 50%; left: 50%; width: 3rem; height: 0.25rem; border-radius: var(--radius-pill); background: transparent; transform: translate(-50%, -50%); }
.map-resizer:hover::after, .map-resizer:focus-visible::after, .map-resizer.is-resizing::after { background: var(--control-active); }
.overlay-drop-surface { position: absolute; inset: 0 0 var(--section-peek); z-index: 6; display: grid; grid-template: 'top top top' 20% 'left roi right' 60% 'bottom bottom bottom' 20% / 20% 60% 20%; pointer-events: none; }
.overlay-drop-region { display: flex; min-width: 0; min-height: 0; background: rgb(2 6 21 / 25%); }
.drop-top { grid-area: top; } .drop-bottom { grid-area: bottom; }
.drop-left { grid-area: left; } .drop-right { grid-area: right; }
.drop-left, .drop-right, .overlay-chart-drop { flex-direction: column; }
.overlay-drop-surface > .overlay-drop-region { pointer-events: auto; }
.overlay-chart-drop { position: absolute; inset: 0; z-index: 6; pointer-events: auto; }
.overlay-drop-alignment { flex: 1; border: 1px dashed rgb(209 245 167 / 60%); pointer-events: none; }
.overlay-drop-alignment.is-candidate { background: rgb(209 245 167 / 35%); outline: 2px solid #d1f5a7; outline-offset: -2px; }
.overlay-insertion-marker { position: fixed; z-index: 7; background: #d1f5a7; box-shadow: 0 0 0 1px rgb(2 6 21 / 80%); pointer-events: none; }
.overlay-announcement { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
@media (max-width: 56.5rem) {
  .overlay-layout { --overlay-gap: 0.5rem; }
  .overlay-board { padding: 0.5rem; }
  .overlay-item.item-grow { flex: 1 1 8rem; }
  .overlay-top > .overlay-group:has(.item-grow), .overlay-bottom > .overlay-group:has(.item-grow) { flex-basis: 8rem; }
}
@media (max-width: 26rem) { .overlay-below.has-content { padding-inline: 0; } }
</style>
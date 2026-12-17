<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { ChartNoAxesColumnIncreasing, Map as MapIcon, Pencil, Play } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import { autoDateSeparators, clampRange, formatDate, parseDate, timelinePointGroups, type TimeRange } from '../time-range';
import { useBoundaryFeedback } from '../boundary-feedback';
import { defaultMapFrameLabels, type MapFrameLabels } from '../labels';
import RangeBoundaryFeedback from './RangeBoundaryFeedback.vue';
import './map-controls.css';

const props = withDefaults(defineProps<{ bounds: TimeRange; showChartRange?: boolean; locale?: string; fromLabel?: string; throughLabel?: string; invalidDateLabel?: string; mapBounds?: TimeRange; mapTimes?: readonly number[]; mapTimeLayers?: readonly { id: string; color: string; times: readonly number[]; selected?: number }[]; mapTimeLabel?: string; mapPreviousDisabled?: boolean; mapNextDisabled?: boolean; minimumSpan?: number; frameLabels?: MapFrameLabels }>(),
  { showChartRange: true, locale: 'en', fromLabel: 'From', throughLabel: 'Through', invalidDateLabel: 'Enter a valid date.', frameLabels: () => defaultMapFrameLabels });
const range = defineModel<TimeRange>({ required: true });
const mapTime = defineModel<number>('mapTime');
const emit = defineEmits<{ 'step-map-time': [direction: number] }>();
const track = ref<HTMLElement>();
const { pulses: boundaryPulses, check: checkBoundary, reset: resetBoundary } = useBoundaryFeedback();
let rangeDrag: { pointer: number; x: number; value: number; scale: number } | undefined;
const mapDateText = ref<HTMLElement | null>(null);
const mapIconShape = ref<HTMLElement | null>(null);
const mapTickShape = ref<HTMLElement | null>(null);
const rangeFillShape = ref<HTMLElement | null>(null);
const availabilityShape = ref<SVGSVGElement | null>(null);
const chartHandleShapes = ref<(HTMLElement | null)[]>([null, null]);
const trackWidth = ref(320);
const mapDateWidth = ref(0);
const mapDateLabel = computed(() => (props.mapTimeLabel ?? (mapTime.value === undefined ? '' : formatDate(mapTime.value, props.locale))).replace(/\s+/g, ' '));
let resize: ResizeObserver | undefined;
const hasMap = computed(() => mapTime.value !== undefined && !!props.mapBounds);
// Keeps its previous array for equal bounds (map bounds are recomputed as frames load), so availability dots that depend
// on the axis are not regrouped on every map-time step.
const axisBounds = computed<TimeRange>(previous => {
  const next: TimeRange = hasMap.value ? props.showChartRange ? [Math.min(props.bounds[0], props.mapBounds![0]), Math.max(props.bounds[1], props.mapBounds![1])] : props.mapBounds! : props.bounds;
  return previous && previous[0] === next[0] && previous[1] === next[1] ? previous : next;
});
const id = useId();
const day = 86400000;
const text = ref(['', '']);
const invalid = ref([false, false]);
const edited = [false, false];
const span = computed(() => Math.max(1, axisBounds.value[1] - axisBounds.value[0]));
const percent = (value: number) => Math.max(0, Math.min(100, 100 * (value - axisBounds.value[0]) / span.value));
const positions = computed(() => range.value.map(percent));
const mapPosition = computed(() => percent(mapTime.value ?? axisBounds.value[0]));
const mapDateLeft = computed(() => Math.max(0, Math.min(trackWidth.value - mapDateWidth.value, mapPosition.value * trackWidth.value / 100 - mapDateWidth.value / 2)));
watch([mapDateText, mapDateLabel], ([element], _previous, onCleanup) => {
  if (!element) return;
  const measure = () => { mapDateWidth.value = element.getBoundingClientRect().width; };
  measure();
  if (typeof ResizeObserver === 'undefined') return;
  const observer = new ResizeObserver(measure);
  observer.observe(element);
  onCleanup(() => observer.disconnect());
}, { flush: 'post' });
const availabilityLayers = computed(() => props.mapTimeLayers ?? [{ id: '', times: props.mapTimes ?? [] }]);
// The times arrays stay the same objects across map-time steps (only `selected` changes), so dots are recomputed only
// when the availability, axis or width changes, not for every step through ≈ 100k hourly points.
const availabilityTimes = computed<readonly (readonly number[])[]>(previous => {
  const next = availabilityLayers.value.map(layer => layer.times);
  return previous && previous.length === next.length && next.every((times, index) => times === previous[index]) ? previous : next;
});
const inAxis = (times: readonly number[]) => times.filter(value => Number.isFinite(value) && value >= axisBounds.value[0] && value <= axisBounds.value[1]);
const availableTimes = computed(() => [...new Set(availabilityTimes.value.flatMap(inAxis))]);
const dotPath = (times: readonly number[], y: number) => timelinePointGroups(inAxis(times), axisBounds.value, trackWidth.value).map(([start, end]) => `M${start.toFixed(3)} ${y}H${end.toFixed(3)}`).join('');
// Layers keep separate vertical offsets so overlapping dots of different layers all stay visible; like the map, the first layer is painted on top.
const laneY = (index: number, count: number) => 1 + 10 / count * (index + 0.5);
const availabilityDots = computed(() => availabilityTimes.value.map((times, index, all) => dotPath(times, laneY(index, all.length))));
const availabilityPaths = computed(() => availabilityLayers.value.map((layer, index) => ({ id: layer.id, color: 'color' in layer ? layer.color : undefined, d: availabilityDots.value[index]! })).reverse());
// Selected dots are drawn last with a ring, since they need not lie under the map-time cursor.
const selectedPaths = computed(() => availabilityLayers.value.flatMap((layer, index, all) => 'selected' in layer && layer.selected !== undefined ? [{ id: layer.id, color: layer.color, d: dotPath([layer.selected], laneY(index, all.length)) }] : []).filter(path => path.d).reverse());
const hasAvailability = computed(() => availabilityPaths.value.some(path => path.d));
const closeHandles = computed(() => {
  const starts = positions.value.map(position => Math.max(0, Math.min(trackWidth.value - 114, position * trackWidth.value / 100 - 57)));
  return starts[1]! - starts[0]! < 114;
});
const tickCount = computed(() => span.value >= 4 * 365 * day ? 5 : 3);
const tickDate = computed(() => new Intl.DateTimeFormat(props.locale, { timeZone: 'UTC',
  ...(tickCount.value === 5 ? { year: 'numeric' } as const : span.value < 2 * day ? { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', ...(span.value < 60000 ? { second: '2-digit' as const } : {}) } as const
    : span.value >= 365 * day ? { month: 'short', year: 'numeric' } as const : { month: 'short', day: 'numeric' } as const) }));
const ticks = computed(() => {
  if (tickCount.value !== 5) return Array.from({ length: tickCount.value }, (_, index) => axisBounds.value[0] + index * span.value / (tickCount.value - 1));
  const startYear = new Date(axisBounds.value[0]).getUTCFullYear();
  const firstYear = startYear + Number(Date.UTC(startYear, 0, 1) < axisBounds.value[0]);
  const lastYear = new Date(axisBounds.value[1]).getUTCFullYear();
  const intervals = Math.max(1, Math.min(4, Math.floor(trackWidth.value / 56)));
  const step = Math.max(1, Math.ceil((lastYear - firstYear) / intervals));
  const values: number[] = [];
  for (let year = firstYear; year <= lastYear; year += step) {
    const instant = Date.UTC(year, 0, 1);
    if (instant >= axisBounds.value[0] && instant <= axisBounds.value[1]) values.push(instant);
  }
  return values;
});
function display() {
  text.value = [formatDate(range.value[0], props.locale), formatDate(range.value[1] - 1, props.locale)];
  invalid.value = [false, false];
  edited.fill(false);
}
watch([range, () => props.locale], display, { immediate: true });
function update(index: number, value: number) {
  // The handles step in days; charts may require more (minimumSpan), so a squeezed range stays readable.
  const minimumSpan = Math.min(Math.max(day, props.minimumSpan ?? 0), props.bounds[1] - props.bounds[0]);
  value = index === 0 ? Math.min(value, props.bounds[1] - minimumSpan) : Math.max(value, props.bounds[0] + minimumSpan);
  const next: TimeRange = index === 0 ? [value, Math.max(value + minimumSpan, range.value[1])] : [Math.min(range.value[0], value - minimumSpan), value];
  range.value = clampRange(next, props.bounds);
}
async function updateRange(index: number, event: Event) {
  const input = event.target as HTMLInputElement;
  update(index, Number(input.value));
  await nextTick();
  input.value = String(range.value[index]);
}
function startRangeDrag(index: number, event: PointerEvent) {
  const width = track.value?.getBoundingClientRect().width;
  if (event.button !== 0 || !width) return;
  resetBoundary();
  rangeDrag = { pointer: event.pointerId, x: event.clientX, value: range.value[index]!, scale: span.value / width };
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
}
function moveRangeDrag(event: PointerEvent) {
  if (!rangeDrag || rangeDrag.pointer !== event.pointerId) return;
  // Native range inputs stop emitting input events at their limits, but the pointer can keep moving.
  const value = rangeDrag.value + (event.clientX - rangeDrag.x) * rangeDrag.scale;
  checkBoundary([value, value], props.bounds);
}
function endRangeDrag(event: PointerEvent) {
  if (rangeDrag?.pointer !== event.pointerId) return;
  rangeDrag = undefined;
  const element = event.currentTarget as Element;
  if (element.hasPointerCapture?.(event.pointerId)) element.releasePointerCapture(event.pointerId);
}
function commit(index: number) {
  if (!edited[index]) return;
  const instant = parseDate(text.value[index]!, props.locale);
  invalid.value[index] = instant === undefined;
  if (instant !== undefined) { update(index, instant + (index === 1 ? day : 0)); display(); }
}
function typing(index: number, event: Event) {
  const input = event.target as HTMLInputElement;
  const { data, inputType } = event as InputEvent;
  // Only single keystrokes at the end are completed, so pasting and mid-text edits stay untouched.
  if (inputType === 'insertText' && data && input.selectionStart === input.value.length && input.selectionEnd === input.value.length) {
    const completed = autoDateSeparators(input.value, data, props.locale);
    if (completed !== input.value) input.value = completed;
  }
  text.value[index] = input.value;
  invalid.value[index] = false;
  edited[index] = true;
}
async function updateMap(event: Event) {
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  if (props.mapBounds) mapTime.value = Math.max(props.mapBounds[0], Math.min(props.mapBounds[1] - 1, value));
  await nextTick();
  if (mapTime.value !== undefined) input.value = String(mapTime.value);
}
function selectAvailableTime(event: MouseEvent) {
  const bounds = track.value?.getBoundingClientRect();
  if (!bounds?.width || !availableTimes.value.length) return;
  const instant = axisBounds.value[0] + (event.clientX - bounds.left) / bounds.width * span.value;
  let nearest = availableTimes.value[0]!;
  for (const candidate of availableTimes.value) {
    const distance = Math.abs(candidate - instant);
    const best = Math.abs(nearest - instant);
    if (distance < best || (distance === best && candidate < nearest)) nearest = candidate;
  }
  mapTime.value = nearest;
}
onMounted(() => {
  if (typeof ResizeObserver === 'undefined') return;
  resize = new ResizeObserver(() => { if (track.value?.clientWidth) trackWidth.value = track.value.clientWidth; });
  if (track.value) resize.observe(track.value);
});
onBeforeUnmount(() => resize?.disconnect());
</script>

<template>
  <fieldset class="range-timeline map-control" :class="{ 'raster-only': !showChartRange, 'chart-only': !hasMap, 'stacked-dates': showChartRange && closeHandles }" @keydown.stop>
    <div class="timeline-controls" :class="{ 'with-map': hasMap }">
      <button v-if="hasMap" class="map-step" type="button" :title="frameLabels.previous" :aria-label="frameLabels.previous" :disabled="mapPreviousDisabled || mapTime! <= mapBounds![0]" @click="emit('step-map-time', -1)"><Play :size="22" fill="currentColor" style="transform: rotate(180deg)" aria-hidden="true" /></button>
      <div class="timeline-axis">
        <div ref="track" class="timeline-track" :class="{ 'close-handles': closeHandles }">
          <RangeBoundaryFeedback v-if="showChartRange" class="timeline-boundary-feedback" data-blur-halo="ignore" :pulses="boundaryPulses"
            :style="{ left: `${percent(bounds[0])}%`, right: `${100 - percent(bounds[1])}%` }" />
          <div class="range-line" /><div v-if="showChartRange" class="range-fill" :style="{ left: `${positions[0]}%`, right: `${100 - positions[1]!}%` }"><BlurHalo :source="rangeFillShape" /><span ref="rangeFillShape" class="range-fill-shape" /></div>
          <div v-if="hasMap && hasAvailability" class="raster-availability" aria-hidden="true"><BlurHalo :source="availabilityShape" /><svg ref="availabilityShape" :viewBox="`0 0 ${trackWidth} 12`" preserveAspectRatio="none" @click.stop="selectAvailableTime"><path v-for="path in availabilityPaths" :key="path.id" :d="path.d" fill="none" :stroke="path.color ?? 'currentColor'" stroke-width="10" stroke-linecap="round" /><template v-for="path in selectedPaths" :key="`selected-${path.id}`"><path class="selected-dot-ring" :d="path.d" fill="none" stroke="currentColor" stroke-width="15" stroke-linecap="round" /><path class="selected-dot" :d="path.d" fill="none" :stroke="path.color" stroke-width="10" stroke-linecap="round" /></template></svg></div>
          <template v-for="(label, index) in showChartRange ? [fromLabel, throughLabel] : []" :key="index">
            <label class="handle-date map-editable-field" :class="index === 0 ? 'date-start' : 'date-end'" :style="{ '--date-width': `${Math.max(10, text[index]!.length)}ch`, left: `clamp(0px, calc(${positions[index]}% - (var(--date-width) + 22px) / 2), calc(100% - var(--date-width) - 22px))` }">
              <input type="text" inputmode="numeric" data-selector-escape :value="text[index]" :aria-label="`${label} (UTC)`" :title="`${label} (UTC)`" :aria-invalid="invalid[index]" :aria-describedby="invalid[index] ? `${id}-${index}` : undefined"
                :placeholder="formatDate(Date.UTC(2020, 10, 22), locale)" @input="typing(index, $event)" @blur="commit(index)" @keydown.enter.prevent="commit(index)" @keydown.esc.prevent="display" />
              <Pencil class="editable-pen" :size="11" aria-hidden="true" />
              <span v-if="invalid[index]" :id="`${id}-${index}`" role="alert">{{ invalidDateLabel }}</span>
            </label>
            <input class="range-handle" :class="index === 0 ? 'range-start' : 'range-end'" type="range"
              :aria-label="label" :aria-valuetext="formatDate(range[index]! - (index === 1 ? 1 : 0), locale)" :min="axisBounds[0]" :max="axisBounds[1]" :step="Math.min(day, span)" :value="range[index]"
              @input="updateRange(index, $event)" @pointerdown="startRangeDrag(index, $event)" @pointermove="moveRangeDrag"
              @pointerup="endRangeDrag" @pointercancel="endRangeDrag" @lostpointercapture="endRangeDrag" />
            <span class="chart-handle-icon" :class="index === 0 ? 'icon-start' : 'icon-end'" :style="{ left: `calc(${positions[index]}% - 16px)` }" aria-hidden="true"><BlurHalo :source="chartHandleShapes[index]" /><span :ref="element => { chartHandleShapes[index] = element as HTMLElement | null; }" class="chart-handle-shape"><ChartNoAxesColumnIncreasing :size="16" /></span></span>
          </template>
          <template v-if="hasMap">
            <div class="map-time-tick" :style="{ left: `calc(${mapPosition}% - 1px)` }" aria-hidden="true"><BlurHalo :source="mapTickShape" /><span ref="mapTickShape" class="map-tick-shape" /></div>
            <input class="range-handle map-time-handle" type="range" :aria-label="frameLabels.time" :aria-valuetext="mapTimeLabel ?? formatDate(mapTime!, locale)" :min="axisBounds[0]" :max="axisBounds[1] - 1" step="1" :value="mapTime"
              @input="updateMap($event)" @keydown.left.prevent="!mapPreviousDisabled && emit('step-map-time', -1)" @keydown.right.prevent="!mapNextDisabled && emit('step-map-time', 1)" />
            <span class="map-handle-icon" :style="{ left: `calc(${mapPosition}% - 16px)` }" aria-hidden="true"><BlurHalo :source="mapIconShape" /><span ref="mapIconShape" class="map-icon-shape"><MapIcon :size="20" /></span></span>
            <span class="map-time-label" :style="{ left: `${mapDateLeft}px` }"><BlurHalo :source="mapDateText" /><span ref="mapDateText" class="map-date-text">{{ mapDateLabel }}</span></span>
          </template>
        </div>
        <div class="timeline-years" :class="{ 'calendar-years': tickCount === 5 }" aria-hidden="true"><span v-for="(instant, index) in ticks" :key="index" :style="tickCount === 5 ? { left: `${percent(instant)}%` } : undefined">{{ tickDate.format(instant) }}</span></div>
      </div>
      <button v-if="hasMap" class="map-step" type="button" :title="frameLabels.next" :aria-label="frameLabels.next" :disabled="mapNextDisabled || mapTime! >= mapBounds![1] - 1" @click="emit('step-map-time', 1)"><Play :size="22" fill="currentColor" aria-hidden="true" /></button>
    </div>
    <slot name="raster-time" :bounds="bounds" :range="range" />
  </fieldset>
</template>

<style scoped>
.range-timeline { border: 0; padding: 0; margin: 0; min-width: 0; width: 100%; }
/* Hosts that shorten transitions for reduced motion still defer a moved element one frame; positions must follow their labels at once. */
.range-timeline, .range-timeline :deep(*) { transition-property: none; }
.timeline-controls { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.25rem; }
.timeline-controls.with-map { grid-template-columns: 2rem minmax(0, 1fr) 2rem; }
.timeline-axis { min-width: 0; }
.range-timeline { --axis-top: 74px; --map-top: 32px; }
.stacked-dates { --axis-top: 110px; --map-top: 60px; }
.chart-only { --axis-top: 44px; }
.chart-only.stacked-dates { --axis-top: 84px; }
.raster-only { --axis-top: 42px; --map-top: 0px; }
.timeline-track { position: relative; height: calc(var(--axis-top) + 38px); margin: 0 16px; }
.timeline-boundary-feedback { top: calc(var(--axis-top) - 32px); height: 64px; }
.stacked-dates .timeline-track { height: calc(var(--axis-top) + 44px); }
.chart-only .timeline-track { height: calc(var(--axis-top) + 22px); }
.chart-only.stacked-dates .timeline-track { height: calc(var(--axis-top) + 28px); }
.range-line, .range-fill { position: absolute; top: calc(var(--axis-top) - 1px); height: 2px; left: 0; right: 0; }
.range-line { background: var(--control-ink); }
.range-fill { height: 4px; top: calc(var(--axis-top) - 2px); }
.range-fill-shape { display: block; position: relative; width: 100%; height: 100%; background: var(--control-active); }
.raster-availability { position: absolute; top: calc(var(--axis-top) - 6px); left: 0; width: 100%; height: 12px; overflow: visible; pointer-events: none; }
.raster-availability > svg { display: block; width: 100%; height: 100%; overflow: visible; color: var(--control-ink); }
.raster-availability > svg path { pointer-events: stroke; cursor: pointer; }
.range-handle { position: absolute; top: calc(var(--axis-top) - 18px); left: -16px; width: calc(100% + 32px); height: 36px; margin: 0; padding: 0; border: 0; box-sizing: border-box; appearance: none; background: transparent; pointer-events: none; z-index: 2; }
.range-handle::-webkit-slider-runnable-track { height: 36px; background: transparent; }
.range-handle::-webkit-slider-thumb { appearance: none; box-sizing: border-box; height: 32px; width: 32px; margin-top: 2px; border-radius: 50%; border: 0; background: transparent; cursor: ew-resize; pointer-events: auto; }
.range-handle::-moz-range-thumb { box-sizing: border-box; height: 32px; width: 32px; border-radius: 50%; border: 0; background: transparent; cursor: ew-resize; pointer-events: auto; }
.chart-handle-icon, .map-handle-icon { position: absolute; top: calc(var(--axis-top) - 16px); width: 32px; height: 32px; display: grid; place-items: center; color: var(--control-active); pointer-events: none; }
.chart-handle-shape { position: relative; z-index: 3; display: grid; place-items: center; box-sizing: border-box; width: 32px; height: 32px; border-radius: 50%; border: 2px solid var(--control-ink); background: var(--surface-raised, #202820); }
:global(:root[data-theme='light']) .chart-handle-icon { color: #000; }
@media (prefers-color-scheme: light) { :global(:root:not([data-theme='dark'])) .chart-handle-icon { color: #000; } }
.close-handles .range-start { top: calc(var(--axis-top) - 28px); }
.close-handles .range-end { top: calc(var(--axis-top) - 8px); }
.close-handles .icon-start { top: calc(var(--axis-top) - 26px); }
.close-handles .icon-end { top: calc(var(--axis-top) - 6px); }
.handle-date { position: absolute; top: 0; justify-content: center; width: calc(var(--date-width) + 22px); font-size: 0.8125rem; z-index: 4; }
.close-handles .date-end { top: 28px; }
.handle-date input { flex: 1; width: 100%; min-width: 0; box-sizing: border-box; padding: 0.2rem 0; font: inherit; font-size: 0.8125rem; line-height: 1.5; font-variant-numeric: tabular-nums; text-align: center; color: inherit; background: transparent; border: 0; border-radius: 0; }
.handle-date input:focus-visible { outline: none; }
.handle-date [role='alert'] { position: absolute; top: 100%; left: 50%; transform: translateX(-50%); width: max-content; max-width: 14rem; margin-top: 0.25rem; padding: 0.25rem 0.5rem; color: var(--text, #1c2520); background: var(--surface-raised, #fff); border: 1px solid var(--border, currentColor); border-radius: 4px; box-shadow: 0 2px 8px rgb(0 0 0 / 25%); font-size: 0.75rem; line-height: 1.3; text-align: center; white-space: normal; z-index: 5; }
.map-time-tick { position: absolute; top: calc(var(--map-top) + 26px); width: 2px; height: 32px; pointer-events: none; }
.map-tick-shape { display: block; position: relative; width: 100%; height: 100%; background: var(--control-active); }
.range-handle.map-time-handle { top: calc(var(--map-top) - 6px); }
.map-time-handle::-webkit-slider-thumb { border: 0; border-radius: 4px; background: transparent; }
.map-time-handle::-moz-range-thumb { border: 0; border-radius: 4px; background: transparent; }
.map-handle-icon { top: var(--map-top); height: 24px; transform: none; z-index: auto; }
.map-icon-shape { display: flex; position: relative; z-index: 3; }
.map-time-label { position: absolute; top: calc(var(--axis-top) + 22px); width: max-content; text-align: center; font-size: 0.75rem; line-height: 16px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.map-date-text { display: inline-block; position: relative; z-index: 3; }
.stacked-dates .map-time-label { top: calc(var(--axis-top) + 28px); }
.map-step { width: 2rem; height: 2.25rem; margin-top: calc(var(--axis-top) - 18px); padding: 0; display: grid; place-items: center; color: var(--control-ink); background: transparent; border: 0; cursor: pointer; }
.map-step:disabled { opacity: 0.4; cursor: default; }
.range-handle:focus-visible { z-index: 3; outline-offset: 4px; }
.timeline-years { display: flex; justify-content: space-between; font-size: 0.75rem; line-height: 16px; font-weight: 600; padding-bottom: 0.25rem; font-variant-numeric: tabular-nums; }
.timeline-years.calendar-years { display: block; position: relative; height: 1.5em; margin: 0 16px; }
.calendar-years span { position: absolute; transform: translateX(-50%); white-space: nowrap; }
[role='alert'] { overflow-wrap: anywhere; }
</style>
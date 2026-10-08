<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { Play } from '@lucide/vue';
import './map-controls.css';

const selectedDate = defineModel<string>({ required: true });
const props = withDefaults(defineProps<{
  years: readonly number[];
  locale?: string;
  showLegend?: boolean;
  label?: string;
  selectorLabel?: string;
  previousLabel?: string;
  nextLabel?: string;
}>(), { locale: 'en', showLegend: true, label: 'Time', selectorLabel: 'Select year', previousLabel: 'Previous year', nextLabel: 'Next year' });
const timelineScroll = ref<HTMLElement>();
let resizeObserver: ResizeObserver | undefined;
const groupName = useId();
const dates = computed(() => {
  const formatter = new Intl.DateTimeFormat(props.locale, { dateStyle: 'long', timeStyle: 'short', timeZone: 'UTC' });
  return props.years.map(year => {
    const date = new Date(Date.UTC(year, 0, 1));
    return { year, value: date.toISOString(), label: `${formatter.format(date)} UTC` };
  });
});
const selectedIndex = computed(() => dates.value.findIndex(date => date.year === new Date(selectedDate.value).getUTCFullYear()));

function stepYear(offset: number) {
  const date = dates.value[selectedIndex.value + offset];
  if (date) selectedDate.value = date.value;
}

function revealSelection() {
  const scroller = timelineScroll.value;
  const selected = scroller?.querySelector<HTMLInputElement>('input:checked')?.parentElement;
  if (!scroller || !selected) return;
  const left = selected.offsetLeft;
  const right = left + selected.offsetWidth;
  if (left < scroller.scrollLeft) scroller.scrollLeft = left;
  else if (right > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = right - scroller.clientWidth;
}

watch([selectedDate, timelineScroll, dates], revealSelection, { flush: 'post' });
onMounted(() => {
  resizeObserver = new ResizeObserver(revealSelection);
  if (timelineScroll.value) resizeObserver.observe(timelineScroll.value);
});
onBeforeUnmount(() => resizeObserver?.disconnect());
</script>

<template>
  <fieldset class="year-timeline map-control" :aria-label="selectorLabel" @keydown.stop>
    <legend v-if="showLegend">{{ label }}</legend>
    <div class="timeline-controls">
      <button type="button" class="control-button year-prev" :disabled="selectedIndex <= 0" :title="previousLabel" :aria-label="previousLabel" @click="stepYear(-1)">
        <Play :size="22" fill="currentColor" style="transform: rotate(180deg)" aria-hidden="true" />
      </button>
      <div ref="timelineScroll" class="timeline-scroll map-control-hit">
        <div class="timeline-track" :style="{ '--year-count': Math.max(1, dates.length) }">
          <label v-for="(date, index) of dates" :key="date.year" class="year-stop" :title="date.label">
            <input class="map-radio" type="radio" :name="groupName" :value="date.value" :checked="index === selectedIndex" :aria-label="date.label" @change="selectedDate = date.value" />
            <span class="year-label">{{ date.year }}</span>
          </label>
        </div>
      </div>
      <button type="button" class="control-button year-next" :disabled="selectedIndex < 0 || selectedIndex >= dates.length - 1" :title="nextLabel" :aria-label="nextLabel" @click="stepYear(1)">
        <Play :size="22" fill="currentColor" aria-hidden="true" />
      </button>
    </div>
  </fieldset>
</template>

<style scoped>
.year-timeline { min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; }
.timeline-controls { display: grid; grid-template-columns: 2.5rem minmax(0, 1fr) 2.5rem; align-items: start; gap: 0.25rem; }
.timeline-scroll { position: relative; overflow-x: auto; scrollbar-width: thin; scrollbar-color: var(--green-border) transparent; }
.timeline-track { position: relative; display: grid; grid-template-columns: repeat(var(--year-count), minmax(0, 1fr)); min-width: calc(var(--year-count) * 2.8rem); padding-bottom: 0.5rem; }
.timeline-track::before { content: ''; position: absolute; top: 19px; inset-inline: calc(50% / var(--year-count)); height: 2px; background: var(--control-ink); }
.year-stop { position: relative; display: grid; justify-items: center; grid-template-rows: 40px 24px; cursor: pointer; }
.year-stop input { position: relative; z-index: 1; align-self: center; }
.year-label { color: var(--control-ink); font-size: var(--font-size-small); font-weight: 600; font-variant-numeric: tabular-nums; letter-spacing: 0; pointer-events: none; }
.year-stop input:checked ~ .year-label { color: var(--control-active); font-weight: 800; }
.year-stop:has(input:focus-visible) { outline: 2px solid var(--green); outline-offset: 2px; border-radius: 4px; }
</style>
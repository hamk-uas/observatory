<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { Play } from '@lucide/vue';
import { locale, messages } from '../i18n';
import './map-controls.css';

const selectedDate = defineModel<string>({ required: true });
withDefaults(defineProps<{ showLegend?: boolean }>(), { showLegend: true });
const timelineScroll = ref<HTMLElement>();
let resizeObserver: ResizeObserver | undefined;
const groupName = useId();
const formatter = new Intl.DateTimeFormat(locale, {
  dateStyle: 'long',
  timeStyle: 'short',
  timeZone: 'UTC',
});
const dates = Array.from({ length: 10 }, (_, index) => {
  const year = 2015 + index;
  const date = new Date(Date.UTC(year, 0, 1));
  return { year, value: date.toISOString(), label: `${formatter.format(date)} UTC` };
});

const selectedIndex = computed(() => dates.findIndex(date => date.value === selectedDate.value));

function stepYear(offset: number) {
  const date = dates[selectedIndex.value + offset];
  if (date) selectedDate.value = date.value;
}

function revealSelection() {
  const scroller = timelineScroll.value;
  const selected = scroller?.querySelector<HTMLInputElement>('input:checked')?.parentElement;
  if (!scroller || !selected) return;
  const left = selected.offsetLeft;
  const right = left + selected.offsetWidth;
  if (left < scroller.scrollLeft) scroller.scrollLeft = left;
  else if (right > scroller.scrollLeft + scroller.clientWidth) {
    scroller.scrollLeft = right - scroller.clientWidth;
  }
}

watch([selectedDate, timelineScroll], revealSelection, { flush: 'post' });
onMounted(() => {
  resizeObserver = new ResizeObserver(revealSelection);
  if (timelineScroll.value) resizeObserver.observe(timelineScroll.value);
});
onBeforeUnmount(() => resizeObserver?.disconnect());
</script>

<template>
  <fieldset class="year-timeline map-control" :aria-label="messages.yearSelectorLabel" @keydown.stop>
    <legend v-if="showLegend">{{ messages.timelineLabel }}</legend>
    <div class="timeline-controls">
    <button type="button" class="control-button year-prev" :disabled="selectedIndex <= 0" :title="messages.previousYear" :aria-label="messages.previousYear" @click="stepYear(-1)">
      <Play :size="22" fill="currentColor" style="transform: rotate(180deg)" aria-hidden="true" />
    </button>
    <div ref="timelineScroll" class="timeline-scroll">
      <div class="timeline-track">
        <label v-for="date of dates" :key="date.year" class="year-stop" :title="date.label">
          <input
            v-model="selectedDate"
            class="map-radio"
            type="radio"
            :name="groupName"
            :value="date.value"
            :aria-label="date.label"
          />
          <span class="year-label">{{ date.year }}</span>
        </label>
      </div>
    </div>
    <button type="button" class="control-button year-next" :disabled="selectedIndex >= dates.length - 1" :title="messages.nextYear" :aria-label="messages.nextYear" @click="stepYear(1)">
      <Play :size="22" fill="currentColor" aria-hidden="true" />
    </button>
    </div>
  </fieldset>
</template>

<style scoped>
.year-timeline {
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}

.timeline-controls { display: grid; grid-template-columns: 2.5rem minmax(0, 1fr) 2.5rem; align-items: start; gap: 0.25rem; }

.timeline-scroll {
  position: relative;
  overflow-x: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--green-border) transparent;
}

.timeline-track {
  position: relative;
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  min-width: 28rem;
  padding-bottom: 0.5rem;
}

.timeline-track::before {
  content: '';
  position: absolute;
  top: 19px;
  inset-inline: 5%;
  height: 2px;
  background: var(--control-ink);
  box-shadow: var(--control-shadow);
}

.year-stop {
  position: relative;
  display: grid;
  justify-items: center;
  grid-template-rows: 40px 24px;
  cursor: pointer;
}

.year-stop input {
  position: relative;
  z-index: 1;
  align-self: center;
}

.year-label {
  color: var(--control-ink);
  font-size: var(--font-size-small);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
  pointer-events: none;
}

.year-stop input:checked ~ .year-label {
  color: var(--control-active);
  font-weight: 800;
}

.year-stop:has(input:focus-visible) {
  outline: 2px solid var(--green);
  outline-offset: 2px;
  border-radius: 4px;
}
</style>
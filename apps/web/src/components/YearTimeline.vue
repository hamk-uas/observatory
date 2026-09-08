<script setup lang="ts">
import { ref, useId, watch } from 'vue';
import { locale, messages } from '../i18n';

const selectedDate = defineModel<string>({ required: true });
const timelineScroll = ref<HTMLElement>();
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

watch([selectedDate, timelineScroll], () => {
  const scroller = timelineScroll.value;
  const selected = scroller?.querySelector<HTMLInputElement>('input:checked')?.parentElement;
  if (!scroller || !selected) return;
  const left = selected.offsetLeft;
  const right = left + selected.offsetWidth;
  if (left < scroller.scrollLeft) scroller.scrollLeft = left;
  else if (right > scroller.scrollLeft + scroller.clientWidth) {
    scroller.scrollLeft = right - scroller.clientWidth;
  }
}, { flush: 'post' });
</script>

<template>
  <fieldset class="year-timeline" :aria-label="messages.yearSelectorLabel" @keydown.stop>
    <div ref="timelineScroll" class="timeline-scroll">
      <div class="timeline-track">
        <label v-for="date of dates" :key="date.year" class="year-stop" :title="date.label">
          <input
            v-model="selectedDate"
            type="radio"
            :name="groupName"
            :value="date.value"
            :aria-label="date.label"
          />
          <span class="year-marker" aria-hidden="true"></span>
          <span class="year-label">{{ date.year }}</span>
        </label>
      </div>
    </div>
  </fieldset>
</template>

<style scoped>
.year-timeline {
  min-width: 0;
  margin: 1.5rem 0 0;
  padding: 1rem 1.5rem 0;
  border: 0;
  border-top: 1px solid var(--border);
  background: linear-gradient(var(--green-tint), transparent);
}

.timeline-scroll {
  overflow-x: auto;
  scrollbar-width: thin;
  scrollbar-color: var(--green-border) transparent;
}

.timeline-track {
  position: relative;
  display: grid;
  grid-template-columns: repeat(10, minmax(0, 1fr));
  min-width: 34rem;
  padding-block: 0.25rem 0.5rem;
}

.timeline-track::before {
  content: '';
  position: absolute;
  top: calc(0.25rem + 11px);
  inset-inline: 5%;
  height: 2px;
  background: var(--green-border);
}

.year-stop {
  position: relative;
  display: grid;
  justify-items: center;
  grid-template-rows: 24px 24px;
  gap: 0.35rem;
  cursor: pointer;
}

.year-stop input {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  margin: 0;
  opacity: 0;
  cursor: pointer;
}

.year-marker {
  align-self: center;
  width: 12px;
  height: 12px;
  border: 2px solid var(--navy-soft);
  border-radius: 50%;
  background: #fff;
  pointer-events: none;
}

.year-label {
  color: var(--text-muted);
  font-size: var(--font-size-small);
  font-weight: 600;
  font-variant-numeric: tabular-nums;
  letter-spacing: 0;
  pointer-events: none;
}

.year-stop:hover .year-marker {
  border-color: var(--green);
  background: var(--green-selected);
}

.year-stop input:checked ~ .year-marker {
  border-color: var(--green-deep);
  background: var(--green);
  box-shadow: 0 0 0 4px var(--green-selected);
}

.year-stop input:checked ~ .year-label {
  color: var(--green-deep);
  font-weight: 800;
}

.year-stop:has(input:focus-visible) {
  outline: 2px solid var(--green);
  outline-offset: 2px;
  border-radius: 4px;
}
</style>
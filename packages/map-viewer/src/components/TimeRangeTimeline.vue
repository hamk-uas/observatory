<script setup lang="ts">
import { computed, ref, useId, watch } from 'vue';
import { clampRange, formatDate, parseDate, type TimeRange } from '../time-range';

const props = withDefaults(defineProps<{ bounds: TimeRange; locale?: string; fromLabel?: string; throughLabel?: string; invalidDateLabel?: string }>(),
  { locale: 'en', fromLabel: 'From', throughLabel: 'Through', invalidDateLabel: 'Enter a valid date.' });
const range = defineModel<TimeRange>({ required: true });
const id = useId();
const day = 86400000;
const text = ref(['', '']);
const invalid = ref([false, false]);
const span = computed(() => Math.max(1, props.bounds[1] - props.bounds[0]));
const positions = computed(() => range.value.map(value => 100 * (value - props.bounds[0]) / span.value));
const tickCount = computed(() => span.value >= 4 * 365 * day ? 5 : 3);
const tickDate = computed(() => new Intl.DateTimeFormat(props.locale, { timeZone: 'UTC',
  ...(tickCount.value === 5 ? { year: 'numeric' } as const : { month: 'short', day: 'numeric' } as const) }));
const ticks = computed(() => Array.from({ length: tickCount.value }, (_, index) => props.bounds[0] + index * span.value / (tickCount.value - 1)));
function display() {
  text.value = [formatDate(range.value[0], props.locale), formatDate(range.value[1] - 1, props.locale)];
  invalid.value = [false, false];
}
watch([range, () => props.locale], display, { immediate: true });
function update(index: number, value: number) {
  const minimumSpan = Math.min(day, span.value);
  value = index === 0 ? Math.min(value, props.bounds[1] - minimumSpan) : Math.max(value, props.bounds[0] + minimumSpan);
  const next: TimeRange = index === 0 ? [value, Math.max(value + minimumSpan, range.value[1])] : [Math.min(range.value[0], value - minimumSpan), value];
  range.value = clampRange(next, props.bounds);
}
function commit(index: number) {
  const instant = parseDate(text.value[index]!, props.locale);
  invalid.value[index] = instant === undefined;
  if (instant !== undefined) { update(index, instant + (index === 1 ? day : 0)); display(); }
}
function typing(index: number, event: Event) {
  text.value[index] = (event.target as HTMLInputElement).value;
  invalid.value[index] = false;
  const instant = parseDate(text.value[index]!, props.locale);
  if (instant !== undefined) update(index, instant + (index === 1 ? day : 0));
}
</script>

<template>
  <fieldset class="range-timeline map-control" @keydown.stop>
    <div class="timeline-track">
      <div class="range-line" /><div class="range-fill" :style="{ left: `${positions[0]}%`, right: `${100 - positions[1]!}%` }" />
      <input v-for="(label, index) in [fromLabel, throughLabel]" :key="index" class="range-handle" :class="index === 0 ? 'range-start' : 'range-end'" type="range"
        :aria-label="label" :aria-valuetext="formatDate(range[index]! - (index === 1 ? 1 : 0), locale)" :min="bounds[0]" :max="bounds[1]" :step="Math.min(day, span)" :value="range[index]"
        @input="update(index, Number(($event.target as HTMLInputElement).value))" />
    </div>
    <div class="timeline-years" aria-hidden="true"><span v-for="(instant, index) in ticks" :key="index">{{ tickDate.format(instant) }}</span></div>
    <div class="date-fields"><label v-for="(label, index) in [fromLabel, throughLabel]" :key="index">{{ label }} (UTC)
      <input type="text" inputmode="numeric" :value="text[index]" :aria-invalid="invalid[index]" :aria-describedby="invalid[index] ? `${id}-${index}` : undefined"
        :placeholder="formatDate(Date.UTC(2020, 10, 22), locale)" @input="typing(index, $event)" @blur="commit(index)" @keydown.enter.prevent="commit(index)" @keydown.esc.prevent="display" />
      <span v-if="invalid[index]" :id="`${id}-${index}`" role="alert">{{ invalidDateLabel }}</span>
    </label></div>
    <slot name="raster-time" :bounds="bounds" :range="range" />
  </fieldset>
</template>

<style scoped>
.range-timeline { border: 0; padding: 0; margin: 0; min-width: 0; width: 100%; }
.timeline-track { position: relative; height: 40px; margin: 0 12px; }
.range-line, .range-fill { position: absolute; top: 19px; height: 2px; left: 0; right: 0; background: var(--control-ink); }
.range-fill { height: 4px; top: 18px; background: var(--control-active); }
.range-handle { position: absolute; inset: 0 -12px; width: calc(100% + 24px); height: 40px; margin: 0; appearance: none; background: transparent; pointer-events: none; }
.range-handle::-webkit-slider-runnable-track { height: 40px; background: transparent; }
.range-handle::-webkit-slider-thumb { appearance: none; height: 22px; width: 22px; margin-top: 9px; border-radius: 50%; border: 2px solid var(--control-ink); background: var(--control-active); cursor: ew-resize; pointer-events: auto; }
.range-handle::-moz-range-thumb { height: 18px; width: 18px; border-radius: 50%; border: 2px solid var(--control-ink); background: var(--control-active); cursor: ew-resize; pointer-events: auto; }
.range-start { z-index: 2; }
.range-start::-webkit-slider-thumb { transform: translateY(-9px); }
.range-end::-webkit-slider-thumb { transform: translateY(9px); }
.range-start::-moz-range-thumb { transform: translateY(-9px); }
.range-end::-moz-range-thumb { transform: translateY(9px); }
.range-handle:focus-visible { z-index: 3; outline-offset: 4px; }
.timeline-years { display: flex; justify-content: space-between; font-size: 0.75rem; font-weight: 600; padding-bottom: 0.75rem; font-variant-numeric: tabular-nums; }
.date-fields { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.75rem; }
label { display: flex; flex-direction: column; min-width: 0; gap: 0.4rem; font-size: 0.75rem; }
input[type='text'] { min-width: 0; width: 100%; box-sizing: border-box; color: var(--control-active); background: rgb(2 6 21 / 35%); border: 1px solid currentColor; border-radius: 4px; padding: 0.4rem; font: inherit; font-size: 0.875rem; }
[role='alert'] { max-width: 100%; overflow-wrap: anywhere; }
</style>
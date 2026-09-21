<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { ChevronDown, RotateCw } from '@lucide/vue';
import { messages } from '../i18n';
import { useClampedText } from '../clamped-text';
import type { ObservationSeriesState, ObservationVariableSeries } from '../viewer/observations';

const props = defineProps<{ series: ObservationSeriesState; variable: ObservationVariableSeries; siteName: string }>();
const emit = defineEmits<{ retry: [] }>();
const titleId = useId();
const descriptionId = useId();
const descriptionText = computed(() => {
  const siteKey = props.siteName as keyof typeof messages.observation.siteNotes;
  const siteNote = messages.observation.siteNotes[siteKey] ?? 'The selected site contributes a local perspective to the national observation network.';
  return `${messages.observation.description} ${siteNote} ${messages.observation.placeholderNote}`;
});
const {
  element: descriptionElement,
  toggle: descriptionToggle,
  expanded: descriptionExpanded,
  clamps: descriptionClamps,
} = useClampedText(descriptionText);
const hovered = ref<number>();
const values = computed(() => props.variable.points.map(point => point.value).filter(Number.isFinite));
const range = computed(() => {
  const minimum = values.value.length ? Math.floor(Math.min(...values.value) / 100) * 100 : 0;
  const maximum = values.value.length ? Math.ceil(Math.max(...values.value) / 100) * 100 : 100;
  return [minimum, Math.max(minimum + 100, maximum)] as const;
});
const yTicks = computed(() => {
  const [minimum, maximum] = range.value;
  return Array.from({ length: Math.floor((maximum - minimum) / 100) + 1 }, (_, index) => minimum + index * 100);
});
const dateValue = (date: string) => Date.parse(`${date}T00:00:00Z`);
const xDomain = computed(() => {
  const dates = props.variable.points.map(point => dateValue(point.date)).filter(Number.isFinite);
  return [dates[0] ?? 0, dates.at(-1) ?? 1] as const;
});
const xPosition = (date: string) => {
  const [start, end] = xDomain.value;
  return 56 + (dateValue(date) - start) * 624 / Math.max(1, end - start);
};
const points = computed(() => props.variable.points.map(point => {
  const [minimum, maximum] = range.value;
  return { ...point, x: xPosition(point.date), y: 18 + (maximum - point.value) * 222 / Math.max(1, maximum - minimum) };
}));
const xTicks = computed(() => {
  const [start, end] = xDomain.value;
  if (!start || !end) return [];
  const ticks: { date: string; label: string; x: number }[] = [];
  const startDate = new Date(start);
  const date = new Date(Date.UTC(startDate.getUTCFullYear(), 0, 1));
  if (date.getTime() < start) date.setUTCFullYear(date.getUTCFullYear() + 1);
  while (date.getTime() <= end) {
    const isoDate = date.toISOString().slice(0, 10);
    ticks.push({ date: isoDate, label: String(date.getUTCFullYear()), x: xPosition(isoDate) });
    date.setUTCFullYear(date.getUTCFullYear() + 1);
  }
  return ticks;
});
const path = computed(() => points.value.map((point, index) => `${index ? 'L' : 'M'}${point.x.toFixed(2)},${point.y.toFixed(2)}`).join(' '));
const active = computed(() => hovered.value === undefined ? points.value.at(-1) : points.value[hovered.value]);
const formatter = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
</script>

<template>
  <section class="daily-chart" :aria-labelledby="titleId" :aria-busy="series.status === 'loading'">
    <header><div><h2 :id="titleId">Daily {{ variable.label }} · {{ siteName }}</h2><span>{{ variable.unit }}</span></div><output v-if="active"><strong>{{ active.date }}</strong><span>{{ formatter.format(active.value) }} {{ variable.unit }}</span></output></header>
    <p v-if="series.status === 'error'" role="alert">
      {{ series.error.includes('ICOS') ? 'Pallas data requires ICOS Carbon Portal sign-in before it can be downloaded.' : 'Observation data could not be loaded.' }}
      <a v-if="series.sourceHref" :href="series.sourceHref" target="_blank" rel="noreferrer">Open ICOS data access</a>
      <button type="button" title="Retry" aria-label="Retry" @click="emit('retry')"><RotateCw :size="18" /></button>
    </p>
    <p v-else-if="series.status !== 'ready'" role="status">Loading daily observations...</p>
    <svg v-else viewBox="0 0 704 296" :aria-labelledby="titleId" :aria-describedby="descriptionId" @pointerleave="hovered = undefined">
      <g v-for="tick in yTicks" :key="tick" class="axis" aria-hidden="true">
        <line x1="56" x2="680" :y1="18 + (range[1] - tick) * 222 / Math.max(1, range[1] - range[0])" :y2="18 + (range[1] - tick) * 222 / Math.max(1, range[1] - range[0])" />
        <text x="48" :y="22 + (range[1] - tick) * 222 / Math.max(1, range[1] - range[0])" text-anchor="end">{{ tick }}</text>
      </g>
      <line x1="56" x2="680" y1="240" y2="240" class="axis zero" />
      <path :d="path" class="line" />
      <circle v-if="active" :cx="active.x" :cy="active.y" r="4" class="active" />
      <rect v-for="(point, index) in points" :key="point.date" class="hit-area" :x="point.x - 624 / Math.max(1, points.length) / 2" y="10" :width="624 / Math.max(1, points.length)" height="240" @pointerenter="hovered = index"><title>{{ point.date }}: {{ formatter.format(point.value) }} {{ variable.unit }}</title></rect>
      <g v-for="tick in xTicks" :key="tick.date" class="x-tick" aria-hidden="true">
        <line :x1="tick.x" :x2="tick.x" y1="240" y2="246" />
        <text :x="tick.x" y="268" text-anchor="middle">{{ tick.label }}</text>
      </g>
    </svg>
    <p :id="descriptionId" ref="descriptionElement" class="chart-description" :class="{ 'is-clamped': descriptionClamps && !descriptionExpanded }">{{ descriptionText }}</p>
    <button v-if="descriptionClamps" ref="descriptionToggle" class="description-toggle" type="button" :aria-expanded="descriptionExpanded" :aria-controls="descriptionId" @click="descriptionExpanded = !descriptionExpanded">
      {{ descriptionExpanded ? messages.browser.showLess : messages.browser.showMore }}<ChevronDown :size="14" :class="{ rotated: descriptionExpanded }" aria-hidden="true" />
    </button>
  </section>
</template>

<style scoped>
.daily-chart { container-type: inline-size; max-width: 64rem; margin: 0 auto; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: var(--shadow-card); }
header { display: flex; justify-content: space-between; gap: 1rem; min-height: 4rem; padding: 1rem 1.25rem 0; } h2 { margin: 0; color: var(--heading); font-size: 1rem; } header span, output { color: var(--text-muted); font-size: 0.8125rem; } output { display: flex; flex-direction: column; text-align: right; font-variant-numeric: tabular-nums; } p { min-height: 14rem; padding: 1rem 1.25rem; } svg { display: block; width: 100%; padding: 0 1.25rem 1rem; overflow: visible; } .axis { stroke: var(--border); vector-effect: non-scaling-stroke; } .axis.zero { stroke: var(--text-muted); } .x-tick line { stroke: var(--border); vector-effect: non-scaling-stroke; } .line { fill: none; stroke: #2166ac; stroke-width: 2; vector-effect: non-scaling-stroke; } .active { fill: #2166ac; stroke: var(--surface-raised); stroke-width: 2; vector-effect: non-scaling-stroke; } .hit-area { fill: transparent; } text { fill: var(--text-muted); font-size: 11px; font-family: inherit; } .chart-description { min-height: 0; margin: 0.75rem 1rem 0; padding: 0; color: var(--text-muted); font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; } .chart-description.is-clamped { display: -webkit-box; line-clamp: 3; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; } .description-toggle { display: inline-flex; align-items: center; gap: 0.35rem; width: auto; height: auto; margin: 0 1rem 1rem; padding: 0.4rem 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 0.8125rem; font-weight: 700; } .description-toggle:hover { text-decoration: underline; } .description-toggle svg { flex-shrink: 0; width: 14px; height: 14px; min-height: 0; } .description-toggle .rotated { transform: rotate(180deg); } button { display: inline-grid; place-items: center; width: 2.5rem; height: 2.5rem; border: 1px solid var(--border); background: transparent; color: var(--text); border-radius: 4px; vertical-align: middle; cursor: pointer; }
@container (max-width: 40rem) { header { min-height: 4.5rem; } h2 { font-size: 0.875rem; } svg { min-height: 12rem; } text { font-size: 14px; } }
</style>
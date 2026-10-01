<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { ChevronDown, ChevronRight, RotateCw } from '@lucide/vue';
import { locale, messages } from '../i18n';
import { createNumberFormatter } from '@observatory/map-viewer/number-format';
import { useClampedText } from '../clamped-text';
import CatalogMarkdown from './CatalogMarkdown.vue';
import type { AnnualSeriesState } from '../viewer/useAnnualCO2Series';
import { createTimeAxis, parseUTC } from '@observatory/data/temporal';

const props = defineProps<{ series: AnnualSeriesState; description?: string }>();
const selectedDate = defineModel<string>({ required: true });
const emit = defineEmits<{ retry: [] }>();
const titleId = useId();
const contentId = useId();
const expanded = ref(true);
const descriptionId = useId();
const descriptionText = computed(() => props.description ?? messages.chart.description);
const {
  element: descriptionElement,
  toggle: descriptionToggle,
  expanded: descriptionExpanded,
  clamps: descriptionClamps,
} = useClampedText(descriptionText);
const hovered = ref<number>();
const selectedYear = computed(() => new Date(selectedDate.value).getUTCFullYear());
const formatter = createNumberFormatter(locale, { maximumFractionDigits: 2 });
const limit = computed(() => {
  const maximum = Math.max(1, ...props.series.values.filter(Number.isFinite).map(Math.abs));
  const step = 10 ** Math.floor(Math.log10(maximum));
  return Math.ceil(maximum / step) * step;
});
const points = computed(() => {
  const axis = createTimeAxis(props.series.years.map(year => parseUTC(`${String(year).padStart(4, '0')}-01-01T00:00:00Z`)),
    { integration: { start: {}, end: { years: 1 } } });
  const bounds = axis.bounds!;
  const start = bounds.start[0] ?? 0;
  const span = (bounds.end.at(-1) ?? 1) - start;
  return props.series.years.map((year, index) => {
    const left = 64 + (bounds.start[index]! - start) / span * 616;
    const right = 64 + (bounds.end[index]! - start) / span * 616;
    return { year, value: props.series.values[index], left, width: right - left, x: (left + right) / 2 };
  });
});
const active = computed(() => points.value.find(point => point.year === (hovered.value ?? selectedYear.value)));
const format = (value: number | undefined) => Number.isFinite(value) ? formatter.format(value!) : messages.chart.missing;
const ordinate = (value: number) => 140 - value / limit.value * 110;
function select(year: number) { selectedDate.value = new Date(Date.UTC(year, 0, 1)).toISOString(); }
function navigate(event: KeyboardEvent, index: number) {
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? points.value.length - 1
    : event.key === 'ArrowLeft' ? Math.max(0, index - 1) : event.key === 'ArrowRight' ? Math.min(points.value.length - 1, index + 1) : undefined;
  if (next === undefined) return;
  event.preventDefault();
  select(points.value[next]!.year);
  (event.currentTarget as Element).parentElement?.querySelectorAll<SVGElement>('[role="button"]')[next]?.focus();
}
</script>

<template>
  <section class="annual-chart" :aria-labelledby="titleId" :aria-busy="series.status === 'loading'">
    <div class="chart-inner">
      <header>
        <div><h2 :id="titleId"><button class="chart-toggle" type="button" :aria-expanded="expanded" :aria-controls="contentId" @click="expanded = !expanded">{{ messages.chart.title }}<ChevronRight :size="18" :class="{ expanded }" aria-hidden="true" /></button></h2><span v-show="expanded" class="chart-unit">Mt CO₂/a</span></div>
        <output v-if="series.status === 'ready' && active" v-show="expanded"><strong>{{ active.year }}</strong><span>{{ format(active.value) }} Mt CO₂/a</span></output>
      </header>
      <div v-show="expanded" :id="contentId" class="chart-content">
      <div class="chart-body">
        <p v-if="series.status === 'error'" role="alert">{{ messages.chart.error }} <button type="button" :title="messages.browser.retry" :aria-label="messages.browser.retry" @click="emit('retry')"><RotateCw :size="18" /></button></p>
        <p v-else-if="series.status !== 'ready'" role="status">{{ messages.chart.loading }}</p>
        <svg v-else viewBox="0 0 704 296" :aria-labelledby="titleId" :aria-describedby="descriptionId" @pointerleave="hovered = undefined">
          <g v-for="tick in [-1, -0.5, 0, 0.5, 1]" :key="tick" class="axis" aria-hidden="true">
            <line x1="64" x2="680" :y1="ordinate(tick * limit)" :y2="ordinate(tick * limit)" :class="{ zero: tick === 0 }" />
            <text x="54" :y="ordinate(tick * limit) + 4" text-anchor="end">{{ formatter.format(tick * limit) }}</text>
          </g>
          <g v-for="(point, index) in points" :key="point.year" role="button" :tabindex="point.year === selectedYear ? 0 : -1"
            :aria-label="`${point.year}: ${format(point.value)} Mt CO₂/a`" :aria-pressed="point.year === selectedYear"
            :class="['year-point', { selected: point.year === selectedYear }]"
            @click="select(point.year)" @keydown.enter.prevent="select(point.year)" @keydown.space.prevent="select(point.year)"
            @keydown="navigate($event, index)" @pointerenter="hovered = point.year" @focus="hovered = point.year" @blur="hovered = undefined">
            <title>{{ point.year }}: {{ format(point.value) }} Mt CO₂/a</title>
            <rect class="hit-area" :x="point.left" y="12" :width="point.width" height="278" />
            <rect v-if="Number.isFinite(point.value)" :x="point.left" :y="Math.min(140, ordinate(point.value!))" :width="point.width" :height="Math.max(1, Math.abs(ordinate(point.value!) - 140))" :fill="point.value! < 0 ? '#2166ac' : '#b2182b'" class="bar" />
            <text v-else :x="point.x" y="144" text-anchor="middle">–</text>
            <text :x="point.x" y="278" text-anchor="middle" class="year-label" :class="{ alternate: index % 2 === 1 && index !== points.length - 1 }">{{ point.year }}</text>
            <circle v-if="point.year === selectedYear" :cx="point.x" cy="289" r="3" />
          </g>
        </svg>
      </div>
      <div :id="descriptionId" ref="descriptionElement" class="chart-description" :class="{ 'is-clamped': descriptionClamps && !descriptionExpanded }"><CatalogMarkdown :text="descriptionText" /></div>
      <button v-if="descriptionClamps" ref="descriptionToggle" class="description-toggle" type="button" :aria-expanded="descriptionExpanded" :aria-controls="descriptionId" @click="descriptionExpanded = !descriptionExpanded">
        {{ descriptionExpanded ? messages.browser.showLess : messages.browser.showMore }}<ChevronDown :size="14" :class="{ rotated: descriptionExpanded }" aria-hidden="true" />
      </button>
      </div>
    </div>
  </section>
</template>

<style scoped>
.annual-chart { container-type: inline-size; max-width: 64rem; margin: 0 auto; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 2px 6px rgb(0 0 0 / 25%), 0 8px 24px rgb(0 0 0 / 35%); }
@media (prefers-color-scheme: dark) {
  .annual-chart { box-shadow: 0 4px 12px rgb(0 0 0 / 50%), 0 16px 40px rgb(0 0 0 / 60%); }
}
.chart-inner { max-width: 64rem; margin: auto; padding: 1rem 1.25rem 1.5rem; }
header { display: flex; align-items: start; justify-content: space-between; gap: 1rem; min-height: 4rem; }
h2 { margin: 0; color: var(--heading); font-size: 1rem; line-height: 1.4; }
.chart-unit { font-size: 0.75rem; color: var(--text-muted); }
output { display: flex; flex-direction: column; text-align: right; font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
.chart-body { min-height: 16rem; }
.chart-description { margin: 1rem 0 0; color: var(--text-muted); font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
.chart-description.is-clamped { display: -webkit-box; line-clamp: 3; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
.description-toggle { display: inline-flex; align-items: center; gap: 0.35rem; width: auto; height: auto; padding: 0.4rem 0; border: 0; background: none; color: var(--accent); font: inherit; font-size: 0.8125rem; font-weight: 700; }
.description-toggle:hover { text-decoration: underline; }
.description-toggle svg { flex-shrink: 0; width: 14px; height: 14px; min-height: 0; }
.description-toggle .rotated { transform: rotate(180deg); }
svg { display: block; width: 100%; overflow: visible; }
text { fill: var(--text-muted); font-size: 12px; font-family: inherit; }
.axis line { stroke: var(--border); vector-effect: non-scaling-stroke; }
.axis .zero { stroke: var(--text-muted); }
.hit-area { fill: transparent; }
.year-point { cursor: pointer; outline: none; }
.year-point:hover .hit-area, .year-point:focus-visible .hit-area { fill: var(--navy-tint); }
.selected .bar { stroke: var(--text); stroke-width: 2; vector-effect: non-scaling-stroke; }
.selected text { fill: var(--text); font-weight: 700; }
circle { fill: var(--text); }
button { display: inline-grid; place-items: center; width: 2.5rem; height: 2.5rem; background: transparent; color: var(--text); border: 1px solid var(--border); border-radius: 4px; cursor: pointer; vertical-align: middle; }
.chart-toggle { display: inline-flex; align-items: center; gap: 0.35rem; width: auto; height: auto; min-height: 2.25rem; max-width: 100%; padding: 0; border: 0; color: inherit; font: inherit; text-align: left; overflow-wrap: anywhere; }
.chart-toggle svg { flex: none; width: 18px; height: 18px; min-height: 0; }
.chart-toggle .expanded { transform: rotate(90deg); }
.annual-chart:has(.chart-toggle[aria-expanded="false"]) header { min-height: 0; }
@container (max-width: 40rem) {
  .chart-inner { padding-inline: 0.75rem; }
  h2 { font-size: 0.875rem; }
  header { min-height: 4.5rem; }
  .chart-body { min-height: 12rem; }
  svg { min-height: 12rem; }
  text { font-size: 20px; }
  .year-label.alternate { visibility: hidden; }
  .selected .year-label { visibility: visible; }
}
</style>
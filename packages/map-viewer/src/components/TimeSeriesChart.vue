<script setup lang="ts">
import { computed, onBeforeUnmount, ref, useId, watch } from 'vue';
import { ChevronRight, Download, Maximize2 } from '@lucide/vue';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { ChunkVariable } from '@observatory/data/ndarray';
import type { SeriesChunk } from '../viewer/useFeatureViewer';
import type { ChartLayer } from '../viewer/layers';
import { alignLayerSamples, layerColor } from '../viewer/series-data';
import DescriptionText from './DescriptionText.vue';
import { clampRange, type TimeRange } from '../time-range';

const props = withDefaults(defineProps<{ variable: ChunkVariable; chunks: readonly SeriesChunk[]; series?: readonly ChartLayer[]; bounds: TimeRange; locale?: string; more?: string; less?: string }>(), { locale: 'en' });
const range = defineModel<TimeRange>('range', { required: true });
const cursorTime = defineModel<number | undefined>('cursorTime');
const expanded = ref(true);
const contentId = useId();
const host = ref<HTMLDivElement>();
const cursor = ref<number>();
let plot: uPlot | undefined;
let resize: ResizeObserver | undefined;
let updating = false;
let renderedSeries = '';
const theme = window.matchMedia('(prefers-color-scheme: dark)');
const dark = ref(theme.matches);
const tracks = computed<readonly ChartLayer[]>(() => props.series ?? [{ id: props.variable.name, featureId: '', variable: props.variable.name, definition: props.variable, sourceTitle: '', chunks: props.chunks, order: 0 }]);
const trackUnit = (track: ChartLayer) => String(track.definition.metadata?.unit ?? track.definition.metadata?.units ?? '');
const scaleKey = (track: ChartLayer) => trackUnit(track) || `unknown:${track.id}`;
const seriesKey = computed(() => JSON.stringify(tracks.value.map(track => [track.id, scaleKey(track)])));
const units = computed(() => [...new Map(tracks.value.map(track => [scaleKey(track), trackUnit(track)])).entries()]);
const unit = computed(() => units.value.map(([, label]) => label || 'Unit not specified').join(' / '));
const heading = computed(() => tracks.value.length > 1 ? String(props.variable.metadata?.['cf:standard_name'] ?? tracks.value.map(track => track.variable).join(', ')) : props.variable.name);
const title = computed(() => String(props.variable.metadata?.description ?? heading.value));
const number = computed(() => new Intl.NumberFormat(props.locale, { maximumSignificantDigits: 6 }));
const date = computed(() => new Intl.DateTimeFormat(props.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }));
const axisDate = computed(() => new Intl.DateTimeFormat(props.locale, { timeZone: 'UTC',
  ...(range.value[1] - range.value[0] > 366 * 86400000 ? { year: 'numeric', month: 'short' } as const
    : range.value[1] - range.value[0] > 2 * 86400000 ? { month: 'short', day: 'numeric' } as const
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } as const) }));
const samples = computed(() => alignLayerSamples(tracks.value));
const plotData = computed<uPlot.AlignedData>(() => [samples.value.time, ...samples.value.series.map(series => series.values)]);
const active = computed(() => cursor.value === undefined ? undefined : {
  time: samples.value.time[cursor.value], series: samples.value.series.map(series => ({ value: series.values[cursor.value!], quality: series.quality[cursor.value!] })),
});
function resetZoom() {
  range.value = props.bounds;
}
function updateRange() {
  if (!plot) return;
  updating = true;
  plot.batch((current: uPlot) => current.setScale('x', { min: range.value[0] / 1000, max: range.value[1] / 1000 }));
  updating = false;
  updateCursor();
}
function updateCursor() {
  if (!plot) return;
  const instant = cursorTime.value;
  if (instant === undefined || instant < range.value[0] || instant > range.value[1]) {
    cursor.value = undefined; plot.setCursor({ left: -10, top: -10 }, false); return;
  }
  const index = plot.valToIdx(instant / 1000);
  cursor.value = index;
  const value = samples.value.series[0]?.values[index];
  plot.setCursor({ left: plot.valToPos(instant / 1000, 'x'), top: value == null ? 0 : plot.valToPos(value, scaleKey(tracks.value[0]!)) }, false);
}
function draw() {
  if (!host.value) return;
  dark.value = theme.matches;
  plot?.destroy();
  const style = getComputedStyle(host.value);
  const ink = style.getPropertyValue('--text-muted').trim() || '#555';
  const grid = style.getPropertyValue('--border').trim() || '#ddd';
  renderedSeries = seriesKey.value;
  updating = true;
  plot = new uPlot({ width: Math.max(240, host.value.clientWidth), height: 260, padding: [12, 12, 0, 0],
    tzDate: seconds => uPlot.tzDate(new Date(seconds * 1000), 'UTC'),
    scales: { x: { time: true, auto: false, min: range.value[0] / 1000, max: range.value[1] / 1000 }, ...Object.fromEntries(units.value.map(([key]) => [key, { auto: true }])) },
    axes: [{ stroke: ink, grid: { stroke: grid }, font: `12px ${style.fontFamily}`, values: (_plot, ticks) => ticks.map(value => axisDate.value.format(value * 1000)) },
      ...units.value.map(([key, label], index): uPlot.Axis => ({ scale: key, label: units.value.length > 1 ? label || 'Unknown unit' : undefined, side: index % 2 ? 1 : 3, stroke: ink, grid: { show: index === 0, stroke: grid }, size: 56, font: `12px ${style.fontFamily}`, values: (_plot, ticks) => ticks.map(value => number.value.format(value)) }))],
    series: [{}, ...tracks.value.map(track => ({ label: `${track.sourceTitle}: ${track.variable}`, scale: scaleKey(track), stroke: layerColor(track.id, theme.matches), width: 1.5, spanGaps: false, points: { show: false } }))],
    legend: { show: false }, cursor: { drag: { x: true, y: false } },
    hooks: {
      setCursor: [current => {
        if (updating) return;
        cursor.value = current.cursor.idx ?? undefined;
        cursorTime.value = current.cursor.left == null || current.cursor.left < 0 ? undefined : current.posToVal(current.cursor.left, 'x') * 1000;
      }],
      setScale: [(current, key) => {
        if (updating || key !== 'x' || !samples.value.time.length) return;
        const { min, max } = current.scales.x!;
        if (min !== undefined && max !== undefined) {
          const next = clampRange([min * 1000, max * 1000], props.bounds);
          if (Math.abs(next[0] - range.value[0]) > 1 || Math.abs(next[1] - range.value[1]) > 1) range.value = next;
        }
      }],
    },
  }, plotData.value, host.value);
  updating = false;
  updateRange();
}
watch(host, element => {
  resize?.disconnect();
  if (!element) return;
  draw();
  resize = new ResizeObserver(() => { if (element.clientWidth > 0) plot?.setSize({ width: element.clientWidth, height: 260 }); });
  resize.observe(element);
}, { flush: 'post' });
watch([plotData, seriesKey], ([value, key]) => {
  if (key !== renderedSeries) { draw(); return; }
  updating = true;
  plot?.setData(value, false);
  updating = false;
  updateRange();
});
watch(range, updateRange);
watch(cursorTime, updateCursor);
watch(() => props.locale, draw);
theme.addEventListener('change', draw);
onBeforeUnmount(() => { theme.removeEventListener('change', draw); resize?.disconnect(); plot?.destroy(); });
function download() {
  const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
  const columns = tracks.value.map((track, index) => ({ track, data: samples.value.series[index]!, names: [...new Set(samples.value.series[index]!.quality.flatMap(value => Object.keys(value)))] }));
  const label = (track: ChartLayer, name: string) => tracks.value.length > 1 ? `${track.id}:${track.sourceTitle}:${name}` : name;
  const rows = [[quote('time'), ...columns.flatMap(({ track, names }) => [label(track, track.variable), ...names.map(name => label(track, name))].map(quote))].join(','),
    ...samples.value.time.map((instant, index) => [new Date(instant * 1000).toISOString(), ...columns.flatMap(({ data, names }) => [data.values[index] ?? '', ...names.map(name => data.quality[index]?.[name] ?? '')])].join(','))];
  const url = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${props.variable.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
</script>

<template>
  <section class="series-chart" :aria-label="title" :data-range-start="range[0]" :data-range-end="range[1]" :data-cursor-time="cursorTime">
    <header><div><h2 :title="title"><button class="chart-toggle" type="button" :aria-expanded="expanded" :aria-controls="contentId" @click="expanded = !expanded">{{ heading }}<ChevronRight :size="18" :class="{ expanded }" aria-hidden="true" /></button></h2><span v-show="expanded">{{ unit }}</span></div>
      <div class="chart-actions"><button type="button" title="Reset zoom" aria-label="Reset zoom" @click="resetZoom"><Maximize2 :size="18" /></button><button type="button" title="Download loaded samples" aria-label="Download loaded samples" :disabled="!samples.time.length" @click="download"><Download :size="18" /></button></div>
    </header>
    <div v-show="expanded" :id="contentId" class="chart-content">
    <div ref="host" class="plot" role="img" :aria-label="`${heading}, ${samples.time.length} samples, UTC`" />
    <ul class="series-legend"><li v-for="track in tracks" :key="track.id"><span class="series-swatch" :style="{ background: layerColor(track.id, dark) }" aria-hidden="true" /><span>{{ track.sourceTitle || track.featureId || track.variable }}<template v-if="tracks.length > 1">: {{ track.variable }} ({{ trackUnit(track) || 'Unit not specified' }})</template></span></li></ul>
    <output><template v-if="active?.time !== undefined"><time>{{ date.format(active.time * 1000) }} UTC</time><template v-for="(series, index) in active.series" :key="tracks[index]!.id"><strong><template v-if="tracks.length > 1">{{ tracks[index]!.sourceTitle }}: {{ tracks[index]!.variable }} </template>{{ series.value == null ? 'NaN' : number.format(series.value) }} {{ trackUnit(tracks[index]!) }}</strong><span v-for="(value, name) in series.quality" :key="name">{{ name }}: {{ value == null ? 'NaN' : number.format(value) }}</span></template></template><span v-else>UTC · {{ samples.time.length.toLocaleString(locale) }} samples</span></output>
    <DescriptionText :text="typeof variable.metadata?.description === 'string' ? variable.metadata.description : undefined" :more="more" :less="less" />
    </div>
  </section>
</template>

<style scoped>
.series-chart { container-type: inline-size; width: 100%; min-width: 0; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 2px 6px rgb(0 0 0 / 25%), 0 8px 24px rgb(0 0 0 / 35%); padding: 1rem 0.75rem; box-sizing: border-box; }
header { display: flex; justify-content: space-between; gap: 0.75rem; padding: 0 0.25rem; }
header > div:first-child { min-width: 0; }
h2 { margin: 0; font-size: 1rem; color: var(--heading); overflow-wrap: anywhere; }
header span { color: var(--text-muted); font-size: 0.75rem; }
.chart-actions { display: flex; gap: 0.25rem; flex-shrink: 0; }
.series-legend { display: flex; flex-wrap: wrap; gap: 0.4rem 1rem; margin: 0.75rem 0 0; padding: 0; list-style: none; font-size: 0.75rem; overflow-wrap: anywhere; }
.series-legend li { display: flex; align-items: baseline; gap: 0.4rem; min-width: 0; max-width: 100%; }
.series-legend li > span:last-child { min-width: 0; }
.series-swatch { display: inline-block; flex: none; width: 0.75rem; height: 0.2rem; }
button { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
.chart-toggle { display: inline-flex; align-items: center; gap: 0.35rem; width: auto; height: auto; min-height: 2.25rem; max-width: 100%; padding: 0; border: 0; color: inherit; font: inherit; text-align: left; overflow-wrap: anywhere; }
.chart-toggle svg { flex: none; }
.chart-toggle .expanded { transform: rotate(90deg); }
.plot { height: 260px; min-width: 0; margin-top: 0.75rem; overflow: hidden; }
output { min-height: 2.5rem; display: flex; flex-wrap: wrap; gap: 0.2rem 0.75rem; padding: 0.5rem 0.25rem 0; font-size: 0.75rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
output span { color: var(--text-muted); }
</style>
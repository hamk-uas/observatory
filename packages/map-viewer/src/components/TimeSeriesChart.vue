<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Download, Maximize2 } from '@lucide/vue';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { ChunkVariable } from '@observatory/data/ndarray';
import type { SeriesChunk } from '../viewer/useFeatureViewer';
import DescriptionText from './DescriptionText.vue';
import { clampRange, type TimeRange } from '../time-range';

const props = withDefaults(defineProps<{ variable: ChunkVariable; chunks: readonly SeriesChunk[]; bounds: TimeRange; locale?: string; more?: string; less?: string }>(), { locale: 'en' });
const range = defineModel<TimeRange>('range', { required: true });
const cursorTime = defineModel<number | undefined>('cursorTime');
const host = ref<HTMLDivElement>();
const cursor = ref<number>();
let plot: uPlot | undefined;
let resize: ResizeObserver | undefined;
let updating = false;
const theme = window.matchMedia('(prefers-color-scheme: dark)');
const unit = computed(() => String(props.variable.metadata?.unit ?? props.variable.metadata?.units ?? ''));
const title = computed(() => String(props.variable.metadata?.description ?? props.variable.name));
const number = computed(() => new Intl.NumberFormat(props.locale, { maximumSignificantDigits: 6 }));
const date = computed(() => new Intl.DateTimeFormat(props.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }));
const axisDate = computed(() => new Intl.DateTimeFormat(props.locale, { timeZone: 'UTC',
  ...(range.value[1] - range.value[0] > 366 * 86400000 ? { year: 'numeric', month: 'short' } as const
    : range.value[1] - range.value[0] > 2 * 86400000 ? { month: 'short', day: 'numeric' } as const
      : { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' } as const) }));
const samples = computed(() => {
  const time: number[] = [];
  const values: (number | null)[] = [];
  const quality: Record<string, number | null>[] = [];
  let previousEnd: number | undefined;
  for (const chunk of props.chunks) {
    const data = chunk.values.get(props.variable.name);
    if (!data) continue;
    if (previousEnd !== undefined && previousEnd < chunk.start) {
      time.push(previousEnd / 1000); values.push(null); quality.push({});
    }
    const related = chunk.related.get(props.variable.name) ?? [];
    for (let index = 0; index < chunk.time.length; index++) {
      time.push(chunk.time[index]! / 1000);
      values.push(Number.isFinite(data[index]) ? data[index]! : null);
      quality.push(Object.fromEntries(related.map(name => {
        const value = chunk.values.get(name)?.[index];
        return [name, Number.isFinite(value) ? value! : null];
      })));
    }
    previousEnd = chunk.end;
  }
  return { time, values, quality };
});
const active = computed(() => cursor.value === undefined ? undefined : {
  time: samples.value.time[cursor.value], value: samples.value.values[cursor.value], quality: samples.value.quality[cursor.value],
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
  const value = samples.value.values[index];
  plot.setCursor({ left: plot.valToPos(instant / 1000, 'x'), top: value == null ? 0 : plot.valToPos(value, 'y') }, false);
}
function draw() {
  if (!host.value) return;
  plot?.destroy();
  const style = getComputedStyle(host.value);
  const ink = style.getPropertyValue('--text-muted').trim() || '#555';
  const grid = style.getPropertyValue('--border').trim() || '#ddd';
  updating = true;
  plot = new uPlot({ width: Math.max(240, host.value.clientWidth), height: 260, padding: [12, 12, 0, 0],
    tzDate: seconds => uPlot.tzDate(new Date(seconds * 1000), 'UTC'),
    scales: { x: { time: true, auto: false, min: range.value[0] / 1000, max: range.value[1] / 1000 }, y: { auto: true } },
    axes: [{ stroke: ink, grid: { stroke: grid }, font: `12px ${style.fontFamily}`, values: (_plot, ticks) => ticks.map(value => axisDate.value.format(value * 1000)) },
      { stroke: ink, grid: { stroke: grid }, size: 64, font: `12px ${style.fontFamily}`, values: (_plot, ticks) => ticks.map(value => number.value.format(value)) }],
    series: [{}, { label: props.variable.name, stroke: theme.matches ? '#90c8ff' : '#2166ac', width: 1.5, spanGaps: false, points: { show: false } }],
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
  }, [samples.value.time, samples.value.values], host.value);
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
watch(samples, value => {
  updating = true;
  plot?.setData([value.time, value.values], false);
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
  const names = [...new Set(samples.value.quality.flatMap(value => Object.keys(value)))];
  const rows = [[quote('time'), quote(props.variable.name), ...names.map(quote)].join(','),
    ...samples.value.time.map((instant, index) => [new Date(instant * 1000).toISOString(), samples.value.values[index] ?? '', ...names.map(name => samples.value.quality[index]?.[name] ?? '')].join(','))];
  const url = URL.createObjectURL(new Blob([rows.join('\r\n')], { type: 'text/csv;charset=utf-8' }));
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${props.variable.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
</script>

<template>
  <section class="series-chart" :aria-label="title" :data-range-start="range[0]" :data-range-end="range[1]" :data-cursor-time="cursorTime">
    <header><div><h2 :title="title">{{ variable.name }}</h2><span>{{ unit || 'Unit not specified' }}</span></div>
      <div class="chart-actions"><button type="button" title="Reset zoom" aria-label="Reset zoom" @click="resetZoom"><Maximize2 :size="18" /></button><button type="button" title="Download loaded samples" aria-label="Download loaded samples" :disabled="!samples.time.length" @click="download"><Download :size="18" /></button></div>
    </header>
    <div ref="host" class="plot" role="img" :aria-label="`${variable.name}, ${samples.time.length} samples, UTC`" />
    <output><template v-if="active?.time !== undefined"><time>{{ date.format(active.time * 1000) }} UTC</time><strong>{{ active.value == null ? 'NaN' : number.format(active.value) }} {{ unit }}</strong><span v-for="(value, name) in active.quality" :key="name">{{ name }}: {{ value == null ? 'NaN' : number.format(value) }}</span></template><span v-else>UTC · {{ samples.time.length.toLocaleString(locale) }} samples</span></output>
    <DescriptionText :text="typeof variable.metadata?.description === 'string' ? variable.metadata.description : undefined" :more="more" :less="less" />
  </section>
</template>

<style scoped>
.series-chart { container-type: inline-size; width: 100%; min-width: 0; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 2px 6px rgb(0 0 0 / 25%), 0 8px 24px rgb(0 0 0 / 35%); padding: 1rem 0.75rem; box-sizing: border-box; }
header { display: flex; justify-content: space-between; gap: 0.75rem; padding: 0 0.25rem; }
header > div:first-child { min-width: 0; }
h2 { margin: 0; font-size: 1rem; color: var(--heading); overflow-wrap: anywhere; }
header span { color: var(--text-muted); font-size: 0.75rem; }
.chart-actions { display: flex; gap: 0.25rem; flex-shrink: 0; }
button { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
.plot { height: 260px; min-width: 0; margin-top: 0.75rem; overflow: hidden; }
output { min-height: 2.5rem; display: flex; flex-wrap: wrap; gap: 0.2rem 0.75rem; padding: 0.5rem 0.25rem 0; font-size: 0.75rem; font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
output span { color: var(--text-muted); }
</style>
<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Download, Maximize2 } from '@lucide/vue';
import uPlot from 'uplot';
import 'uplot/dist/uPlot.min.css';
import type { ChunkVariable } from '@observatory/data/ndarray';
import type { SeriesChunk } from '../viewer/useFeatureViewer';
import { locale } from '../i18n';

const props = defineProps<{ variable: ChunkVariable; chunks: readonly SeriesChunk[]; start: string; end: string }>();
const host = ref<HTMLDivElement>();
const cursor = ref<number>();
let plot: uPlot | undefined;
let resize: ResizeObserver | undefined;
const theme = window.matchMedia('(prefers-color-scheme: dark)');
const unit = computed(() => String(props.variable.metadata?.unit ?? props.variable.metadata?.units ?? ''));
const title = computed(() => String(props.variable.metadata?.description ?? props.variable.name));
const number = new Intl.NumberFormat(locale, { maximumSignificantDigits: 6 });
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
  plot?.setScale('x', { min: Date.parse(`${props.start}T00:00:00Z`) / 1000, max: Date.parse(`${props.end}T00:00:00Z`) / 1000 + 86400 });
}
function draw() {
  if (!host.value) return;
  plot?.destroy();
  const style = getComputedStyle(host.value);
  const ink = style.getPropertyValue('--text-muted').trim() || '#555';
  const grid = style.getPropertyValue('--border').trim() || '#ddd';
  plot = new uPlot({ width: Math.max(240, host.value.clientWidth), height: 260, padding: [12, 12, 0, 0],
    tzDate: seconds => uPlot.tzDate(new Date(seconds * 1000), 'UTC'),
    scales: { x: { time: true }, y: { auto: true } },
    axes: [{ stroke: ink, grid: { stroke: grid }, font: '12px Manrope' }, { stroke: ink, grid: { stroke: grid }, size: 64, font: '12px Manrope' }],
    series: [{}, { label: props.variable.name, stroke: theme.matches ? '#90c8ff' : '#2166ac', width: 1.5, spanGaps: false, points: { show: false } }],
    legend: { show: false }, cursor: { drag: { x: true, y: false } },
    hooks: { setCursor: [current => { cursor.value = current.cursor.idx ?? undefined; }] },
  }, [samples.value.time, samples.value.values], host.value);
  resetZoom();
}
watch(host, element => {
  resize?.disconnect();
  if (!element) return;
  draw();
  resize = new ResizeObserver(() => { if (element.clientWidth > 0) plot?.setSize({ width: element.clientWidth, height: 260 }); });
  resize.observe(element);
}, { flush: 'post' });
watch(samples, value => {
  cursor.value = undefined;
  const minimum = plot?.scales.x?.min;
  const maximum = plot?.scales.x?.max;
  plot?.setData([value.time, value.values]);
  if (minimum !== undefined && maximum !== undefined) plot?.setScale('x', { min: minimum, max: maximum });
});
watch(() => [props.start, props.end], resetZoom);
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
  <section class="series-chart" :aria-label="title">
    <header><div><h2 :title="title">{{ variable.name }}</h2><span>{{ unit || 'Unit not specified' }}</span></div>
      <div class="chart-actions"><button type="button" title="Reset zoom" aria-label="Reset zoom" @click="resetZoom"><Maximize2 :size="18" /></button><button type="button" title="Download loaded samples" aria-label="Download loaded samples" :disabled="!samples.time.length" @click="download"><Download :size="18" /></button></div>
    </header>
    <div ref="host" class="plot" role="img" :aria-label="`${variable.name}, ${samples.time.length} samples, UTC`" />
    <output><template v-if="active?.time !== undefined"><time>{{ new Date(active.time * 1000).toISOString().replace('T', ' ').replace('.000Z', ' UTC') }}</time><strong>{{ active.value == null ? 'NaN' : number.format(active.value) }} {{ unit }}</strong><span v-for="(value, name) in active.quality" :key="name">{{ name }}: {{ value == null ? 'NaN' : number.format(value) }}</span></template><span v-else>UTC · {{ samples.time.length.toLocaleString(locale) }} samples</span></output>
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
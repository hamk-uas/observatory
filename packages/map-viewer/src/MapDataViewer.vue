<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { ArrowLeft, Check, RotateCw, Settings2, Square, TriangleAlert } from '@lucide/vue';
import { defaultViewerLabels, type ViewerLabels } from './labels';
import MapOverlayLayout from './viewer/MapOverlayLayout.vue';
import type { OverlayItem } from './viewer/overlay-layout';
import { useFeatureViewer } from './viewer/useFeatureViewer';
import type { FeatureSource } from './viewer/feature-source';
import TimeSeriesChart from './components/TimeSeriesChart.vue';
import MapSelector from './components/MapSelector.vue';
import TimeRangeTimeline from './components/TimeRangeTimeline.vue';
import DescriptionText from './components/DescriptionText.vue';
import { formatDate } from './time-range';
import './theme.css';

const props = withDefaults(defineProps<{ href: string; collectionHref?: string; variables?: readonly string[]; locale?: string; labels?: Partial<ViewerLabels>; resolveHref?: (href: string) => string; source?: FeatureSource }>(), { locale: 'en', resolveHref: (href: string) => href });
const emit = defineEmits<{ back: []; 'update:variables': [names: string[]] }>();
const labels = computed(() => ({ ...defaultViewerLabels, ...props.labels }));
const messages = computed(() => ({ timelineLabel: labels.value.time, resizeMap: labels.value.resize, overlay: labels.value.overlay, browser: { title: labels.value.back, loadingNode: labels.value.loading, hints: labels.value.hints, retry: labels.value.retry } }));
const CatalogMap = defineAsyncComponent(() => import('./components/CatalogMap.vue'));
const viewer = useFeatureViewer(() => props.href, () => props.variables, () => props.collectionHref, props.resolveHref, props.source);
const { feature, variables, selected, chunks, warnings, failures, error, status, title, expected, settings, quality, timeRange, timeBounds, cursorTime } = viewer;
const mapPadding = ref<number[]>();
const settingsOpen = ref(false);
const sourceExpanded = ref(false);
const timeExpanded = ref(false);
const attributionTarget = ref<HTMLElement>();
const rangeLabel = computed(() => `${formatDate(timeRange.value[0], props.locale)} - ${formatDate(timeRange.value[1] - 1, props.locale)}`);
const overlays = computed<OverlayItem[]>(() => [
  { id: 'source', label: title.value, region: 'top', alignment: 'start', maxWidth: '27rem' },
  { id: 'time', label: labels.value.time, region: 'bottom', alignment: 'center', grow: timeExpanded.value, maxWidth: '48rem' },
  { id: 'attribution', label: labels.value.attribution, region: 'bottom', alignment: 'end', minWidth: 'var(--attribution-min-width, 2.25rem)' },
  ...selected.value.map(name => ({ id: `series-${name}`, label: name, region: 'charts-right' as const, alignment: 'center' as const, kind: 'chart' as const, maxWidth: '64rem' })),
]);
const selectedVariables = computed(() => variables.value.filter(variable => selected.value.includes(variable.name)));
const timezoneWarning = computed(() => warnings.value.find(message => message.includes('UTC is assumed')));
const otherWarnings = computed(() => warnings.value.filter(message => message !== timezoneWarning.value));
function choose(name: string, checked: boolean) {
  const names = checked ? [...selected.value, name] : selected.value.filter(value => value !== name);
  emit('update:variables', names);
}
</script>

<template>
  <MapOverlayLayout class="observatory-viewer" :items="overlays" resizable :resize-label="messages.resizeMap" :labels="messages.overlay" @padding="mapPadding = $event">
    <template #map><CatalogMap :record="feature?.stac.raw" :inherited="feature?.effectiveProperties" :label="title" interactive :padding="mapPadding" :attribution-target="attributionTarget" /></template>
    <template #source>
      <div class="source-control">
      <MapSelector v-model:expanded="sourceExpanded" :label="labels.source" :value="title">
      <section class="source-details map-control-surface" data-blur-halo="ignore">
        <header><button type="button" @click="emit('back')" :title="messages.browser.title" :aria-label="messages.browser.title" class="icon-button"><ArrowLeft :size="18" /></button><h1>{{ title }}</h1><button type="button" class="icon-button" title="Sampling settings" aria-label="Sampling settings" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen"><Settings2 :size="18" /></button></header>
        <DescriptionText :text="typeof feature?.effectiveProperties.description === 'string' ? feature.effectiveProperties.description : undefined" :more="labels.readMore" :less="labels.readLess" />
        <p v-if="status === 'preparing'" role="status">{{ messages.browser.loadingNode }}</p>
        <p v-if="timezoneWarning" class="warning" role="status"><TriangleAlert :size="16" aria-hidden="true" />{{ timezoneWarning }}</p>
        <details v-if="otherWarnings.length"><summary>{{ messages.browser.hints }} ({{ otherWarnings.length }})</summary><p v-for="warning in otherWarnings" :key="warning" class="warning">{{ warning }}</p></details>
        <details v-if="variables.length" class="variables"><summary>{{ labels.variables }} ({{ selected.length }}/{{ variables.length }})</summary><fieldset><div v-for="variable in variables" :key="variable.name" class="variable-option"><label><input type="checkbox" :checked="selected.includes(variable.name)" @change="choose(variable.name, ($event.target as HTMLInputElement).checked)" /><span>{{ variable.name }}</span><small v-if="variable.related?.length">+ {{ variable.related.map(relation => relation.column).join(', ') }}</small></label><DescriptionText :text="typeof variable.metadata?.description === 'string' ? variable.metadata.description : undefined" :more="labels.readMore" :less="labels.readLess" /></div></fieldset></details>
        <form v-if="settingsOpen" class="sampling" @submit.prevent="viewer.apply()">
          <label>Timestamp column<input v-model="settings.startColumn" required /></label>
          <label>Interval end column<input v-model="settings.endColumn" /></label>
          <label>Timestamp format<select v-model="settings.timestampFormat"><option value="yyyyMMddHHmm">yyyyMMddHHmm</option><option value="iso8601">ISO 8601</option></select></label>
          <label>Sampling period (minutes)<input v-model.number="settings.minutes" type="number" min="0.001" step="any" required /></label>
          <label>UTC offset (minutes east)<input v-model="settings.offset" type="number" min="-840" max="840" placeholder="UTC (assumed)" /></label>
          <label>Asset coverage end<select v-model="settings.assetEnd"><option value="inclusive">Inclusive</option><option value="exclusive">Exclusive</option></select></label>
          <label v-for="variable in selectedVariables" :key="variable.name">{{ variable.name }}: quality column<select v-model="quality[variable.name]"><option value="">Catalog metadata only</option><option v-for="companion in variables.filter(value => value.name !== variable.name)" :key="companion.name" :value="companion.name">{{ companion.name }}</option></select></label>
          <button type="submit" class="apply-button"><Check :size="16" />Apply</button>
        </form>
        <p v-if="error" role="alert" class="warning">{{ error }}</p>
        <details v-if="failures.length" open><summary>{{ failures.length }} failed assets</summary><p v-for="failure in failures" :key="failure.id" role="alert" class="warning">{{ failure.id }}: {{ failure.message }}</p></details>
        <div class="load-status"><span role="status">{{ status }}<template v-if="expected"> · {{ chunks.length }}/{{ expected }}</template></span><button v-if="status === 'loading'" class="icon-button" type="button" title="Stop loading" aria-label="Stop loading" @click="viewer.cancel()"><Square :size="16" /></button><button v-else class="icon-button" type="button" :title="messages.browser.retry" :aria-label="messages.browser.retry" @click="viewer.retry()"><RotateCw :size="16" /></button></div>
      </section>
      </MapSelector>
      <p v-if="!sourceExpanded && (timezoneWarning || error)" class="collapsed-warning map-control" role="status"><TriangleAlert :size="16" aria-hidden="true" />{{ error || timezoneWarning }}</p>
      </div>
    </template>
    <template #time><MapSelector v-model:expanded="timeExpanded" class="time-control" :label="labels.time" :value="rangeLabel"><TimeRangeTimeline v-model="timeRange" :bounds="timeBounds" :locale="locale" :from-label="labels.from" :through-label="labels.through" :invalid-date-label="labels.invalidDate"><template #raster-time="context"><slot name="raster-time" v-bind="context" /></template></TimeRangeTimeline></MapSelector></template>
    <template #attribution><div ref="attributionTarget" class="map-attribution" /></template>
    <template v-for="variable in selectedVariables" :key="variable.name" #[`series-${variable.name}`]><TimeSeriesChart v-model:range="timeRange" v-model:cursor-time="cursorTime" :variable="variable" :chunks="chunks" :bounds="timeBounds" :locale="locale" :more="labels.readMore" :less="labels.readLess" /></template>
  </MapOverlayLayout>
</template>

<style scoped>
.source-control { min-width: 0; overflow-wrap: anywhere; }
.source-details { padding: 0.8rem; color: var(--text); }
.collapsed-warning { display: flex; align-items: start; gap: 0.4rem; max-width: 23rem; font-size: 0.75rem; line-height: 1.5; margin: 0.4rem 0 0; text-shadow: 0 1px 4px #000; }
.collapsed-warning svg { flex-shrink: 0; margin-top: 0.2rem; }
.observatory-viewer:has(.ol-attribution:not(.ol-collapsed)) { --attribution-min-width: 10rem; }
header { display: flex; align-items: center; gap: 0.5rem; }
h1 { margin: 0; flex: 1; min-width: 0; font-size: 1.05rem; color: var(--heading); }
.icon-button { display: inline-grid; place-items: center; flex-shrink: 0; width: 2.5rem; height: 2.5rem; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; }
.icon-button:disabled { opacity: 0.5; cursor: default; }
.warning { display: flex; gap: 0.4rem; font-size: 0.8125rem; line-height: 1.5; color: var(--text); }
.warning svg { flex-shrink: 0; margin-top: 0.2rem; color: #bd7400; }
summary { cursor: pointer; font-size: 0.875rem; padding: 0.5rem 0; }
fieldset { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.75rem; border: 0; margin: 0; padding: 0.4rem 0; }
.variable-option { padding-bottom: 0.5rem; border-bottom: 1px solid var(--border); }
fieldset label { display: flex; align-items: start; gap: 0.3rem; font-size: 0.8125rem; min-width: 0; flex-wrap: wrap; }
fieldset small { color: var(--text-muted); }
fieldset input { margin-top: 0.2rem; accent-color: var(--accent); }
.sampling { display: grid; gap: 0.65rem; padding-top: 0.5rem; border-top: 1px solid var(--border); }
.sampling label, .time-control label { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.75rem; min-width: 0; }
.sampling input, .sampling select, .time-control input { box-sizing: border-box; min-width: 0; width: 100%; padding: 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.875rem; }
.apply-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.6rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; cursor: pointer; }
.load-status { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.5rem; font-size: 0.75rem; }
.time-control { min-width: 0; width: 100%; }
.time-control label { flex: 1 1 8rem; }
</style>
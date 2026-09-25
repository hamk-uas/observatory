<script setup lang="ts">
import { computed, defineAsyncComponent, ref } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ArrowLeft, Check, Play, RotateCw, Settings2, Square, TriangleAlert } from '@lucide/vue';
import { messages } from '../i18n';
import { routePaths } from '../site-config';
import MapOverlayLayout from '../viewer/MapOverlayLayout.vue';
import type { OverlayItem } from '../viewer/overlay-layout';
import { useFeatureViewer } from '../viewer/useFeatureViewer';
import TimeSeriesChart from '../components/TimeSeriesChart.vue';

const CatalogMap = defineAsyncComponent(() => import('../components/CatalogMap.vue'));
const route = useRoute();
const router = useRouter();
const requested = () => route.query.variable === undefined ? undefined : (Array.isArray(route.query.variable) ? route.query.variable : [route.query.variable]).filter((value): value is string => !!value);
const viewer = useFeatureViewer(() => typeof route.query.node === 'string' ? route.query.node : '', requested,
  () => typeof route.query.collection === 'string' ? route.query.collection : undefined);
const { feature, variables, selected, chunks, warnings, failures, error, status, title, start, end, minimum, maximum, expected, settings, quality } = viewer;
const mapPadding = ref<number[]>();
const settingsOpen = ref(false);
const overlays = computed<OverlayItem[]>(() => [
  { id: 'source', label: title.value, region: 'top', alignment: 'start', maxWidth: '27rem' },
  { id: 'time', label: messages.timelineLabel, region: 'bottom', alignment: 'center', maxWidth: '48rem' },
  ...selected.value.map(name => ({ id: `series-${name}`, label: name, region: 'charts-right' as const, alignment: 'center' as const, kind: 'chart' as const, maxWidth: '64rem' })),
]);
const selectedVariables = computed(() => variables.value.filter(variable => selected.value.includes(variable.name)));
const timezoneWarning = computed(() => warnings.value.find(message => message.includes('UTC is assumed')));
const otherWarnings = computed(() => warnings.value.filter(message => message !== timezoneWarning.value));
function choose(name: string, checked: boolean) {
  const names = checked ? [...selected.value, name] : selected.value.filter(value => value !== name);
  void router.push({ query: { ...route.query, variable: names.length ? names : '' } });
}
const back = computed(() => ({ path: routePaths.catalog, query: { node: typeof route.query.catalog === 'string' ? route.query.catalog : feature.value?.href } }));
</script>

<template>
  <MapOverlayLayout :items="overlays" resizable :resize-label="messages.resizeMap" :labels="messages.overlay" @padding="mapPadding = $event">
    <template #map><CatalogMap :record="feature?.stac.raw" :inherited="feature?.effectiveProperties" :label="title" interactive :padding="mapPadding" /></template>
    <template #source>
      <section class="source-control map-control-surface">
        <header><RouterLink :to="back" :title="messages.browser.title" :aria-label="messages.browser.title" class="icon-button"><ArrowLeft :size="18" /></RouterLink><h1>{{ title }}</h1><button type="button" class="icon-button" title="Sampling settings" aria-label="Sampling settings" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen"><Settings2 :size="18" /></button></header>
        <p v-if="status === 'preparing'" role="status">{{ messages.browser.loadingNode }}</p>
        <p v-if="timezoneWarning" class="warning" role="status"><TriangleAlert :size="16" aria-hidden="true" />{{ timezoneWarning }}</p>
        <details v-if="otherWarnings.length"><summary>{{ messages.browser.hints }} ({{ otherWarnings.length }})</summary><p v-for="warning in otherWarnings" :key="warning" class="warning">{{ warning }}</p></details>
        <details v-if="variables.length" open class="variables"><summary>Variables ({{ selected.length }}/{{ variables.length }})</summary><fieldset><label v-for="variable in variables" :key="variable.name" :title="String(variable.metadata?.description ?? variable.name)"><input type="checkbox" :checked="selected.includes(variable.name)" @change="choose(variable.name, ($event.target as HTMLInputElement).checked)" /><span>{{ variable.name }}</span><small v-if="variable.related?.length">+ {{ variable.related.map(relation => relation.column).join(', ') }}</small></label></fieldset></details>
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
    </template>
    <template #time><form class="time-control map-control-surface" @submit.prevent="viewer.load()"><label>From (UTC)<input v-model="start" type="date" :min="minimum" :max="maximum" required /></label><label>Through (UTC)<input v-model="end" type="date" :min="start || minimum" :max="maximum" required /></label><button type="submit" class="icon-button" title="Load date range" aria-label="Load date range" :disabled="!variables.length"><Play :size="18" /></button></form></template>
    <template v-for="variable in selectedVariables" :key="variable.name" #[`series-${variable.name}`]><TimeSeriesChart :variable="variable" :chunks="chunks" :start="start" :end="end" /></template>
  </MapOverlayLayout>
</template>

<style scoped>
.source-control { padding: 0.8rem; color: var(--text); min-width: 0; overflow-wrap: anywhere; }
header { display: flex; align-items: center; gap: 0.5rem; }
h1 { margin: 0; flex: 1; min-width: 0; font-size: 1.05rem; color: var(--heading); }
.icon-button { display: inline-grid; place-items: center; flex-shrink: 0; width: 2.5rem; height: 2.5rem; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; }
.icon-button:disabled { opacity: 0.5; cursor: default; }
.warning { display: flex; gap: 0.4rem; font-size: 0.8125rem; line-height: 1.5; color: var(--text); }
.warning svg { flex-shrink: 0; margin-top: 0.2rem; color: #bd7400; }
summary { cursor: pointer; font-size: 0.875rem; padding: 0.5rem 0; }
fieldset { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.4rem 0.75rem; border: 0; margin: 0; padding: 0.4rem 0; }
fieldset label { display: flex; align-items: start; gap: 0.3rem; font-size: 0.8125rem; min-width: 0; flex-wrap: wrap; }
fieldset small { color: var(--text-muted); }
fieldset input { margin-top: 0.2rem; accent-color: var(--accent); }
.sampling { display: grid; gap: 0.65rem; padding-top: 0.5rem; border-top: 1px solid var(--border); }
.sampling label, .time-control label { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.75rem; min-width: 0; }
.sampling input, .sampling select, .time-control input { box-sizing: border-box; min-width: 0; width: 100%; padding: 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.875rem; }
.apply-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.6rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; cursor: pointer; }
.load-status { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.5rem; font-size: 0.75rem; }
.time-control { display: flex; align-items: end; flex-wrap: wrap; gap: 0.6rem; padding: 0.75rem; color: var(--text); }
.time-control label { flex: 1 1 8rem; }
</style>
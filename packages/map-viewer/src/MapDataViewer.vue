<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
import { TriangleAlert, X } from '@lucide/vue';
import { defaultViewerLabels, type ViewerLabels } from './labels';
import MapOverlayLayout from './viewer/MapOverlayLayout.vue';
import type { OverlayItem } from './viewer/overlay-layout';
import { useLayerViewer } from './viewer/useLayerViewer';
import type { ViewerFeature, ViewerLayer } from './viewer/layers';
import type { FeatureSource } from './viewer/feature-source';
import TimeSeriesChart from './components/TimeSeriesChart.vue';
import MapSelector from './components/MapSelector.vue';
import TimeRangeTimeline from './components/TimeRangeTimeline.vue';
import ViewerLayers from './components/ViewerLayers.vue';
import RasterLegend from './components/RasterLegend.vue';
import NetCDFNotice from './components/NetCDFNotice.vue';
import LoadingDots from './components/LoadingDots.vue';
import { formatDate } from './time-range';
import { nearestTimeIndex } from './viewer/netcdf-source';
import './theme.css';

const props = withDefaults(defineProps<{ href?: string; collectionHref?: string; variables?: readonly string[]; features?: readonly ViewerFeature[]; layers?: readonly ViewerLayer[]; locale?: string; labels?: Partial<ViewerLabels>; resolveHref?: (href: string) => string; source?: FeatureSource; loading?: boolean; projection?: string }>(), { locale: 'en', resolveHref: (href: string) => href });
const emit = defineEmits<{ back: [featureId?: string]; 'update:variables': [names: string[]]; 'update:layers': [layers: ViewerLayer[]] }>();
const labels = computed(() => ({ ...defaultViewerLabels, ...props.labels }));
const CatalogMap = defineAsyncComponent(() => import('./components/CatalogMap.vue'));
const sources = computed<readonly ViewerFeature[]>(() => props.features ?? (props.href ? [{ id: 'source', href: props.href, collectionHref: props.collectionHref }] : []));
const legacyVariables = ref<string[]>([]);
const layers = computed<readonly ViewerLayer[]>(() => props.layers ?? (props.variables ?? legacyVariables.value).map(variable => ({ id: variable, featureId: 'source', variable })));
const hiddenLayers = ref<string[]>([]);
watch(layers, value => { hiddenLayers.value = hiddenLayers.value.filter(id => value.some(layer => layer.id === id)); });
const viewer = useLayerViewer(() => sources.value, () => layers.value, props.resolveHref, props.source, () => hiddenLayers.value);
const { series, sessions, charts, chartLayers, visibleLayers, mapRecords, timeRange, timeBounds, cursorTime, rasters, rasterLayers, mapTime, rasterBounds, rasterErrors, rasterLoading, colorMaximum, hasMapTime } = viewer;
const tileError = ref('');
const tilesLoading = ref(false);
const mapLoading = computed(() => props.loading || sessions.value.some(session => session.state.status === 'preparing') || rasterLoading.value || tilesLoading.value);
const rasterGroups = computed(() => rasterLayers.value.flatMap(layer => layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable))));
const annualMapTime = computed(() => rasterGroups.value.length > 0 && rasterGroups.value.every(group => group.id === 'yearly'));
const mapAssets = computed(() => [...new Map([...rasterGroups.value.flatMap(group => group.assets), ...rasters.value.map(raster => raster.frame.asset)].map(asset => [asset.href, asset])).values()].filter(asset => Number.isFinite(asset.start) && asset.end > asset.start));
const mapYears = computed(() => {
  const years = new Set<number>();
  for (const asset of mapAssets.value) {
    const lastYear = new Date(asset.end - 1).getUTCFullYear();
    for (let year = new Date(asset.start).getUTCFullYear(); year <= lastYear; year++) years.add(year);
  }
  return [...years].sort((left, right) => left - right);
});
const mapYearDate = computed({
  get: () => mapTime.value === undefined ? '' : new Date(mapTime.value).toISOString(),
  set: (value: string) => {
    const yearStart = Date.parse(value);
    const yearEnd = Date.UTC(new Date(value).getUTCFullYear() + 1, 0, 1);
    const starts = mapAssets.value.filter(asset => asset.start < yearEnd && asset.end > yearStart).map(asset => Math.max(yearStart, asset.start));
    if (starts.length) mapTime.value = Math.min(...starts);
  },
});
const hasChartTime = computed(() => charts.value.length > 0 && timeBounds.value[1] > 1);
const displayedMapFrame = computed(() => [...rasters.value].filter(raster => raster.frame.times.length).sort((left, right) => {
  const step = (raster: typeof left) => raster.frame.times.length > 1 ? raster.frame.times[1]! - raster.frame.times[0]! : Infinity;
  return step(left) - step(right);
})[0]?.frame);
const displayedMapTime = computed(() => {
  const frame = displayedMapFrame.value;
  const instant = hasMapTime.value ? frame?.times[frame.timeIndex] ?? mapTime.value : undefined;
  return instant !== undefined && annualMapTime.value ? Date.UTC(new Date(instant).getUTCFullYear(), 0, 1) : instant;
});
const mapTimePoints = computed(() => {
  const loaded = new Map(rasters.value.map(raster => [raster.frame.asset.href, raster.frame.times]));
  const points = rasterGroups.value.flatMap(group => group.assets.flatMap(asset => {
    if (group.id !== 'yearly') return loaded.get(asset.href) ?? asset.times ?? [asset.start];
    const years: number[] = [];
    for (let year = new Date(asset.start).getUTCFullYear(); year <= new Date(asset.end - 1).getUTCFullYear(); year++) years.push(Date.UTC(year, 0, 1));
    return years;
  }));
  return [...new Set(points.filter(Number.isFinite))].sort((left, right) => left - right);
});
const mapStepDisabled = computed(() => {
  const frame = displayedMapFrame.value;
  if (!frame) return [true, true];
  if (annualMapTime.value) {
    const index = mapYears.value.indexOf(new Date(frame.times[frame.timeIndex]!).getUTCFullYear());
    return [index <= 0, index < 0 || index >= mapYears.value.length - 1];
  }
  return [frame.timeIndex === 0 && !mapAssets.value.some(asset => asset.end <= frame.asset.start),
    frame.timeIndex >= frame.times.length - 1 && !mapAssets.value.some(asset => asset.start >= frame.asset.end)];
});
function stepSharedMapTime(direction: number) {
  if (mapStepDisabled.value[direction < 0 ? 0 : 1]) return;
  if (!annualMapTime.value) {
    const frame = displayedMapFrame.value;
    if (!frame) return;
    const next = frame.times[frame.timeIndex + direction];
    if (next !== undefined) { mapTime.value = next; return; }
    const adjacent = mapAssets.value.filter(asset => direction > 0 ? asset.start >= frame.asset.end : asset.end <= frame.asset.start)
      .sort((left, right) => direction > 0 ? left.start - right.start : right.end - left.end)[0];
    if (adjacent) mapTime.value = direction > 0 ? adjacent.start : adjacent.end - 1;
    return;
  }
  const index = mapYears.value.indexOf(new Date(displayedMapTime.value!).getUTCFullYear());
  const year = mapYears.value[index + direction];
  if (year !== undefined) mapYearDate.value = new Date(Date.UTC(year, 0, 1)).toISOString();
}
const selectedMapTime = computed({
  get: () => displayedMapTime.value,
  set: (instant: number | undefined) => {
    if (instant === undefined) return;
    if (annualMapTime.value && mapTimePoints.value.length) {
      mapYearDate.value = new Date(mapTimePoints.value[nearestTimeIndex(mapTimePoints.value, instant)]!).toISOString();
      return;
    }
    const distance = (asset: typeof mapAssets.value[number]) => Math.max(asset.start - instant, instant - (asset.end - 1), 0);
    const asset = [...mapAssets.value].sort((left, right) => distance(left) - distance(right))[0];
    if (asset) mapTime.value = Math.max(asset.start, Math.min(asset.end - 1, instant));
  },
});
const mapInstantLabel = computed(() => {
  const instant = displayedMapTime.value;
  if (instant === undefined) return '';
  if (annualMapTime.value) return String(new Date(instant).getUTCFullYear());
  const date = formatDate(instant, props.locale);
  const subdaily = displayedMapFrame.value?.times.some(time => time % 86400000 !== 0);
  return subdaily ? `${date}\n${new Intl.DateTimeFormat(props.locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', ...(instant % 1000 ? { fractionalSecondDigits: 3 } : {}) }).format(instant)} UTC` : date;
});
watch(() => sessions.value[0]?.state.variables, variables => { if (props.layers === undefined && props.variables === undefined) legacyVariables.value = variables?.slice(0, 1).map(variable => variable.name) ?? []; });
const sourceLabels = computed(() => sources.value.map(source => ({ id: source.id, title: sessions.value.find(session => session.href === source.href)?.state.title ?? source.id })));
const loadingSources = computed(() => new Set(sessions.value.filter(session => session.state.status === 'loading').map(session => session.state.sourceId)));
const mapPadding = ref<number[]>();
const timeExpanded = ref(window.matchMedia('(min-width: 56.501rem)').matches);
const attributionTarget = ref<HTMLElement>();
const rangeLabel = computed(() => hasMapTime.value && mapTime.value !== undefined ? annualMapTime.value ? String(new Date(mapTime.value).getUTCFullYear()) : new Date(mapTime.value).toLocaleString(props.locale, { timeZone: 'UTC' }) : timeBounds.value[1] > 1 ? `${formatDate(timeRange.value[0], props.locale)} - ${formatDate(timeRange.value[1] - 1, props.locale)}` : '');
const sourceNotices = computed(() => sessions.value.flatMap(session => {
  const warnings = [...new Set([session.state.error, ...session.state.warnings, ...session.state.failures.map(failure => `${failure.id}: ${failure.message}`)].filter(Boolean))];
  return warnings.length ? [{ href: session.href, title: session.state.title, warnings, catalogHref: sources.value.find(source => source.href === session.href)?.catalogHref }] : [];
}));
const noticeSignature = computed(() => JSON.stringify([sourceNotices.value, sessions.value.map(session => [session.href, session.state.rewrites, session.state.raster?.compatibility])]));
const dismissedNotices = ref<string>();
const showNotices = computed(() => dismissedNotices.value !== noticeSignature.value && (sourceNotices.value.length > 0 || sessions.value.some(session => session.state.rewrites.length || session.state.raster?.compatibility)));
const overlays = computed<OverlayItem[]>(() => [
  { id: 'layers', label: labels.value.layers, region: 'right', alignment: 'start', maxWidth: '24rem' },
  ...(showNotices.value ? [{ id: 'notices', label: 'Data and STAC warnings', region: 'top' as const, alignment: 'start' as const, maxWidth: '48rem' }] : []),
  { id: 'time', label: labels.value.time, region: 'bottom', alignment: 'center', grow: timeExpanded.value, maxWidth: '48rem' },
  { id: 'attribution', label: labels.value.attribution, region: 'bottom', alignment: 'end', minWidth: 'var(--attribution-min-width, 2.25rem)' },
  ...rasters.value.map(raster => ({ id: `legend-${raster.id}`, label: raster.frame.variable.name, region: 'right' as const, alignment: 'end' as const, maxWidth: '19rem' })),
  ...charts.value.map(chart => ({ id: `series-${chart.id}`, label: chart.title, region: 'charts' as const, alignment: 'center' as const, kind: 'chart' as const, maxWidth: '64rem' })),
]);
function updateLayers(next: ViewerLayer[]) {
  emit('update:layers', next);
  if (props.layers === undefined) { legacyVariables.value = next.map(layer => layer.variable); emit('update:variables', legacyVariables.value); }
}
</script>

<template>
  <MapOverlayLayout class="observatory-viewer" :items="overlays" resizable :resize-label="labels.resize" :labels="labels.overlay" @padding="mapPadding = $event">
    <template #map><slot name="map" :layers="visibleLayers" :records="mapRecords" :rasters="rasters" :series="chartLayers" :range="timeRange" :padding="mapPadding" :projection="projection" :attribution-target="attributionTarget"><CatalogMap :records="mapRecords" :rasters="rasters" :projection="projection" :locale="locale" :label="labels.layers" interactive :padding="mapPadding" :attribution-target="attributionTarget" @loading="tilesLoading = $event" @raster-error="tileError = $event" /></slot></template>
    <template #map-status><LoadingDots v-if="mapLoading" class="map-loading" :label="labels.loading" /></template>
    <template #layers><div class="layer-controls"><ViewerLayers v-model:hidden="hiddenLayers" :layers="layers" :sources="sourceLabels" :label="labels.layers" :remove-label="labels.removeLayer" @update:layers="updateLayers" /><p v-if="tileError" role="alert">{{ tileError }}</p><p v-for="(error, id) in rasterErrors" :key="id" role="alert">{{ error }}</p><template v-for="session in sessions" :key="session.href"><p v-if="session.state.error" role="alert">{{ session.state.error }}</p></template></div></template>
    <template #notices><div class="viewer-notices">
      <button class="notice-close" type="button" aria-label="Close warnings" title="Close warnings" @click="dismissedNotices = noticeSignature"><X :size="20" aria-hidden="true" /></button>
      <section v-for="notice in sourceNotices" :key="notice.href" class="source-notice" role="alert">
        <strong><TriangleAlert :size="20" aria-hidden="true" />{{ notice.title }}</strong>
        <p v-for="warning in notice.warnings" :key="warning">{{ warning }}</p>
        <a v-if="notice.catalogHref" :href="notice.catalogHref" target="_blank" rel="noopener">View details in STAC Browser</a>
      </section>
      <NetCDFNotice v-for="session in sessions" :key="session.href" :rewrites="session.state.rewrites" :compatibility="session.state.raster?.compatibility" :details-href="sources.find(source => source.href === session.href)?.catalogHref" compact />
    </div></template>
    <template #time>
      <MapSelector v-if="(charts.length && timeBounds[1] > 1) || hasMapTime" v-model:expanded="timeExpanded" class="time-control" :label="labels.time" :value="rangeLabel">
        <div class="combined-time">
          <TimeRangeTimeline v-if="hasChartTime || hasMapTime" v-model="timeRange" v-model:map-time="selectedMapTime" :show-chart-range="hasChartTime" :bounds="hasChartTime ? timeBounds : rasterBounds" :map-bounds="hasMapTime ? rasterBounds : undefined" :map-times="mapTimePoints" :map-time-label="mapInstantLabel" :map-previous-disabled="mapStepDisabled[0]" :map-next-disabled="mapStepDisabled[1]" :locale="locale" :from-label="labels.from" :through-label="labels.through" :invalid-date-label="labels.invalidDate" @step-map-time="stepSharedMapTime" />
          <slot name="raster-time" :bounds="timeBounds" :range="timeRange" />
        </div>
      </MapSelector>
    </template>
    <template v-for="raster in rasters" :key="raster.id" #[`legend-${raster.id}`]><RasterLegend :raster="raster" :locale="locale" @scale="colorMaximum[raster.id] = $event" /></template>
    <template #attribution><div ref="attributionTarget" class="map-attribution" /></template>
    <template v-for="chart in charts" :key="chart.id" #[`series-${chart.id}`]><TimeSeriesChart v-model:range="timeRange" v-model:cursor-time="cursorTime" :map-time="displayedMapTime" :raster-years="hasMapTime ? mapYears : undefined" :client="series" :loading="chart.layers.some(layer => loadingSources.has(layer.source))" :loading-label="labels.loading" :variable="chart.layers[0]!.definition" :series="chart.layers" :bounds="timeBounds" :locale="locale" :more="labels.readMore" :less="labels.readLess" @select-year="mapYearDate = new Date(Date.UTC($event, 0, 1)).toISOString()" /></template>
  </MapOverlayLayout>
</template>

<style scoped>
.observatory-viewer:has(.ol-attribution:not(.ol-collapsed)) { --attribution-min-width: 10rem; }
.observatory-viewer :deep(.overlay-middle > .overlay-region:has(.viewer-layers)) { max-width: min(65%, 24rem); }
.time-control { min-width: 0; width: 100%; }
.map-loading { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
.layer-controls { min-width: 0; max-width: 24rem; overflow-wrap: anywhere; }
.viewer-notices { position: relative; min-width: 0; max-width: 48rem; }
.notice-close { position: absolute; top: 0.25rem; right: 0.25rem; display: grid; place-items: center; width: 2rem; height: 2rem; padding: 0; border: 0; background: transparent; color: var(--text); cursor: pointer; }
.source-notice:first-of-type strong { padding-right: 2rem; }
.viewer-notices > .netcdf-notice:first-of-type { padding-right: 2.5rem; }
.source-notice { border-left: 4px solid #bd7400; padding: 0.5rem 0.65rem; color: var(--text); background: var(--surface-raised); font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
.source-notice strong { display: flex; align-items: start; gap: 0.5rem; }
.source-notice svg { flex: none; color: #bd7400; }
.source-notice p { margin-block: 0.5rem; }
.source-notice a { color: inherit; text-decoration: underline; }
.viewer-notices :deep(.netcdf-notice) { color: var(--text); background: var(--surface-raised); padding: 0.5rem 0.65rem; margin: 0; }
.layer-controls > p { color: var(--text); background: var(--surface-raised); padding: 0.5rem; font-size: 0.8125rem; }
.combined-time { display: grid; gap: 1rem; }
.map-attribution { min-width: 2.25rem; min-height: 2.25rem; }
</style>
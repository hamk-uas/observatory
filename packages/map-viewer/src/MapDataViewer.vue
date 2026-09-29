<script setup lang="ts">
import { computed, defineAsyncComponent, ref, watch } from 'vue';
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
import { formatDate } from './time-range';
import './theme.css';

const props = withDefaults(defineProps<{ href?: string; collectionHref?: string; variables?: readonly string[]; features?: readonly ViewerFeature[]; layers?: readonly ViewerLayer[]; locale?: string; labels?: Partial<ViewerLabels>; resolveHref?: (href: string) => string; source?: FeatureSource }>(), { locale: 'en', resolveHref: (href: string) => href });
const emit = defineEmits<{ back: [featureId?: string]; 'update:variables': [names: string[]]; 'update:layers': [layers: ViewerLayer[]] }>();
const labels = computed(() => ({ ...defaultViewerLabels, ...props.labels }));
const CatalogMap = defineAsyncComponent(() => import('./components/CatalogMap.vue'));
const sources = computed<readonly ViewerFeature[]>(() => props.features ?? (props.href ? [{ id: 'source', href: props.href, collectionHref: props.collectionHref }] : []));
const legacyVariables = ref<string[]>([]);
const layers = computed<readonly ViewerLayer[]>(() => props.layers ?? (props.variables ?? legacyVariables.value).map(variable => ({ id: variable, featureId: 'source', variable })));
const viewer = useLayerViewer(() => sources.value, () => layers.value, props.resolveHref, props.source);
const { series, sessions, charts, chartLayers, mapRecords, timeRange, timeBounds, cursorTime } = viewer;
watch(() => sessions.value[0]?.state.variables, variables => { if (props.layers === undefined && props.variables === undefined) legacyVariables.value = variables?.slice(0, 1).map(variable => variable.name) ?? []; });
const sourceLabels = computed(() => sources.value.map(source => ({ id: source.id, title: sessions.value.find(session => session.href === source.href)?.state.title ?? source.id })));
const loadingSources = computed(() => new Set(sessions.value.filter(session => session.state.status === 'loading').map(session => session.state.sourceId)));
const mapPadding = ref<number[]>();
const timeExpanded = ref(false);
const attributionTarget = ref<HTMLElement>();
const rangeLabel = computed(() => timeBounds.value[1] > 1 ? `${formatDate(timeRange.value[0], props.locale)} - ${formatDate(timeRange.value[1] - 1, props.locale)}` : '');
const overlays = computed<OverlayItem[]>(() => [
  { id: 'layers', label: labels.value.layers, region: 'right', alignment: 'start', maxWidth: '24rem' },
  { id: 'time', label: labels.value.time, region: 'bottom', alignment: 'center', grow: timeExpanded.value, maxWidth: '48rem' },
  { id: 'attribution', label: labels.value.attribution, region: 'bottom', alignment: 'end', minWidth: 'var(--attribution-min-width, 2.25rem)' },
  ...charts.value.map(chart => ({ id: `series-${chart.id}`, label: chart.title, region: 'charts-right' as const, alignment: 'center' as const, kind: 'chart' as const, maxWidth: '64rem' })),
]);
function updateLayers(next: ViewerLayer[]) {
  emit('update:layers', next);
  if (props.layers === undefined) { legacyVariables.value = next.map(layer => layer.variable); emit('update:variables', legacyVariables.value); }
}
</script>

<template>
  <MapOverlayLayout class="observatory-viewer" :items="overlays" resizable :resize-label="labels.resize" :labels="labels.overlay" @padding="mapPadding = $event">
    <template #map><slot name="map" :layers="layers" :records="mapRecords" :series="chartLayers" :range="timeRange" :padding="mapPadding" :attribution-target="attributionTarget"><CatalogMap :records="mapRecords" :label="labels.layers" interactive :padding="mapPadding" :attribution-target="attributionTarget" /></slot></template>
    <template #layers><ViewerLayers :layers="layers" :sources="sourceLabels" :label="labels.layers" :remove-label="labels.removeLayer" @update:layers="updateLayers" /></template>
    <template #time><MapSelector v-if="timeBounds[1] > 1" v-model:expanded="timeExpanded" class="time-control" :label="labels.time" :value="rangeLabel"><TimeRangeTimeline v-model="timeRange" :bounds="timeBounds" :locale="locale" :from-label="labels.from" :through-label="labels.through" :invalid-date-label="labels.invalidDate"><template #raster-time="context"><slot name="raster-time" v-bind="context" /></template></TimeRangeTimeline></MapSelector></template>
    <template #attribution><div ref="attributionTarget" class="map-attribution" /></template>
    <template v-for="chart in charts" :key="chart.id" #[`series-${chart.id}`]><TimeSeriesChart v-model:range="timeRange" v-model:cursor-time="cursorTime" :client="series" :loading="chart.layers.some(layer => loadingSources.has(layer.source))" :loading-label="labels.loading" :variable="chart.layers[0]!.definition" :series="chart.layers" :bounds="timeBounds" :locale="locale" :more="labels.readMore" :less="labels.readLess" /></template>
  </MapOverlayLayout>
</template>

<style scoped>
.observatory-viewer:has(.ol-attribution:not(.ol-collapsed)) { --attribution-min-width: 10rem; }
.observatory-viewer :deep(.overlay-middle > .overlay-region:has(.viewer-layers)) { max-width: min(65%, 24rem); }
.time-control { min-width: 0; width: 100%; }
.map-attribution { min-width: 2.25rem; min-height: 2.25rem; }
</style>
<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, reactive, ref, shallowRef, watch } from 'vue';
import { Pencil, RotateCcw } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import { defaultViewerLabels, type ViewerLabels } from './labels';
import MapOverlayLayout from './viewer/MapOverlayLayout.vue';
import { defaultOverlayLabels, type OverlayItem } from './viewer/overlay-layout';
import { createFullscreenStack, provideFullscreenStack, useFullscreenStack } from './viewer/fullscreen-stack';
import { useLayerViewer } from './viewer/useLayerViewer';
import { groupLayerCharts, isChartUnitCompatible, isComputeLayer, isDataLayer, isGeometryLayer, isSeriesLayer, isTrendOperation, layerVariableName, moveChartLayer, rasterScaleId, type CatalogLink, type ChartLayer, type ChartLegendMoveTarget, type LayerChart, type LayerRow, type ViewerFeature, type ViewerLayer } from './viewer/layers';
import { exportFrameGeoTIFF, geoTIFFFilename } from './viewer/geotiff-export';
import { rasterOverviewFrame } from './viewer/raster-tiles';
import { triggerBlobDownload } from './download';
import { createFeatureSource, hasRasterAssets, type FeatureSource, type HrefResolver } from './viewer/feature-source';
import type { ChartAggregationLevel } from './viewer/chart-aggregation';
import type { ChartDisplayOptions, ChartDrawingMode, ChartUncertaintyMode, ChartUncertaintySigma, SeriesDisplayOptions } from './viewer/series-protocol';
import { provideUncertaintyFormat, provideViewerContext, useUncertaintyFormat, useViewerContext, type ViewerContext } from './viewer/context';
import { uncertaintyCoverageFactor, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import TimeSeriesChart from './components/TimeSeriesChart.vue';
import SourceNotices from './components/SourceNotices.vue';
import MapSelector from './components/MapSelector.vue';
import TimeRangeTimeline from './components/TimeRangeTimeline.vue';
import ViewerLayers from './components/ViewerLayers.vue';
import LayerInfoPanel from './components/LayerInfoPanel.vue';
import RasterLegend from './components/RasterLegend.vue';
import LoadingDots from './components/LoadingDots.vue';
import CustomViewNotice from './components/CustomViewNotice.vue';
import { assignLayerColors, layerColor } from './viewer/series-data';
import { useDarkTheme } from './viewer/theme';
import type { CustomPolygonMode, CustomPolygonPreview, LonLat, MapHoverTarget } from './viewer/custom-polygon';
import { exportGeometryGeoJSON, geometryDownloadFilename, parseGeometryDefinition } from './viewer/geometry';
import { formatDate } from './time-range';

import type { LayerDetails, LayerTechnicalDetails } from './viewer/layer-info';
import { buildLayerDetails, buildLayerTechnicalDetails, layerInfoTitles } from './viewer/layer-details';
import { isAnnualRasterGroup, nearestTimeIndex, sourceAssetHref } from './viewer/netcdf-source';
import { useSourceNotices } from './viewer/source-notices';
import type { ViewOptions } from 'ol/View';
import type { DefaultsOptions } from 'ol/interaction/defaults';
import './theme.css';

const props = withDefaults(defineProps<{ editControls?: boolean; initialEditing?: boolean; href?: string; collectionHref?: string; variables?: readonly string[]; features?: readonly ViewerFeature[]; layers?: readonly ViewerLayer[]; columnLayers?: readonly string[]; chartGroups?: readonly (readonly string[])[]; chartOptions?: Readonly<Record<string, ChartDisplayOptions>>; seriesOptions?: Readonly<Record<string, SeriesDisplayOptions>>; locale?: string; uncertaintyFormat?: UncertaintyDisplayFormat; labels?: Partial<ViewerLabels>; resolveHref?: HrefResolver; source?: FeatureSource; context?: ViewerContext; loading?: boolean; projection?: string; roi?: string; initialView?: { center: [number, number]; zoom: number }; catalogHref?: string; aggregationLevels?: readonly ChartAggregationLevel[]; viewOptions?: Partial<ViewOptions>; interactionOptions?: DefaultsOptions; editTarget?: string; settingsTarget?: string; catalogLink?: CatalogLink }>(), { locale: 'en', resolveHref: (href: string) => href });
const emit = defineEmits<{ back: [featureId?: string]; 'update:variables': [names: string[]]; 'update:layers': [layers: ViewerLayer[]]; 'update:columnLayers': [ids: string[]]; 'update:chartGroups': [groups: string[][]]; 'update:chartOptions': [options: Record<string, ChartDisplayOptions>, replace?: boolean]; 'update:seriesOptions': [options: Record<string, SeriesDisplayOptions>]; 'open-catalog': [event: MouseEvent] }>();
// The viewer context: that of the given feature source, else the `context` prop, else one provided by an ancestor.
const context = props.source?.context ?? props.context ?? useViewerContext();
provideViewerContext(context);
const ancestorFullscreenStack = useFullscreenStack();
const fullscreenStack = ancestorFullscreenStack ?? createFullscreenStack();
if (!ancestorFullscreenStack) provideFullscreenStack(fullscreenStack);
if (props.uncertaintyFormat !== undefined) {
  provideUncertaintyFormat(computed(() => props.uncertaintyFormat ?? context.uncertaintyFormat));
}
const activeGlobalUncertaintyFormat = useUncertaintyFormat(() => props.uncertaintyFormat);
const featureSource = props.source ?? createFeatureSource(context);
const labels = computed(() => ({ ...defaultViewerLabels, ...props.labels }));
const CatalogMap = defineAsyncComponent(() => import('./components/CatalogMap.vue'));
const sources = computed<readonly ViewerFeature[]>(() => props.features ?? (props.href ? [{ id: 'source', href: props.href, collectionHref: props.collectionHref }] : []));
const legacyVariables = ref<string[]>([]);
const layers = computed<readonly ViewerLayer[]>(() => props.layers ?? (props.variables ?? legacyVariables.value).map(variable => ({ id: variable, featureId: 'source', variable })));
const editing = ref(Boolean(props.editControls && props.initialEditing) || !layers.value.length);
const editButton = ref<HTMLElement | null>(null);
const viewerLayersRef = ref<InstanceType<typeof ViewerLayers>>();
const overlayLayoutRef = ref<InstanceType<typeof MapOverlayLayout>>();
const editable = computed(() => !props.editControls || editing.value);
watch(() => layers.value.length, length => { if (!length) editing.value = true; });
/** Switches to edit mode (when edit controls are shown), e.g. after the host added layers from its catalog. */
function startEditing() { if (props.editControls) editing.value = true; }
function resetLayout(event?: Event) {
  overlayLayoutRef.value?.resetLayout();
  (event?.currentTarget as HTMLElement | null)?.closest<HTMLElement>('[popover]')?.hidePopover?.();
}
async function editLayerComputation(layerId: string) {
  startEditing();
  await Promise.resolve();
  viewerLayersRef.value?.inspectLayer(layerId);
}
defineExpose({ startEditing, resetLayout });
const hiddenLayers = ref<string[]>([]);
const layerHoveredKeys = ref<string[]>([]);
const chartHoveredKeys = reactive<Record<string, readonly string[]>>({});
const highlightedKeys = computed(() => [
  ...new Set([
    ...layerHoveredKeys.value,
    ...Object.values(chartHoveredKeys).flatMap(ids => ids),
  ]),
]);
function setChartHoveredKeys(chartId: string, ids: readonly string[]) {
  if (ids.length) chartHoveredKeys[chartId] = ids;
  else delete chartHoveredKeys[chartId];
}
const polygonDraft = shallowRef<{ mode: CustomPolygonMode; preview: CustomPolygonPreview }>();
const drawnRectangle = shallowRef<[number, number, number, number]>();
const drawnPoint = shallowRef<{ point: LonLat; seq: number }>();
const movedPoint = shallowRef<{ index: number; point: LonLat; seq: number }>();
const clickedEdge = shallowRef<{ edgeIndex: number; seq: number }>();
const hoverPoint = shallowRef<LonLat>();
const mapHoverTarget = shallowRef<MapHoverTarget>();
let drawnPointSeq = 0;
let movedPointSeq = 0;
let clickedEdgeSeq = 0;
function onDrawPoint(point: [number, number]) {
  drawnPoint.value = { point, seq: ++drawnPointSeq };
}
function onDrawMovePoint(payload: { index: number; point: [number, number] }) {
  movedPoint.value = { ...payload, seq: ++movedPointSeq };
}
function onDrawEdgeClick(edgeIndex: number) {
  clickedEdge.value = { edgeIndex, seq: ++clickedEdgeSeq };
}
function updatePolygonDraft(draft: { mode: CustomPolygonMode; preview: CustomPolygonPreview } | undefined) {
  polygonDraft.value = draft;
  if (!draft) {
    drawnRectangle.value = undefined;
    drawnPoint.value = undefined;
    movedPoint.value = undefined;
    clickedEdge.value = undefined;
    hoverPoint.value = undefined;
    mapHoverTarget.value = undefined;
  }
}
watch([layers, editable], ([value]) => { hiddenLayers.value = value.filter(layer => layer.hidden).map(layer => layer.id); }, { immediate: true });
const customView = computed(() => layers.value.some(isComputeLayer));
// Someone opening a link to a view with user-defined computations sees the disclaimer expanded at first; once the
// custom view goes away, a later computation shows it collapsed.
const noticeOpenInitially = ref(customView.value);
watch(customView, value => { if (!value) noticeOpenInitially.value = false; });
function updateHidden(ids: string[]) {
  hiddenLayers.value = ids;
  if (editable.value) publishLayers(layers.value.map(({ hidden: _hidden, ...layer }) => ids.includes(layer.id) ? { ...layer, hidden: true } : layer));
}
const localChartOptions = ref<Record<string, ChartDisplayOptions>>({});
const chartOptions = computed<Readonly<Record<string, ChartDisplayOptions>>>(() => props.chartOptions ?? localChartOptions.value);
const localSeriesOptions = ref<Record<string, SeriesDisplayOptions>>({});
const seriesOptions = computed<Readonly<Record<string, SeriesDisplayOptions>>>(() => props.seriesOptions ?? localSeriesOptions.value);
// The Time control's range handles stop at the coarsest chart's minimum zoom span.
const chartMinimumSpans = reactive<Record<string, number>>({});
const chartRuntimeUncertainty = reactive<Record<string, boolean>>({});
const seededChartSigma = reactive<Record<string, ChartUncertaintySigma>>({});

const localChartGroups = ref<string[][]>([]);
const chartGroups = computed(() => props.chartGroups ?? localChartGroups.value);
// Selected chart aggregation per computed layer; their requests then extend to whole aggregation periods.
const computedAggregation = reactive<Record<string, string | undefined>>({});
const viewer = useLayerViewer(() => sources.value, () => layers.value, props.resolveHref, featureSource, () => hiddenLayers.value, undefined, () => computedAggregation, () => chartGroups.value);
const { series, sessions, charts, chartLayers, visibleLayers, mapRecords, timeRange, timeBounds, cursorTime, rasters, allRasters, computedMetadata, rasterLayers, mapTime, rasterBounds, rasterErrors, rasterLoading, colorMaximum, colorMinimum, colorDefaults, colorScaleBase, resetColorScale, hasMapTime, geometries, geometryLoading, uncertaintyInputs, multiscaleInputs } = viewer;
const localColumnLayers = ref<string[]>([]);
const columnLayers = computed(() => props.columnLayers ?? localColumnLayers.value);
const chartMembers = (id: string) => viewer.allCharts.value.find(chart => chart.id === id)?.layers ?? [];

function resolveChartOptions(chartId: string): ChartDisplayOptions {
  for (const member of chartMembers(chartId)) {
    const found = chartOptions.value[member.id];
    if (found) return found;
  }
  return {};
}
function publishChartOptions(next: Record<string, ChartDisplayOptions>, replace = false) {
  localChartOptions.value = next;
  emit('update:chartOptions', next, replace);
}
function updateChartOptionField(chartId: string, patch: Partial<ChartDisplayOptions>, replace = false) {
  const members = chartMembers(chartId);
  const lead = members[0]?.id;
  if (!lead) return;
  const memberIds = new Set(members.map(m => m.id));
  const current = resolveChartOptions(chartId);
  const merged: Record<string, unknown> = { ...current, ...patch };
  for (const [k, v] of Object.entries(merged)) {
    if (v === undefined || v === '') delete merged[k];
  }
  const next: Record<string, ChartDisplayOptions> = {};
  for (const [id, opts] of Object.entries(chartOptions.value)) {
    if (!memberIds.has(id) && layers.value.some(l => l.id === id)) next[id] = opts;
  }
  if (Object.keys(merged).length) {
    next[lead] = merged as ChartDisplayOptions;
  }
  if (JSON.stringify(next) !== JSON.stringify(chartOptions.value)) {
    publishChartOptions(next, replace);
  }
}

const chartDrawingMode = (id: string): ChartDrawingMode => chartMembers(id).some(layer => columnLayers.value.includes(layer.id)) ? 'columns' : 'stepped-line';
function updateChartDrawingMode(id: string, mode: ChartDrawingMode) {
  const members = new Set(chartMembers(id).map(layer => layer.id));
  const next = columnLayers.value.filter(alias => !members.has(alias) && layers.value.some(layer => layer.id === alias));
  if (mode === 'columns') next.push(...members);
  localColumnLayers.value = next;
  emit('update:columnLayers', next);
}
const chartUncertaintyMode = (id: string): ChartUncertaintyMode => resolveChartOptions(id).uncertaintyMode ?? 'auto';
function updateChartUncertaintyMode(id: string, mode: ChartUncertaintyMode) {
  updateChartOptionField(id, { uncertaintyMode: mode === 'auto' ? undefined : mode });
}
function chartUncertaintySigma(id: string): ChartUncertaintySigma {
  const saved = resolveChartOptions(id).uncertaintySigma;
  if (saved) return saved;
  for (const member of chartMembers(id)) {
    if (seededChartSigma[member.id]) return seededChartSigma[member.id]!;
  }
  return uncertaintyCoverageFactor(activeGlobalUncertaintyFormat.value) === 2 ? '2' : '1';
}
function updateChartUncertaintySigma(id: string, sigma: ChartUncertaintySigma | undefined) {
  if (!sigma) return;
  for (const member of chartMembers(id)) seededChartSigma[member.id] = sigma;
  updateChartOptionField(id, { uncertaintySigma: sigma });
}
const chartAggregationStep = (id: string): string | undefined => resolveChartOptions(id).aggregationStep;
function updateChartAggregationStep(id: string, step: string | undefined) {
  updateChartOptionField(id, {
    aggregationStep: step || undefined,
    ...(step ? {} : { aggregationMethod: undefined }),
  });
}
const chartAggregationMethod = (id: string): 'mean' | 'sum' | undefined => resolveChartOptions(id).aggregationMethod;
function updateChartAggregationMethod(id: string, method: 'mean' | 'sum' | undefined) {
  updateChartOptionField(id, { aggregationMethod: method });
}
function updateChartSeriesOptions(chart: LayerChart, nextForChart: Readonly<Record<string, SeriesDisplayOptions>>) {
  const memberIds = new Set(chartMembers(chart.id).map(m => m.id));
  const merged: Record<string, SeriesDisplayOptions> = {};
  for (const [id, opts] of Object.entries(seriesOptions.value)) {
    if (!memberIds.has(id) && layers.value.some(l => l.id === id) && Object.keys(opts).length) {
      merged[id] = opts;
    }
  }
  for (const [id, opts] of Object.entries(nextForChart)) {
    if (layers.value.some(l => l.id === id) && Object.keys(opts).length) {
      merged[id] = opts;
    }
  }
  if (JSON.stringify(merged) !== JSON.stringify(seriesOptions.value)) {
    localSeriesOptions.value = merged;
    emit('update:seriesOptions', merged);
  }
}

// Keep computed-series period extension aligned with effective per-layer aggregation steps.
watch(
  [() => viewer.allCharts.value, chartOptions, seriesOptions],
  ([allCharts]) => {
    const activeIds = new Set<string>();
    for (const chart of allCharts) {
      const baseStep = resolveChartOptions(chart.id).aggregationStep;
      for (const member of chart.layers) {
        if (!member.source.startsWith('compute:')) continue;
        activeIds.add(member.id);
        const override = seriesOptions.value[member.id]?.aggregationStep;
        computedAggregation[member.id] = override === 'native' ? undefined : (override ?? baseStep);
      }
    }
    for (const key of Object.keys(computedAggregation)) {
      if (!activeIds.has(key)) delete computedAggregation[key];
    }
  },
  { immediate: true, deep: true },
);

// Seed newly created charts' 1σ/2σ choice from the global cogwheel uncertainty format once upon creation,
// without mutating existing charts if the global cogwheel format changes later.
watch(
  [() => viewer.allCharts.value, uncertaintyInputs, () => ({ ...chartRuntimeUncertainty }), layers],
  ([allCharts]) => {
    const validIds = new Set(layers.value.map(l => l.id));
    for (const key of Object.keys(seededChartSigma)) {
      if (!validIds.has(key)) delete seededChartSigma[key];
    }
    for (const chartId of Object.keys(chartHoveredKeys)) {
      if (!charts.value.some(c => c.id === chartId)) delete chartHoveredKeys[chartId];
    }
    let nextChartOpts: Record<string, ChartDisplayOptions> | undefined;
    for (const chart of allCharts) {
      const members = chart.layers;
      if (!members.length) continue;
      const existingOpts = resolveChartOptions(chart.id);
      if (existingOpts.uncertaintySigma) {
        for (const m of members) seededChartSigma[m.id] = existingOpts.uncertaintySigma;
        continue;
      }
      let sigma = members.map(m => seededChartSigma[m.id]).find((v): v is ChartUncertaintySigma => !!v);
      if (!sigma) {
        sigma = uncertaintyCoverageFactor(activeGlobalUncertaintyFormat.value) === 2 ? '2' : '1';
        for (const m of members) seededChartSigma[m.id] = sigma;
      }
      const carriesUncertainty = Boolean(
        chartRuntimeUncertainty[chart.id]
        || members.some(m => {
          if (uncertaintyInputs.value[m.id]?.hasUncertainty) return true;
          const def = layers.value.find(l => l.id === m.id);
          return Boolean(def && isComputeLayer(def) && isTrendOperation(def.compute));
        }),
      );
      if (carriesUncertainty) {
        nextChartOpts ??= { ...chartOptions.value };
        const lead = members[0]!.id;
        for (const m of members) {
          if (m.id !== lead) delete nextChartOpts[m.id];
        }
        nextChartOpts[lead] = { ...existingOpts, uncertaintySigma: sigma };
      }
    }
    if (nextChartOpts && JSON.stringify(nextChartOpts) !== JSON.stringify(chartOptions.value)) {
      publishChartOptions(nextChartOpts, true);
    }
  },
  { immediate: true },
);
const activeLegendDrag = shallowRef<{ sourceChartId: string; layerId: string; hover?: ChartLegendMoveTarget }>();
const draggableChartSeries = (chart: LayerChart): string[] => chart.layers
  .filter(track => chart.layers.length > 1 || charts.value.some(other => other.id !== chart.id && isChartUnitCompatible(track, other)))
  .map(track => track.id);
const chartDropState = (chart: LayerChart): 'compatible' | 'active' | 'incompatible' | undefined => {
  const drag = activeLegendDrag.value;
  if (!drag) return undefined;
  const movingTrack = viewer.allChartLayers.value.find(l => l.id === drag.layerId);
  if (!movingTrack) return undefined;
  if (!isChartUnitCompatible(movingTrack, chart)) return 'incompatible';
  if (drag.hover?.kind === 'chart' && drag.hover.chartId === chart.id) return 'active';
  return 'compatible';
};
function onLegendDragStart(sourceChartId: string, layerId: string) {
  activeLegendDrag.value = { sourceChartId, layerId };
}
function onLegendDragHover(target: ChartLegendMoveTarget | undefined) {
  if (!activeLegendDrag.value) return;
  activeLegendDrag.value = { ...activeLegendDrag.value, hover: target };
}
function onLegendDragEnd(target: ChartLegendMoveTarget | undefined) {
  const drag = activeLegendDrag.value;
  activeLegendDrag.value = undefined;
  if (!drag || !target) return;
  const next = moveChartLayer(viewer.allChartLayers.value, chartGroups.value, drag.layerId, target, context.variableSemantics);
  if (next !== undefined) {
    if (target.kind === 'chart' && target.chartId === drag.sourceChartId && fullscreenStack.isActive(`series:${drag.sourceChartId}`)) {
      const nextCharts = groupLayerCharts(viewer.chartLayers.value, { chartGroups: next, resolvers: context.variableSemantics });
      const renamed = nextCharts.find(chart => chart.layers.some(layer => layer.id === drag.layerId));
      if (renamed && renamed.id !== drag.sourceChartId) {
        fullscreenStack.rename(`series:${drag.sourceChartId}`, `series:${renamed.id}`);
        for (const member of renamed.layers) {
          fullscreenStack.rename(`chart-info:${drag.sourceChartId}:${member.id}`, `chart-info:${renamed.id}:${member.id}`);
        }
      }
    }
    localChartGroups.value = next;
    emit('update:chartGroups', next);
  }
}
const tileError = ref('');
const layersExpanded = ref(false);
const chartMinimumSpan = computed(() => Math.max(0, ...charts.value.map(chart => chartMinimumSpans[chart.id] ?? 0)));
const tilesLoading = ref(false);
const overBudget = ref<string[]>([]);
const zoomInNotice = computed(() => overBudget.value.length ? labels.value.zoomIn.replace('{layers}', [...new Set(overBudget.value)].join(', ')) : '');
// The `roi` override fits the map to a builtin geometry's extent (WGS84) instead of the layers' footprints.
const roiExtent = shallowRef<number[]>();
const roiLoading = ref(false);
watch(() => props.roi, async (definition, _previous, onCleanup) => {
  let current = true;
  onCleanup(() => { current = false; });
  roiExtent.value = undefined;
  roiLoading.value = !!definition;
  if (!definition) return;
  try {
    const [{ spatialGeometries }, { createEmpty, extend }] = await Promise.all([import('./catalog/spatial'), import('ol/extent')]);
    const extent = createEmpty();
    for (const feature of (await context.geometries.load(definition)).features) for (const geometry of spatialGeometries(feature)) extend(extent, geometry.getExtent());
    if (!current) return;
    if (!extent.every(Number.isFinite)) throw new Error('The geometry has no extent.');
    roiExtent.value = extent;
  }
  catch (error) {
    if (current) tileError.value = `${definition}: ${error instanceof Error ? error.message : String(error)}`;
  }
  finally {
    if (current) roiLoading.value = false;
  }
}, { immediate: true });
const mapLoading = computed(() => props.loading || sessions.value.some(session => session.state.status === 'preparing') || rasterLoading.value || tilesLoading.value || geometryLoading.value);
const fitReady = computed(() => !props.loading && !roiLoading.value && (sources.value.length === 0 || sessions.value.length > 0)
  && sessions.value.every(session => !['preparing', 'loading'].includes(session.state.status)) && !rasterLoading.value && !geometryLoading.value);
const rasterGroups = computed(() => rasterLayers.value.flatMap(layer => layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable))));
const annualGroups = computed(() => new Set(rasterGroups.value.filter(isAnnualRasterGroup)));
const annualMapTime = computed(() => rasterGroups.value.length > 0 && rasterGroups.value.every(group => annualGroups.value.has(group)));
const mapAssets = computed(() => [...new Map([...rasterGroups.value.flatMap(group => group.assets), ...rasters.value.map(raster => ({ ...raster.frame.asset, href: sourceAssetHref(raster.frame) }))].map(asset => [asset.href, asset])).values()].filter(asset => Number.isFinite(asset.start) && asset.end > asset.start));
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
// True when the displayed frame comes from an annual asset, alone or in a mix with finer rasters.
const displayedFrameAnnual = computed(() => {
  const frame = displayedMapFrame.value;
  return annualMapTime.value || (!!frame && rasterGroups.value.some(group => annualGroups.value.has(group) && group.assets.some(asset => asset.href === sourceAssetHref(frame))));
});
const displayedMapTime = computed(() => {
  const frame = displayedMapFrame.value;
  // Shown frames without a time axis (a dated GeoTIFF) are shown at their asset's date, the layer's availability dot.
  const undated = frame ? undefined : rasters.value.find(raster => !raster.frame.times.length && Number.isFinite(raster.frame.asset.start))?.frame.asset.start;
  const instant = hasMapTime.value ? frame?.times[frame.timeIndex] ?? undated ?? mapTime.value : undefined;
  return instant !== undefined && displayedFrameAnnual.value ? Date.UTC(new Date(instant).getUTCFullYear(), 0, 1) : instant;
});
const sameTimeKey = (left: unknown, right: unknown) => left === right || (Array.isArray(left) || ArrayBuffer.isView(left)) && (Array.isArray(right) || ArrayBuffer.isView(right))
  && (left as ArrayLike<number>).length === (right as ArrayLike<number>).length
  && Array.prototype.every.call(left, (value: number, index: number) => Object.is(value, (right as ArrayLike<number>)[index]));
// Availability times change only with a layer's assets and loaded time axes, not with the map time. Reusing them keeps
// each map-time step from re-sorting every hourly point (≈ 100k) and redrawing the timeline's availability dots.
let mapTimeKeys: unknown[][] = [];
// Native times of opened assets are remembered, so a frame that is loading does not briefly revert its asset to the
// inferred availability (and redraw every dot twice).
const loadedMapTimes = new Map<string, ArrayLike<number>>();
let loadedMapLayers = '';
const mapTimeLayerTimes = computed<readonly number[][]>(previous => {
  const layerKey = rasterLayers.value.map(layer => `${layer.id}\n${layer.variable}`).join('\n');
  if (layerKey !== loadedMapLayers) { loadedMapTimes.clear(); loadedMapLayers = layerKey; }
  for (const raster of rasters.value) {
    // A frame without a time axis (e.g. a single-band GeoTIFF) keeps its asset's own date as its availability.
    if (!raster.frame.times.length) continue;
    const href = sourceAssetHref(raster.frame);
    loadedMapTimes.delete(href); loadedMapTimes.set(href, raster.frame.times);
    if (loadedMapTimes.size > 256) loadedMapTimes.delete(loadedMapTimes.keys().next().value!);
  }
  const loaded = loadedMapTimes;
  const keys = rasterLayers.value.map(layer => layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable))
    .flatMap(group => group.assets.map(asset => annualGroups.value.has(group) ? `annual:${asset.start}:${asset.end}` : loaded.get(asset.href) ?? (asset.times?.length ? asset.times : asset.start))));
  if (previous && keys.length === mapTimeKeys.length && keys.every((key, index) => key.length === mapTimeKeys[index]!.length
    && key.every((part, at) => sameTimeKey(part, mapTimeKeys[index]![at])))) return previous;
  mapTimeKeys = keys;
  return keys.map(key => {
    const points = key.flatMap(part => {
      if (typeof part !== 'string') return typeof part === 'number' ? [part] : Array.from(part as ArrayLike<number>);
      const [, start, end] = part.split(':').map(Number);
      const years: number[] = [];
      for (let year = new Date(start!).getUTCFullYear(); year <= new Date(end! - 1).getUTCFullYear(); year++) years.push(Date.UTC(year, 0, 1));
      return years;
    });
    return [...new Set(points.filter(Number.isFinite))].sort((left, right) => left - right);
  });
});
const mapTimeLayers = computed(() => rasterLayers.value.map((layer, index) => {
  const groups = layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable));
  const frame = rasters.value.find(raster => raster.id === layer.id)?.frame;
  // A shown frame without a time axis is selected at its asset's date.
  const instant = frame && (frame.times.length ? frame.times[frame.timeIndex] : Number.isFinite(frame.asset.start) ? frame.asset.start : undefined);
  const annual = !!frame && groups.some(group => annualGroups.value.has(group) && group.assets.some(asset => asset.href === sourceAssetHref(frame)));
  const selected = instant === undefined ? undefined : annual ? Date.UTC(new Date(instant).getUTCFullYear(), 0, 1) : instant;
  return { id: layer.id, color: layerColor(layer.id, dark.value, layerColors.value), times: mapTimeLayerTimes.value[index] ?? [], selected };
}));
const mapTimePoints = computed(() => [...new Set(mapTimeLayerTimes.value.flat())].sort((left, right) => left - right));
const yearlyHrefs = computed(() => new Set([...annualGroups.value].flatMap(group => group.assets.map(asset => asset.href))));
// While frames load, the selector shows the requested time, snapped to an available point of the covering assets, so it follows dragging at once.
const pendingMapTime = computed(() => {
  const instant = mapTime.value;
  if (!rasterLoading.value || !hasMapTime.value || instant === undefined) return undefined;
  const covering = mapAssets.value.filter(asset => asset.start <= instant && instant < asset.end);
  // The points are sorted: merged index ranges of the covering assets give the same list as filtering every point.
  const all = mapTimePoints.value;
  const lower = (value: number) => { let low = 0, high = all.length; while (low < high) { const middle = (low + high) >> 1; if (all[middle]! < value) low = middle + 1; else high = middle; } return low; };
  const ranges = covering.map(asset => [lower(asset.start), lower(asset.end)] as [number, number]).filter(([from, to]) => from < to).sort((left, right) => left[0] - right[0]);
  const points: number[] = [];
  let reached = 0;
  for (const [from, to] of ranges) for (let index = Math.max(from, reached); index < to; index++, reached = index) points.push(all[index]!);
  const snapped = points.length ? points[nearestTimeIndex(points, instant)]! : instant;
  const annual = annualMapTime.value || (covering.length > 0 && covering.every(asset => yearlyHrefs.value.has(asset.href)));
  return { instant: annual ? Date.UTC(new Date(snapped).getUTCFullYear(), 0, 1) : snapped, annual };
});
const shownMapTime = computed(() => pendingMapTime.value?.instant ?? displayedMapTime.value);
const shownMapTimeAnnual = computed(() => pendingMapTime.value?.annual ?? displayedFrameAnnual.value);
// Steps move between availability dots from the shown time, so steps taken before frames load accumulate.
const mapStepTargets = computed<[number | undefined, number | undefined]>(() => {
  const current = shownMapTime.value;
  const points = mapTimePoints.value;
  if (current === undefined || !points.length) return [undefined, undefined];
  let low = 0; let high = points.length;
  while (low < high) { const middle = (low + high) >> 1; if (points[middle]! < current) low = middle + 1; else high = middle; }
  return [points[low - 1], points[points[low] === current ? low + 1 : low]];
});
const mapStepDisabled = computed(() => mapStepTargets.value.map(target => target === undefined));
function stepSharedMapTime(direction: number) {
  const target = mapStepTargets.value[direction < 0 ? 0 : 1];
  if (target !== undefined) selectedMapTime.value = target;
}
// A clicked chart column moves the map to its time; when every raster is annual, to the year the column falls in, since
// the nearest annual frame may be the following year's.
function selectChartTime(time: number) {
  if (annualMapTime.value) mapYearDate.value = new Date(Date.UTC(new Date(time).getUTCFullYear(), 0, 1)).toISOString();
  else selectedMapTime.value = time;
}
const selectedMapTime = computed({
  get: () => shownMapTime.value,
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
  const instant = shownMapTime.value;
  if (instant === undefined) return '';
  if (shownMapTimeAnnual.value) return String(new Date(instant).getUTCFullYear());
  const date = formatDate(instant, props.locale);
  const subdaily = instant % 86400000 !== 0 || displayedMapFrame.value?.times.some(time => time % 86400000 !== 0);
  return subdaily ? `${date}\n${new Intl.DateTimeFormat(props.locale, { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', ...(instant % 1000 ? { fractionalSecondDigits: 3 } : {}) }).format(instant)} UTC` : date;
});
watch(() => sessions.value[0]?.state.variables, variables => { if (props.layers === undefined && props.variables === undefined) legacyVariables.value = variables?.slice(0, 1).map(variable => variable.name) ?? []; });
// A layer's kind is known once its STAC Item has loaded; until then it is pending. Geometry layers are pending while their GeoJSON loads.
const layerKinds = computed(() => layers.value.map(layer => {
  if (isGeometryLayer(layer)) return { id: layer.id, pending: (geometries.value[layer.geometry]?.status ?? 'loading') === 'loading', raster: false };
  if (isComputeLayer(layer)) return { id: layer.id, pending: false, raster: !isSeriesLayer(layer, layers.value) };
  const href = sources.value.find(source => source.id === layer.featureId)?.href;
  const state = sessions.value.find(session => session.href === href)?.state;
  const pending = !state || (!state.feature && ['idle', 'preparing'].includes(state.status));
  return { id: layer.id, pending, raster: !pending && !!(state?.raster || (state?.feature && hasRasterAssets(state.feature, context.sourceAdapters))) };
}));
const rasterLayerIds = computed(() => layerKinds.value.filter(kind => kind.raster).map(kind => kind.id));
const pendingLayerIds = computed(() => layerKinds.value.filter(kind => kind.pending).map(kind => kind.id));
// Rasters and geometries are colored per layer, tabular layers per feature, matching the Layers list.
const dark = useDarkTheme();
const layerColors = computed(() => assignLayerColors(layers.value.map(layer => !isDataLayer(layer) || rasterLayerIds.value.includes(layer.id) ? layer.id : layer.featureId)));
const sourceLabels = computed(() => sources.value.map(source => ({ id: source.id, title: sessions.value.find(session => session.href === source.href)?.state.title ?? source.id, global: viewer.globalFeatures.value.includes(source.id) })));
const geometryLabels = computed(() => layers.value.filter(isGeometryLayer).map(layer => ({
  id: layer.id,
  title: layer.name ?? geometries.value[layer.geometry]?.title ?? layer.geometry,
  convertedEvenOdd: !!(layer.geojsonNormalized || geometries.value[layer.geometry]?.convertedEvenOdd),
})));
const layerDetails = computed<LayerDetails>(() => buildLayerDetails(layers.value, sources.value, sessions.value, geometries.value, props.catalogLink, props.locale, context.geometries));
const layerTechnical = computed<LayerTechnicalDetails>(() => buildLayerTechnicalDetails(layers.value, sources.value, sessions.value, geometries.value, allRasters.value, computedMetadata.value, context.geometries));
const infoTitles = computed(() => layerInfoTitles(layers.value, geometries.value).map(item => {
  const layer = layers.value.find(candidate => candidate.id === item.id);
  const kind = layer && isGeometryLayer(layer) ? 'geometry' as const
    : rasterLayerIds.value.includes(item.id) || (layer && isComputeLayer(layer) && !isSeriesLayer(layer, layers.value)) ? 'raster' as const
    : 'series' as const;
  return {
    ...item,
    kind,
    computed: !!(layer && isComputeLayer(layer)),
    pending: pendingLayerIds.value.includes(item.id),
    hasUncertainty: uncertaintyInputs.value[item.id]?.hasUncertainty,
    needsSpatialCorrelation: uncertaintyInputs.value[item.id]?.needsSpatialCorrelation,
    multiscaleLevels: multiscaleInputs.value[item.id],
  };
}));
// Each legend item's ⓘ button opens LayerInfoPanel for that specific series layer (allowing editing in edit mode).
const chartInfoRow = (chart: { id: string; layers: readonly { id: string }[] }): LayerRow => ({ id: chart.id, raster: false, geometry: false,
  layers: chart.layers.flatMap(series => layers.value.filter(layer => layer.id === series.id)) });
const chartTrackInfoRow = (chart: { id: string; layers: readonly { id: string }[] }, track?: ChartLayer): LayerRow => {
  if (!track) return chartInfoRow(chart);
  const def = layers.value.find(layer => layer.id === track.id);
  return {
    id: track.id,
    ...(def && isDataLayer(def) ? { featureId: def.featureId } : {}),
    raster: false,
    geometry: false,
    layers: def ? [def] : [],
  };
};
const chartTrackInfoTitle = (chart: { title: string }, track?: ChartLayer): string => {
  if (!track) return chart.title;
  if (track.computed || !track.sourceTitle || track.sourceTitle === track.variable) return track.variable || chart.title;
  return `${track.sourceTitle}: ${track.variable}`;
};
const chartComputationNotice = (chart: { layers: readonly { id: string }[] }) => {
  const msgs = chart.layers.map(l => viewer.computationErrors.value[l.id]).filter((m): m is string => !!m);
  if (msgs.length) return msgs.join(' ');
  const hasForecast = chart.layers.some(l => {
    const def = layers.value.find(candidate => candidate.id === l.id);
    return def && isComputeLayer(def) && isTrendOperation(def.compute) && (def.compute.forecastDays ?? 0) > 0;
  });
  return hasForecast ? labels.value.addLayer.dlmForecastNotice : undefined;
};
const builtinLayers = context.geometries.list();
const nonLayerErrors = computed(() => [
  ...Object.values(geometries.value).flatMap(state => state.error ? [state.error] : []),
  ...(viewer.computationErrors.value.graph ? [viewer.computationErrors.value.graph] : []),
  ...viewer.invalidComputationInputs.value,
]);
const layerComputationErrors = computed(() => Object.entries(viewer.computationErrors.value).filter(([id]) => id !== 'graph'));
const loadingSources = computed(() => new Set([...sessions.value.filter(session => session.state.status === 'loading').map(session => session.state.sourceId), ...viewer.computationLoading.value]));
const mapPadding = ref<number[]>();
const timeExpanded = ref(window.matchMedia('(min-width: 56.501rem)').matches);
const attributionTarget = ref<HTMLElement>();
const rangeLabel = computed(() => hasMapTime.value && mapTime.value !== undefined ? shownMapTimeAnnual.value ? String(new Date(shownMapTime.value ?? mapTime.value).getUTCFullYear()) : new Date(shownMapTime.value ?? mapTime.value).toLocaleString(props.locale, { timeZone: 'UTC' }) : timeBounds.value[1] > 1 ? `${formatDate(timeRange.value[0], props.locale)} - ${formatDate(timeRange.value[1] - 1, props.locale)}` : '');
const noticeLabels = computed(() => ({ notices: labels.value.notices, metadataFix: labels.value.metadataFix }));
const { notices: sourceNotices, dismissed: dismissedNotices, dismiss: dismissNotices } = useSourceNotices({ sources: () => sources.value, layers: () => layers.value,
  sessions: () => sessions.value, rasterLoading: () => rasterLoading.value, labels: () => noticeLabels.value, catalogLink: () => props.catalogLink });
const showNotices = computed(() => !dismissedNotices.value && sourceNotices.value.length > 0);
// Color scales can always be adjusted. In edit mode a change from the default is saved on the scale's layer (and so the
// URL) and reset restores the default; otherwise changes last for the session and reset restores the saved scale.
const colorResetTarget = (id: string) => editable.value ? colorDefaults[id] : colorScaleBase(id);
const isScaleChanged = (id: string) => {
  const target = colorResetTarget(id);
  return !!target && (colorMaximum[id] !== target.maximum || colorMinimum[id] !== target.minimum);
};
function setColorScale(id: string, change: { maximum?: number; minimum?: number }) {
  if (change.maximum !== undefined) colorMaximum[id] = change.maximum;
  if (change.minimum !== undefined) colorMinimum[id] = change.minimum;
  if (editable.value) publishColorScale(id);
}
function resetColorScaleControl(id: string) {
  resetColorScale(id, editable.value);
  if (editable.value) publishColorScale(id);
}
function publishColorScale(id: string) {
  const initial = colorDefaults[id];
  if (!initial) return;
  const maximum = colorMaximum[id] !== initial.maximum ? colorMaximum[id] : undefined;
  const minimum = initial.minimum !== undefined && colorMinimum[id] !== initial.minimum ? colorMinimum[id] : undefined;
  publishLayers(layers.value.map(layer => {
    if (layer.id !== id) return layer;
    const { colorMaximum: _maximum, colorMinimum: _minimum, ...rest } = layer;
    return { ...rest, ...(minimum !== undefined ? { colorMinimum: minimum } : {}), ...(maximum !== undefined ? { colorMaximum: maximum } : {}) } as ViewerLayer;
  }));
}
// Entering or leaving edit mode drops session-only scale changes, like session-only visibility.
watch(editable, () => { for (const id of Object.keys(colorDefaults)) resetColorScale(id); });
const rasterLegends = computed(() => {
  const groups = new Map<string, { id: string; raster: typeof rasters.value[number]; layers: string[] }>();
  for (const raster of rasters.value) {
    const id = rasterScaleId(raster.id, layers.value);
    const group = groups.get(id);
    if (group) {
      if (!group.layers.includes(raster.id)) group.layers.push(raster.id);
      if (raster.id === id) group.raster = raster;
    } else groups.set(id, { id, raster, layers: [raster.id] });
  }
  return [...groups.values()];
});
const overlays = computed<OverlayItem[]>(() => [
  // With editTarget (for example a page header slot) the edit toggle is teleported there instead of floating over the map.
  ...(props.editControls && !props.editTarget ? [{ id: 'edit-layers', label: labels.value.editLayers, region: 'top' as const, alignment: 'end' as const, fixed: true }] : []),
  ...(customView.value ? [{ id: 'custom-view', label: labels.value.customView.title, region: 'top' as const, alignment: 'start' as const, fixed: true, maxWidth: '28rem' }] : []),
  // An expanded Layers item may shrink to a few rows (its list scrolls), so a long list does not grow the map.
  { id: 'layers', label: labels.value.layers, region: 'right', alignment: 'start', maxWidth: '24rem', ...(layersExpanded.value ? { minHeight: '10rem' } : {}) },
  { id: 'time', label: labels.value.time, region: 'bottom', alignment: 'center', grow: timeExpanded.value, maxWidth: '48rem' },
  { id: 'attribution', label: labels.value.attribution, region: 'bottom', alignment: 'end', minWidth: 'var(--attribution-min-width, 2.25rem)' },
  ...rasterLegends.value.map(legend => ({ id: `legend-${legend.id}`, label: legend.raster.frame.variable.name, region: 'right' as const, alignment: 'end' as const, maxWidth: '19rem', minHeight: '10rem' })),
  ...charts.value.map(chart => ({ id: `series-${chart.id}`, label: chart.title, region: 'charts' as const, alignment: 'center' as const, kind: 'chart' as const, maxWidth: '64rem' })),
]);
const downloadingLayers = ref<string[]>([]);
const downloadControllers = new Map<string, AbortController>();
onBeforeUnmount(() => {
  if (!ancestorFullscreenStack) fullscreenStack.dispose();
  downloadControllers.forEach(controller => controller.abort());
  downloadControllers.clear();
});
const downloadableLayers = computed(() => layers.value.flatMap(layer => {
  if (isGeometryLayer(layer)) {
    if (!parseGeometryDefinition(layer.geometry)) return [];
    const state = geometries.value[layer.geometry];
    return state?.status === 'ready' ? [layer.id] : [];
  }
  if (!rasterLayerIds.value.includes(layer.id) && (!isComputeLayer(layer) || isSeriesLayer(layer, layers.value))) {
    return !pendingLayerIds.value.includes(layer.id) && viewer.canReadSeries(layer.id) ? [layer.id] : [];
  }
  if ((isComputeLayer(layer) && isSeriesLayer(layer, layers.value))
    || rasterLoading.value
    || rasterErrors.value[layer.id]
    || viewer.computationErrors.value[layer.id]) return [];
  const shownFrames = rasters.value.filter(raster => raster.id === layer.id);
  if (shownFrames.length === 1) return [layer.id];
  if (shownFrames.length > 1) return [];
  return hiddenLayers.value.includes(layer.id) && viewer.canReadRaster(layer.id) ? [layer.id] : [];
}));
async function downloadSeriesLayer(id: string, scope: 'current' | 'full') {
  if (downloadingLayers.value.includes(id)) return;
  const controller = new AbortController();
  downloadControllers.set(id, controller);
  downloadingLayers.value = [...downloadingLayers.value, id];
  tileError.value = '';
  try {
    const { csv, filename } = await viewer.exportSeriesCSV(id, scope, controller.signal);
    if (controller.signal.aborted) return;
    triggerBlobDownload([csv], filename);
  } catch (error) {
    if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
      tileError.value = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (downloadControllers.get(id) === controller) downloadControllers.delete(id);
    downloadingLayers.value = downloadingLayers.value.filter(item => item !== id);
  }
}
async function downloadLayer(id: string, multiscaleLevel?: number) {
  if (downloadingLayers.value.includes(id)) return;
  const layer = layers.value.find(candidate => candidate.id === id);
  if (!layer) return;
  if (isGeometryLayer(layer)) {
    const parsed = parseGeometryDefinition(layer.geometry);
    if (!parsed) return;
    downloadingLayers.value = [...downloadingLayers.value, id];
    tileError.value = '';
    try {
      const loaded = await context.geometries.load(layer.geometry);
      const title = layer.name ?? loaded.title;
      const windingRule = parsed.type === 'polygon' ? 'nonzero' : 'evenodd';
      const exported = exportGeometryGeoJSON(loaded, { name: layer.name, windingRule });
      triggerBlobDownload([JSON.stringify(exported, null, 2)], geometryDownloadFilename(title));
    } catch (error) {
      tileError.value = error instanceof Error ? error.message : String(error);
    } finally {
      downloadingLayers.value = downloadingLayers.value.filter(item => item !== id);
    }
    return;
  }
  if ((isComputeLayer(layer) && isSeriesLayer(layer, layers.value))
    || (!isComputeLayer(layer) && !rasterLayerIds.value.includes(layer.id))) return;
  const controller = new AbortController();
  downloadControllers.set(id, controller);
  downloadingLayers.value = [...downloadingLayers.value, id];
  tileError.value = '';
  try {
    const shownFrames = rasters.value.filter(raster => raster.id === id);
    if (shownFrames.length > 1) {
      throw new Error('Raster mosaics with multiple tiles at the same time cannot be exported as a single GeoTIFF.');
    }
    const rawFrame = shownFrames[0]?.frame ?? await viewer.rasterFrame(id);
    if (controller.signal.aborted) return;
    if (!rawFrame) throw new Error('No raster data available for the currently viewed time.');
    if ((rawFrame.info.overviews?.length ?? 0) > 0 && multiscaleLevel === undefined) {
      throw new Error('Choose a multiscale level to export as GeoTIFF.');
    }
    const frame = multiscaleLevel ? rasterOverviewFrame(rawFrame, multiscaleLevel) : rawFrame;
    const srcTitle = isDataLayer(layer) ? sourceLabels.value.find(source => source.id === layer.featureId)?.title : undefined;
    const baseName = isDataLayer(layer)
      ? (srcTitle && srcTitle !== layer.variable ? `${srcTitle}: ${layer.variable}` : layer.variable)
      : (layer.name ?? (layerVariableName(layer, layers.value) || layer.id));
    const name = multiscaleLevel !== undefined ? `${baseName}_level${frame.info.levelId ?? multiscaleLevel}` : baseName;
    const annual = sessions.value.some(session => session.state.raster?.groups.some(group => isAnnualRasterGroup(group)
      && group.assets.some(asset => asset.href === sourceAssetHref(frame))));
    const buffer = await exportFrameGeoTIFF(frame, { name, signal: controller.signal });
    if (controller.signal.aborted) return;
    triggerBlobDownload([buffer], geoTIFFFilename(name, frame, annual), 'image/tiff');
  } catch (error) {
    if (!controller.signal.aborted && !(error instanceof DOMException && error.name === 'AbortError')) {
      tileError.value = error instanceof Error ? error.message : String(error);
    }
  } finally {
    if (downloadControllers.get(id) === controller) downloadControllers.delete(id);
    downloadingLayers.value = downloadingLayers.value.filter(item => item !== id);
  }
}
function updateLayers(next: ViewerLayer[]) {
  if (!editable.value) return;
  publishLayers(next);
}
function publishLayers(next: ViewerLayer[]) {
  emit('update:layers', next);
  if (props.layers === undefined) { legacyVariables.value = next.filter(isDataLayer).map(layer => layer.variable); emit('update:variables', legacyVariables.value); }
}
</script>

<template>
  <MapOverlayLayout ref="overlayLayoutRef" class="observatory-viewer" :items="overlays" resizable :resize-label="labels.resize" :labels="labels.overlay" @padding="mapPadding = $event">
    <template #map><slot name="map" :layers="visibleLayers" :records="mapRecords" :highlighted-keys="highlightedKeys" :rasters="rasters" :series="chartLayers" :colors="layerColors" :range="timeRange" :padding="mapPadding" :projection="projection" :fit-extent="roiExtent" :fit-ready="fitReady" :initial-view="initialView" :attribution-target="attributionTarget" :draw-mode="polygonDraft?.mode" :polygon-preview="polygonDraft?.preview"><CatalogMap :records="mapRecords" :highlighted-keys="highlightedKeys" :rasters="rasters" :colors="layerColors" :projection="projection" :view-options="viewOptions" :interaction-options="interactionOptions" :locale="locale" :standard-uncertainty-label="labels.chart.standardUncertaintyLabel" :uncertainty-interval-label="labels.chart.uncertaintyIntervalLabel" :uncertainty-coverage-interval-label="labels.chart.uncertaintyCoverageIntervalLabel" :label="labels.layers" interactive :padding="mapPadding" :fit-extent="roiExtent" :fit-ready="fitReady" :initial-view="initialView" :attribution-target="attributionTarget" :draw-mode="polygonDraft?.mode" :polygon-preview="polygonDraft?.preview" @draw-rectangle="drawnRectangle = $event" @draw-point="onDrawPoint" @draw-move-point="onDrawMovePoint" @draw-hover="hoverPoint = $event" @draw-hover-target="mapHoverTarget = $event" @draw-edge-click="onDrawEdgeClick" @loading="tilesLoading = $event" @raster-error="tileError = $event" @over-budget="overBudget = $event" /></slot></template>
    <template #map-status><LoadingDots v-if="mapLoading" class="map-loading" :label="labels.loading" /><p v-if="zoomInNotice" class="map-zoom-in" role="status">{{ zoomInNotice }}</p></template>
    <template #layers><div class="layer-controls"><ViewerLayers ref="viewerLayersRef" :editable="editable" :can-edit="Boolean(editControls && !editable)" :hidden="hiddenLayers" :layers="layers" :rasters="rasterLayerIds" :pending="pendingLayerIds" :colors="layerColors" :sources="sourceLabels" :geometries="geometryLabels" :uncertainty="uncertaintyInputs" :multiscales="multiscaleInputs" :details="layerDetails" :technical="layerTechnical" :computed-metadata="computedMetadata" :locale="locale" :info-labels="labels.layerInfo" :label="labels.layers" :remove-label="labels.removeLayer" :download-label="labels.downloadLayer" :download-geometry-label="labels.downloadGeometry" :series-download-labels="labels.seriesDownload" :downloadable="downloadableLayers" :downloading="downloadingLayers" :show-label="labels.showLayer" :hide-label="labels.hideLayer" :add-labels="labels.addLayer" :builtins="builtinLayers" :catalog-href="catalogHref" :drawn-rectangle="drawnRectangle" :drawn-point="drawnPoint" :moved-point="movedPoint" :clicked-edge="clickedEdge" :hover-point="hoverPoint" :map-hover-target="mapHoverTarget" @highlight="layerHoveredKeys = $event" @polygon-draft="updatePolygonDraft" @update:hidden="updateHidden" @update:layers="updateLayers" @open-catalog="emit('open-catalog', $event)" @request-edit="startEditing()" @expanded="layersExpanded = $event" @download="downloadLayer" @download-series="downloadSeriesLayer" /><p v-if="tileError" role="alert">{{ tileError }}</p><p v-for="(error, id) in rasterErrors" :key="id" role="alert">{{ error }}</p><div v-for="[errId, errMsg] in layerComputationErrors" :key="`comp-err-${errId}`" class="computation-error-alert" role="alert"><span>{{ errMsg }}</span><button v-if="editable || editControls" type="button" class="edit-error-layer" @click="editLayerComputation(errId)"><Pencil :size="14" aria-hidden="true" />{{ labels.layerInfo.editComputation ?? 'Edit computation' }}</button></div><p v-for="error in nonLayerErrors" :key="error" role="alert">{{ error }}</p><template v-for="session in sessions" :key="session.href"><p v-if="session.state.error" role="alert">{{ session.state.error }}</p></template></div></template>
    <template #edit-layers><div class="edit-control map-control"><BlurHalo :source="editButton" /><button ref="editButton" class="edit-layers control-button" type="button" :aria-label="labels.editLayers" :title="labels.editLayers" :aria-pressed="editing" @click="editing = !editing"><Pencil :size="20" aria-hidden="true" /></button></div></template>
    <template #custom-view><CustomViewNotice :labels="labels.customView" :initially-open="noticeOpenInitially" /></template>
    <template #map-overlay><Teleport v-if="editControls && editTarget" :to="editTarget" defer><button class="edit-layers header-edit-layers" type="button" :aria-label="labels.editLayers" :title="labels.editLayers" :aria-pressed="editing" @click="editing = !editing"><Pencil :size="18" aria-hidden="true" /></button></Teleport><Teleport v-if="settingsTarget" :to="settingsTarget" defer><button class="reset-layout-button" type="button" @click="resetLayout($event)"><RotateCcw :size="16" aria-hidden="true" /><span>{{ labels.overlay.resetLayout ?? defaultOverlayLabels.resetLayout }}</span></button></Teleport>    <div v-if="showNotices" class="map-messages" :class="{ 'with-custom-view': customView }">
          <SourceNotices :notices="sourceNotices" :labels="noticeLabels" @dismiss="dismissNotices" />
        </div></template>
    <template #time>
      <MapSelector v-if="(charts.length && timeBounds[1] > 1) || hasMapTime" v-model:expanded="timeExpanded" class="time-control" :label="labels.time" :value="rangeLabel">
        <div class="combined-time">
          <TimeRangeTimeline v-if="hasChartTime || hasMapTime" v-model="timeRange" :minimum-span="chartMinimumSpan" v-model:map-time="selectedMapTime" :show-chart-range="hasChartTime" :bounds="hasChartTime ? timeBounds : rasterBounds" :map-bounds="hasMapTime ? rasterBounds : undefined" :map-time-layers="mapTimeLayers" :map-time-label="mapInstantLabel" :map-previous-disabled="mapStepDisabled[0]" :map-next-disabled="mapStepDisabled[1]" :locale="locale" :from-label="labels.from" :through-label="labels.through" :invalid-date-label="labels.invalidDate" :frame-labels="labels.mapFrames" @step-map-time="stepSharedMapTime" />
          <slot name="raster-time" :bounds="timeBounds" :range="timeRange" />
        </div>
      </MapSelector>
    </template>
    <template v-for="legend in rasterLegends" :key="legend.id" #[`legend-${legend.id}`]><RasterLegend :raster="legend.raster" :locale="locale" :layer-colors="legend.layers.map(id => layerColor(id, dark, layerColors))" :scale-changed="isScaleChanged(legend.id)" :labels="labels.legend" @scale="setColorScale(legend.id, { maximum: $event })" @minimum="setColorScale(legend.id, { minimum: $event })" @reset="resetColorScaleControl(legend.id)" /></template>
    <template #attribution><div ref="attributionTarget" class="map-attribution" /></template>
    <template v-for="chart in charts" :key="chart.id" #[`series-${chart.id}`]><div class="chart-slot-host"><TimeSeriesChart v-model:range="timeRange" v-model:cursor-time="cursorTime" :chart-id="chart.id" :chart-title="chart.title" :chart-descriptions="chart.descriptions" :draggable-series="draggableChartSeries(chart)" :highlighted-ids="highlightedKeys" :drop-state="chartDropState(chart)" :drawing-mode="chartDrawingMode(chart.id)" :uncertainty-mode="chartUncertaintyMode(chart.id)" :uncertainty-sigma="chartUncertaintySigma(chart.id)" :aggregation-step="chartAggregationStep(chart.id)" :aggregation-method="chartAggregationMethod(chart.id)" :series-options="seriesOptions" :drawing-labels="labels.drawing" :labels="labels.chart" @update:drawing-mode="updateChartDrawingMode(chart.id, $event)" @update:uncertainty-mode="updateChartUncertaintyMode(chart.id, $event)" @update:uncertainty-sigma="updateChartUncertaintySigma(chart.id, $event)" @update:aggregation-step="updateChartAggregationStep(chart.id, $event)" @update:aggregation-method="updateChartAggregationMethod(chart.id, $event)" @update:series-options="updateChartSeriesOptions(chart, $event)" @has-uncertainty="chartRuntimeUncertainty[chart.id] = $event" @highlight="setChartHoveredKeys(chart.id, $event)" :aggregation-levels="aggregationLevels" :aggregation-labels="labels.aggregation" :map-time="shownMapTime" :raster-years="hasMapTime ? mapYears : undefined" :client="series" :loading="chart.layers.some(layer => loadingSources.has(layer.source))" :loading-label="labels.loading" :variable="chart.layers[0]!.definition" :base-href="sources.find(source => source.id === chart.layers[0]!.featureId)?.href" :series="chart.layers" :colors="layerColors" :bounds="timeBounds" :locale="locale" :more="labels.readMore" :less="labels.readLess" :full-description="charts.length === 1" :notice="chartComputationNotice(chart)" @select-time="selectChartTime" @minimum-span="chartMinimumSpans[chart.id] = $event" @legend-drag-start="onLegendDragStart(chart.id, $event)" @legend-drag-hover="onLegendDragHover" @legend-drag-end="onLegendDragEnd" :info-label="labels.layerInfo.open"><template #info="{ layer, anchorEl, close, chartFullscreen, chartItemContext, updateChartItemOptions }"><LayerInfoPanel :fullscreen-id="`chart-info:${chart.id}:${layer?.id ?? chart.id}`" :parent-fullscreen="chartFullscreen" :editable="editable" :can-edit="Boolean(editControls && !editable)" :anchor-el="anchorEl" :row="chartTrackInfoRow(chart, layer)" :title="chartTrackInfoTitle(chart, layer)" :layers="layers" :inputs="infoTitles" :details="layerDetails" :technical="layerTechnical" :computed-metadata="computedMetadata" :locale="locale" :labels="labels.layerInfo" :compute-labels="labels.addLayer" :drawing-labels="labels.drawing" :aggregation-labels="labels.aggregation" :chart-labels="labels.chart" :chart-item-context="chartItemContext" @update:chart-item-options="updateChartItemOptions" @close="close" @save="next => { updateLayers(next); close(); }" @request-edit="startEditing()" /></template></TimeSeriesChart><div v-if="activeLegendDrag?.sourceChartId === chart.id && chart.layers.length > 1" class="chart-split-dropzone" :class="{ 'is-active': activeLegendDrag.hover?.kind === 'new' }" :data-chart-drop-new="chart.id" data-overlay-drag-ignore>{{ labels.chart.moveToNewChart ?? defaultViewerLabels.chart.moveToNewChart }}</div></div></template>
  </MapOverlayLayout>
</template>

<style scoped>
.observatory-viewer:has(.ol-attribution:not(.ol-collapsed)) { --attribution-min-width: 10rem; --overlay-center-max: 100%; }
.edit-control { position: relative; }
.edit-layers[aria-pressed="true"] { color: var(--control-active); outline: 2px solid currentColor; outline-offset: -2px; }
/* In a page header: a round icon button like the header's share button, green and outlined while editing. */
.header-edit-layers { --control-active: #d1f5a7; display: grid; flex: none; place-items: center; width: 2.25rem; height: 2.25rem; padding: 0; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; }
.header-edit-layers:hover { background: rgb(255 255 255 / 12%); }
.header-edit-layers:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
.reset-layout-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; width: 100%; min-height: 2.25rem; padding: 0.4rem 0.75rem; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); font: inherit; font-size: 0.85rem; font-weight: 600; cursor: pointer; }
.reset-layout-button:hover { border-color: var(--text-muted); background: color-mix(in srgb, var(--text) 6%, var(--surface)); }
.observatory-viewer :deep(.overlay-middle > .overlay-region:has(.viewer-layers)) { max-width: min(65%, 24rem); }
.time-control { min-width: 0; width: 100%; }
.time-control.is-expanded :deep(.selector-toggle) { position: absolute; top: 0; left: 0; min-height: 26px; z-index: 5; }
.time-control.is-expanded:has(.stacked-dates) :deep(.selector-toggle) { top: 28px; }
.time-control.is-expanded :deep(.selector-content) { margin-top: 0; padding-left: 3.5rem; }
.map-loading { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
.map-zoom-in { position: absolute; left: 50%; top: calc(50% + 1.5rem); max-width: calc(100% - 2rem); margin: 0; padding: 0.3rem 0.65rem; transform: translateX(-50%);
  border-radius: 999px; background: rgb(2 6 21 / 75%); color: #fff; font-size: 0.85rem; text-align: center; pointer-events: none; }
.layer-controls { display: flex; flex-direction: column; flex: 0 1 auto; min-width: 0; min-height: 0; max-width: 24rem; overflow-wrap: anywhere; }
.layer-controls > p { flex: none; }
:global(.overlay-item:has(> .layer-controls)) { display: flex; flex-direction: column; }
.map-messages { position: absolute; top: 0.5rem; left: 0.5rem; z-index: 6; display: flex; flex-direction: column; gap: 0.5rem; width: min(48rem, calc(100% - 1rem)); max-height: calc(100% - 1rem); pointer-events: none; }
.map-messages > * { pointer-events: auto; }
.map-messages.with-custom-view { top: 4.5rem; }
.layer-controls > p, .computation-error-alert { color: var(--text); background: var(--surface-raised); padding: 0.5rem; font-size: 0.8125rem; }
.computation-error-alert { display: grid; gap: 0.45rem; margin: 0.35rem 0 0; border-radius: 4px; border: 1px solid var(--border); }
.edit-error-layer { display: inline-flex; align-items: center; gap: 0.35rem; justify-self: start; min-height: 1.85rem; padding: 0.25rem 0.6rem; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); font: inherit; font-weight: 600; cursor: pointer; }
.edit-error-layer:hover { border-color: var(--accent); color: var(--accent); }
.combined-time { display: grid; gap: 1rem; }
.chart-slot-host { display: grid; gap: 0.45rem; width: 100%; min-width: 0; }
.chart-split-dropzone { padding: 0.45rem 0.75rem; border: 1.5px dashed var(--border); border-radius: 6px; background: var(--surface-raised); color: var(--text-muted); font-size: 0.75rem; font-weight: 600; text-align: center; }
.chart-split-dropzone.is-active { border-style: solid; border-color: var(--accent, var(--text)); color: var(--heading); background: color-mix(in srgb, var(--accent, var(--text)) 12%, var(--surface-raised)); }
.map-attribution { min-width: 2.25rem; min-height: 2.25rem; }
</style>
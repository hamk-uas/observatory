<script setup lang="ts">
import { computed, onBeforeUnmount, ref, watch } from 'vue';
import { Calculator, ChartNoAxesColumnIncreasing, Download, Info, Globe, Map as MapIcon, Pentagon, Plus, X } from '@lucide/vue';
import MapSelector from './MapSelector.vue';
import AddLayerPanel from './AddLayerPanel.vue';
import CustomPolygonDialog from './CustomPolygonDialog.vue';
import LayerInfoPanel from './LayerInfoPanel.vue';
import type { LayerDetails, LayerTechnicalDetails } from '../viewer/layer-info';
import { computeInputs, formatMultiscaleLevelLabel, groupLayerRows, isComputeLayer, isGeometryLayer, isSeriesLayer, layerVariableName, reorderLayerRows, type ComputeLayer, type GeometryLayer, type LayerRow, type RasterMultiscaleLevel, type ViewerLayer } from '../viewer/layers';
import { layerColor } from '../viewer/series-data';
import { useDarkTheme } from '../viewer/theme';
import { formatNumber } from '../number-format';
import { defaultLayerInfoLabels, defaultSeriesDownloadLabels, defaultViewerLabels, type AddLayerLabels, type LayerInfoLabels, type SeriesDownloadLabels } from '../labels';
import { parseGeometryDefinition, type BuiltinLayerOption } from '../viewer/geometry';
import type { CustomPolygonMode, CustomPolygonPreview, LonLat, MapHoverTarget } from '../viewer/custom-polygon';

const props = withDefaults(defineProps<{ editable?: boolean; canEdit?: boolean; layers: readonly ViewerLayer[]; rasters?: readonly string[]; pending?: readonly string[]; colors?: Record<string, number>; hidden?: readonly string[]; sources: readonly { id: string; title: string; global?: boolean }[]; geometries?: readonly { id: string; title: string; convertedEvenOdd?: boolean }[]; uncertainty?: Readonly<Record<string, { hasUncertainty: boolean; needsSpatialCorrelation: boolean }>>; multiscales?: Readonly<Record<string, readonly RasterMultiscaleLevel[] | undefined>>; label: string; removeLabel: string; downloadLabel?: string; downloadGeometryLabel?: string; seriesDownloadLabels?: SeriesDownloadLabels; downloadable?: readonly string[]; downloading?: readonly string[]; showLabel?: string; hideLabel?: string;
  /** Enables the plus button and Add layer panel. */ addLabels?: AddLayerLabels; infoLabels?: LayerInfoLabels; details?: LayerDetails; technical?: LayerTechnicalDetails; computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>; locale?: string; builtins?: readonly BuiltinLayerOption[]; catalogHref?: string; drawnRectangle?: readonly [number, number, number, number]; drawnPoint?: { point: LonLat; seq: number }; movedPoint?: { index: number; point: LonLat; seq: number }; clickedEdge?: { edgeIndex: number; seq: number }; hoverPoint?: LonLat; mapHoverTarget?: MapHoverTarget }>(), { editable: true, canEdit: false, hidden: () => [], rasters: () => [], pending: () => [], downloading: () => [], geometries: () => [], builtins: () => [], details: () => ({}), technical: () => ({}), computedMetadata: () => ({}), locale: 'en', infoLabels: () => defaultLayerInfoLabels, downloadLabel: () => defaultViewerLabels.downloadLayer, seriesDownloadLabels: () => defaultSeriesDownloadLabels, showLabel: 'Show', hideLabel: 'Hide' });
const emit = defineEmits<{ 'update:layers': [layers: ViewerLayer[]]; 'update:hidden': [ids: string[]]; 'open-catalog': [event: MouseEvent]; 'request-edit': []; highlight: [ids: string[]]; expanded: [expanded: boolean]; download: [id: string, level?: number]; 'download-series': [id: string, scope: 'current' | 'full']; 'polygon-draft': [draft: { mode: CustomPolygonMode; preview: CustomPolygonPreview } | undefined] }>();
// An empty view opens Layers so the Add layer button is at hand.
const expanded = ref(window.matchMedia('(min-width: 56.501rem)').matches || !props.layers.length);
// Hosts let an expanded Layers control shrink (its list then scrolls) instead of growing the map.
watch(expanded, value => emit('expanded', value), { immediate: true });
watch(() => props.layers.length === 0, empty => { if (empty) expanded.value = true; });
const adding = ref(false);
const creatingPolygon = ref<CustomPolygonMode>();
const editingGeometry = ref<GeometryLayer>();
const addButton = ref<HTMLButtonElement>();
const inspecting = ref<string>();
const infoAnchor = ref<HTMLButtonElement>();
const downloadMenuRowId = ref<string>();
const downloadMenuTop = ref('3.25rem');
const downloadMenuRef = ref<HTMLElement>();
let downloadMenuButton: HTMLButtonElement | undefined;
function closeDownloadMenu(restoreFocus = false) {
  downloadMenuRowId.value = undefined;
  if (restoreFocus) downloadMenuButton?.focus();
}
function toggleDownloadMenu(row: LayerRow, event: MouseEvent) {
  adding.value = false;
  clearPolygonDraft();
  inspecting.value = undefined;
  if (downloadMenuRowId.value === row.id) {
    closeDownloadMenu();
    return;
  }
  const btn = event.currentTarget as HTMLButtonElement;
  downloadMenuButton = btn;
  const hostEl = btn.closest('.viewer-layers');
  if (hostEl) {
    const btnRect = btn.getBoundingClientRect();
    const hostRect = hostEl.getBoundingClientRect();
    downloadMenuTop.value = `${Math.max(48, Math.round(btnRect.bottom - hostRect.top + 4))}px`;
  } else {
    downloadMenuTop.value = '3.25rem';
  }
  downloadMenuRowId.value = row.id;
}
function chooseSeriesDownload(layerId: string, scope: 'current' | 'full') {
  closeDownloadMenu(true);
  emit('download-series', layerId, scope);
}
function chooseMultiscaleRasterDownload(layerId: string, level: number) {
  closeDownloadMenu(true);
  emit('download', layerId, level);
}
function onDocumentPointerDown(event: PointerEvent) {
  if (!downloadMenuRowId.value) return;
  const targetNode = event.target as Node | null;
  if (targetNode && (downloadMenuRef.value?.contains(targetNode) || downloadMenuButton?.contains(targetNode))) return;
  closeDownloadMenu();
}
function onDocumentKeyDown(event: KeyboardEvent) {
  if (event.key === 'Escape' && downloadMenuRowId.value) {
    event.stopPropagation();
    closeDownloadMenu(true);
  }
}
watch(downloadMenuRowId, openId => {
  if (openId) {
    document.addEventListener('pointerdown', onDocumentPointerDown, true);
    document.addEventListener('keydown', onDocumentKeyDown, true);
  } else {
    document.removeEventListener('pointerdown', onDocumentPointerDown, true);
    document.removeEventListener('keydown', onDocumentKeyDown, true);
  }
});
function closeInfo() { inspecting.value = undefined; infoAnchor.value?.focus(); }
function showInfo(row: LayerRow, event: MouseEvent) {
  adding.value = false;
  clearPolygonDraft();
  closeDownloadMenu();
  infoAnchor.value = event.currentTarget as HTMLButtonElement;
  inspecting.value = inspecting.value === row.id ? undefined : row.id;
}
function saveInfo(layers: ViewerLayer[]) { if (props.editable) emit('update:layers', layers); closeInfo(); }
function editGeometry(id: string) {
  if (!props.editable) return;
  const layer = props.layers.find(candidate => candidate.id === id);
  if (!layer || !isGeometryLayer(layer)) return;
  const parsed = parseGeometryDefinition(layer.geometry);
  if (!parsed || parsed.type === 'builtin') return;
  inspecting.value = undefined;
  adding.value = false;
  editingGeometry.value = layer;
  creatingPolygon.value = parsed.type === 'rect' ? 'rectangle' : parsed.type === 'geojson' ? 'geojson' : 'polygon';
}
const hasActiveDraft = ref(false);
function clearPolygonDraft() {
  const shouldClear = creatingPolygon.value !== undefined || hasActiveDraft.value;
  creatingPolygon.value = undefined;
  editingGeometry.value = undefined;
  hasActiveDraft.value = false;
  if (shouldClear) emit('polygon-draft', undefined);
}
function closeAdd() {
  adding.value = false;
  clearPolygonDraft();
  addButton.value?.focus();
}
function onAddPolygonDraft(draft: { mode: CustomPolygonMode; preview: CustomPolygonPreview } | undefined) {
  hasActiveDraft.value = !!draft;
  emit('polygon-draft', draft);
}
function onPolygonPreview(preview: CustomPolygonPreview) {
  if (creatingPolygon.value) {
    hasActiveDraft.value = true;
    emit('polygon-draft', { mode: creatingPolygon.value, preview });
  }
}
function add(layer: Omit<GeometryLayer, 'id'> | Omit<ComputeLayer, 'id'>) {
  if (!props.editable) return;
  if (editingGeometry.value && isGeometryLayer(layer as ViewerLayer)) {
    const targetId = editingGeometry.value.id;
    emit('update:layers', props.layers.map(existing =>
      existing.id === targetId ? { ...existing, ...(layer as Omit<GeometryLayer, 'id'>), id: targetId } : existing));
    closeAdd();
    return;
  }
  const used = new Set(props.layers.map(existing => existing.id));
  let index = 1;
  while (used.has(`layer-${index}`)) index++;
  // New layers go on top, like catalog additions.
  emit('update:layers', [{ ...layer, id: `layer-${index}` }, ...props.layers]);
  closeAdd();
}
function onExpanded(value: boolean) {
  finish(true);
  if (!value) { adding.value = false; clearPolygonDraft(); inspecting.value = undefined; closeDownloadMenu(); hovered.value = undefined; }
}
function openCatalog(event: MouseEvent) {
  emit('open-catalog', event);
  closeAdd();
}
const moving = ref<string>();
const target = ref<string>();
const excluded = ref(new Set(props.hidden));
const rows = computed(() => groupLayerRows(props.editable ? props.layers : props.layers.filter(layer => layer.keepListed || !excluded.value.has(layer.id)), new Set(props.rasters)));
const hovered = ref<string>();
watch(() => rows.value.find(row => row.id === hovered.value)?.layers.map(layer => layer.id) ?? [], ids => {
  if (!ids.length) hovered.value = undefined;
  emit('highlight', ids);
});
watch(() => props.editable, editable => {
  if (!editable) {
    excluded.value = new Set(props.hidden);
    inspecting.value = undefined;
  }
  adding.value = false; clearPolygonDraft(); finish(true);
});
function inspectLayer(id: string) {
  adding.value = false;
  clearPolygonDraft();
  expanded.value = true;
  const matched = rows.value.find(row => row.id === id || row.layers.some(l => l.id === id));
  inspecting.value = matched?.id ?? id;
}
defineExpose({ inspectLayer });
// A new layer set in view mode (history navigation, host updates) resets visibility from the layers, as the viewer does;
// hiding a layer in view mode keeps the same layers, so it stays listed to be shown again.
watch(() => props.layers, () => { if (!props.editable) excluded.value = new Set(props.hidden); });
const infoRow = computed(() => rows.value.find(row => row.id === inspecting.value));
watch(infoRow, row => { if (!row) inspecting.value = undefined; });
const downloadMenuRow = computed(() => rows.value.find(row => row.id === downloadMenuRowId.value));
watch(downloadMenuRow, row => { if (!row) downloadMenuRowId.value = undefined; });
const targetAfter = computed(() => moving.value !== undefined && target.value !== undefined
  && rows.value.findIndex(row => row.id === moving.value) < rows.value.findIndex(row => row.id === target.value));
const sourceTitle = (row: LayerRow) => row.geometry
  ? props.geometries.find(geometry => geometry.id === row.id)?.title ?? row.layers.map(variable).join(', ')
  : row.layers.some(isComputeLayer) ? row.layers.map(variable).join(', ') : props.sources.find(source => source.id === row.featureId)?.title ?? row.featureId ?? row.id;
const dark = useDarkTheme();
/*
 * The expanded list is max-content wide (capped at the item's 24rem) and scrolls when it must. A scrollbar that appears
 * while the list settles (e.g. as labels load) narrows rows at the cap, so a long title wraps and keeps the content taller
 * than the list: the browser then keeps the scrollbar although the rows fit without it. Whenever the list or its rows
 * resize while it shows a scrollbar, it is laid out once without one; if the rows fit, it stays without.
 */
const list = ref<HTMLOListElement>();
let settleFrame = 0;
function settleScrollbar() {
  const element = list.value;
  if (!element || element.offsetWidth - element.clientWidth <= 0) return;
  element.style.overflowY = 'hidden';
  void element.scrollHeight;
  element.style.overflowY = '';
}
const listResize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(entries => {
  for (const entry of entries) if (!entry.target.isConnected) listResize?.unobserve(entry.target);
  cancelAnimationFrame(settleFrame);
  settleFrame = requestAnimationFrame(settleScrollbar);
});
watch(list, (element, previous) => {
  if (previous) listResize?.unobserve(previous);
  if (element) listResize?.observe(element);
});
function observeRow(element: unknown) { if (element instanceof Element) listResize?.observe(element); }
onBeforeUnmount(() => { document.removeEventListener('pointerdown', onDocumentPointerDown, true); document.removeEventListener('keydown', onDocumentKeyDown, true); emit('highlight', []); emit('polygon-draft', undefined); listResize?.disconnect(); cancelAnimationFrame(settleFrame); });
const rowColor = (row: LayerRow) => layerColor(row.raster || row.geometry || !row.featureId ? row.id : row.featureId, dark.value, props.colors);
const variable = (layer: ViewerLayer) => isGeometryLayer(layer) ? layer.geometry : isComputeLayer(layer) ? layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})` : layer.variable;
const addInputs = computed(() => props.layers.map(layer => ({ id: layer.id, computed: isComputeLayer(layer), title: isGeometryLayer(layer) ? layer.name ?? props.geometries.find(value => value.id === layer.id)?.title ?? layer.geometry : variable(layer),
  kind: isGeometryLayer(layer) ? 'geometry' as const : props.rasters.includes(layer.id) || (isComputeLayer(layer) && !isSeriesLayer(layer, props.layers)) ? 'raster' as const : 'series' as const,
  pending: props.pending.includes(layer.id),
  hasUncertainty: props.uncertainty?.[layer.id]?.hasUncertainty,
  needsSpatialCorrelation: props.uncertainty?.[layer.id]?.needsSpatialCorrelation,
  multiscaleLevels: props.multiscales?.[layer.id] })));
const isMultiscaleRaster = (row: LayerRow) => row.raster && (props.multiscales?.[row.id]?.length ?? 0) > 1;
const isSeriesRow = (row: LayerRow) => !row.raster && !row.geometry && row.layers.every(layer => !props.pending.includes(layer.id));
const geometryDownloadTitle = computed(() => props.downloadGeometryLabel ?? props.seriesDownloadLabels.geometryGeoJSON ?? defaultSeriesDownloadLabels.geometryGeoJSON ?? defaultViewerLabels.downloadGeometry ?? 'Download geometry as GeoJSON');
const isDownloadDisabled = (row: LayerRow) => props.downloading.includes(row.id) || (props.downloadable !== undefined && !props.downloadable.includes(row.id));
const isSeriesLayerDisabled = (layerId: string) => props.downloading.includes(layerId) || (props.downloadable !== undefined && !props.downloadable.includes(layerId));
const isSeriesRowDownloadDisabled = (row: LayerRow) => row.layers.every(layer => isSeriesLayerDisabled(layer.id));
const isSeriesRowDownloading = (row: LayerRow) => row.layers.some(layer => props.downloading.includes(layer.id));
const hasDependents = (row: LayerRow) => props.layers.some(layer => isComputeLayer(layer) && computeInputs(layer.compute).some(id => row.layers.some(input => input.id === id)));
const names = (row: LayerRow) => row.geometry ? sourceTitle(row) : row.layers.map(variable).join(', ');
const rowLabel = (row: LayerRow) => row.geometry ? names(row) : `${sourceTitle(row)}: ${names(row)}`;
const icon = (row: LayerRow) => row.geometry ? Pentagon : row.raster ? MapIcon : ChartNoAxesColumnIncreasing;
const iconClass = (row: LayerRow) => row.geometry ? 'layer-icon-geometry' : row.raster ? 'layer-icon-raster' : 'layer-icon-chart';
const shown = (row: LayerRow) => row.layers.filter(layer => !props.hidden.includes(layer.id));
let origin: { pointer: number; x: number; y: number; element: HTMLElement } | undefined;
function start(row: LayerRow, event: PointerEvent) {
  if (!props.editable || event.button !== 0 || (event.target as Element).closest('button, input')) return;
  moving.value = row.id;
  target.value = row.id;
  origin = { pointer: event.pointerId, x: event.clientX, y: event.clientY, element: event.currentTarget as HTMLElement };
  origin.element.setPointerCapture?.(event.pointerId);
  origin.element.focus({ preventScroll: true });
}
function track(event: PointerEvent) {
  if (!origin || event.pointerId !== origin.pointer || Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 4) return;
  document.documentElement.classList.add('observatory-grabbing');
  hovered.value = undefined;
  const row = document.elementFromPoint?.(event.clientX, event.clientY)?.closest<HTMLElement>('[data-layer-id]');
  if (row && origin.element.parentElement?.contains(row)) target.value = row.dataset.layerId;
}
function finish(cancel = false) {
  document.documentElement.classList.remove('observatory-grabbing');
  if (props.editable && !cancel && moving.value && target.value && moving.value !== target.value) emit('update:layers', reorderLayerRows(rows.value, moving.value, target.value));
  moving.value = undefined; target.value = undefined; origin = undefined;
}
function key(row: LayerRow, event: KeyboardEvent) {
  if (!props.editable || event.target !== event.currentTarget) return;
  if (event.key === 'Escape') { finish(true); return; }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const index = rows.value.findIndex(candidate => candidate.id === row.id);
  const neighbor = rows.value[index + (event.key === 'ArrowUp' ? -1 : 1)];
  if (neighbor) emit('update:layers', reorderLayerRows(rows.value, row.id, neighbor.id));
}
function toggle(row: LayerRow, visible: boolean) {
  const ids = row.layers.map(layer => layer.id);
  emit('update:hidden', visible ? props.hidden.filter(id => !ids.includes(id)) : [...props.hidden, ...ids.filter(id => !props.hidden.includes(id))]);
}
function remove(row: LayerRow) {
  if (!props.editable || hasDependents(row)) return;
  const ids = row.layers.map(layer => layer.id);
  emit('update:layers', props.layers.filter(layer => !ids.includes(layer.id)));
}
</script>

<template>
  <MapSelector v-model:expanded="expanded" class="viewer-layers" :class="{ 'has-floating-content': adding || !!creatingPolygon || !!infoRow || !!downloadMenuRow, 'is-readonly': !editable }" :label="label" :value="formatNumber(rows.length, locale)" :aria-label="label" @update:expanded="onExpanded">
    <template v-if="editable && addLabels && expanded" #actions>
      <button ref="addButton" class="add-layer" type="button" aria-haspopup="dialog" :aria-expanded="adding || !!creatingPolygon" :title="addLabels.open" @click="inspecting = undefined; closeDownloadMenu(); expanded = true; (adding || creatingPolygon) ? closeAdd() : adding = true"><Plus :size="18" aria-hidden="true" /><span>{{ addLabels.open }}</span></button>
    </template>
    <ol v-if="rows.length" ref="list">
      <li v-for="row in rows" :key="row.id" :ref="observeRow" :data-layer-id="row.id" data-overlay-drag-ignore :tabindex="editable ? 0 : undefined" :aria-label="rowLabel(row)"
        :class="{ 'is-highlighted': hovered === row.id, 'is-dragging': moving === row.id, 'is-target': moving && target === row.id && moving !== row.id, 'is-target-after': target === row.id && targetAfter }"
        @pointerenter="hovered = row.id" @pointerleave="hovered = undefined"
        @pointerdown.stop="start(row, $event)" @pointermove.stop="track" @pointerup.stop="finish()" @pointercancel.stop="hovered = undefined; finish(true)" @keydown.stop="key(row, $event)"
        @touchmove="origin && $event.cancelable && $event.preventDefault()">
        <span class="layer-highlight" aria-hidden="true" data-blur-halo="ignore" />
        <input class="layer-visibility" type="checkbox" :checked="shown(row).length === row.layers.length" :indeterminate="shown(row).length > 0 && shown(row).length < row.layers.length" :aria-label="rowLabel(row)" :title="`${shown(row).length ? hideLabel : showLabel} ${names(row)}`" @change="toggle(row, ($event.target as HTMLInputElement).checked)" />
        <span class="layer-name">
          <span class="layer-title">
            <span v-if="row.layers.every(layer => pending.includes(layer.id))" class="layer-icon" aria-hidden="true" />
            <component :is="icon(row)" v-else class="layer-icon" :class="iconClass(row)" :size="16" :style="{ color: rowColor(row) }" aria-hidden="true" />
            <strong>{{ sourceTitle(row) }}<template v-if="row.layers.some(isComputeLayer)">{{ ' ' }}<Calculator class="layer-computed" :size="14" :aria-label="addLabels?.compute ?? defaultViewerLabels.addLayer.compute" /></template></strong>
            <Globe v-if="!row.geometry && sources.find(source => source.id === row.featureId)?.global" class="layer-global" :size="16" :style="{ color: hovered === row.id ? 'var(--control-active)' : rowColor(row), flexShrink: 0 }" aria-hidden="true" />
          </span>
          <template v-if="!row.geometry"><small v-for="layer in row.layers" :key="layer.id" class="layer-variable" :class="{ 'is-hidden': hidden.includes(layer.id) }">{{ layerVariableName(layer, layers) }}</small></template>
        </span>
        <button v-if="isSeriesRow(row)" class="control-button download-layer download-series-layer" type="button" aria-haspopup="menu" :aria-expanded="downloadMenuRowId === row.id" :disabled="isSeriesRowDownloadDisabled(row)" :aria-busy="isSeriesRowDownloading(row) || undefined" :title="`${seriesDownloadLabels.open}: ${names(row)}`" :aria-label="`${seriesDownloadLabels.open}: ${names(row)}`" @click.stop="toggleDownloadMenu(row, $event)"><Download :size="16" aria-hidden="true" /></button>
        <button v-else-if="isMultiscaleRaster(row)" class="control-button download-layer download-multiscale-layer" type="button" aria-haspopup="menu" :aria-expanded="downloadMenuRowId === row.id" :disabled="isDownloadDisabled(row)" :aria-busy="downloading.includes(row.id) || undefined" :title="`${seriesDownloadLabels.multiscaleGeoTIFF ?? defaultSeriesDownloadLabels.multiscaleGeoTIFF}: ${names(row)}`" :aria-label="`${seriesDownloadLabels.multiscaleGeoTIFF ?? defaultSeriesDownloadLabels.multiscaleGeoTIFF}: ${names(row)}`" @click.stop="toggleDownloadMenu(row, $event)"><Download :size="16" aria-hidden="true" /></button>
        <button v-else-if="row.raster" class="control-button download-layer" type="button" :disabled="isDownloadDisabled(row)" :aria-busy="downloading.includes(row.id) || undefined" :title="`${downloadLabel}: ${names(row)}`" :aria-label="`${downloadLabel}: ${names(row)}`" @click="emit('download', row.id)"><Download :size="16" aria-hidden="true" /></button>
        <button v-else-if="row.geometry" class="control-button download-layer download-geometry-layer" type="button" :disabled="isDownloadDisabled(row)" :aria-busy="downloading.includes(row.id) || undefined" :title="`${geometryDownloadTitle}: ${names(row)}`" :aria-label="`${geometryDownloadTitle}: ${names(row)}`" @click="emit('download', row.id)"><Download :size="16" aria-hidden="true" /></button>
        <button class="control-button layer-info" type="button" aria-haspopup="dialog" :aria-expanded="inspecting === row.id" :title="`${infoLabels.open}: ${names(row)}`" :aria-label="`${infoLabels.open}: ${names(row)}`" @click="showInfo(row, $event)"><Info :size="16" aria-hidden="true" /></button>
        <button v-if="editable" class="control-button remove-layer" type="button" :disabled="hasDependents(row)" :title="hasDependents(row) ? addLabels?.dependency : `${removeLabel} ${names(row)}`" :aria-label="`${removeLabel} ${names(row)}`" @click="remove(row)"><X :size="16" /></button>
      </li>
    </ol>
    <template v-if="editable && addLabels">
      <AddLayerPanel v-if="adding" :builtins="builtins" :layers="addInputs" :computed-metadata="computedMetadata" :labels="addLabels" :locale="locale" :catalog-href="catalogHref" :drawn-bounds="drawnRectangle" :drawn-point="drawnPoint" :moved-point="movedPoint" :clicked-edge="clickedEdge" :hover-point="hoverPoint" :map-hover-target="mapHoverTarget" @add="add" @polygon-draft="onAddPolygonDraft" @close="closeAdd" @open-catalog="openCatalog" />
      <CustomPolygonDialog v-if="creatingPolygon" :key="editingGeometry?.id ?? creatingPolygon" :mode="creatingPolygon" :initial-layer="editingGeometry" :labels="addLabels" :drawn-bounds="drawnRectangle" :drawn-point="drawnPoint" :moved-point="movedPoint" :clicked-edge="clickedEdge" :hover-point="hoverPoint" :map-hover-target="mapHoverTarget" @add="add" @close="closeAdd" @preview="onPolygonPreview" />
    </template>
    <LayerInfoPanel v-if="infoRow" :key="infoRow.id" :fullscreen-id="`layer-info:${infoRow.id}`" :editable="editable" :can-edit="Boolean(canEdit)" :anchor-el="infoAnchor" :row="infoRow" :title="sourceTitle(infoRow)" :layers="layers" :inputs="addInputs" :details="details" :technical="technical" :computed-metadata="computedMetadata" :locale="locale" :labels="infoLabels" :compute-labels="addLabels ?? defaultViewerLabels.addLayer" :geometry-even-odd="props.geometries.find(geometry => geometry.id === infoRow?.id)?.convertedEvenOdd" @close="closeInfo" @save="saveInfo" @edit-geometry="editGeometry" @request-edit="emit('request-edit')" />
    <div v-if="downloadMenuRow" ref="downloadMenuRef" class="map-floating-panel map-control-surface series-download-menu" role="menu" :aria-label="`${isMultiscaleRaster(downloadMenuRow) ? (seriesDownloadLabels.multiscaleGeoTIFF ?? defaultSeriesDownloadLabels.multiscaleGeoTIFF) : seriesDownloadLabels.open}: ${names(downloadMenuRow)}`" :style="{ top: downloadMenuTop }" data-selector-escape data-overlay-drag-ignore>
      <div class="series-download-header">
        <strong>{{ names(downloadMenuRow) }}</strong>
        <button class="control-button close-button" type="button" :title="seriesDownloadLabels.close" :aria-label="seriesDownloadLabels.close" @click="closeDownloadMenu(true)"><X :size="16" aria-hidden="true" /></button>
      </div>
      <template v-if="isMultiscaleRaster(downloadMenuRow)">
        <button v-for="entry in (props.multiscales?.[downloadMenuRow.id] ?? [])" :key="entry.level" class="series-download-option" type="button" role="menuitem" :disabled="isDownloadDisabled(downloadMenuRow)" :data-download-level="entry.level" :data-download-layer="downloadMenuRow.id" @click="chooseMultiscaleRasterDownload(downloadMenuRow.id, entry.level)">{{ formatMultiscaleLevelLabel(entry, locale) }}</button>
      </template>
      <template v-else>
        <template v-for="seriesLayer in downloadMenuRow.layers" :key="seriesLayer.id">
          <span v-if="downloadMenuRow.layers.length > 1" class="series-download-var">{{ layerVariableName(seriesLayer, layers) }}</span>
          <button class="series-download-option" type="button" role="menuitem" :disabled="isSeriesLayerDisabled(seriesLayer.id)" data-download-scope="current" :data-download-layer="seriesLayer.id" @click="chooseSeriesDownload(seriesLayer.id, 'current')">{{ seriesDownloadLabels.currentRange }}</button>
          <button class="series-download-option" type="button" role="menuitem" :disabled="isSeriesLayerDisabled(seriesLayer.id)" data-download-scope="full" :data-download-layer="seriesLayer.id" @click="chooseSeriesDownload(seriesLayer.id, 'full')">{{ seriesDownloadLabels.fullRange }}</button>
        </template>
      </template>
    </div>
  </MapSelector>
</template>
<style scoped>
.viewer-layers { box-sizing: border-box; max-width: 100%; }
/* A flex column chain down to the list, so a height-limited overlay item shrinks the scrolling list, not the heading. */
.viewer-layers, .viewer-layers :deep(.selector-body), .viewer-layers :deep(.selector-content) { display: flex; flex-direction: column; min-height: 0; }
.viewer-layers :deep(.selector-body), .viewer-layers :deep(.selector-content) { flex: 0 1 auto; }
.viewer-layers :deep(.selector-heading) { flex: none; }
.viewer-layers.is-expanded { width: max-content; min-width: 12rem; }
.viewer-layers :deep(.selector-toggle) { flex: none; grid-template-columns: auto 20px; }
.viewer-layers :deep(.selector-heading) { justify-content: space-between; }
.viewer-layers :deep(.add-layer-panel), .viewer-layers :deep(.custom-polygon-dialog) { top: 3.25rem; bottom: auto; }
.add-layer { display: flex; align-items: center; gap: 0.4rem; flex: none; min-height: 2.25rem; padding: 0.35rem 0.5rem; border: 1px dashed color-mix(in srgb, currentColor 45%, transparent); border-radius: 4px; background: transparent; color: inherit; font: inherit; font-size: 0.8125rem; font-weight: 600; cursor: pointer; }
.layer-computed { display: inline; vertical-align: -0.15em; color: var(--text-muted); }
.add-layer:hover, .add-layer[aria-expanded="true"] { color: var(--control-active); border-color: currentColor; }
ol { flex: 0 1 auto; min-height: 0; margin: 0; padding: 0; list-style: none; max-height: min(24rem, 50svh); overflow: auto; }
/* In a side column the overlay layout bounds the list (it shrinks with the item), so it may use all the room there. */
.overlay-middle ol { max-height: none; }
/* Rows drag immediately on touch: no page scroll, and (WebKit needs the prefixes) no long-press text selection or callout. */
li { position: relative; isolation: isolate; display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.25rem; cursor: grab; touch-action: none; -webkit-user-select: none; user-select: none; -webkit-touch-callout: none; }
.is-readonly li { cursor: auto; touch-action: auto; -webkit-user-select: text; user-select: text; -webkit-touch-callout: default; }
li:focus-visible { outline-offset: -2px; }
.layer-highlight { position: absolute; inset: 0; z-index: -1; pointer-events: none; background: rgb(255 243 106 / 18%); opacity: 0; transition: opacity 140ms ease-out; }
.is-highlighted > .layer-highlight { opacity: 1; }
.is-dragging { opacity: 0.5; cursor: grabbing; }
.is-target { box-shadow: inset 0 2px var(--control-active); }
.is-target.is-target-after { box-shadow: inset 0 -2px var(--control-active); }
.layer-visibility { flex: none; width: 1.1rem; height: 1.1rem; margin: 0; accent-color: var(--control-active); cursor: pointer; }
.layer-title { display: flex; align-items: center; gap: 0.4rem; }
.layer-variable { padding-inline-start: 1.4rem; }
.layer-variable.is-hidden, li:has(.layer-visibility:not(:checked):not(:indeterminate)) :is(.layer-title, .layer-variable) { opacity: 0.55; }
.layer-icon { flex: none; }
span.layer-icon { width: 16px; height: 16px; }
.layer-name { display: grid; gap: 0.15rem; flex: 1; min-width: 0; overflow-wrap: anywhere; }
strong { font-size: 0.8125rem; }
small { font-size: 0.75rem; }
.download-layer, .remove-layer { flex: none; width: 2rem; height: 2rem; }
.series-download-menu { right: 0; left: auto; bottom: auto; min-width: 14rem; max-width: min(20rem, calc(100vw - 1.5rem)); padding: 0.45rem; display: grid; gap: 0.25rem; z-index: 12; }
.series-download-header { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; padding: 0.15rem 0.25rem 0.25rem; border-bottom: 1px solid var(--border); font-size: 0.75rem; }
.series-download-header .close-button { width: 1.5rem; height: 1.5rem; }
.series-download-var { padding: 0.25rem 0.35rem 0.05rem; font-size: 0.75rem; font-weight: 600; color: var(--text-muted); }
.series-download-option { display: flex; align-items: center; width: 100%; min-height: 2rem; padding: 0.35rem 0.5rem; border: 1px solid transparent; border-radius: 4px; background: transparent; color: var(--text); font: inherit; font-size: 0.8125rem; text-align: left; cursor: pointer; }
.series-download-option:hover:not(:disabled), .series-download-option:focus-visible { background: color-mix(in srgb, var(--text) 10%, transparent); border-color: var(--border); }
.series-download-option:disabled { opacity: 0.5; cursor: default; }
</style>
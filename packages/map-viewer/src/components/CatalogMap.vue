<script setup lang="ts">
import 'ol/ol.css';
import { computed, getCurrentInstance, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Map from 'ol/Map';
import View, { type ViewOptions } from 'ol/View';
import Feature from 'ol/Feature';
import Attribution from 'ol/control/Attribution';
import { defaults as defaultInteractions, type DefaultsOptions } from 'ol/interaction/defaults';
import PointerInteraction from 'ol/interaction/Pointer';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { get as getProjection, toLonLat, transform, transformExtent } from 'ol/proj';
import type Geometry from 'ol/geom/Geometry';
import LineString from 'ol/geom/LineString';
import MultiPolygon from 'ol/geom/MultiPolygon';
import Point from 'ol/geom/Point';
import Polygon, { fromExtent } from 'ol/geom/Polygon';
import type { FeatureLike } from 'ol/Feature';
import { Circle, Fill, Stroke, Style, Text } from 'ol/style';
import { Map as MapIcon } from '@lucide/vue';
import { ensureProjection, geometryLabelPoint, isGlobalSpatialRecord, mapGeometryKey, projectGeometry, resolveRegisteredProjection, spatialFrame, spatialGeometries, unionExtents } from '../catalog/spatial';
import { clampLonLat, type CustomPolygonMode, type CustomPolygonPreview, type MapHoverTarget } from '../viewer/custom-polygon';
import { layerColor } from '../viewer/series-data';
import { isDocumentDark, observeDarkTheme } from '../viewer/theme';
import { createBlueMarbleSource, finlandTileGrid } from './blue-marble';
import { mountAttribution } from './attribution';
import '../theme.css';
import './map-controls.css';
import { createRasterTileQueue, createRasterTileSource, mapDimming, rasterLayout, rasterReadBudget, rasterVariableLabel, type RasterDisplay } from '../viewer/raster-tiles';
import { unByKey } from 'ol/Observable';
import type { EventsKey } from 'ol/events';
import { registerDebugMap } from '../viewer/debug';
import { useRasterInspection, type MapInspectionInterval, type MapRecordInspection, type RecordInspectionSample } from '../viewer/useRasterInspection';
import { formatUnit } from '../units';
import { formatAlignedQuantities, formatIntervalBounds, formatQuantity, formatUncertaintyComponent, uncertaintyCoverageFactor, type FormattedQuantity, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { defaultChartLabels, formatLabel } from '../labels';
import { useUncertaintyFormat } from '../viewer/context';

const props = withDefaults(defineProps<{ record?: unknown; records?: readonly { key: string; record: unknown; raster?: boolean; order?: number; colorKey?: string; fillColor?: string; inspection?: MapRecordInspection; label?: string; labelOrder?: number; hideFootprint?: boolean; hideLabel?: boolean; skipFit?: boolean; selectable?: boolean }[]; rasters?: readonly RasterDisplay[]; selectedKeys?: readonly string[]; highlightedKeys?: readonly string[]; selectionMode?: 'geometry' | 'cycle'; inherited?: unknown; label: string; interactive?: boolean; padding?: number[]; attributionTarget?: HTMLElement; projection?: string; locale?: string; uncertaintyFormat?: UncertaintyDisplayFormat; standardUncertaintyLabel?: string; uncertaintyIntervalLabel?: string; uncertaintyCoverageIntervalLabel?: string; fitReady?: boolean; fitExtent?: number[]; initialView?: { center: [number, number]; zoom: number }; colors?: Record<string, number>; viewOptions?: Partial<ViewOptions>; interactionOptions?: DefaultsOptions; drawMode?: CustomPolygonMode; polygonPreview?: CustomPolygonPreview }>(), { fitReady: true });
/** `over-budget` labels the rasters skipped because the view would read too much of them (see `rasterReadBudget`). */
const emit = defineEmits<{ select: [keys: string[]]; 'raster-error': [message: string]; loading: [value: boolean]; 'over-budget': [labels: string[]]; 'draw-rectangle': [bounds: [number, number, number, number]]; 'draw-point': [point: [number, number]]; 'draw-move-point': [payload: { index: number; point: [number, number] }]; 'draw-hover': [point: [number, number] | undefined]; 'draw-hover-target': [target: MapHoverTarget | undefined]; 'draw-edge-click': [edgeIndex: number] }>();
// The pointer cursor promises a click action, so it is shown only when the host handles selection.
const instance = getCurrentInstance();
const selectsOnClick = () => !!instance?.vnode.props?.onSelect;
function isCollection(record: unknown): boolean {
  return typeof record === 'object' && record !== null && 'type' in record && record.type === 'Collection';
}

function visibleGeometries(record: unknown, inherited?: unknown) {
  return props.interactive && isGlobalSpatialRecord(record) ? [] : spatialGeometries(record, inherited);
}
function rasterGeometries(entry: NonNullable<typeof props.records>[number]): { geometry: Geometry; sourceProjection: string }[] | undefined {
  if (!entry.raster) return undefined;
  const displays = (props.rasters ?? []).filter(display => display.id === entry.key && display.frame.footprint === undefined);
  if (!displays.length) return undefined;
  const byProjection = new globalThis.Map<string, number[][]>();
  for (const display of displays) {
    const sourceProjection = display.frame.info.projection ?? 'EPSG:4326';
    if (!getProjection(sourceProjection)) return undefined;
    try {
      const { extent } = rasterLayout(display.frame);
      if (props.interactive && sourceProjection === 'EPSG:4326'
        && extent[2]! - extent[0]! >= 360 - 1e-8 && extent[1]! <= -90 && extent[3]! >= 90) continue;
      const group = byProjection.get(sourceProjection);
      if (group) group.push(extent); else byProjection.set(sourceProjection, [extent]);
    } catch { return undefined; }
  }
  return [...byProjection].map(([sourceProjection, extents]) => ({ geometry: unionExtents(extents), sourceProjection }));
}
function recordGeometries(entry: NonNullable<typeof props.records>[number]): { geometry: Geometry; sourceProjection: string }[] {
  if (props.interactive && isGlobalSpatialRecord(entry.record)) return [];
  return rasterGeometries(entry) ?? spatialGeometries(entry.record).map(geometry => ({ geometry, sourceProjection: 'EPSG:4326' }));
}
const shapes = computed(() => [
  ...visibleGeometries(props.record, props.inherited).map(geometry => ({ geometry, sourceProjection: 'EPSG:4326', key: undefined as string | undefined, collection: isCollection(props.record), raster: false, colorKey: undefined as string | undefined, fillColor: undefined as string | undefined, inspection: undefined as MapRecordInspection | undefined, order: undefined as number | undefined, hideFootprint: false, label: undefined as string | undefined, labelOrder: undefined as number | undefined, hideLabel: true, skipFit: false, selectable: true })),
  ...(props.records ?? []).flatMap(entry => recordGeometries(entry).map(({ geometry, sourceProjection }) => ({ geometry, sourceProjection, key: entry.key, collection: isCollection(entry.record), raster: entry.raster, colorKey: entry.colorKey, fillColor: entry.fillColor, inspection: entry.inspection, order: entry.order, hideFootprint: entry.hideFootprint, label: entry.label, labelOrder: entry.labelOrder, hideLabel: entry.hideLabel, skipFit: entry.skipFit, selectable: entry.selectable !== false }))),
].map(shape => ({ ...shape, geometryKey: shape.sourceProjection === 'EPSG:4326' ? mapGeometryKey(shape.geometry) : `${shape.sourceProjection}|${mapGeometryKey(shape.geometry)}` })));
const target = ref<HTMLDivElement>();
let map: Map | undefined;
const featureInspections = new WeakMap<FeatureLike, MapRecordInspection>();
function inspectRecordsAtPixel(pixel: number[]): RecordInspectionSample[] {
  if (!map || isDrawingOnMap()) return [];
  const found: RecordInspectionSample[] = [];
  const seen = new Set<string>();
  map.forEachFeatureAtPixel(pixel, feature => {
    const inspection = featureInspections.get(feature);
    if (!inspection) return;
    const key = String(feature.get('nodeKey') ?? '');
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ id: key, inspection });
  }, { hitTolerance: 0, layerFilter: layer => vectorLayers.some(candidate => candidate === layer) });
  return found;
}
const { tooltip, samples, recordSamples, position: tooltipPosition, caret: tooltipCaret, hide: hideTooltip, consumeDismissal, refresh: refreshInspection } = useRasterInspection(
  target,
  () => map,
  () => props.rasters,
  () => props.padding,
  message => emit('raster-error', message),
  inspectRecordsAtPixel,
  () => shapes.value.some(shape => !!shape.inspection),
);
const activeUncertaintyFormat = useUncertaintyFormat(() => props.uncertaintyFormat);
const uncertaintyLineLabel = computed(() => props.standardUncertaintyLabel ?? defaultChartLabels.standardUncertaintyLabel!);
function formatRasterSample(entry: (typeof samples.value)[number]): FormattedQuantity {
  const unit = formatUnit(entry.raster.frame.variable.attrs.units);
  const rawPdf = entry.raster.frame.variable.attrs.pdf_shape;
  return formatQuantity(entry.value, {
    locale: props.locale ?? 'en',
    unit,
    uncertainty: entry.uncertainty,
    uncertaintyFormat: activeUncertaintyFormat.value,
    pdfShape: typeof rawPdf === 'string' ? rawPdf : undefined,
  });
}
function formatRecordSample(entry: RecordInspectionSample): FormattedQuantity {
  return formatQuantity(entry.inspection.value, {
    locale: props.locale ?? 'en',
    unit: formatUnit(entry.inspection.units),
    uncertainty: entry.inspection.uncertainty,
    uncertaintyFormat: activeUncertaintyFormat.value,
    pdfShape: entry.inspection.pdfShape,
  });
}
function formatRasterComponent(value: number, units: unknown): string {
  return formatUncertaintyComponent(value, {
    locale: props.locale ?? 'en',
    unit: formatUnit(units),
    uncertaintyFormat: activeUncertaintyFormat.value,
  });
}
function formatInspectionIntervalLabel(interval: MapInspectionInterval): string {
  if (interval.label) return interval.label;
  if (interval.coverage !== undefined && Number.isFinite(interval.coverage) && interval.coverage > 0 && interval.coverage < 1) {
    const coverage = new Intl.NumberFormat(props.locale ?? 'en', { style: 'percent', maximumFractionDigits: 1 }).format(interval.coverage);
    return formatLabel(props.uncertaintyCoverageIntervalLabel ?? defaultChartLabels.uncertaintyCoverageIntervalLabel!, { coverage });
  }
  return props.uncertaintyIntervalLabel ?? defaultChartLabels.uncertaintyIntervalLabel!;
}
function formatInspectionIntervalBounds(interval: MapInspectionInterval, units: unknown): string {
  return formatIntervalBounds(interval.lower, interval.upper, {
    locale: props.locale ?? 'en',
    unit: formatUnit(units),
  });
}
const isMultiSampleTooltip = computed(() => samples.value.length + recordSamples.value.length > 1);
const alignedMapTooltipRows = computed(() => {
  if (!isMultiSampleTooltip.value) return [];
  const locale = props.locale ?? 'en';
  const coverageFactor = uncertaintyCoverageFactor(activeUncertaintyFormat.value);
  const rasterBaseLabels = samples.value.map(entry => {
    const varLabel = rasterVariableLabel(entry.raster.frame);
    const src = entry.raster.sourceTitle?.trim();
    return src && src !== varLabel ? `${src}: ${varLabel}` : varLabel;
  });
  const recordBaseLabels = recordSamples.value.map(entry => {
    const title = entry.inspection.title;
    const variable = entry.inspection.variable?.trim();
    return variable && variable !== title ? `${title}: ${variable}` : title;
  });
  const baseLabelCounts = new globalThis.Map<string, number>();
  for (const base of [...rasterBaseLabels, ...recordBaseLabels]) {
    baseLabelCounts.set(base, (baseLabelCounts.get(base) ?? 0) + 1);
  }

  const aligned = formatAlignedQuantities([
    ...samples.value.map(entry => {
      const rawPdf = entry.raster.frame.variable.attrs.pdf_shape;
      return {
        value: entry.value,
        locale,
        unit: formatUnit(entry.raster.frame.variable.attrs.units),
        uncertainty: entry.uncertainty,
        coverageFactor,
        pdfShape: typeof rawPdf === 'string' ? rawPdf : undefined,
      };
    }),
    ...recordSamples.value.map(entry => ({
      value: entry.inspection.value,
      locale,
      unit: formatUnit(entry.inspection.units),
      uncertainty: entry.inspection.uncertainty,
      coverageFactor,
      pdfShape: entry.inspection.pdfShape,
    })),
  ]);

  const rows: { key: string; label: string; iconColor: string; parts: (typeof aligned)[number]; details: string[] }[] = [];
  samples.value.forEach((entry, index) => {
    const base = rasterBaseLabels[index]!;
    const label = (baseLabelCounts.get(base) ?? 0) > 1 ? `${base} (${entry.raster.frame.asset.key})` : base;
    const details: string[] = [];
    for (const [compName, compValue] of Object.entries(entry.uncertaintyComponents ?? {})) {
      details.push(`${compName}: ${formatRasterComponent(compValue, entry.raster.frame.variable.attrs.units)}`);
    }
    for (const interval of entry.uncertaintyIntervals ?? []) {
      details.push(`${formatInspectionIntervalLabel(interval)}: ${formatInspectionIntervalBounds(interval, entry.raster.frame.variable.attrs.units)}`);
    }
    rows.push({
      key: `raster:${entry.raster.id}:${index}`,
      label,
      iconColor: layerColor(entry.raster.id, true, props.colors),
      parts: aligned[index]!,
      details,
    });
  });

  const offset = samples.value.length;
  recordSamples.value.forEach((entry, index) => {
    const base = recordBaseLabels[index]!;
    const label = (baseLabelCounts.get(base) ?? 0) > 1 && entry.inspection.subtitle
      ? `${base} (${entry.inspection.subtitle})`
      : base;
    const details: string[] = [];
    if (entry.inspection.note) details.push(entry.inspection.note);
    for (const [compName, compValue] of Object.entries(entry.inspection.uncertaintyComponents ?? {})) {
      details.push(`${compName}: ${formatRasterComponent(compValue, entry.inspection.units)}`);
    }
    for (const interval of entry.inspection.uncertaintyIntervals ?? []) {
      details.push(`${formatInspectionIntervalLabel(interval)}: ${formatInspectionIntervalBounds(interval, entry.inspection.units)}`);
    }
    rows.push({
      key: `record:${entry.id}:${index}`,
      label,
      iconColor: entry.inspection.iconColor ?? layerColor(entry.id, true, props.colors),
      parts: aligned[offset + index]!,
      details,
    });
  });

  return rows;
});
const alignedMapTooltipDetails = computed(() => alignedMapTooltipRows.value.flatMap(row =>
  row.details.map((detail, index) => ({ key: `${row.key}:${index}`, label: row.label, iconColor: row.iconColor, detail })),
));
let observer: IntersectionObserver | undefined;
let dark = isDocumentDark();
let stopThemeObserver: (() => void) | undefined;
let resize: ResizeObserver | undefined;
let visible = false;
let dirty = true;
// Measuring the map forces a synchronous layout, so it happens only after a resize, not on every data update.
let sizeStale = true;
let fitPending = true;
let initialViewApplied = false;
let fitTimer: ReturnType<typeof setTimeout> | undefined;
let attribution: Attribution | undefined;
const mapDimmingColor = `rgb(0 0 0 / ${mapDimming})`;
const basemapLayer = new TileLayer<ReturnType<typeof createBlueMarbleSource>>({ preload: 0 });
let attributionHalo: ReturnType<typeof mountAttribution> | undefined;
const rasterCache = new globalThis.Map<string, TileLayer<ReturnType<typeof createRasterTileSource>>>();
const activeRasters: TileLayer<ReturnType<typeof createRasterTileSource>>[] = [];
const pendingRasterTiles = new WeakMap<ReturnType<typeof createRasterTileSource>, Set<unknown>>();
const rasterQueue = createRasterTileQueue(() => map?.render());
const rasterLabels = new WeakMap<TileLayer<ReturnType<typeof createRasterTileSource>>, string>();
let overBudget = '';
let viewKeys: EventsKey[] = [];
let unregisterDebug = () => {};
/** Estimated decoded storage bytes the layer's tiles in the current view read; `undefined` before the map has a size. */
function viewReadBytes(layer: TileLayer<ReturnType<typeof createRasterTileSource>>) {
  const view = map?.getView(); const size = map?.getSize(); const resolution = view?.getResolution();
  if (!view || !size?.[0] || !size[1] || !resolution || !view.getCenter()) return undefined;
  return layer.getSource()!.viewReadBytes(view.calculateExtent(size), view.getProjection(), resolution);
}
/**
 * Hides the rasters whose tiles in the current view would exceed the read budget. Runs synchronously on view, size and
 * layer changes, before the next render, so an over-budget view never creates its tiles.
 */
function applyReadBudget() {
  if (!map) return;
  const skipped: string[] = [];
  for (const layer of activeRasters) {
    const bytes = viewReadBytes(layer);
    layer.setVisible(bytes !== undefined && bytes <= rasterReadBudget);
    if (bytes !== undefined && bytes > rasterReadBudget) skipped.push(rasterLabels.get(layer)!);
  }
  const key = skipped.join('\n');
  if (key !== overBudget) { overBudget = key; emit('over-budget', skipped); }
}
function bindView() {
  unByKey(viewKeys);
  const view = map?.getView();
  viewKeys = view ? [view.on('change:resolution', () => { applyReadBudget(); refreshInspection(); }), view.on('change:center', applyReadBudget)] : [];
}
function reportRasterLoading() {
  emit('loading', activeRasters.some(layer => {
    const source = layer.getSource();
    return source && (pendingRasterTiles.get(source)?.size ?? 0) > 0;
  }));
}
const rasterClientIds = new WeakMap<object, number>();
let nextRasterClientId = 0;
const rasterScales = new WeakMap<TileLayer<ReturnType<typeof createRasterTileSource>>, { id: string; scale: string }>();
const rasterScaleKey = (display: { maximum: number; minimum?: number }) => JSON.stringify([display.maximum, display.minimum ?? null]);
const rasterScaleIdentity = (display: RasterDisplay) => `${display.id}\0${rasterClientId(display.frame.client)}\0${display.frame.variable.name}`;
function rasterClientId(client: object): number {
  let id = rasterClientIds.get(client);
  if (id === undefined) rasterClientIds.set(client, id = ++nextRasterClientId);
  return id;
}
function updateRasters() {
  if (!map) return;
  activeRasters.splice(0).forEach(layer => map!.removeLayer(layer));
  const displays = props.rasters ?? [];
  for (const [index, display] of displays.entries()) {
    const key = JSON.stringify([display.id, rasterClientId(display.frame.client), display.frame.asset.href, display.frame.variable.name, display.frame.timeIndex, display.maximum, display.minimum]);
    let layer = rasterCache.get(key);
    if (!layer) {
      try {
        const source = createRasterTileSource(display, message => emit('raster-error', message));
        const pending = new Set<unknown>();
        pendingRasterTiles.set(source, pending);
        source.on('tileloadstart', event => { pending.add(event.tile); reportRasterLoading(); });
        source.on('tileloadend', event => { pending.delete(event.tile); reportRasterLoading(); });
        source.on('tileloaderror', event => { pending.delete(event.tile); reportRasterLoading(); });
        layer = new TileLayer({ source, className: 'netcdf-raster', cacheSize: 128 });
        rasterScales.set(layer, { id: rasterScaleIdentity(display), scale: rasterScaleKey(display) });
      }
      catch (error) { emit('raster-error', error instanceof Error ? error.message : String(error)); continue; }
    }
    rasterCache.delete(key); rasterCache.set(key, layer);
    rasterLabels.set(layer, rasterVariableLabel(display.frame));
    layer.setZIndex(stackIndex(displays.length, 2 * index + 1));
    map.addLayer(layer); activeRasters.push(layer);
  }
  applyReadBudget();
  restackVectors();
  reportRasterLoading();
  // Time steps and layer/thematic switches reuse cached layers; a superseded colour scale on the same raster never returns.
  const scales = new globalThis.Map(displays.map(display => [rasterScaleIdentity(display), rasterScaleKey(display)]));
  for (const [key, layer] of rasterCache) {
    if (activeRasters.includes(layer)) continue;
    const scale = rasterScales.get(layer);
    const current = scale && scales.get(scale.id);
    if (current !== undefined && current !== scale!.scale) { layer.getSource()?.dispose(); layer.dispose(); rasterCache.delete(key); }
  }
  for (const [key, layer] of rasterCache) {
    if (rasterCache.size <= Math.max(16, activeRasters.length)) break;
    if (activeRasters.includes(layer)) continue;
    layer.getSource()?.dispose(); layer.dispose(); rasterCache.delete(key);
  }
}
function placeAttribution() {
  if (!map || !attribution) return;
  attributionHalo?.destroy();
  attribution.setMap(null);
  const externalTarget = props.interactive ? props.attributionTarget : undefined;
  if (externalTarget) attribution.setTarget(externalTarget);
  attribution.setMap(map);
  const element = (externalTarget ?? target.value)?.querySelector<HTMLElement>('.ol-attribution');
  if (element) attributionHalo = mountAttribution(element);
}
const vectorSources: VectorSource[] = [new VectorSource()];
const vectorLayers: VectorLayer<VectorSource>[] = [];
const highlightSource = new VectorSource();
const highlightFades = new WeakMap<FeatureLike, { from: number; to: number; opacity: number; start: number }>();
let highlightAnimation = 0;
const highlightLayer = new VectorLayer({
  source: highlightSource, className: 'catalog-highlight', zIndex: Infinity,
  style: (feature, resolution) => {
    const opacity = highlightFades.get(feature)?.opacity ?? 1;
    const style = opacity === 1 ? highlightStyle : new Style({
      fill: new Fill({ color: [255, 243, 106, 0.18 * opacity] }),
      image: new Circle({ radius: 8, fill: new Fill({ color: [255, 243, 106, 0.35 * opacity] }) }),
    });
    return projectedStyle(feature, resolution, style);
  },
});
function animateHighlight() {
  highlightAnimation = 0;
  let pending = false;
  let changed = false;
  const now = performance.now();
  for (const feature of highlightSource.getFeatures()) {
    const fade = highlightFades.get(feature);
    if (!fade) continue;
    if (fade.opacity === fade.to) {
      if (fade.to === 0) highlightSource.removeFeature(feature);
      continue;
    }
    const progress = Math.min(1, (now - fade.start) / 140);
    const opacity = progress === 1 ? fade.to : fade.from + (fade.to - fade.from) * (1 - (1 - progress) ** 2);
    changed ||= opacity !== fade.opacity;
    fade.opacity = opacity;
    if (progress < 1) pending = true;
    else if (fade.to === 0) highlightSource.removeFeature(feature);
  }
  if (changed) highlightLayer.changed();
  if (pending) highlightAnimation = requestAnimationFrame(animateHighlight);
}
function refreshHighlightAnimation() {
  cancelAnimationFrame(highlightAnimation);
  animateHighlight();
}
const labelSource = new VectorSource();
const regionSelectionColor = '#d1f5a7';
const labelLayer = new VectorLayer({
  source: labelSource, className: 'catalog-labels', zIndex: Infinity, declutter: true,
  renderOrder: (left, right) => Number(!!right.get('labelSelected')) - Number(!!left.get('labelSelected'))
    || Number(left.get('labelOrder')) - Number(right.get('labelOrder')),
});
function updateLabelSelection() {
  for (const feature of labelSource.getFeatures()) {
    const selected = feature.get('selectable') !== false && props.selectionMode === 'cycle' && !!props.selectedKeys?.includes(feature.get('nodeKey'));
    if (feature.get('labelSelected') === selected) continue;
    const style = feature.getStyle();
    if (style instanceof Style) {
      const text = style.getText();
      text?.getFill()?.setColor(feature.get('selectable') === false ? '#888' : selected ? regionSelectionColor : '#fff');
      text?.setFont(selected ? '700 13px system-ui, sans-serif' : '600 12px system-ui, sans-serif');
    }
    feature.set('labelSelected', selected);
  }
}
function updateLabels(projection: string) {
  const available = new globalThis.Map(labelSource.getFeatures()
    .filter(feature => feature.get('viewProjection') === projection).map(feature => [feature.get('geometryKey') as string, feature]));
  const outlines = new globalThis.Map(vectorSources.flatMap(source => source.getFeatures())
    .map(feature => [feature.get('geometryKey') as string, feature]));
  const desired = new Set<Feature>();
  const seen = new Set<string>();
  const ordered = shapes.value.map((shape, index) => ({ ...shape, labelOrder: shape.labelOrder ?? shape.order ?? index })).sort((left, right) => left.labelOrder - right.labelOrder);
  for (const shape of ordered) {
    const text = shape.label?.trim();
    if (shape.hideLabel || !text || seen.has(shape.geometryKey)) continue;
    seen.add(shape.geometryKey);
    let feature = available.get(shape.geometryKey);
    if (!feature) {
      const geometry = outlines.get(shape.geometryKey)?.getGeometry() ?? shape.geometry.clone().transform(shape.sourceProjection, projection);
      feature = new Feature({ geometry: geometryLabelPoint(geometry), geometryKey: shape.geometryKey, viewProjection: projection });
    }
    if (feature.get('labelText') !== text || feature.get('selectable') !== shape.selectable) {
      feature.unset('labelSelected', true);
      const point = ['Point', 'MultiPoint'].includes(shape.geometry.getType());
      feature.setStyle(new Style({ text: new Text({
        text, font: '600 12px system-ui, sans-serif', fill: new Fill({ color: '#fff' }),
        stroke: new Stroke({ color: 'rgb(0 0 0 / 85%)', width: 3 }),
        offsetY: point ? -10 : 0, textBaseline: point ? 'bottom' : 'middle', padding: [2, 3, 2, 3],
      }) }));
    }
    feature.setProperties({ labelText: text, labelOrder: shape.labelOrder, nodeKey: shape.key, selectable: shape.selectable });
    desired.add(feature);
  }
  for (const feature of labelSource.getFeatures()) if (!desired.has(feature)) labelSource.removeFeature(feature);
  for (const feature of desired) if (!labelSource.hasFeature(feature)) labelSource.addFeature(feature);
  updateLabelSelection();
}
let hoverPixel: number[] | undefined;
// Layers stack top-first as vectors[0], raster[0], vectors[1], raster[1], ..., vectors[n]; z-indexes count up from the basemap.
const stackIndex = (rasterCount: number, position: number) => Math.max(1, 2 * rasterCount + 2 - position);
function restackVectors() {
  const count = props.rasters?.length ?? 0;
  vectorLayers.forEach((layer, slot) => layer.setZIndex(stackIndex(count, 2 * slot)));
}
function ensureVectorSlots(count: number) {
  while (vectorSources.length < count) vectorSources.push(new VectorSource());
  while (vectorLayers.length < vectorSources.length) {
    const layer = new VectorLayer({
      source: vectorSources[vectorLayers.length]!,
      className: 'catalog-footprints',
      renderOrder: (left, right) => Number(right.get('layerOrder')) - Number(left.get('layerOrder')),
      style: featureStyle,
    });
    vectorLayers.push(layer);
    map?.addLayer(layer);
  }
  restackVectors();
}
// Vector slot n lies below the n topmost rasters, so shapes ordered under a raster can hide behind it.
function vectorSlot(order: number | undefined) {
  if (order === undefined) return 0;
  return (props.rasters ?? []).filter(display => (props.records?.find(entry => entry.key === display.id)?.order ?? Infinity) < order).length;
}const stroke = new Stroke({ color: '#90c8ff', width: 2 });
const fill = new Fill({ color: 'rgb(45 140 240 / 18%)' });
const normalStyle = new Style({ stroke, fill, image: new Circle({ radius: 5, stroke, fill: new Fill({ color: '#2d8cf0' }) }) });
const collectionStroke = new Stroke({ color: '#d7f0c7', width: 2 });
const collectionStyle = new Style({
  stroke: collectionStroke,
  fill: new Fill({ color: 'rgb(121 184 103 / 18%)' }),
  image: new Circle({ radius: 5, stroke: collectionStroke, fill: new Fill({ color: '#79b867' }) }),
});
const selectedStroke = new Stroke({ color: '#ffd600', width: 3 });
const selectedStyle = new Style({
  stroke: selectedStroke,
  fill: new Fill({ color: 'rgb(255 214 0 / 28%)' }),
  image: new Circle({ radius: 7, stroke: selectedStroke, fill: new Fill({ color: '#344018' }) }),
  zIndex: 1,
});
// Transparent fills keep polygon interiors clickable without tinting the underlying raster.
const areaStyle = new Style({ stroke, fill: new Fill({ color: 'transparent' }), image: normalStyle.getImage() ?? undefined });
const selectedAreaStroke = new Stroke({ color: regionSelectionColor, width: 3 });
const selectedAreaStyle = new Style({ stroke: selectedAreaStroke, fill: new Fill({ color: 'transparent' }),
  image: new Circle({ radius: 7, stroke: selectedAreaStroke, fill: new Fill({ color: '#344018' }) }), zIndex: 1 });
const highlightStyle = new Style({
  fill: new Fill({ color: 'rgb(255 243 106 / 18%)' }),
  image: new Circle({ radius: 8, fill: new Fill({ color: 'rgb(255 243 106 / 35%)' }) }),
});
const previewPolygonStyle = new Style({
  stroke: new Stroke({ color: '#ffd600', width: 2.5, lineDash: [6, 4] }),
  fill: new Fill({ color: 'rgb(255 214 0 / 16%)' }),
});
const previewHoleStyle = new Style({
  stroke: new Stroke({ color: '#ff8a65', width: 2.5, lineDash: [6, 4] }),
  zIndex: 1,
});
const previewHoverOuterStyle = new Style({
  stroke: new Stroke({ color: 'rgb(255 255 255 / 85%)', width: 2, lineDash: [4, 4] }),
  fill: new Fill({ color: 'rgb(255 214 0 / 10%)' }),
});
const previewHoverHoleStyle = new Style({
  stroke: new Stroke({ color: '#ff8a65', width: 2, lineDash: [4, 4] }),
  zIndex: 1,
});
const previewPointStyle = new Style({
  image: new Circle({ radius: 6, stroke: new Stroke({ color: '#fff', width: 2 }), fill: new Fill({ color: '#ffd600' }) }),
  zIndex: 1,
});
const previewHolePointStyle = new Style({
  image: new Circle({ radius: 6, stroke: new Stroke({ color: '#fff', width: 2 }), fill: new Fill({ color: '#ff8a65' }) }),
  zIndex: 1,
});
const previewHighlightPointStyle = new Style({
  image: new Circle({ radius: 9, stroke: new Stroke({ color: '#fff', width: 3 }), fill: new Fill({ color: '#ff5722' }) }),
  zIndex: 2,
});
const previewHighlightEdgeStyle = new Style({
  stroke: new Stroke({ color: '#ff5722', width: 4 }),
  zIndex: 2,
});
const previewSource = new VectorSource();
const previewLayer = new VectorLayer({
  source: previewSource,
  className: 'custom-polygon-preview',
  zIndex: 1000,
  style: (feature, resolution) => {
    if (feature.getGeometry()?.getType() === 'Point') {
      if (feature.get('highlighted')) return previewHighlightPointStyle;
      return feature.get('holePoint') ? previewHolePointStyle : previewPointStyle;
    }
    if (feature.get('highlightEdge')) {
      return projectedStyle(feature, resolution, previewHighlightEdgeStyle);
    }
    if (feature.get('holeOutline')) {
      return projectedStyle(feature, resolution, previewHoleStyle);
    }
    const base = feature.get('hoverPreview')
      ? (feature.get('hoverHole') ? previewHoverHoleStyle : previewHoverOuterStyle)
      : previewPolygonStyle;
    return projectedStyle(feature, resolution, base);
  },
});
let drawInteraction: PointerInteraction | undefined;
let hoveredEdgeIndex: number | undefined;
let hoveredPolygonCornerIndex: number | undefined;
let hoveredRectCorner: [number, number] | undefined;
let suppressNextPolygonClick = false;

function hitPolygonCorner(pixel: readonly number[]): number | undefined {
  if (!map || props.drawMode !== 'polygon') return undefined;
  const points = props.polygonPreview?.points;
  if (!points?.length) return undefined;
  const code = map.getView().getProjection().getCode();
  for (let i = 0; i < points.length; i++) {
    const [lon, lat] = points[i]!;
    const ptPixel = map.getPixelFromCoordinate(transform([lon, lat], 'EPSG:4326', code));
    if (ptPixel && Math.hypot(pixel[0]! - ptPixel[0]!, pixel[1]! - ptPixel[1]!) <= 10) return i;
  }
  return undefined;
}

function pixelToSegmentDistance(p: readonly number[], a: readonly number[], b: readonly number[]): number {
  const dx = b[0]! - a[0]!, dy = b[1]! - a[1]!;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(p[0]! - a[0]!, p[1]! - a[1]!);
  const t = Math.max(0, Math.min(1, ((p[0]! - a[0]!) * dx + (p[1]! - a[1]!) * dy) / len2));
  return Math.hypot(p[0]! - (a[0]! + t * dx), p[1]! - (a[1]! + t * dy));
}

function hitRectangleCorner(pixel: readonly number[]): { corner: [number, number]; opposite: [number, number]; cursor: string } | undefined {
  if (!map || props.drawMode !== 'rectangle') return undefined;
  const ring = props.polygonPreview?.polygons?.[0]?.[0];
  if (!ring || ring.length !== 4) return undefined;
  const code = map.getView().getProjection().getCode();
  for (let i = 0; i < 4; i++) {
    const [lon, lat] = ring[i]!;
    const cornerPixel = map.getPixelFromCoordinate(transform([lon, lat], 'EPSG:4326', code));
    if (cornerPixel && Math.hypot(pixel[0]! - cornerPixel[0]!, pixel[1]! - cornerPixel[1]!) <= 10) {
      const opp = ring[(i + 2) % 4]!;
      return {
        corner: [lon, lat],
        opposite: [opp[0], opp[1]],
        cursor: i % 2 === 0 ? 'nesw-resize' : 'nwse-resize',
      };
    }
  }
  return undefined;
}

function hitPolygonEdge(pixel: readonly number[]): number | undefined {
  if (!map || props.drawMode !== 'polygon') return undefined;
  const points = props.polygonPreview?.points;
  if (!points || points.length < 2) return undefined;
  const code = map.getView().getProjection().getCode();
  const pixels = points.map(([lon, lat]) => map!.getPixelFromCoordinate(transform([lon, lat], 'EPSG:4326', code)));
  if (pixels.some(pt => !pt)) return undefined;
  const edgeCount = points.length === 2 ? 1 : points.length;
  let bestIndex: number | undefined;
  let bestDist = 8;
  for (let i = 0; i < edgeCount; i++) {
    const a = pixels[i]!, b = pixels[(i + 1) % points.length]!;
    if (Math.hypot(pixel[0]! - a[0]!, pixel[1]! - a[1]!) <= 8 || Math.hypot(pixel[0]! - b[0]!, pixel[1]! - b[1]!) <= 8) continue;
    const dist = pixelToSegmentDistance(pixel, a, b);
    if (dist <= bestDist) { bestDist = dist; bestIndex = i; }
  }
  return bestIndex;
}

function updatePolygonPreview() {
  previewSource.clear();
  if (!map || !props.polygonPreview) return;
  const code = map.getView().getProjection().getCode();
  const polygons = props.polygonPreview.polygons;
  if (polygons?.length) {
    for (const rings of polygons) {
      const closed = rings.map(ring => [...ring.map(([lon, lat]) => [lon, lat]), [ring[0]![0], ring[0]![1]]]);
      const sourceGeometry = new Polygon(closed);
      previewSource.addFeature(new Feature({
        geometry: sourceGeometry.clone().transform('EPSG:4326', code),
        sourceGeometry,
        sourceProjection: 'EPSG:4326',
        viewProjection: code,
      }));
    }
  }
  const holeOutlines = props.polygonPreview.holeOutlines;
  if (holeOutlines?.length) {
    for (const ring of holeOutlines) {
      if (ring.length < 3) continue;
      const sourceGeometry = new LineString([...ring.map(([lon, lat]) => [lon, lat]), [ring[0]![0], ring[0]![1]]]);
      previewSource.addFeature(new Feature({
        geometry: sourceGeometry.clone().transform('EPSG:4326', code),
        sourceGeometry,
        sourceProjection: 'EPSG:4326',
        viewProjection: code,
        holeOutline: true,
      }));
    }
  }
  const line = props.polygonPreview.polyline;
  if (line && line.length >= 2) {
    const sourceGeometry = new LineString(line.map(([lon, lat]) => [lon, lat]));
    previewSource.addFeature(new Feature({
      geometry: sourceGeometry.clone().transform('EPSG:4326', code),
      sourceGeometry,
      sourceProjection: 'EPSG:4326',
      viewProjection: code,
      holeOutline: !!props.polygonPreview.activeIsHole,
    }));
  }
  const activeEdge = hoveredEdgeIndex ?? props.polygonPreview.highlightedEdgeIndex;
  if (activeEdge !== undefined && props.polygonPreview.points.length >= 2) {
    const a = props.polygonPreview.points[activeEdge];
    const b = props.polygonPreview.points[(activeEdge + 1) % props.polygonPreview.points.length];
    if (a && b) {
      const sourceGeometry = new LineString([[a[0], a[1]], [b[0], b[1]]]);
      previewSource.addFeature(new Feature({
        geometry: sourceGeometry.clone().transform('EPSG:4326', code),
        sourceGeometry,
        sourceProjection: 'EPSG:4326',
        viewProjection: code,
        highlightEdge: true,
      }));
    }
  }
  const hoverRing = props.polygonPreview.hoverRing;
  if (hoverRing && hoverRing.length >= 2) {
    const isHole = !!props.polygonPreview.hoverIsHole;
    const sourceGeometry = hoverRing.length >= 3
      ? (isHole
        ? new LineString([...hoverRing.map(([lon, lat]) => [lon, lat]), [hoverRing[0]![0], hoverRing[0]![1]]])
        : new Polygon([[...hoverRing.map(([lon, lat]) => [lon, lat]), [hoverRing[0]![0], hoverRing[0]![1]]]]))
      : new LineString(hoverRing.map(([lon, lat]) => [lon, lat]));
    previewSource.addFeature(new Feature({
      geometry: sourceGeometry.clone().transform('EPSG:4326', code),
      sourceGeometry,
      sourceProjection: 'EPSG:4326',
      viewProjection: code,
      hoverPreview: true,
      hoverHole: isHole,
    }));
  }
  const highlighted = props.polygonPreview.highlightedPoint
    ?? (hoveredPolygonCornerIndex !== undefined ? props.polygonPreview.points[hoveredPolygonCornerIndex] : undefined)
    ?? hoveredRectCorner;
  const activeIsHole = !!props.polygonPreview.activeIsHole;
  for (const [lon, lat] of props.polygonPreview.points) {
    previewSource.addFeature(new Feature({
      geometry: new Point(transform([lon, lat], 'EPSG:4326', code)),
      highlighted: !!highlighted && highlighted[0] === lon && highlighted[1] === lat,
      holePoint: activeIsHole,
    }));
  }
}

function updateDrawInteraction() {
  if (drawInteraction) {
    map?.removeInteraction(drawInteraction);
    drawInteraction = undefined;
  }
  hoveredEdgeIndex = undefined;
  hoveredPolygonCornerIndex = undefined;
  hoveredRectCorner = undefined;
  if (map && props.interactive && props.drawMode === 'rectangle') {
    let drag: { start: [number, number]; downPixel: readonly number[]; moved: boolean } | undefined;
    drawInteraction = new PointerInteraction({
      handleDownEvent: event => {
        const original = event.originalEvent as PointerEvent | MouseEvent;
        if ('button' in original && original.button !== 0) return false;
        const code = map?.getView().getProjection().getCode();
        if (!code) return false;
        hideTooltip();
        const hit = hitRectangleCorner(event.pixel);
        drag = {
          start: hit ? hit.opposite : clampLonLat(toLonLat(event.coordinate, code) as [number, number]),
          downPixel: [...event.pixel],
          moved: false,
        };
        return true;
      },
      handleDragEvent: event => {
        if (!drag || !map) return;
        if (!drag.moved && Math.hypot(event.pixel[0]! - drag.downPixel[0]!, event.pixel[1]! - drag.downPixel[1]!) >= 4) {
          drag.moved = true;
        }
        if (!drag.moved) return;
        const code = map.getView().getProjection().getCode();
        const current = clampLonLat(toLonLat(event.coordinate, code) as [number, number]);
        emit('draw-rectangle', [drag.start[0], drag.start[1], current[0], current[1]]);
      },
      handleUpEvent: event => {
        if (!drag || !map) return false;
        const { start, moved } = drag;
        drag = undefined;
        if (moved) {
          const code = map.getView().getProjection().getCode();
          const current = clampLonLat(toLonLat(event.coordinate, code) as [number, number]);
          if (current[0] !== start[0] || current[1] !== start[1]) {
            emit('draw-rectangle', [start[0], start[1], current[0], current[1]]);
          }
        }
        return false;
      },
    });
    map.addInteraction(drawInteraction);
    if (target.value) target.value.style.cursor = 'crosshair';
  } else if (map && props.interactive && props.drawMode === 'polygon') {
    // Allow dragging existing polygon corners and click/click-dragging edges while leaving other drags free for panning.
    let draggingCorner: { index: number; downPixel: readonly number[]; moved: boolean } | undefined;
    let draggingEdge: { edgeIndex: number; downPixel: readonly number[]; moved: boolean } | undefined;
    drawInteraction = new PointerInteraction({
      handleDownEvent: event => {
        const original = event.originalEvent as PointerEvent | MouseEvent;
        if ('button' in original && original.button !== 0) return false;
        const corner = hitPolygonCorner(event.pixel);
        if (corner !== undefined) {
          hideTooltip();
          draggingCorner = { index: corner, downPixel: [...event.pixel], moved: false };
          hoveredPolygonCornerIndex = corner;
          if (target.value) target.value.style.cursor = 'grabbing';
          emit('draw-hover', undefined);
          return true;
        }
        const edge = hitPolygonEdge(event.pixel);
        if (edge !== undefined) {
          hideTooltip();
          draggingEdge = { edgeIndex: edge, downPixel: [...event.pixel], moved: false };
          return true;
        }
        return false;
      },
      handleDragEvent: event => {
        if (!map) return;
        const code = map.getView().getProjection().getCode();
        if (draggingCorner) {
          if (!draggingCorner.moved && Math.hypot(event.pixel[0]! - draggingCorner.downPixel[0]!, event.pixel[1]! - draggingCorner.downPixel[1]!) >= 4) {
            draggingCorner.moved = true;
          }
          if (draggingCorner.moved) {
            emit('draw-move-point', { index: draggingCorner.index, point: clampLonLat(toLonLat(event.coordinate, code) as [number, number]) });
          }
          return;
        }
        if (draggingEdge) {
          if (!draggingEdge.moved && Math.hypot(event.pixel[0]! - draggingEdge.downPixel[0]!, event.pixel[1]! - draggingEdge.downPixel[1]!) >= 4) {
            draggingEdge.moved = true;
            hoveredEdgeIndex = undefined;
            updatePolygonPreview();
            emit('draw-edge-click', draggingEdge.edgeIndex);
            if (target.value) target.value.style.cursor = 'grabbing';
          }
          if (draggingEdge.moved) {
            emit('draw-hover', clampLonLat(toLonLat(event.coordinate, code) as [number, number]));
          }
        }
      },
      handleUpEvent: event => {
        if (!map) return false;
        const code = map.getView().getProjection().getCode();
        if (draggingCorner) {
          const { index, moved } = draggingCorner;
          draggingCorner = undefined;
          suppressNextPolygonClick = true;
          if (moved) {
            emit('draw-move-point', { index, point: clampLonLat(toLonLat(event.coordinate, code) as [number, number]) });
          }
          if (target.value) target.value.style.cursor = 'grab';
          return false;
        }
        if (draggingEdge) {
          const { edgeIndex, moved } = draggingEdge;
          draggingEdge = undefined;
          suppressNextPolygonClick = true;
          if (moved) {
            emit('draw-point', clampLonLat(toLonLat(event.coordinate, code) as [number, number]));
            emit('draw-hover', undefined);
          } else {
            hoveredEdgeIndex = undefined;
            updatePolygonPreview();
            emit('draw-edge-click', edgeIndex);
          }
          if (target.value) target.value.style.cursor = 'crosshair';
          return false;
        }
        return false;
      },
    });
    map.addInteraction(drawInteraction);
    if (target.value) target.value.style.cursor = 'crosshair';
  } else {
    emit('draw-hover', undefined);
    emit('draw-hover-target', undefined);
    if (target.value && (target.value.style.cursor === 'crosshair' || target.value.style.cursor.endsWith('-resize') || target.value.style.cursor === 'copy' || target.value.style.cursor === 'grab' || target.value.style.cursor === 'grabbing')) {
      target.value.style.cursor = '';
    }
  }
}
const rasterStyles = new globalThis.Map<string, Style>();
function colorStyle(key: string) {
  const color = layerColor(key, dark, props.colors);
  let style = rasterStyles.get(color);
  if (!style) {
    const line = new Stroke({ color, width: 2 });
    style = new Style({ stroke: line, image: new Circle({ radius: 5, stroke: line, fill: new Fill({ color }) }), zIndex: 1 });
    rasterStyles.set(color, style);
  }
  return style;
}
const filledAreaStyles = new globalThis.Map<string, Style>();
function filledAreaStyle(fillColor: string, selected: boolean): Style {
  const key = `${selected ? '1' : '0'}:${fillColor}`;
  let style = filledAreaStyles.get(key);
  if (!style) {
    const activeStroke = selected ? selectedAreaStroke : stroke;
    style = new Style({
      stroke: activeStroke,
      fill: new Fill({ color: fillColor }),
      image: new Circle({ radius: selected ? 7 : 5, stroke: activeStroke, fill: new Fill({ color: selected ? '#344018' : '#2d8cf0' }) }),
      ...(selected ? { zIndex: 1 } : {}),
    });
    filledAreaStyles.set(key, style);
  }
  return style;
}
const projected = new WeakMap<object, { resolution: number; geometry: Geometry }>();
// Polygon edges are straight in the source CRS, so they are refined for the map CRS at the current resolution.
function featureStyle(feature: FeatureLike, resolution: number): Style {
  const fillColor = feature.get('fillColor') as string | undefined;
  if (fillColor) {
    const selected = !!props.selectedKeys?.includes(feature.get('nodeKey'));
    return projectedStyle(feature, resolution, filledAreaStyle(fillColor, selected));
  }
  const colorKey = (feature.get('colorKey') ?? (feature.get('raster') ? feature.get('nodeKey') : undefined)) as string | undefined;
  const base = colorKey !== undefined ? colorStyle(colorKey)
    : props.selectionMode === 'cycle' ? (props.selectedKeys?.includes(feature.get('nodeKey')) ? selectedAreaStyle : areaStyle)
    : props.selectedKeys?.includes(feature.get('nodeKey')) ? selectedStyle
    : feature.get('collection') ? collectionStyle : normalStyle;
  return projectedStyle(feature, resolution, base);
}
function projectedStyle(feature: FeatureLike, resolution: number, base: Style): Style {
  const source = feature.get('sourceGeometry') as Geometry | undefined;
  const sourceProjection = (feature.get('sourceProjection') as string | undefined) ?? 'EPSG:4326';
  const code = map?.getView().getProjection().getCode();
  if (!source || !code || code === sourceProjection || !(source instanceof Polygon || source instanceof MultiPolygon || source instanceof LineString)) return base;
  let entry = projected.get(feature);
  if (entry?.resolution !== resolution) {
    entry = { resolution, geometry: projectGeometry(source, code, resolution, sourceProjection) };
    projected.set(feature, entry);
  }
  const style = base.clone();
  style.setGeometry(entry.geometry);
  return style;
}

function geometryAtPixel(pixel: number[]): string | undefined {
  return map?.forEachFeatureAtPixel(pixel, feature => feature.get('selectable') !== false && feature.get('nodeKey') !== undefined
    ? feature.get('geometryKey') as string : undefined, { hitTolerance: 5, layerFilter: layer => vectorLayers.some(candidate => candidate === layer) });
}
function cycleKeysAtPixel(pixel: number[]): string[] {
  const hits = new Set<string>();
  map?.forEachFeatureAtPixel(pixel, feature => {
    const key: unknown = feature.get('nodeKey');
    if (feature.get('selectable') !== false && typeof key === 'string') hits.add(key);
  }, { hitTolerance: 5, layerFilter: layer => vectorLayers.some(candidate => candidate === layer) });
  return [...new Set(shapes.value.flatMap(shape => shape.selectable && shape.key !== undefined && hits.has(shape.key) ? [shape.key] : []))];
}
function selectionAtPixel(pixel: number[]): string[] {
  if (props.selectionMode === 'cycle') {
    const keys = cycleKeysAtPixel(pixel);
    const current = keys.findIndex(key => props.selectedKeys?.includes(key));
    return keys.length ? [keys[(current + 1) % keys.length]!] : [];
  }
  const geometryKey = geometryAtPixel(pixel);
  if (geometryKey === undefined) return [];
  return [...new Set(vectorSources.flatMap(source => source.getFeatures()).filter(feature => feature.get('selectable') !== false && feature.get('geometryKey') === geometryKey)
    .map(feature => feature.get('nodeKey') as string | undefined).filter((key): key is string => key !== undefined))];
}
function updateHighlight() {
  if (!map) return;
  // Hovering in cycle mode fills every region a click there cycles through, not only the next one.
  const keys = new Set([...(props.highlightedKeys ?? []), ...(hoverPixel && props.selectionMode === 'cycle' ? cycleKeysAtPixel(hoverPixel) : [])]);
  const features = vectorSources.flatMap(source => source.getFeatures()).filter(feature => keys.has(feature.get('nodeKey')));
  // Hidden outlines are projected only while highlighted; ordinary features share their refinement cache.
  const code = map.getView().getProjection().getCode();
  for (const shape of shapes.value) if (shape.hideFootprint && shape.key !== undefined && keys.has(shape.key)) {
    let feature = highlightSource.getFeatures().find(candidate => candidate.get('geometryKey') === shape.geometryKey && candidate.get('viewProjection') === code);
    if (!feature) feature = new Feature({
      geometry: shape.geometry.clone().transform(shape.sourceProjection, code), sourceGeometry: shape.geometry,
      sourceProjection: shape.sourceProjection, geometryKey: shape.geometryKey, nodeKey: shape.key, viewProjection: code,
    });
    features.push(feature);
  }
  const desired = new Set(features);
  for (const feature of desired) if (!highlightSource.hasFeature(feature)) {
    highlightFades.set(feature, { from: 0, to: 1, opacity: 0, start: performance.now() });
    highlightSource.addFeature(feature);
  }
  for (const feature of highlightSource.getFeatures()) {
    if (feature.get('viewProjection') !== code) { highlightSource.removeFeature(feature); continue; }
    const fade = highlightFades.get(feature)!;
    const to = desired.has(feature) ? 1 : 0;
    if (fade.to !== to) Object.assign(fade, { from: fade.opacity, to, start: performance.now() });
  }
  refreshHighlightAnimation();
}
const isDrawingOnMap = () => props.drawMode === 'rectangle' || props.drawMode === 'polygon';

function clearHover() {
  hoverPixel = undefined;
  if (hoveredEdgeIndex !== undefined || hoveredPolygonCornerIndex !== undefined || hoveredRectCorner !== undefined) {
    hoveredEdgeIndex = undefined;
    hoveredPolygonCornerIndex = undefined;
    hoveredRectCorner = undefined;
    updatePolygonPreview();
  }
  if (props.drawMode === 'polygon') {
    emit('draw-hover', undefined);
    emit('draw-hover-target', undefined);
  }
  if (target.value) target.value.style.cursor = isDrawingOnMap() ? 'crosshair' : '';
  updateHighlight();
}

// The basemap uses the Blue Marble pyramid in the view projection when one exists; a reprojected EPSG:4326
// pyramid otherwise falls on the Finland grid in EPSG:3067.
function setBasemap(projection: string) {
  const basemap = createBlueMarbleSource(projection);
  basemap.setTileGridForProjection('EPSG:3067', finlandTileGrid);
  basemapLayer.setSource(basemap);
}

function createView(projection: string) {
  return new View({ projection, center: transform([25, 65], 'EPSG:4326', projection), zoom: 4, maxZoom: 10,
    resolutions: projection === 'EPSG:3067' ? finlandTileGrid.getResolutions() : undefined, ...props.viewOptions });
}

let requestedDynamicProjection = '';

function update() {
  if (!visible || !target.value || (!shapes.value.length && !props.interactive)) return;
  if (props.projection && !resolveRegisteredProjection(props.projection) && /^EPSG:\d+$/i.test(props.projection.trim())) {
    const code = props.projection.trim().toUpperCase();
    if (requestedDynamicProjection !== code) {
      requestedDynamicProjection = code;
      ensureProjection(code).then(() => {
        if (props.projection?.trim().toUpperCase() === code) { dirty = true; update(); }
      }, error => {
        if (requestedDynamicProjection === code) requestedDynamicProjection = '';
        emit('raster-error', error instanceof Error ? error.message : String(error));
      });
    }
    return;
  }
  let frame: ReturnType<typeof spatialFrame>;
  try {
    frame = spatialFrame(
      shapes.value.filter(shape => !shape.skipFit).map(shape => shape.sourceProjection === 'EPSG:4326' ? shape.geometry : fromExtent(transformExtent(shape.geometry.getExtent(), shape.sourceProjection, 'EPSG:4326', 16))),
      props.projection ?? (props.interactive ? map?.getView().getProjection().getCode() : undefined),
    );
  }
  catch (error) { emit('raster-error', error instanceof Error ? error.message : String(error)); return; }
  const created = !map;
  if (!map) {
    setBasemap(frame.projection);
    attribution = new Attribution({ collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' });
    map = new Map({
      target: target.value,
      view: createView(frame.projection),
      pixelRatio: 1,
      interactions: props.interactive ? defaultInteractions(props.interactionOptions) : [],
      controls: [attribution],
      layers: [basemapLayer],
    });
    ensureVectorSlots(1);
    map.addLayer(highlightLayer);
    map.addLayer(labelLayer);
    map.addLayer(previewLayer);
    bindView();
    if (props.interactive) unregisterDebug = registerDebugMap(map, () => activeRasters.map(layer => ({ label: rasterLabels.get(layer) ?? '', layer, readBytes: () => viewReadBytes(layer) })));
    map.on('change:view', () => { bindView(); applyReadBudget(); updatePolygonPreview(); });
    map.on('postrender', event => { if (event.frameState) rasterQueue.update(event.frameState, activeRasters); });
    map.on('movestart', () => { hideTooltip(); clearHover(); });
    map.on('change:size', () => { applyReadBudget(); });
    placeAttribution();
    updateRasters();
    updatePolygonPreview();
    updateDrawInteraction();
    map.on('singleclick', event => {
      if (props.drawMode === 'polygon' && map) {
        if (suppressNextPolygonClick) { suppressNextPolygonClick = false; return; }
        if (hitPolygonCorner(event.pixel) !== undefined) return;
        const edge = hitPolygonEdge(event.pixel);
        if (edge !== undefined) {
          hoveredEdgeIndex = undefined;
          updatePolygonPreview();
          emit('draw-edge-click', edge);
          return;
        }
        const code = map.getView().getProjection().getCode();
        hideTooltip();
        emit('draw-point', clampLonLat(toLonLat(event.coordinate, code) as [number, number]));
        return;
      }
      if (isDrawingOnMap()) return;
      if (consumeDismissal(event.originalEvent as PointerEvent)) return;
      const keys = selectionAtPixel(event.pixel);
      if (keys.length) emit('select', keys);
    });
    map.on('pointermove', event => {
      if (isDrawingOnMap()) {
        if (props.drawMode === 'rectangle') {
          const hit = event.dragging ? undefined : hitRectangleCorner(event.pixel);
          const changed = (hit?.corner[0] !== hoveredRectCorner?.[0] || hit?.corner[1] !== hoveredRectCorner?.[1]);
          hoveredRectCorner = hit?.corner;
          if (changed) updatePolygonPreview();
          if (target.value) target.value.style.cursor = hit ? hit.cursor : 'crosshair';
          return;
        }
        if (props.drawMode === 'polygon' && map) {
          if (event.dragging) {
            if (hoveredEdgeIndex !== undefined) { hoveredEdgeIndex = undefined; updatePolygonPreview(); }
            emit('draw-hover', undefined);
          } else {
            const corner = hitPolygonCorner(event.pixel);
            const edge = corner === undefined ? hitPolygonEdge(event.pixel) : undefined;
            const changed = corner !== hoveredPolygonCornerIndex || edge !== hoveredEdgeIndex;
            hoveredPolygonCornerIndex = corner;
            hoveredEdgeIndex = edge;
            if (changed) updatePolygonPreview();
            if (corner !== undefined) {
              if (target.value) target.value.style.cursor = 'grab';
              emit('draw-hover', undefined);
              emit('draw-hover-target', { kind: 'corner', index: corner });
            } else if (edge !== undefined) {
              if (target.value) target.value.style.cursor = 'copy';
              emit('draw-hover', undefined);
              emit('draw-hover-target', { kind: 'edge', index: edge });
            } else {
              if (target.value) target.value.style.cursor = 'crosshair';
              emit('draw-hover-target', undefined);
              const code = map.getView().getProjection().getCode();
              emit('draw-hover', clampLonLat(toLonLat(event.coordinate, code) as [number, number]));
            }
          }
        }
        return;
      }
      hoverPixel = event.dragging ? undefined : event.pixel;
      if (target.value) target.value.style.cursor = !event.dragging && selectsOnClick() && geometryAtPixel(event.pixel) !== undefined ? 'pointer' : '';
      updateHighlight();
    });
  }
  // Setting the target measures the map itself.
  if (!map.getTarget()) map.setTarget(target.value);
  else if (sizeStale) map.updateSize();
  sizeStale = false;
  if (dirty && map.getView().getProjection().getCode() !== frame.projection) {
    const previous = map.getView();
    const view = createView(frame.projection);
    // A requested initial view is not refitted, so the new projection keeps the current place and zoom level.
    const center = previous.getCenter(); const zoom = previous.getZoom();
    if (initialViewApplied && center && zoom !== undefined) {
      view.setCenter(transform(center, previous.getProjection(), frame.projection));
      view.setZoom(zoom);
    }
    map.setView(view);
    setBasemap(frame.projection);
  }
  if (dirty) {
    ensureVectorSlots((props.rasters?.length ?? 0) + 1);
    const available = new globalThis.Map<string | undefined, Feature[]>();
    for (const source of vectorSources) for (const feature of source.getFeatures()) {
      const key = feature.get('nodeKey') as string | undefined;
      const group = available.get(key) ?? [];
      group.push(feature); available.set(key, group);
    }
    const desired = vectorSources.map(() => new Set<Feature>());
    shapes.value.filter(shape => !shape.hideFootprint).forEach((shape, layerOrder) => {
      const geometryKey = shape.geometryKey;
      const candidates = available.get(shape.key);
      const index = candidates?.findIndex(feature => feature.get('geometryKey') === geometryKey && feature.get('viewProjection') === frame.projection) ?? -1;
      // Retain feature identity: the refined projection cache is keyed by feature.
      const feature = index >= 0 ? candidates!.splice(index, 1)[0]! : new Feature({
        geometry: shape.geometry.clone().transform(shape.sourceProjection, frame.projection),
        sourceGeometry: shape.geometry, sourceProjection: shape.sourceProjection, geometryKey, viewProjection: frame.projection,
      });
      feature.setProperties({ nodeKey: shape.key, collection: shape.collection, raster: shape.raster, colorKey: shape.colorKey, fillColor: shape.fillColor, layerOrder, selectable: shape.selectable });
      if (shape.inspection) featureInspections.set(feature, shape.inspection);
      else featureInspections.delete(feature);
      desired[Math.min(vectorSlot(shape.order), desired.length - 1)]!.add(feature);
    });
    vectorSources.forEach((source, index) => {
      const features = desired[index]!;
      for (const feature of source.getFeatures()) if (!features.has(feature)) source.removeFeature(feature);
      for (const feature of features) if (!source.hasFeature(feature)) source.addFeature(feature);
    });
    target.value.style.cursor = isDrawingOnMap() ? 'crosshair' : '';
    dirty = false;
    updateLabels(frame.projection);
    updateHighlight();
    updatePolygonPreview();
    refreshInspection();
  }
  const fitView = (requireSize = false) => {
    // A requested initial view (longitude/latitude centre and zoom) replaces fitting, once; later the user controls the view.
    if (props.initialView) {
      if (!initialViewApplied && map) {
        map.getView().setCenter(transform([...props.initialView.center], 'EPSG:4326', frame.projection));
        map.getView().setZoom(props.initialView.zoom);
        initialViewApplied = true;
      }
      return;
    }
    const extent = transformExtent(props.fitExtent ?? frame.extent, 'EPSG:4326', frame.projection, 16);
    const size = map?.getSize();
    if (requireSize && !(size?.[0] && size[1])) return;
    if (map && extent.every(Number.isFinite)) map.getView().fit(extent, { padding: props.padding ?? [18, 24, 18, 24], maxZoom: 8, nearest: false });
  };
  const fit = () => {
    if (!map || !visible || props.fitReady === false) return;
    fitPending = false;
    fitView();
  };
  // Start from the best extent known now (Finland by default) rather than the view's placeholder center/zoom;
  // the debounced fit below still refines it once the data and layout are ready.
  if (created && props.interactive) fitView(true);
  if (!props.interactive) fit();
  else if (fitPending) {
    clearTimeout(fitTimer);
    if (props.fitReady !== false) fitTimer = setTimeout(fit, 150);
  }
}

function resizeViewport() {
  sizeStale = true;
  update();
}

watch([() => JSON.stringify(props.selectedKeys), () => props.colors, () => props.selectionMode], () => {
  vectorSources.forEach(source => source.changed());
  updateLabelSelection();
  updateHighlight();
});
watch(() => props.highlightedKeys, updateHighlight);
watch(() => props.polygonPreview, updatePolygonPreview, { deep: true });
watch(() => props.drawMode, updateDrawInteraction);
watch(() => props.rasters, updateRasters);
watch(() => props.rasters?.map(display => display.id).join('\n'), () => { dirty = true; update(); }, { flush: 'post' });
watch(() => props.projection, () => { dirty = true; update(); });
watch(() => props.padding, update, { flush: 'post' });
watch(() => props.fitReady, update, { flush: 'post' });
watch(() => props.attributionTarget, placeAttribution, { flush: 'post' });

watch(shapes, () => {
  dirty = true;
  if (!shapes.value.length && !props.interactive) map?.setTarget(undefined);
  update();
}, { flush: 'post' });

onMounted(() => {
  if (!target.value) return;
  observer = new IntersectionObserver(entries => {
    visible = entries.some(entry => entry.isIntersecting);
    sizeStale = true;
    if (visible) update();
    else { clearHover(); map?.setTarget(undefined); }
  });
  observer.observe(target.value);
  resize = new ResizeObserver(() => { sizeStale = true; update(); });
  resize.observe(target.value);
  stopThemeObserver = observeDarkTheme(next => {
    dark = next;
    vectorSources.forEach(source => source.changed());
  });
  if (props.interactive) window.addEventListener('resize', resizeViewport);
});

onBeforeUnmount(() => {
  clearTimeout(fitTimer);
  if (drawInteraction) { map?.removeInteraction(drawInteraction); drawInteraction = undefined; }
  previewSource.clear();
  unByKey(viewKeys);
  unregisterDebug();
  window.removeEventListener('resize', resizeViewport);
  stopThemeObserver?.();
  cancelAnimationFrame(highlightAnimation);
  observer?.disconnect();
  resize?.disconnect();
  attributionHalo?.destroy();
  rasterCache.forEach(layer => { layer.getSource()?.dispose(); layer.dispose(); });
  rasterCache.clear();
  rasterQueue.dispose();
  highlightSource.clear();
  highlightLayer.dispose();
  labelSource.clear();
  labelLayer.dispose();
  map?.dispose();
  map = undefined;
});
</script>

<template>
  <div v-show="interactive || shapes.length" ref="target" class="catalog-map" :class="{ 'interactive-map': interactive }" role="group" :aria-label="label" @pointerleave="clearHover" @pointercancel="clearHover" />
  <Teleport to="body">
    <div v-if="samples.length || recordSamples.length" ref="tooltip" class="viewer-tooltip raster-tooltip" :class="[tooltipCaret && `caret-${tooltipCaret.side}`, { 'is-multi-value': isMultiSampleTooltip }]" role="tooltip"
      :style="{ ...tooltipPosition, '--caret-x': tooltipCaret ? `${tooltipCaret.x}px` : undefined }">
      <template v-if="isMultiSampleTooltip">
        <div class="tooltip-value-grid">
          <template v-for="row in alignedMapTooltipRows" :key="row.key">
            <span class="tooltip-row-label"><MapIcon class="raster-tooltip-icon" :size="14" :style="{ color: row.iconColor }" aria-hidden="true" /><span>{{ row.label }}</span></span>
            <span class="tooltip-num-lead">{{ row.parts.lead }}</span>
            <span class="tooltip-num-pm">{{ row.parts.plusMinus }}</span>
            <span class="tooltip-num-tail">{{ row.parts.tail }}</span>
            <span class="tooltip-num-unit"><strong v-if="row.parts.unit">{{ row.parts.unit }}</strong><span v-if="row.parts.qualifier" class="uncertainty-qualifier">{{ row.parts.unit ? ` (${row.parts.qualifier})` : `(${row.parts.qualifier})` }}</span></span>
          </template>
        </div>
        <div v-if="alignedMapTooltipDetails.length" class="tooltip-details">
          <span v-for="item in alignedMapTooltipDetails" :key="item.key" class="raster-tooltip-asset"><MapIcon class="raster-tooltip-icon" :size="12" :style="{ color: item.iconColor }" aria-hidden="true" />{{ item.label }} · {{ item.detail }}</span>
        </div>
      </template>
      <template v-else>
        <div v-for="(entry, index) in samples" :key="`${entry.raster.id}:${index}`" class="raster-tooltip-entry">
          <strong class="raster-tooltip-title"><MapIcon class="raster-tooltip-icon" :size="14" :style="{ color: layerColor(entry.raster.id, true, props.colors) }" aria-hidden="true" /><span v-if="entry.raster.sourceTitle" class="raster-tooltip-source">{{ entry.raster.sourceTitle }}</span><span v-else class="raster-tooltip-variable">{{ rasterVariableLabel(entry.raster.frame) }}</span></strong>
          <strong v-if="entry.raster.sourceTitle" class="raster-tooltip-variable">{{ rasterVariableLabel(entry.raster.frame) }}</strong>
          <span class="raster-tooltip-asset">{{ entry.raster.frame.asset.key }}</span>
          <span class="raster-tooltip-value">{{ formatRasterSample(entry).primary }}<span v-if="formatRasterSample(entry).qualifier" class="uncertainty-qualifier"> ({{ formatRasterSample(entry).qualifier }})</span></span>
          <span v-if="formatRasterSample(entry).uncertaintyDetail" class="raster-tooltip-asset">{{ uncertaintyLineLabel }}: {{ formatRasterSample(entry).uncertaintyDetail }}</span>
          <span v-for="(compValue, compName) in entry.uncertaintyComponents ?? {}" :key="compName" class="raster-tooltip-asset">{{ compName }}: {{ formatRasterComponent(compValue, entry.raster.frame.variable.attrs.units) }}</span>
          <span v-for="(interval, idx) in entry.uncertaintyIntervals ?? []" :key="`int:${idx}`" class="raster-tooltip-asset">{{ formatInspectionIntervalLabel(interval) }}: {{ formatInspectionIntervalBounds(interval, entry.raster.frame.variable.attrs.units) }}</span>
        </div>
        <div v-for="(entry, index) in recordSamples" :key="`record:${entry.id}:${index}`" class="raster-tooltip-entry">
          <strong class="raster-tooltip-title"><MapIcon class="raster-tooltip-icon" :size="14" :style="{ color: entry.inspection.iconColor ?? layerColor(entry.id, true, props.colors) }" aria-hidden="true" /><span>{{ entry.inspection.title }}</span></strong>
          <strong v-if="entry.inspection.variable" class="raster-tooltip-variable">{{ entry.inspection.variable }}</strong>
          <span v-if="entry.inspection.subtitle" class="raster-tooltip-asset">{{ entry.inspection.subtitle }}</span>
          <span v-if="entry.inspection.note" class="raster-tooltip-asset">{{ entry.inspection.note }}</span>
          <span class="raster-tooltip-value">{{ formatRecordSample(entry).primary }}<span v-if="formatRecordSample(entry).qualifier" class="uncertainty-qualifier"> ({{ formatRecordSample(entry).qualifier }})</span></span>
          <span v-if="formatRecordSample(entry).uncertaintyDetail" class="raster-tooltip-asset">{{ uncertaintyLineLabel }}: {{ formatRecordSample(entry).uncertaintyDetail }}</span>
          <span v-for="(compValue, compName) in entry.inspection.uncertaintyComponents ?? {}" :key="compName" class="raster-tooltip-asset">{{ compName }}: {{ formatRasterComponent(compValue, entry.inspection.units) }}</span>
          <span v-for="(interval, idx) in entry.inspection.uncertaintyIntervals ?? []" :key="`int:${idx}`" class="raster-tooltip-asset">{{ formatInspectionIntervalLabel(interval) }}: {{ formatInspectionIntervalBounds(interval, entry.inspection.units) }}</span>
        </div>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.catalog-map { position: relative; width: 100%; max-width: 24rem; height: 16rem; min-width: 0; overflow: hidden; border-radius: var(--radius-sm, 4px); background: #020615; }
.interactive-map { max-width: none; height: 100%; border-radius: 0; }
/* Dims the basemap and data layers slightly (not the controls, which live outside the map), so controls stand out. */
/* Spinal Tap in reverse: a black overlay turns the map from 11 down to 10 (alpha mapDimming = 23/255, about 1/11, leaving
   about 10/11 of every colour). Raster legends darken their colours by the same factor so they match the map. */
.interactive-map::after { content: ''; position: absolute; inset: 0; z-index: 1; pointer-events: none; background: v-bind(mapDimmingColor); }
.raster-tooltip:not(.is-multi-value) { gap: 0.55rem; max-width: min(17rem, calc(100vw - 16px)); }
.raster-tooltip-entry { display: grid; gap: 0.2rem; }
.raster-tooltip-entry + .raster-tooltip-entry { padding-top: 0.55rem; border-top: 1px solid rgb(255 255 255 / 18%); }
.raster-tooltip-icon { flex: none; margin-right: 0.35rem; vertical-align: -0.15em; }
/* The pinned (touch) tooltip points at the inspected pixel with a caret whose tip stops short of it. */
.raster-tooltip:is(.caret-top, .caret-bottom)::before { content: ''; position: absolute; left: calc(var(--caret-x) - 6px); border: 6px solid transparent; }
.raster-tooltip.caret-bottom::before { top: 100%; border-top-color: rgb(255 255 255 / 60%); }
.raster-tooltip.caret-top::before { bottom: 100%; border-bottom-color: rgb(255 255 255 / 60%); }
.raster-tooltip-asset { font-size: 0.7rem; color: #cbd0d5; }
.raster-tooltip-value { font-variant-numeric: tabular-nums; }
.uncertainty-qualifier { font-size: 0.78em; color: rgb(203 208 213 / 78%); font-weight: 400; }
.catalog-map :deep(.catalog-footprints) { filter: drop-shadow(0 0 3px rgb(0 0 0 / 65%)); }
</style>
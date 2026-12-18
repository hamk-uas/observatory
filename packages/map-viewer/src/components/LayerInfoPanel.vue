<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { Maximize2, Minimize2, Pencil, X } from '@lucide/vue';
// Default theme variables (e.g. --accent), so the panel is tinted even where the host defines only some of them.
import '../theme.css';
import './map-controls.css';
import { parseUnit } from '@observatory/data/units';
import ComputeInputs from './ComputeInputs.vue';
import RightsSources from './RightsSources.vue';
import { formatMultiscaleLevelLabel, isComputeLayer, isDlmTrendOperation, isGeometryLayer, isLinearTrendOperation, isSpatialReductionOperation, matchingMultiscalePyramids, validateDlmTrendOperation, validateLinearTrendOperation, validComputeSelection, validateLayerGraph, type ComputeInputOption, type ComputeOperation, type LayerRow, type ViewerLayer } from '../viewer/layers';
import { parseGeometryDefinition } from '../viewer/geometry';
import { useUncertaintyFormat, useViewerContext } from '../viewer/context';
import { computationExpression, computationGraphNodes, layerDependsOn, layerRights, propagateGraphTechnicalMetadata, type LayerDetails, type LayerTechnicalDetails, type LayerTechnicalMetadata } from '../viewer/layer-info';
import { formatNumber, formatQuantity, formatScalarValue, formatUncertainty, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { defaultChartAggregationLabels, defaultChartDrawingLabels, defaultChartLabels, defaultLayerInfoLabels, formatLabel, type AddLayerLabels, type ChartAggregationLabels, type ChartDrawingLabels, type ChartLabels, type LayerInfoLabels } from '../labels';
import { isChartDrawingMode, isChartUncertaintyMode, isChartUncertaintySigma, type ChartItemInfoContext, type SeriesDisplayOptions } from '../viewer/series-protocol';
import { useFullscreenItem } from '../viewer/fullscreen-stack';
import { isCorrelationAssumption } from '@observatory/data/uncertainty';

const props = withDefaults(defineProps<{ editable?: boolean; canEdit?: boolean; anchorEl?: HTMLElement | null; fullscreenId?: string; parentFullscreen?: boolean; row: LayerRow; title: string; layers: readonly ViewerLayer[]; inputs: readonly ComputeInputOption[]; details: LayerDetails; technical?: LayerTechnicalDetails; computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>; locale?: string; uncertaintyFormat?: UncertaintyDisplayFormat; labels: LayerInfoLabels; computeLabels: AddLayerLabels; drawingLabels?: ChartDrawingLabels; aggregationLabels?: ChartAggregationLabels; chartLabels?: ChartLabels; chartItemContext?: ChartItemInfoContext; geometryEvenOdd?: boolean }>(), { editable: true, canEdit: false, locale: 'en', drawingLabels: () => defaultChartDrawingLabels, aggregationLabels: () => defaultChartAggregationLabels, chartLabels: () => defaultChartLabels });
const emit = defineEmits<{ close: []; save: [layers: ViewerLayer[]]; 'edit-geometry': [id: string]; 'request-edit': []; 'update:chartItemOptions': [options: SeriesDisplayOptions] }>();
const id = useId();
const panel = ref<HTMLElement>();
const fullscreenButton = ref<HTMLButtonElement>();
const { fullscreen } = useFullscreenItem(() => props.fullscreenId ?? (props.chartItemContext ? `chart-info:${props.row.id}` : `layer-info:${props.row.id}`));
let closing = false;
const dragging = ref(false);
const resizing = ref<string>();
const posLeft = ref(16);
const posTop = ref(64);
const customWidth = ref<number>();
const customHeight = ref<number>();
const resizeDirections = ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'] as const;
type ResizeDirection = typeof resizeDirections[number];
const MIN_WIDTH = 260;
const MIN_HEIGHT = 160;
const DEFAULT_WIDTH = 432;
const fullscreenLabel = computed(() => fullscreen.value
  ? (props.labels.exitFullscreen ?? defaultLayerInfoLabels.exitFullscreen!)
  : (props.labels.enterFullscreen ?? defaultLayerInfoLabels.enterFullscreen!));
const panelStyle = computed<Record<string, string>>(() => {
  if (fullscreen.value) return {};
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1024;
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 768;
  const width = customWidth.value ?? Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, vw - 16));
  return {
    left: `${posLeft.value}px`,
    top: `${posTop.value}px`,
    width: `${Math.min(vw, width)}px`,
    ...(customHeight.value !== undefined
      ? { height: `${Math.min(vh, customHeight.value)}px`, maxHeight: `${vh}px` }
      : { maxHeight: `${Math.max(MIN_HEIGHT, vh - posTop.value - 8)}px` }),
  };
});
let dragState: { pointerId: number; startX: number; startY: number; originLeft: number; originTop: number } | undefined;
let resizeState: { pointerId: number; dir: ResizeDirection; startX: number; startY: number; startLeft: number; startTop: number; startWidth: number; startHeight: number } | undefined;

function setPopover(open: boolean) {
  const el = panel.value;
  if (!el) return;
  if (open) {
    if (el.showPopover) {
      if (!el.hasAttribute('popover')) el.setAttribute('popover', 'manual');
      let alreadyOpen = false;
      try { alreadyOpen = Boolean(el.matches?.(':popover-open')); } catch {}
      if (!alreadyOpen) el.showPopover();
    }
  } else if (el.hasAttribute('popover')) {
    el.hidePopover?.();
    el.removeAttribute('popover');
  }
}
function computeInitialPosition() {
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const margin = 8;
  const headerBottom = Math.max(0, document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0);
  const minTop = headerBottom + margin;
  const width = Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, vw - 2 * margin));
  const anchorRect = props.anchorEl?.getBoundingClientRect() ?? panel.value?.parentElement?.getBoundingClientRect();
  if (anchorRect && (anchorRect.width > 0 || anchorRect.height > 0)) {
    const left = Math.max(margin, Math.min(vw - width - margin, anchorRect.right - width));
    const below = vh - anchorRect.bottom - margin;
    const above = anchorRect.top - minTop;
    const top = below < 220 && above > below
      ? Math.max(minTop, anchorRect.top - Math.min(360, above))
      : Math.min(Math.max(minTop, vh - MIN_HEIGHT - margin), Math.max(minTop, anchorRect.bottom + 6));
    posLeft.value = Math.round(left);
    posTop.value = Math.round(top);
  } else {
    posLeft.value = Math.max(margin, vw - width - 16);
    posTop.value = Math.round(minTop);
  }
}
function clearWindowInteractions() {
  dragState = undefined;
  resizeState = undefined;
  dragging.value = false;
  resizing.value = undefined;
  document.documentElement.classList.remove('observatory-grabbing');
  window.removeEventListener('pointermove', onWindowPointerMove);
  window.removeEventListener('pointerup', onWindowPointerUp);
  window.removeEventListener('pointercancel', onWindowPointerUp);
}
function startDrag(event: PointerEvent) {
  if (fullscreen.value || event.button !== 0 || (event.target as Element | null)?.closest('button')) return;
  if (event.pointerType !== 'touch') event.preventDefault();
  clearWindowInteractions();
  dragState = {
    pointerId: event.pointerId,
    startX: event.clientX,
    startY: event.clientY,
    originLeft: posLeft.value,
    originTop: posTop.value,
  };
  dragging.value = true;
  if (event.pointerType !== 'touch') document.documentElement.classList.add('observatory-grabbing');
  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);
}
function startResize(dir: ResizeDirection, event: PointerEvent) {
  if (fullscreen.value || event.button !== 0) return;
  clearWindowInteractions();
  const vw = window.innerWidth || 1024;
  const box = panel.value?.getBoundingClientRect();
  const startWidth = box && box.width > 0 ? box.width : (customWidth.value ?? Math.min(DEFAULT_WIDTH, Math.max(MIN_WIDTH, vw - 16)));
  const startHeight = box && box.height > 0 ? box.height : (customHeight.value ?? 320);
  resizeState = {
    pointerId: event.pointerId,
    dir,
    startX: event.clientX,
    startY: event.clientY,
    startLeft: posLeft.value,
    startTop: posTop.value,
    startWidth,
    startHeight,
  };
  resizing.value = dir;
  window.addEventListener('pointermove', onWindowPointerMove);
  window.addEventListener('pointerup', onWindowPointerUp);
  window.addEventListener('pointercancel', onWindowPointerUp);
}
function onWindowPointerMove(event: PointerEvent) {
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  if (dragState && event.pointerId === dragState.pointerId) {
    const rectWidth = panel.value?.offsetWidth || customWidth.value || DEFAULT_WIDTH;
    const dx = event.clientX - dragState.startX;
    const dy = event.clientY - dragState.startY;
    posLeft.value = Math.round(Math.max(Math.min(0, vw - rectWidth), Math.min(Math.max(0, vw - Math.min(rectWidth, 96)), dragState.originLeft + dx)));
    posTop.value = Math.round(Math.max(0, Math.min(Math.max(0, vh - 44), dragState.originTop + dy)));
    return;
  }
  if (resizeState && event.pointerId === resizeState.pointerId) {
    const dx = event.clientX - resizeState.startX;
    const dy = event.clientY - resizeState.startY;
    const { dir, startLeft, startTop, startWidth, startHeight } = resizeState;
    if (dir.includes('e')) {
      customWidth.value = Math.round(Math.min(vw - startLeft, Math.max(MIN_WIDTH, startWidth + dx)));
    } else if (dir.includes('w')) {
      const nextWidth = Math.round(Math.min(startLeft + startWidth, Math.max(MIN_WIDTH, startWidth - dx)));
      posLeft.value = Math.round(startLeft + (startWidth - nextWidth));
      customWidth.value = nextWidth;
    }
    if (dir.includes('s')) {
      customHeight.value = Math.round(Math.min(vh - startTop, Math.max(MIN_HEIGHT, startHeight + dy)));
    } else if (dir.includes('n')) {
      const nextHeight = Math.round(Math.min(startTop + startHeight, Math.max(MIN_HEIGHT, startHeight - dy)));
      posTop.value = Math.round(startTop + (startHeight - nextHeight));
      customHeight.value = nextHeight;
    }
  }
}
function onWindowPointerUp(event: PointerEvent) {
  if ((dragState && event.pointerId === dragState.pointerId) || (resizeState && event.pointerId === resizeState.pointerId)) {
    clearWindowInteractions();
  }
}
function closePanel() {
  closing = true;
  fullscreen.value = false;
  emit('close');
}
function toggleFullscreen() {
  clearWindowInteractions();
  fullscreen.value = !fullscreen.value;
}
function onEscape() {
  if (fullscreen.value) {
    fullscreen.value = false;
    return;
  }
  closePanel();
}
watch(fullscreen, (active, wasActive) => {
  clearWindowInteractions();
  if (!closing && (active || wasActive)) {
    void nextTick(() => fullscreenButton.value?.focus({ preventScroll: true }));
  }
});
watch(() => props.parentFullscreen, () => {
  void nextTick(() => { if (!closing) setPopover(true); });
});
const viewerContext = useViewerContext();
const layer = computed(() => props.row.layers.find(isComputeLayer));
const geometryLayer = computed(() => props.row.layers.find(isGeometryLayer));
const geometryDefinition = computed(() => geometryLayer.value && parseGeometryDefinition(geometryLayer.value.geometry));
const isCustomGeometry = computed(() => !!geometryDefinition.value && geometryDefinition.value.type !== 'builtin');
const showEvenOddNotice = computed(() => !!(props.geometryEvenOdd || geometryLayer.value?.geojsonNormalized));
const builtinLayers = viewerContext.geometries.list();
const geometryBuiltin = computed(() => {
  const definition = geometryDefinition.value;
  return definition?.type === 'builtin' ? builtinLayers.find(builtin => builtin.name === definition.name) : undefined;
});
const geometrySelection = ref('');
watch(geometryDefinition, value => { geometrySelection.value = value?.type === 'builtin' ? value.selection ?? '' : ''; }, { immediate: true });
const computation = ref<ComputeOperation>({ kind: 'sum', input: '' });
const name = ref('');
const geometryName = ref('');
const unit = ref('');
const keepListed = ref<Record<string, boolean>>({});
const hideFootprint = ref<Record<string, boolean>>({});
const hideLabel = ref<Record<string, boolean>>({});
const skipFit = ref<Record<string, boolean>>({});
watch(() => props.row.layers, values => {
  keepListed.value = Object.fromEntries(values.map(value => [value.id, !!value.keepListed]));
  hideFootprint.value = Object.fromEntries(values.map(value => [value.id, !!value.hideFootprint]));
  hideLabel.value = Object.fromEntries(values.map(value => [value.id, !!value.hideLabel]));
  skipFit.value = Object.fromEntries(values.map(value => [value.id, !!value.skipFit]));
}, { immediate: true });
const editingComputeText = ref(false);
function onFormPointerDown(event: PointerEvent) {
  if (editingComputeText.value && event.target !== document.activeElement) {
    editingComputeText.value = false;
  }
}
watch(() => layer.value ? JSON.stringify([layer.value.id, layer.value.compute, layer.value.name ?? null, layer.value.unit ?? null]) : '', () => {
  const value = layer.value;
  if (value) {
    editingComputeText.value = false;
    computation.value = { ...value.compute };
    name.value = value.name ?? '';
    unit.value = value.unit ?? '';
  }
}, { immediate: true });
watch(geometryLayer, value => { geometryName.value = value?.name ?? ''; }, { immediate: true });
const inputs = computed(() => props.inputs.filter(input => !layer.value || !layerDependsOn(input.id, layer.value.id, props.layers)));
const candidate = computed(() => props.editable ? props.layers.map(value => {
  const next = layer.value?.id === value.id ? { ...layer.value, compute: computation.value, name: name.value.trim() || undefined, unit: unit.value.trim() || undefined }
    : geometryLayer.value?.id === value.id
      ? {
        ...geometryLayer.value,
        ...(geometryBuiltin.value?.selector ? { geometry: `builtin(${geometryBuiltin.value.name},${geometrySelection.value})` } : {}),
        ...(isCustomGeometry.value ? { name: geometryName.value.trim() || undefined } : {}),
      } : value;
  if (keepListed.value[value.id] === undefined) return next;
  const { keepListed: _keepListed, hideFootprint: _hideFootprint, hideLabel: _hideLabel, skipFit: _skipFit, ...rest } = next;
  return {
    ...rest,
    ...(keepListed.value[value.id] ? { keepListed: true } : {}),
    ...(hideFootprint.value[value.id] ? { hideFootprint: true } : {}),
    ...(hideLabel.value[value.id] ? { hideLabel: true } : {}),
    ...(skipFit.value[value.id] ? { skipFit: true } : {}),
  };
}) : props.layers);
const error = computed(() => {
  if (geometryBuiltin.value?.selector && !geometryBuiltin.value.selector.options.some(option => option.value === geometrySelection.value)) return props.labels.invalid;
  if (!layer.value) return '';
  if (isLinearTrendOperation(computation.value)) {
    try { validateLinearTrendOperation(computation.value); }
    catch { return props.computeLabels.invalidTrendRange; }
  }
  if (isDlmTrendOperation(computation.value)) {
    try { validateDlmTrendOperation(computation.value); }
    catch { return props.computeLabels.invalidDlmOptions; }
  }
  if (!validComputeSelection(computation.value, inputs.value)) return props.labels.invalid;
  try { if (unit.value.trim()) parseUnit(unit.value.trim()); validateLayerGraph(candidate.value); return ''; }
  catch (error) { return error instanceof Error ? error.message : String(error); }
});
const titles = computed(() => new Map(props.inputs.map(input => [input.id, input.title])));
const expression = computed(() => layer.value ? computationExpression(layer.value.id, candidate.value, titles.value) : '');
const missingSpatialCorrelation = computed(() => {
  const op = layer.value?.compute;
  if (!op || !isSpatialReductionOperation(op) || op.spatialCorrelation) return false;
  return !!props.inputs.find(input => input.id === op.input)?.needsSpatialCorrelation;
});
const missingMultiscaleLevel = computed(() => {
  const op = layer.value?.compute;
  if (!op) return false;
  if (op.kind === 'mask' || op.kind === 'area' || isSpatialReductionOperation(op)) {
    if (op.multiscaleLevel !== undefined) return false;
    return (props.inputs.find(input => input.id === op.input)?.multiscaleLevels?.length ?? 0) > 1;
  }
  if (op.kind === 'multiply') {
    const leftLevels = props.inputs.find(input => input.id === op.left)?.multiscaleLevels;
    const rightLevels = props.inputs.find(input => input.id === op.right)?.multiscaleLevels;
    if (op.leftMultiscaleLevel === undefined && op.rightMultiscaleLevel === undefined && matchingMultiscalePyramids(leftLevels, rightLevels)) {
      return false;
    }
    return ((leftLevels?.length ?? 0) > 1 && op.leftMultiscaleLevel === undefined)
      || ((rightLevels?.length ?? 0) > 1 && op.rightMultiscaleLevel === undefined);
  }
  return false;
});
const editActionLabel = computed(() => layer.value
  ? (props.labels.editComputation ?? defaultLayerInfoLabels.editComputation)
  : isCustomGeometry.value
    ? (props.labels.editGeometry ?? defaultLayerInfoLabels.editGeometry)
    : (props.labels.editLayer ?? defaultLayerInfoLabels.editLayer));
const sources = computed(() => layerRights(props.row.layers.map(layer => layer.id), error.value ? props.layers : candidate.value, props.details));
const activeGraph = computed(() => error.value ? props.layers : candidate.value);
const resolvedTechnical = computed(() => propagateGraphTechnicalMetadata(activeGraph.value, props.technical ?? {}, titles.value, props.computedMetadata ?? {}));
const rowTechnical = computed(() => props.row.layers
  .map(entry => resolvedTechnical.value[entry.id])
  .filter((meta): meta is LayerTechnicalMetadata => !!meta && !!(meta.crs || meta.dims?.length || meta.dtype)));
const graphNodes = computed(() => {
  if (!layer.value) return [];
  const nodes = computationGraphNodes([layer.value.id], activeGraph.value, resolvedTechnical.value)
    .filter(meta => !!(meta.crs || meta.dims?.length || meta.dtype));
  return nodes.length > 1 ? nodes : [];
});
interface TokenPart { code: boolean; text: string }

function tokenizeTemplate(template: string, codeValues: Readonly<Record<string, string>>): TokenPart[] {
  const parts: TokenPart[] = [];
  let cursor = 0;
  for (const match of template.matchAll(/\{(\w+)\}/g)) {
    const start = match.index ?? 0;
    if (start > cursor) parts.push({ code: false, text: template.slice(cursor, start) });
    const key = match[1]!;
    if (codeValues[key] !== undefined) parts.push({ code: true, text: codeValues[key]! });
    else parts.push({ code: false, text: match[0] });
    cursor = start + match[0].length;
  }
  if (cursor < template.length) parts.push({ code: false, text: template.slice(cursor) });
  return parts;
}

function crsParts(meta: LayerTechnicalMetadata): TokenPart[] {
  if (!meta.crs) return [];
  if (meta.sourceCrs && meta.sourceCrs !== meta.crs) {
    const template = props.labels.crsWithSource ?? defaultLayerInfoLabels.crsWithSource!;
    return tokenizeTemplate(template, { crs: meta.crs, sourceCrs: meta.sourceCrs });
  }
  return [{ code: true, text: meta.crs }];
}

function dimensionParts(meta: LayerTechnicalMetadata): { dim: string; size?: string }[] {
  if (!meta.dims?.length) return [];
  return meta.dims.map((dim, idx) => {
    const rawSize = meta.shape?.[idx];
    return {
      dim,
      ...(typeof rawSize === 'number' && Number.isFinite(rawSize) ? { size: formatNumber(rawSize, props.locale) } : {}),
    };
  });
}

function dtypeParts(meta: LayerTechnicalMetadata): TokenPart[] {
  const primary = meta.dtype ?? meta.storageDtype;
  if (!primary) return [];
  if (meta.dtype && meta.storageDtype && meta.storageDtype !== meta.dtype) {
    const template = props.labels.dtypeWithStorage ?? defaultLayerInfoLabels.dtypeWithStorage!;
    return tokenizeTemplate(template, { dtype: meta.dtype, storageDtype: meta.storageDtype });
  }
  return [{ code: true, text: primary }];
}
const activeUncertaintyFormat = useUncertaintyFormat(() => props.uncertaintyFormat);
const fitSummaryRows = computed(() => {
  if (!layer.value) return [];
  const raw = props.computedMetadata?.[layer.value.id]?.['dlm:summary'];
  if (!raw || typeof raw !== 'object') return [];
  const s = raw as Record<string, unknown>;
  const rows: { label: string; value: string; qualifier?: string; detail?: string }[] = [];
  if (typeof s.nobs === 'number' && Number.isFinite(s.nobs)) {
    rows.push({ label: props.labels.fitObservations ?? defaultLayerInfoLabels.fitObservations!, value: formatNumber(s.nobs, props.locale) });
  }
  const cal = typeof s.calendar === 'string' ? s.calendar : undefined;
  const pDays = typeof s.periodDays === 'number' && Number.isFinite(s.periodDays) ? s.periodDays
    : typeof s.yearDays === 'number' && Number.isFinite(s.yearDays) ? s.yearDays : undefined;
  if (cal && pDays !== undefined) {
    rows.push({
      label: props.labels.fitCalendarPeriod ?? defaultLayerInfoLabels.fitCalendarPeriod!,
      value: formatLabel(props.labels.fitCalendarDays ?? defaultLayerInfoLabels.fitCalendarDays!, {
        calendar: cal,
        days: formatScalarValue(pDays, props.locale, 4),
      }),
    });
  }
  if (typeof s.slopePerYear === 'number' && Number.isFinite(s.slopePerYear)) {
    const std = typeof s.slopePerYearStd === 'number' && Number.isFinite(s.slopePerYearStd) && s.slopePerYearStd > 0 ? s.slopePerYearStd : undefined;
    // Extract the localized "/ year" unit suffix from fitSlopeValue (e.g. "{slope} ± {std} / year" -> "/ year").
    const template = props.labels.fitSlopeValue ?? defaultLayerInfoLabels.fitSlopeValue!;
    const suffixMatch = /\{std\}\s*(.+)$/.exec(template);
    const perYearSuffix = suffixMatch?.[1]?.trim() || '/ year';
    const baseUnit = layer.value.unit?.trim();
    const slopeUnit = baseUnit ? `${baseUnit} ${perYearSuffix}` : perYearSuffix;
    if (std !== undefined) {
      const formatted = formatQuantity(s.slopePerYear, {
        locale: props.locale,
        unit: slopeUnit,
        uncertainty: std,
        uncertaintyFormat: activeUncertaintyFormat.value,
      });
      rows.push({
        label: props.labels.fitSlopePerYear ?? defaultLayerInfoLabels.fitSlopePerYear!,
        value: formatted.primary,
        qualifier: formatted.qualifier,
        detail: formatted.uncertaintyDetail ? `u = ${formatted.uncertaintyDetail}` : undefined,
      });
    } else {
      rows.push({
        label: props.labels.fitSlopePerYear ?? defaultLayerInfoLabels.fitSlopePerYear!,
        value: `${formatScalarValue(s.slopePerYear, props.locale, 4)} ${slopeUnit}`,
      });
    }
  }
  if (typeof s.estimatedObsStd === 'number' && Number.isFinite(s.estimatedObsStd)) {
    rows.push({ label: props.labels.fitObsStd ?? defaultLayerInfoLabels.fitObsStd!, value: formatUncertainty(s.estimatedObsStd, props.locale) });
  } else if (typeof s.fixedObsStd === 'number' && Number.isFinite(s.fixedObsStd)) {
    rows.push({ label: props.labels.fitFixedObsStd ?? defaultLayerInfoLabels.fitFixedObsStd!, value: formatUncertainty(s.fixedObsStd, props.locale) });
  }
  if (s.kind === 'dlm-trend') {
    if (typeof s.trendProcessStd === 'number' && Number.isFinite(s.trendProcessStd)) {
      rows.push({ label: props.labels.fitTrendProcessStd ?? defaultLayerInfoLabels.fitTrendProcessStd!, value: formatUncertainty(s.trendProcessStd, props.locale) });
    }
    if (typeof s.harmonics === 'number' && s.harmonics > 0 && typeof s.seasonalProcessStd === 'number' && Number.isFinite(s.seasonalProcessStd)) {
      rows.push({ label: props.labels.fitSeasonalProcessStd ?? defaultLayerInfoLabels.fitSeasonalProcessStd!, value: formatUncertainty(s.seasonalProcessStd, props.locale) });
    }
    if (Array.isArray(s.processStd) && s.processStd.every((v): v is number => typeof v === 'number' && Number.isFinite(v))) {
      rows.push({
        label: props.labels.fitProcessStdVector ?? defaultLayerInfoLabels.fitProcessStdVector!,
        value: `[${s.processStd.map(v => formatUncertainty(v, props.locale)).join(', ')}]`,
      });
    }
    if (typeof s.arOrder === 'number' && s.arOrder > 0) {
      const coeffs = Array.isArray(s.arCoefficients) && s.arCoefficients.every((v): v is number => typeof v === 'number' && Number.isFinite(v)) && s.arCoefficients.length > 0
        ? s.arCoefficients
        : typeof s.arCoefficient === 'number' && Number.isFinite(s.arCoefficient) ? [s.arCoefficient] : [];
      if (coeffs.length > 0) {
        const phiText = coeffs.length === 1 ? formatScalarValue(coeffs[0]!, props.locale, 4) : `[${coeffs.map(v => formatScalarValue(v, props.locale, 4)).join(', ')}]`;
        const arStd = typeof s.arProcessStd === 'number' && Number.isFinite(s.arProcessStd) ? `, ${formatUncertainty(s.arProcessStd, props.locale)}` : '';
        const arLabel = s.arOrder === 1
          ? (props.labels.fitArParam ?? defaultLayerInfoLabels.fitArParam!)
          : formatLabel(props.labels.fitArParams ?? defaultLayerInfoLabels.fitArParams!, { order: s.arOrder });
        rows.push({ label: arLabel, value: `${phiText}${arStd}` });
      }
    }
  }
  if (typeof s.deviance === 'number' && Number.isFinite(s.deviance) && typeof s.rmse === 'number' && Number.isFinite(s.rmse)) {
    rows.push({
      label: props.labels.fitDevianceRmse ?? defaultLayerInfoLabels.fitDevianceRmse!,
      value: `${formatScalarValue(s.deviance, props.locale, 4)} / ${formatScalarValue(s.rmse, props.locale, 4)}`,
    });
  }
  return rows;
});
function save() {
  editingComputeText.value = false;
  if (!props.editable || error.value) return;
  closing = true;
  emit('save', [...candidate.value]);
  fullscreen.value = false;
}
onMounted(() => {
  computeInitialPosition();
  setPopover(true);
  panel.value?.focus({ preventScroll: true });
});
onBeforeUnmount(() => {
  closing = true;
  clearWindowInteractions();
  setPopover(false);
});

const useChartSettingText = (valueText: string) =>
  formatLabel(props.labels.chartSettingDefault ?? defaultLayerInfoLabels.chartSettingDefault!, { value: valueText });

const drawingModeLabel = (mode: 'stepped-line' | 'columns') =>
  mode === 'columns'
    ? (props.drawingLabels.columns ?? defaultChartDrawingLabels.columns!)
    : (props.drawingLabels.steppedLine ?? defaultChartDrawingLabels.steppedLine!);

const uncertaintySigmaText = (sigma: '1' | '2' | '1+2') =>
  sigma === '2'
    ? (props.chartLabels.uncertaintySigma2 ?? defaultChartLabels.uncertaintySigma2!)
    : sigma === '1+2'
      ? (props.chartLabels.uncertaintySigmaDual ?? defaultChartLabels.uncertaintySigmaDual!)
      : (props.chartLabels.uncertaintySigma1 ?? defaultChartLabels.uncertaintySigma1!);

const uncertaintyModeText = (mode: 'auto' | 'band' | 'bars' | 'hidden', sigma: '1' | '2' | '1+2') => {
  if (mode === 'hidden') return props.chartLabels.uncertaintyHidden ?? defaultChartLabels.uncertaintyHidden!;
  const hasSigma = props.chartItemContext?.hasSigmaUncertainty !== false;
  if (mode === 'band') {
    if (!hasSigma) return props.chartLabels.uncertaintyBandInterval ?? defaultChartLabels.uncertaintyBandInterval!;
    return sigma === '2'
      ? (props.chartLabels.uncertaintyBandExpanded ?? defaultChartLabels.uncertaintyBandExpanded!)
      : sigma === '1+2'
        ? (props.chartLabels.uncertaintyBandDual ?? defaultChartLabels.uncertaintyBandDual!)
        : (props.chartLabels.uncertaintyBand ?? defaultChartLabels.uncertaintyBand!);
  }
  if (mode === 'bars') {
    if (!hasSigma) return props.chartLabels.uncertaintyBarsInterval ?? defaultChartLabels.uncertaintyBarsInterval!;
    return sigma === '2'
      ? (props.chartLabels.uncertaintyBarsExpanded ?? defaultChartLabels.uncertaintyBarsExpanded!)
      : sigma === '1+2'
        ? (props.chartLabels.uncertaintyBarsDual ?? defaultChartLabels.uncertaintyBarsDual!)
        : (props.chartLabels.uncertaintyBars ?? defaultChartLabels.uncertaintyBars!);
  }
  return props.chartLabels.uncertaintyAuto ?? defaultChartLabels.uncertaintyAuto!;
};

const effectiveItemSigma = computed(() =>
  props.chartItemContext?.options.uncertaintySigma ?? props.chartItemContext?.chartUncertaintySigma ?? '1',
);
const effectiveItemUncertaintyMode = computed(() =>
  props.chartItemContext?.options.uncertaintyMode ?? props.chartItemContext?.chartUncertaintyMode ?? 'auto',
);
const effectiveItemAggregationStep = computed(() => {
  const ctx = props.chartItemContext;
  if (!ctx) return undefined;
  if (ctx.options.aggregationStep === 'native') return undefined;
  return ctx.options.aggregationStep ?? ctx.chartAggregationStep;
});
const chartAggregationDefaultText = computed(() => {
  const ctx = props.chartItemContext;
  if (!ctx?.chartAggregationStep) return props.aggregationLabels.native;
  const lvl = ctx.aggregationLevels.find(l => l.step === ctx.chartAggregationStep);
  return lvl?.label ?? ctx.chartAggregationStep;
});
const chartMethodDefaultText = computed(() => {
  const ctx = props.chartItemContext;
  const method = ctx?.chartAggregationMethod
    ?? ctx?.aggregationLevels.find(l => l.step === effectiveItemAggregationStep.value)?.method
    ?? 'mean';
  return method === 'sum'
    ? (props.aggregationLabels.sum ?? defaultChartAggregationLabels.sum!)
    : props.aggregationLabels.mean;
});
const selectableItemAggregationLevels = computed(() => {
  const ctx = props.chartItemContext;
  if (!ctx) return [];
  const allowed = ctx.availableAggregationSteps;
  if (!allowed) return ctx.aggregationLevels;
  const currentOverride = ctx.options.aggregationStep && ctx.options.aggregationStep !== 'native'
    ? ctx.options.aggregationStep
    : undefined;
  return ctx.aggregationLevels.filter(lvl => allowed.includes(lvl.step) || lvl.step === currentOverride);
});

let latestItemOptions: SeriesDisplayOptions | undefined;
watch(
  () => props.chartItemContext?.options,
  opts => { latestItemOptions = opts; },
  { immediate: true },
);

function patchChartItemOptions(patch: Partial<SeriesDisplayOptions>) {
  if (!props.chartItemContext) return;
  const base = latestItemOptions ?? props.chartItemContext.options;
  const merged: Record<string, unknown> = { ...base, ...patch };
  for (const key of Object.keys(merged)) {
    if (merged[key] === undefined || merged[key] === '') delete merged[key];
  }
  latestItemOptions = merged as SeriesDisplayOptions;
  emit('update:chartItemOptions', latestItemOptions);
}
function onItemDrawingChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  patchChartItemOptions({ drawingMode: isChartDrawingMode(val) ? val : undefined });
}
function onItemUncertaintyModeChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  patchChartItemOptions({ uncertaintyMode: isChartUncertaintyMode(val) ? val : undefined });
}
function onItemUncertaintySigmaChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  patchChartItemOptions({ uncertaintySigma: isChartUncertaintySigma(val) ? val : undefined });
}
function onItemAggregationStepChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  const nextStep = val === '' ? undefined : val;
  const effectiveAfter = nextStep === 'native' ? undefined : (nextStep ?? props.chartItemContext?.chartAggregationStep);
  patchChartItemOptions({
    aggregationStep: nextStep,
    ...(effectiveAfter ? {} : { aggregationMethod: undefined }),
  });
}
function onItemAggregationMethodChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  patchChartItemOptions({ aggregationMethod: val === 'mean' || val === 'sum' ? val : undefined });
}
function onItemTemporalCorrelationChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  patchChartItemOptions({ temporalCorrelation: isCorrelationAssumption(val) ? val : undefined });
}
</script>

<template>
  <section ref="panel" class="layer-info-panel map-floating-panel map-control-surface" :class="{ 'is-fullscreen': fullscreen, 'is-dragging': dragging, 'is-resizing': !!resizing }" :style="panelStyle" role="dialog" :aria-labelledby="`${id}-title`" tabindex="-1" data-selector-escape data-overlay-drag-ignore @keydown.esc.stop.prevent="onEscape">
    <template v-if="!fullscreen">
      <span v-for="dir in resizeDirections" :key="dir" class="resize-handle" :class="`resize-${dir}`" :data-resize="dir" aria-hidden="true" @pointerdown.stop.prevent="startResize(dir, $event)" />
    </template>
    <header class="panel-header" :class="{ 'is-draggable': !fullscreen }" @pointerdown="startDrag">
      <h2 :id="`${id}-title`">{{ labels.title }}: {{ title }}</h2>
      <div class="header-actions">
        <button ref="fullscreenButton" class="control-button close-button panel-fullscreen" type="button" :aria-pressed="fullscreen" :title="fullscreenLabel" :aria-label="fullscreenLabel" @click="toggleFullscreen">
          <Minimize2 v-if="fullscreen" :size="16" aria-hidden="true" />
          <Maximize2 v-else :size="16" aria-hidden="true" />
        </button>
        <button class="control-button close-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="closePanel"><X :size="18" aria-hidden="true" /></button>
      </div>
    </header>
    <div class="panel-body">
    <p v-if="showEvenOddNotice" class="geometry-notice" role="status">{{ labels.geojsonEvenOddNotice }}</p>
    <section v-if="chartItemContext" class="chart-item-options">
      <h3>{{ labels.chartDisplay ?? defaultLayerInfoLabels.chartDisplay }}</h3>
      <div class="chart-item-fields">
        <label class="name">
          <span>{{ labels.drawingStyle ?? defaultLayerInfoLabels.drawingStyle }}</span>
          <select :value="chartItemContext.options.drawingMode ?? ''" data-series-drawing @change="onItemDrawingChange">
            <option value="">{{ useChartSettingText(drawingModeLabel(chartItemContext.chartDrawingMode)) }}</option>
            <option value="stepped-line">{{ drawingModeLabel('stepped-line') }}</option>
            <option value="columns">{{ drawingModeLabel('columns') }}</option>
          </select>
        </label>
        <template v-if="chartItemContext.hasUncertainty">
          <label class="name">
            <span>{{ chartLabels.uncertaintyDisplay ?? defaultChartLabels.uncertaintyDisplay }}</span>
            <select :value="chartItemContext.options.uncertaintyMode ?? ''" data-series-uncertainty-mode @change="onItemUncertaintyModeChange">
              <option value="">{{ useChartSettingText(uncertaintyModeText(chartItemContext.chartUncertaintyMode, chartItemContext.chartUncertaintySigma)) }}</option>
              <option value="auto">{{ chartLabels.uncertaintyAuto ?? defaultChartLabels.uncertaintyAuto }}</option>
              <option value="band">{{ uncertaintyModeText('band', effectiveItemSigma) }}</option>
              <option value="bars">{{ uncertaintyModeText('bars', effectiveItemSigma) }}</option>
              <option value="hidden">{{ chartLabels.uncertaintyHidden ?? defaultChartLabels.uncertaintyHidden }}</option>
            </select>
          </label>
          <label v-if="effectiveItemUncertaintyMode !== 'hidden' && chartItemContext.hasSigmaUncertainty !== false" class="name">
            <span>{{ chartLabels.uncertaintyCoverage ?? defaultChartLabels.uncertaintyCoverage }}</span>
            <select :value="chartItemContext.options.uncertaintySigma ?? ''" data-series-uncertainty-sigma @change="onItemUncertaintySigmaChange">
              <option value="">{{ useChartSettingText(uncertaintySigmaText(chartItemContext.chartUncertaintySigma)) }}</option>
              <option value="1">{{ chartLabels.uncertaintySigma1 ?? defaultChartLabels.uncertaintySigma1 }}</option>
              <option value="2">{{ chartLabels.uncertaintySigma2 ?? defaultChartLabels.uncertaintySigma2 }}</option>
              <option value="1+2">{{ chartLabels.uncertaintySigmaDual ?? defaultChartLabels.uncertaintySigmaDual }}</option>
            </select>
          </label>
        </template>
        <template v-if="chartItemContext.aggregationLevels.length">
          <label class="name">
            <span>{{ aggregationLabels.title }}</span>
            <select :value="chartItemContext.options.aggregationStep ?? ''" data-series-aggregation-step @change="onItemAggregationStepChange">
              <option value="">{{ useChartSettingText(chartAggregationDefaultText) }}</option>
              <option value="native">{{ aggregationLabels.native }}</option>
              <option v-for="lvl in selectableItemAggregationLevels" :key="lvl.step" :value="lvl.step">{{ lvl.label }}</option>
            </select>
          </label>
          <label v-if="effectiveItemAggregationStep" class="name">
            <span>{{ aggregationLabels.method ?? defaultChartAggregationLabels.method }}</span>
            <select :value="chartItemContext.options.aggregationMethod ?? ''" data-series-aggregation-method @change="onItemAggregationMethodChange">
              <option value="">{{ useChartSettingText(chartMethodDefaultText) }}</option>
              <option value="mean">{{ aggregationLabels.mean }}</option>
              <option value="sum">{{ aggregationLabels.sum ?? defaultChartAggregationLabels.sum }}</option>
            </select>
          </label>
        </template>
        <template v-if="chartItemContext.needsTemporalCorrelation">
          <p v-if="chartItemContext.missingTemporalCorrelation" class="geometry-notice" role="status">{{ aggregationLabels.correlationRequired ?? defaultChartAggregationLabels.correlationRequired }}</p>
          <label class="name">
            <span>{{ aggregationLabels.temporalCorrelation ?? defaultChartAggregationLabels.temporalCorrelation }}</span>
            <select :value="chartItemContext.options.temporalCorrelation ?? ''" data-series-temporal-correlation data-temporal-correlation @change="onItemTemporalCorrelationChange">
              <option value="">{{ aggregationLabels.correlationChoose ?? defaultChartAggregationLabels.correlationChoose }}</option>
              <option value="independent">{{ aggregationLabels.correlationIndependent ?? defaultChartAggregationLabels.correlationIndependent }}</option>
              <option value="correlated">{{ aggregationLabels.correlationCorrelated ?? defaultChartAggregationLabels.correlationCorrelated }}</option>
            </select>
          </label>
        </template>
      </div>
    </section>
    <div v-if="!editable && canEdit" class="geometry-actions">
      <button class="geometry-action edit-computation-button" type="button" @click="isCustomGeometry && geometryLayer ? (emit('request-edit'), emit('edit-geometry', geometryLayer.id)) : emit('request-edit')"><Pencil :size="14" aria-hidden="true" />{{ editActionLabel }}</button>
    </div>
    <div v-if="isCustomGeometry && editable && geometryLayer" class="geometry-actions">
      <button class="geometry-action edit-geometry-button" type="button" @click="emit('edit-geometry', geometryLayer.id)"><Pencil :size="14" aria-hidden="true" />{{ labels.editGeometry }}</button>
    </div>
    <section v-if="rowTechnical.length" class="technical-section">
      <h3>{{ labels.technical ?? defaultLayerInfoLabels.technical }}</h3>
      <div v-for="meta in rowTechnical" :key="meta.id" class="technical-entry">
        <strong v-if="rowTechnical.length > 1 && meta.title" class="technical-entry-title">{{ meta.title }}</strong>
        <dl class="technical-metadata">
          <template v-if="crsParts(meta).length"><dt>{{ labels.crs ?? defaultLayerInfoLabels.crs }}</dt><dd><template v-for="(part, idx) in crsParts(meta)" :key="idx"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></dd></template>
          <template v-if="dimensionParts(meta).length"><dt>{{ labels.dimensions ?? defaultLayerInfoLabels.dimensions }}</dt><dd class="tabular"><template v-for="(entry, idx) in dimensionParts(meta)" :key="`${entry.dim}-${idx}`"><template v-if="idx > 0">, </template><code>{{ entry.dim }}</code><template v-if="entry.size !== undefined"> ({{ entry.size }})</template></template></dd></template>
          <template v-if="meta.multiscales?.length"><dt>{{ labels.multiscales ?? defaultLayerInfoLabels.multiscales }}</dt><dd class="tabular">{{ meta.multiscales.map(entry => formatMultiscaleLevelLabel(entry, locale)).join('; ') }}</dd></template>
          <template v-else-if="meta.selectedMultiscaleLevels?.length"><dt>{{ labels.multiscaleLevel ?? defaultLayerInfoLabels.multiscaleLevel }}</dt><dd class="tabular">{{ meta.selectedMultiscaleLevels.map(entry => formatMultiscaleLevelLabel(entry, locale)).join('; ') }}</dd></template>
          <template v-if="dtypeParts(meta).length"><dt>{{ labels.dtype ?? defaultLayerInfoLabels.dtype }}</dt><dd><template v-for="(part, idx) in dtypeParts(meta)" :key="idx"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></dd></template>
        </dl>
      </div>
    </section>
    <template v-if="layer && !editable">
      <h3>{{ labels.computation }}</h3>
      <code class="expression">{{ expression }}</code>
      <p v-if="missingMultiscaleLevel" class="geometry-notice" role="status">{{ labels.multiscaleLevelMissing ?? defaultLayerInfoLabels.multiscaleLevelMissing }}</p>
      <p v-if="missingSpatialCorrelation" class="geometry-notice" role="status">{{ labels.spatialCorrelationMissing ?? defaultLayerInfoLabels.spatialCorrelationMissing }}</p>
      <p v-if="layer.compute.kind === 'area'">{{ computeLabels.areaHint }}</p>
      <p v-if="layer.compute.kind === 'convert'">{{ computeLabels.conversionHint }}</p>
      <p v-if="layer.compute.kind === 'linear-trend'">{{ computeLabels.linearTrendHint }}</p>
      <p v-if="layer.compute.kind === 'dlm-trend'">{{ computeLabels.dlmTrendHint }}</p>
      <p v-if="layer.unit">{{ labels.unit }}: {{ layer.unit }}</p>
      <div v-if="fitSummaryRows.length" class="technical-section fit-diagnostics">
        <h4>{{ labels.fitDiagnostics ?? defaultLayerInfoLabels.fitDiagnostics }}</h4>
        <dl class="technical-metadata">
          <template v-for="item in fitSummaryRows" :key="item.label"><dt>{{ item.label }}</dt><dd class="tabular">{{ item.value }}<span v-if="item.qualifier" class="uncertainty-qualifier"> ({{ item.qualifier }})</span><span v-if="item.detail" class="uncertainty-qualifier"> ({{ item.detail }})</span></dd></template>
        </dl>
      </div>
      <div v-if="graphNodes.length" class="graph-metadata">
        <h4>{{ labels.graphMetadata ?? defaultLayerInfoLabels.graphMetadata }}</h4>
        <ol class="graph-metadata-list">
          <li v-for="node in graphNodes" :key="node.id"><code class="graph-node-id">{{ node.id }}</code>{{ ' ' }}<span class="graph-node-body"><span v-if="node.title && node.title !== node.id" class="graph-node-title">{{ node.title }}{{ ' ' }}</span><span class="graph-node-meta tabular"><template v-if="crsParts(node).length"><template v-for="(part, idx) in crsParts(node)" :key="`c-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template><template v-if="dimensionParts(node).length"><template v-if="crsParts(node).length"> · </template><template v-for="(entry, idx) in dimensionParts(node)" :key="`d-${entry.dim}-${idx}`"><template v-if="idx > 0">, </template><code>{{ entry.dim }}</code><template v-if="entry.size !== undefined"> ({{ entry.size }})</template></template></template><template v-if="dtypeParts(node).length"><template v-if="crsParts(node).length || dimensionParts(node).length"> · </template><template v-for="(part, idx) in dtypeParts(node)" :key="`t-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template></span></span></li>
        </ol>
      </div>
    </template>
    <template v-if="!editable">
      <p v-if="geometryBuiltin?.selector">{{ geometryBuiltin.selector.label }}: {{ geometryBuiltin.selector.options.find(option => option.value === (geometryDefinition?.type === 'builtin' ? geometryDefinition.selection : undefined))?.title ?? (geometryDefinition?.type === 'builtin' ? geometryDefinition.selection : undefined) }}</p>
      <p v-for="value in row.layers.filter(value => value.keepListed)" :key="value.id" class="keep-listed">{{ labels.keepListed }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
      <p v-for="value in row.layers.filter(value => value.hideFootprint)" :key="value.id" class="hide-footprint">{{ labels.hideFootprint }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
      <p v-for="value in row.layers.filter(value => value.hideLabel)" :key="value.id" class="hide-label">{{ labels.hideLabel }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
      <p v-for="value in row.layers.filter(value => value.skipFit)" :key="value.id" class="skip-fit">{{ labels.skipFit ?? defaultLayerInfoLabels.skipFit }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
    </template>
    <form v-if="editable" @submit.prevent="save" @pointerdown="onFormPointerDown">
      <label v-if="geometryBuiltin?.selector" class="name builtin-selection">{{ geometryBuiltin.selector.label }}
        <select v-model="geometrySelection" required>
          <option v-for="option in geometryBuiltin.selector.options" :key="option.value" :value="option.value">{{ option.title }}</option>
        </select>
      </label>
      <label v-if="isCustomGeometry" class="name">{{ computeLabels.name }}<input v-model="geometryName" type="text" /></label>
      <template v-if="layer">
        <h3>{{ labels.computation }}</h3>
        <code class="expression">{{ expression }}</code>
        <div v-if="graphNodes.length" class="graph-metadata">
          <h4>{{ labels.graphMetadata ?? defaultLayerInfoLabels.graphMetadata }}</h4>
          <ol class="graph-metadata-list">
            <li v-for="node in graphNodes" :key="node.id"><code class="graph-node-id">{{ node.id }}</code>{{ ' ' }}<span class="graph-node-body"><span v-if="node.title && node.title !== node.id" class="graph-node-title">{{ node.title }}{{ ' ' }}</span><span class="graph-node-meta tabular"><template v-if="crsParts(node).length"><template v-for="(part, idx) in crsParts(node)" :key="`c-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template><template v-if="dimensionParts(node).length"><template v-if="crsParts(node).length"> · </template><template v-for="(entry, idx) in dimensionParts(node)" :key="`d-${entry.dim}-${idx}`"><template v-if="idx > 0">, </template><code>{{ entry.dim }}</code><template v-if="entry.size !== undefined"> ({{ entry.size }})</template></template></template><template v-if="dtypeParts(node).length"><template v-if="crsParts(node).length || dimensionParts(node).length"> · </template><template v-for="(part, idx) in dtypeParts(node)" :key="`t-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template></span></span></li>
          </ol>
        </div>
        <div v-if="fitSummaryRows.length" class="technical-section fit-diagnostics">
          <h4>{{ labels.fitDiagnostics ?? defaultLayerInfoLabels.fitDiagnostics }}</h4>
          <dl class="technical-metadata">
            <template v-for="item in fitSummaryRows" :key="item.label"><dt>{{ item.label }}</dt><dd class="tabular">{{ item.value }}<span v-if="item.qualifier" class="uncertainty-qualifier"> ({{ item.qualifier }})</span><span v-if="item.detail" class="uncertainty-qualifier"> ({{ item.detail }})</span></dd></template>
          </dl>
        </div>
        <ComputeInputs v-model="computation" v-model:editing-text="editingComputeText" :layers="inputs" :computed-metadata="computedMetadata" :labels="computeLabels" :locale="locale" />
        <p>{{ computeLabels.computePending }}</p>
        <label class="name">{{ computeLabels.name }}<input v-model="name" type="text" /></label>
        <label class="name unit-override">{{ labels.unit }}<input v-model="unit" type="text" :placeholder="labels.automaticUnit" :aria-describedby="`${id}-unit-hint`" /></label>
        <p :id="`${id}-unit-hint`">{{ labels.unitHint }}</p>
      </template>
      <label v-for="value in row.layers" :key="value.id" class="keep-listed"><input v-model="keepListed[value.id]" type="checkbox" :data-listed-layer="value.id" /><span>{{ labels.keepListed }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="hide-footprint"><input v-model="hideFootprint[value.id]" type="checkbox" :data-footprint-layer="value.id" /><span>{{ labels.hideFootprint }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="hide-label"><input v-model="hideLabel[value.id]" type="checkbox" :data-label-layer="value.id" /><span>{{ labels.hideLabel }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="skip-fit"><input v-model="skipFit[value.id]" type="checkbox" :data-skip-fit-layer="value.id" /><span>{{ labels.skipFit ?? defaultLayerInfoLabels.skipFit }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <p v-if="error && !editingComputeText" role="alert">{{ error }}</p>
      <button class="save-computation" type="submit" :disabled="!!error">{{ labels.save }}</button>
    </form>
    <p v-if="!sources.length">{{ labels.missing }}</p>
    <template v-if="layer">
      <h3>{{ labels.sources }}</h3>
      <p>{{ labels.metadataHint }}</p>
      <RightsSources :sources="sources" :labels="labels" />
    </template>
    <template v-else>
      <div class="layer-rights"><RightsSources :sources="sources" :labels="labels" /></div>
    </template>
    </div>
  </section>
</template>

<style scoped>
.layer-info-panel { --control-active: var(--accent); position: fixed; inset: auto; z-index: 26; display: flex; flex-direction: column; margin: 0; translate: none; box-sizing: border-box; min-width: min(16.25rem, calc(100vw - 1rem)); min-height: 10rem; overflow: hidden; padding: 0; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-raised)); cursor: auto; user-select: text; touch-action: auto; }
.layer-info-panel::backdrop { background: transparent; pointer-events: none; }
.layer-info-panel.is-fullscreen { inset: 0; width: 100vw; height: 100dvh; max-width: none; max-height: none; border-radius: 0; border: 0; box-shadow: none; background: var(--surface-raised); }
.layer-info-panel:focus { outline: none; }
.panel-header { display: flex; align-items: flex-start; gap: 0.5rem; flex: none; padding: 0.75rem 0.75rem 0.5rem; border-bottom: 1px solid color-mix(in srgb, var(--border) 60%, transparent); }
.panel-header.is-draggable { cursor: grab; -webkit-user-select: none; user-select: none; touch-action: none; }
.layer-info-panel.is-dragging .panel-header { cursor: grabbing; }
.header-actions { display: inline-flex; align-items: center; gap: 0.15rem; flex: none; margin: -0.375rem -0.375rem 0 0; }
.panel-fullscreen, .panel-close { display: grid; flex: none; place-items: center; width: 2rem; height: 2rem; padding: 0; border: 0; border-radius: 4px; background: transparent; box-shadow: none; cursor: pointer; }
.panel-body { flex: 1 1 auto; min-height: 0; overflow: auto; padding: 0.5rem 0.75rem 0.75rem; }
.resize-handle { position: absolute; z-index: 3; touch-action: none; }
.resize-n { top: 0; left: 10px; right: 10px; height: 6px; cursor: ns-resize; }
.resize-s { bottom: 0; left: 10px; right: 10px; height: 6px; cursor: ns-resize; }
.resize-e { right: 0; top: 10px; bottom: 10px; width: 6px; cursor: ew-resize; }
.resize-w { left: 0; top: 10px; bottom: 10px; width: 6px; cursor: ew-resize; }
.resize-ne { top: 0; right: 0; width: 12px; height: 12px; cursor: nesw-resize; z-index: 4; }
.resize-nw { top: 0; left: 0; width: 12px; height: 12px; cursor: nwse-resize; z-index: 4; }
.resize-se { bottom: 0; right: 0; width: 12px; height: 12px; cursor: nwse-resize; z-index: 4; }
.resize-sw { bottom: 0; left: 0; width: 12px; height: 12px; cursor: nesw-resize; z-index: 4; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
h3 { font-size: 0.85rem; margin: 0.75rem 0 0.4rem; }
p { margin: 0.4rem 0; }
.geometry-notice { padding: 0.45rem 0.55rem; border-radius: 4px; border: 1px solid var(--border); background: var(--surface-raised); font-size: 0.78rem; }
.chart-item-options { margin: 0.25rem 0 0.65rem; padding-bottom: 0.65rem; border-bottom: 1px solid color-mix(in srgb, var(--border) 65%, transparent); }
.chart-item-options > h3 { margin-top: 0.25rem; }
.chart-item-fields { display: grid; gap: 0.45rem; }
.geometry-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; margin: 0.5rem 0; }
.geometry-action { display: inline-flex; align-items: center; gap: 0.35rem; min-height: 2rem; padding: 0.25rem 0.65rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 600; cursor: pointer; }
.geometry-action:hover { border-color: var(--accent); color: var(--accent); }
form { display: grid; gap: 0.5rem; }
.keep-listed, .hide-footprint, .hide-label, .skip-fit { display: flex; align-items: start; gap: 0.4rem; margin: 0.5rem 0; }
.keep-listed input, .hide-footprint input, .hide-label input, .skip-fit input { flex: none; accent-color: var(--accent); }
.expression { white-space: pre-wrap; overflow-wrap: anywhere; }
.technical-section { margin: 0.5rem 0; }
.technical-entry + .technical-entry { margin-top: 0.45rem; padding-top: 0.45rem; border-top: 1px solid var(--border); }
.technical-entry-title { display: block; margin-bottom: 0.2rem; font-size: 0.8rem; }
.technical-metadata { display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.2rem 0.65rem; margin: 0.25rem 0; }
.technical-metadata dt { color: var(--text-muted); font-weight: 600; }
.technical-metadata dd { margin: 0; overflow-wrap: anywhere; }
.tabular { font-variant-numeric: tabular-nums; }
.graph-metadata { margin: 0.45rem 0; }
.graph-metadata h4 { margin: 0.4rem 0 0.25rem; font-size: 0.78rem; color: var(--text-muted); }
.graph-metadata-list { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: max-content minmax(0, 1fr); gap: 0.2rem 0.45rem; font-size: 0.78rem; }
.graph-metadata-list li { display: grid; grid-column: 1 / -1; grid-template-columns: subgrid; align-items: baseline; }
.graph-node-id { justify-self: end; color: var(--text-muted); font-weight: 600; }
.graph-node-body { min-width: 0; }
.graph-node-title { font-weight: 600; }
.graph-node-meta { color: var(--text-muted); }
.layer-rights > :deep(.source-rights:first-child) { border-top: 0; padding-top: 0; margin-top: 0.5rem; }
summary { cursor: pointer; font-weight: 600; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input, .name select { box-sizing: border-box; width: 100%; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; }
.save-computation { justify-self: end; padding: 0.5rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.save-computation:disabled { opacity: 0.45; cursor: default; }
.uncertainty-qualifier { font-size: 0.85em; color: var(--text-muted); }
</style>

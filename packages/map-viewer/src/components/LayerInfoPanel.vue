<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { Pencil, X } from '@lucide/vue';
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
import { defaultLayerInfoLabels, formatLabel, type AddLayerLabels, type LayerInfoLabels } from '../labels';

const props = withDefaults(defineProps<{ editable?: boolean; canEdit?: boolean; row: LayerRow; title: string; layers: readonly ViewerLayer[]; inputs: readonly ComputeInputOption[]; details: LayerDetails; technical?: LayerTechnicalDetails; computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>; locale?: string; uncertaintyFormat?: UncertaintyDisplayFormat; labels: LayerInfoLabels; computeLabels: AddLayerLabels; geometryEvenOdd?: boolean }>(), { editable: true, canEdit: false, locale: 'en' });
const emit = defineEmits<{ close: []; save: [layers: ViewerLayer[]]; 'edit-geometry': [id: string]; 'request-edit': [] }>();
const id = useId();
const panel = ref<HTMLElement>();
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
watch(layer, value => { if (value) { computation.value = { ...value.compute }; name.value = value.name ?? ''; unit.value = value.unit ?? ''; } }, { immediate: true });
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
function save() { if (props.editable && !error.value) emit('save', [...candidate.value]); }
onMounted(() => panel.value?.focus({ preventScroll: true }));
</script>

<template>
  <section ref="panel" class="layer-info-panel map-floating-panel map-control-surface" role="dialog" :aria-labelledby="`${id}-title`" tabindex="-1" data-selector-escape data-overlay-drag-ignore @keydown.esc.stop.prevent="emit('close')">
    <header><h2 :id="`${id}-title`">{{ labels.title }}: {{ title }}</h2><button class="control-button close-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="emit('close')"><X :size="18" aria-hidden="true" /></button></header>
    <p v-if="showEvenOddNotice" class="geometry-notice" role="status">{{ labels.geojsonEvenOddNotice }}</p>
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
          <li v-for="node in graphNodes" :key="node.id"><span class="graph-node-title">{{ node.title ?? node.id }}</span> <span class="graph-node-meta tabular"><template v-if="crsParts(node).length"><template v-for="(part, idx) in crsParts(node)" :key="`c-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template><template v-if="dimensionParts(node).length"><template v-if="crsParts(node).length"> · </template><template v-for="(entry, idx) in dimensionParts(node)" :key="`d-${entry.dim}-${idx}`"><template v-if="idx > 0">, </template><code>{{ entry.dim }}</code><template v-if="entry.size !== undefined"> ({{ entry.size }})</template></template></template><template v-if="dtypeParts(node).length"><template v-if="crsParts(node).length || dimensionParts(node).length"> · </template><template v-for="(part, idx) in dtypeParts(node)" :key="`t-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template></span></li>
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
    <form v-if="editable" @submit.prevent="save">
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
            <li v-for="node in graphNodes" :key="node.id"><span class="graph-node-title">{{ node.title ?? node.id }}</span> <span class="graph-node-meta tabular"><template v-if="crsParts(node).length"><template v-for="(part, idx) in crsParts(node)" :key="`c-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template><template v-if="dimensionParts(node).length"><template v-if="crsParts(node).length"> · </template><template v-for="(entry, idx) in dimensionParts(node)" :key="`d-${entry.dim}-${idx}`"><template v-if="idx > 0">, </template><code>{{ entry.dim }}</code><template v-if="entry.size !== undefined"> ({{ entry.size }})</template></template></template><template v-if="dtypeParts(node).length"><template v-if="crsParts(node).length || dimensionParts(node).length"> · </template><template v-for="(part, idx) in dtypeParts(node)" :key="`t-${idx}`"><code v-if="part.code">{{ part.text }}</code><template v-else>{{ part.text }}</template></template></template></span></li>
          </ol>
        </div>
        <div v-if="fitSummaryRows.length" class="technical-section fit-diagnostics">
          <h4>{{ labels.fitDiagnostics ?? defaultLayerInfoLabels.fitDiagnostics }}</h4>
          <dl class="technical-metadata">
            <template v-for="item in fitSummaryRows" :key="item.label"><dt>{{ item.label }}</dt><dd class="tabular">{{ item.value }}<span v-if="item.qualifier" class="uncertainty-qualifier"> ({{ item.qualifier }})</span><span v-if="item.detail" class="uncertainty-qualifier"> ({{ item.detail }})</span></dd></template>
          </dl>
        </div>
        <ComputeInputs v-model="computation" :layers="inputs" :computed-metadata="computedMetadata" :labels="computeLabels" :locale="locale" />
        <p>{{ computeLabels.computePending }}</p>
        <label class="name">{{ computeLabels.name }}<input v-model="name" type="text" /></label>
        <label class="name unit-override">{{ labels.unit }}<input v-model="unit" type="text" :placeholder="labels.automaticUnit" :aria-describedby="`${id}-unit-hint`" /></label>
        <p :id="`${id}-unit-hint`">{{ labels.unitHint }}</p>
      </template>
      <label v-for="value in row.layers" :key="value.id" class="keep-listed"><input v-model="keepListed[value.id]" type="checkbox" :data-listed-layer="value.id" /><span>{{ labels.keepListed }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="hide-footprint"><input v-model="hideFootprint[value.id]" type="checkbox" :data-footprint-layer="value.id" /><span>{{ labels.hideFootprint }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="hide-label"><input v-model="hideLabel[value.id]" type="checkbox" :data-label-layer="value.id" /><span>{{ labels.hideLabel }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="skip-fit"><input v-model="skipFit[value.id]" type="checkbox" :data-skip-fit-layer="value.id" /><span>{{ labels.skipFit ?? defaultLayerInfoLabels.skipFit }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <p v-if="error" role="alert">{{ error }}</p>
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
  </section>
</template>

<style scoped>
.layer-info-panel { --control-active: var(--accent); left: auto; right: 0; box-sizing: border-box; width: min(27rem, calc(100vw - 1rem)); max-height: min(36rem, var(--map-floating-max-height, calc(100svh - 1rem))); overflow: auto; padding: 0.75rem; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-glass)); cursor: auto; user-select: text; touch-action: auto; }
:global(.overlay-left) .layer-info-panel { left: 0; right: auto; }
.layer-info-panel:focus { outline: none; }
header { display: flex; align-items: flex-start; gap: 0.5rem; }
/* The same plain close X as other floating text boxes (thematic description, custom-view disclaimer), wherever the panel is placed. */
.panel-close { display: grid; flex: none; place-items: center; width: 2rem; height: 2rem; margin: -0.375rem -0.375rem 0 0; padding: 0; border: 0; border-radius: 4px; background: transparent; box-shadow: none; cursor: pointer; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
h3 { font-size: 0.85rem; margin: 0.75rem 0 0.4rem; }
p { margin: 0.4rem 0; }
.geometry-notice { padding: 0.45rem 0.55rem; border-radius: 4px; border: 1px solid var(--border); background: var(--surface-raised); font-size: 0.78rem; }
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
.graph-metadata-list { margin: 0; padding-inline-start: 1.15rem; display: grid; gap: 0.2rem; font-size: 0.78rem; }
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

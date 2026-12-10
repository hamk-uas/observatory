<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { Pencil, X } from '@lucide/vue';
// Default theme variables (e.g. --accent), so the panel is tinted even where the host defines only some of them.
import '../theme.css';
import './map-controls.css';
import { parseUnit } from '@observatory/data/units';
import ComputeInputs from './ComputeInputs.vue';
import RightsSources from './RightsSources.vue';
import { isComputeLayer, isGeometryLayer, isLinearTrendOperation, isSpatialReductionOperation, validateLinearTrendOperation, validComputeSelection, validateLayerGraph, type ComputeInputOption, type ComputeOperation, type LayerRow, type ViewerLayer } from '../viewer/layers';
import { parseGeometryDefinition } from '../viewer/geometry';
import { useViewerContext } from '../viewer/context';
import { computationExpression, layerDependsOn, layerRights, type LayerDetails } from '../viewer/layer-info';
import { defaultLayerInfoLabels, type AddLayerLabels, type LayerInfoLabels } from '../labels';

const props = withDefaults(defineProps<{ editable?: boolean; canEdit?: boolean; row: LayerRow; title: string; layers: readonly ViewerLayer[]; inputs: readonly ComputeInputOption[]; details: LayerDetails; labels: LayerInfoLabels; computeLabels: AddLayerLabels; geometryEvenOdd?: boolean }>(), { editable: true, canEdit: false });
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
watch(() => props.row.layers, values => {
  keepListed.value = Object.fromEntries(values.map(value => [value.id, !!value.keepListed]));
  hideFootprint.value = Object.fromEntries(values.map(value => [value.id, !!value.hideFootprint]));
  hideLabel.value = Object.fromEntries(values.map(value => [value.id, !!value.hideLabel]));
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
  const { keepListed: _keepListed, hideFootprint: _hideFootprint, hideLabel: _hideLabel, ...rest } = next;
  return { ...rest, ...(keepListed.value[value.id] ? { keepListed: true } : {}), ...(hideFootprint.value[value.id] ? { hideFootprint: true } : {}), ...(hideLabel.value[value.id] ? { hideLabel: true } : {}) };
}) : props.layers);
const error = computed(() => {
  if (geometryBuiltin.value?.selector && !geometryBuiltin.value.selector.options.some(option => option.value === geometrySelection.value)) return props.labels.invalid;
  if (!layer.value) return '';
  if (isLinearTrendOperation(computation.value)) {
    try { validateLinearTrendOperation(computation.value); }
    catch { return props.computeLabels.invalidTrendRange; }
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
const editActionLabel = computed(() => layer.value
  ? (props.labels.editComputation ?? defaultLayerInfoLabels.editComputation)
  : isCustomGeometry.value
    ? (props.labels.editGeometry ?? defaultLayerInfoLabels.editGeometry)
    : (props.labels.editLayer ?? defaultLayerInfoLabels.editLayer));
const sources = computed(() => layerRights(props.row.layers.map(layer => layer.id), error.value ? props.layers : candidate.value, props.details));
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
    <template v-if="layer && !editable">
      <h3>{{ labels.computation }}</h3>
      <code class="expression">{{ expression }}</code>
      <p v-if="missingSpatialCorrelation" class="geometry-notice" role="status">{{ labels.spatialCorrelationMissing ?? defaultLayerInfoLabels.spatialCorrelationMissing }}</p>
      <p v-if="layer.compute.kind === 'area'">{{ computeLabels.areaHint }}</p>
      <p v-if="layer.compute.kind === 'convert'">{{ computeLabels.conversionHint }}</p>
      <p v-if="layer.compute.kind === 'linear-trend'">{{ computeLabels.linearTrendHint }}</p>
      <p v-if="layer.unit">{{ labels.unit }}: {{ layer.unit }}</p>
    </template>
    <template v-if="!editable">
      <p v-if="geometryBuiltin?.selector">{{ geometryBuiltin.selector.label }}: {{ geometryBuiltin.selector.options.find(option => option.value === (geometryDefinition?.type === 'builtin' ? geometryDefinition.selection : undefined))?.title ?? (geometryDefinition?.type === 'builtin' ? geometryDefinition.selection : undefined) }}</p>
      <p v-for="value in row.layers.filter(value => value.keepListed)" :key="value.id" class="keep-listed">{{ labels.keepListed }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
      <p v-for="value in row.layers.filter(value => value.hideFootprint)" :key="value.id" class="hide-footprint">{{ labels.hideFootprint }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
      <p v-for="value in row.layers.filter(value => value.hideLabel)" :key="value.id" class="hide-label">{{ labels.hideLabel }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></p>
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
        <ComputeInputs v-model="computation" :layers="inputs" :labels="computeLabels" />
        <p>{{ computeLabels.computePending }}</p>
        <label class="name">{{ computeLabels.name }}<input v-model="name" type="text" /></label>
        <label class="name unit-override">{{ labels.unit }}<input v-model="unit" type="text" :placeholder="labels.automaticUnit" :aria-describedby="`${id}-unit-hint`" /></label>
        <p :id="`${id}-unit-hint`">{{ labels.unitHint }}</p>
      </template>
      <label v-for="value in row.layers" :key="value.id" class="keep-listed"><input v-model="keepListed[value.id]" type="checkbox" :data-listed-layer="value.id" /><span>{{ labels.keepListed }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="hide-footprint"><input v-model="hideFootprint[value.id]" type="checkbox" :data-footprint-layer="value.id" /><span>{{ labels.hideFootprint }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
      <label v-for="value in row.layers" :key="value.id" class="hide-label"><input v-model="hideLabel[value.id]" type="checkbox" :data-label-layer="value.id" /><span>{{ labels.hideLabel }}<template v-if="row.layers.length > 1">: {{ titles.get(value.id) }}</template></span></label>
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
.keep-listed, .hide-footprint, .hide-label { display: flex; align-items: start; gap: 0.4rem; margin: 0.5rem 0; }
.keep-listed input, .hide-footprint input, .hide-label input { flex: none; accent-color: var(--accent); }
.expression { white-space: pre-wrap; overflow-wrap: anywhere; }
.layer-rights > :deep(.source-rights:first-child) { border-top: 0; padding-top: 0; margin-top: 0.5rem; }
summary { cursor: pointer; font-weight: 600; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input, .name select { box-sizing: border-box; width: 100%; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; }
.save-computation { justify-self: end; padding: 0.5rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.save-computation:disabled { opacity: 0.45; cursor: default; }
</style>

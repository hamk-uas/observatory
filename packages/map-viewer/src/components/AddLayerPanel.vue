<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { ArrowUpRight, Calculator, FileUp, FolderTree, Pentagon, Plus, Square, X } from '@lucide/vue';
// Default theme variables (e.g. --accent), so the panel is tinted even where the host defines only some of them.
import '../theme.css';
import './map-controls.css';
import type { AddLayerLabels } from '../labels';
import type { BuiltinLayerOption } from '../viewer/geometry';
import type { CustomPolygonMode } from '../viewer/custom-polygon';
import { isDlmTrendOperation, isLinearTrendOperation, validateDlmTrendOperation, validateLinearTrendOperation, validComputeSelection, type ComputeInputOption, type ComputeLayer, type ComputeOperation, type GeometryLayer } from '../viewer/layers';
import ComputeInputs from './ComputeInputs.vue';
import { validateUnitConversion } from '../viewer/unit-conversion';

const props = withDefaults(defineProps<{ builtins: readonly BuiltinLayerOption[]; layers: readonly ComputeInputOption[]; computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>; labels: AddLayerLabels; locale?: string; catalogHref?: string }>(), { locale: 'en' });
const emit = defineEmits<{ add: [layer: Omit<GeometryLayer, 'id'> | Omit<ComputeLayer, 'id'>]; 'create-polygon': [mode: CustomPolygonMode]; close: []; 'open-catalog': [event: MouseEvent] }>();
const id = useId();
const panel = ref<HTMLElement>();
const choice = ref(props.builtins[0] ? `builtin:${props.builtins[0].name}` : 'compute');
const builtin = computed(() => props.builtins.find(option => choice.value === `builtin:${option.name}`));
const customPolygonMode = computed<CustomPolygonMode | undefined>(() =>
  choice.value === 'custom:rectangle' ? 'rectangle'
    : choice.value === 'custom:polygon' ? 'polygon'
    : choice.value === 'custom:geojson' ? 'geojson' : undefined);
const selection = ref('');
watch(builtin, option => { selection.value = option?.selector?.options[0]?.value ?? ''; }, { immediate: true });
const selectedOption = computed(() => builtin.value?.selector?.options.find(option => option.value === selection.value));
const computation = ref<ComputeOperation>({ kind: 'mask', input: '', geometry: '' });
const dlmPresetName = computed(() => {
  if (!isDlmTrendOperation(computation.value)) return props.labels.dlmTrend;
  switch (computation.value.component) {
    case 'slope': return props.labels.dlmTrendSlopeName;
    case 'level+seasonal': return props.labels.dlmTrendSeasonalName;
    case 'seasonal': return props.labels.dlmSeasonalName;
    default: return props.labels.dlmTrend;
  }
});
const preset = computed(() => selectedOption.value?.title ?? builtin.value?.title ?? (
  choice.value === 'compute' && computation.value.kind === 'linear-trend'
    ? props.labels.linearTrend
    : choice.value === 'compute' && computation.value.kind === 'dlm-trend'
      ? dlmPresetName.value
      : props.labels.computeName
));
const name = ref(preset.value);
const nameEdited = ref(false);
const conversionError = computed(() => {
  if (computation.value.kind === 'convert') {
    try { validateUnitConversion(computation.value); return ''; }
    catch (error) { return error instanceof Error ? error.message : String(error); }
  }
  if (isLinearTrendOperation(computation.value)) {
    try { validateLinearTrendOperation(computation.value); return ''; }
    catch { return props.labels.invalidTrendRange; }
  }
  if (isDlmTrendOperation(computation.value)) {
    try { validateDlmTrendOperation(computation.value); return ''; }
    catch { return props.labels.invalidDlmOptions; }
  }
  return '';
});
watch(preset, value => { if (!nameEdited.value) name.value = value; });
const canAdd = computed(() => !!customPolygonMode.value || (!!name.value.trim() && ((!!builtin.value && (!builtin.value.selector || !!selectedOption.value)) || (choice.value === 'compute'
  && !conversionError.value && validComputeSelection(computation.value, props.layers)))));
function submit() {
  if (!canAdd.value) return;
  if (customPolygonMode.value) {
    emit('create-polygon', customPolygonMode.value);
    return;
  }
  const value = name.value.trim();
  if (!builtin.value) {
    emit('add', { compute: { ...computation.value }, name: value });
    return;
  }
  // A preset name is not stored, so the registered title stays localized.
  const definition = builtin.value.selector ? `builtin(${builtin.value.name},${selection.value})` : builtin.value.definition;
  emit('add', { geometry: definition, ...(value !== preset.value ? { name: value } : {}) });
}
onMounted(() => panel.value?.focus({ preventScroll: true }));
</script>

<template>
  <section ref="panel" class="add-layer-panel map-floating-panel map-control-surface" role="dialog" :aria-labelledby="`${id}-title`" tabindex="-1" data-selector-escape data-overlay-drag-ignore @keydown.esc.stop.prevent="emit('close')">
    <header>
      <h2 :id="`${id}-title`">{{ labels.title }}</h2>
      <button class="control-button close-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="emit('close')"><X :size="18" aria-hidden="true" /></button>
    </header>
    <div v-if="catalogHref" class="catalog">
      <a class="catalog-link" :href="catalogHref" target="_blank" @click="emit('open-catalog', $event)"><FolderTree :size="16" aria-hidden="true" /><span>{{ labels.catalog }}</span><ArrowUpRight :size="16" aria-hidden="true" /></a>
      <p>{{ labels.catalogHint }}</p>
    </div>
    <form @submit.prevent="submit">
      <fieldset v-if="builtins.length">
        <legend>{{ labels.builtins }}</legend>
        <label v-for="option in builtins" :key="option.name" class="option">
          <input v-model="choice" type="radio" :name="`${id}-choice`" :value="`builtin:${option.name}`" />
          <Pentagon :size="16" aria-hidden="true" /><span>{{ option.title }}</span>
        </label>
        <label v-if="builtin?.selector" class="name builtin-selection">{{ builtin.selector.label }}
          <select v-model="selection" required>
            <option v-for="option in builtin.selector.options" :key="option.value" :value="option.value">{{ option.title }}</option>
          </select>
        </label>
      </fieldset>
      <fieldset>
        <legend>{{ labels.customGeometry }}</legend>
        <label class="option">
          <input v-model="choice" type="radio" :name="`${id}-choice`" value="custom:rectangle" />
          <Square :size="16" aria-hidden="true" /><span>{{ labels.rectangle }}</span>
        </label>
        <label class="option">
          <input v-model="choice" type="radio" :name="`${id}-choice`" value="custom:polygon" />
          <Pentagon :size="16" aria-hidden="true" /><span>{{ labels.polygon }}</span>
        </label>
        <label class="option">
          <input v-model="choice" type="radio" :name="`${id}-choice`" value="custom:geojson" />
          <FileUp :size="16" aria-hidden="true" /><span>{{ labels.geojson }}</span>
        </label>
      </fieldset>
      <fieldset>
        <legend>{{ labels.compute }}</legend>
        <label class="option">
          <input v-model="choice" type="radio" :name="`${id}-choice`" value="compute" />
          <Calculator :size="16" aria-hidden="true" /><span>{{ labels.compute }}</span>
        </label>
        <div v-if="choice === 'compute'" class="compute">
          <ComputeInputs v-model="computation" :layers="layers" :computed-metadata="computedMetadata" :labels="labels" :locale="locale" />
          <p v-if="conversionError" role="alert">{{ conversionError }}</p>
          <p class="pending" role="status">{{ labels.computePending }}</p>
        </div>
      </fieldset>
      <label v-if="!customPolygonMode" class="name">{{ labels.name }}<input v-model="name" type="text" required @input="nameEdited = true" /></label>
      <button class="add-button" type="submit" :disabled="!canAdd"><Plus v-if="!customPolygonMode" :size="16" aria-hidden="true" />{{ customPolygonMode ? labels.continueAction : labels.add }}</button>
    </form>
  </section>
</template>

<style scoped>
.add-layer-panel { --control-active: var(--accent); left: auto; right: 0; width: min(20rem, calc(100vw - 1rem)); padding: 0.75rem; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-glass)); cursor: auto; user-select: text; touch-action: auto; }
:global(.overlay-left) .add-layer-panel { left: 0; right: auto; }
.add-layer-panel:focus { outline: none; }
header { display: flex; align-items: center; gap: 0.5rem; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
.panel-close { width: 2rem; height: 2rem; margin: -0.25rem -0.25rem 0 0; }
.catalog { margin-top: 0.5rem; padding-bottom: 0.75rem; border-bottom: 1px solid var(--border); }
.catalog-link { display: inline-flex; align-items: center; gap: 0.4rem; color: var(--link); font-weight: 600; text-decoration: underline; }
.catalog p { margin: 0.35rem 0 0; color: var(--text-muted); }
form { display: grid; gap: 0.75rem; margin-top: 0.75rem; }
fieldset { display: grid; gap: 0.4rem; margin: 0; padding: 0; border: 0; min-width: 0; }
legend { margin-bottom: 0.4rem; padding: 0; font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
.option { display: flex; align-items: center; gap: 0.4rem; min-width: 0; cursor: pointer; }
.option input { flex: none; margin: 0; accent-color: var(--accent); }
.option svg { flex: none; color: var(--accent); }
.compute { display: grid; gap: 0.5rem; margin-inline-start: 1.4rem; }
.compute-inputs legend { text-transform: none; letter-spacing: 0; }
.pending { margin: 0; color: var(--text-muted); font-style: italic; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input, .name select { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
.add-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem; justify-self: end; min-height: 2.25rem; padding: 0.4rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.add-button:disabled { opacity: 0.45; cursor: default; }
</style>

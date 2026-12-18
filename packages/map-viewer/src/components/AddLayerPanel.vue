<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { ArrowUpRight, Calculator, FileUp, FolderTree, Pentagon, Plus, Square, X } from '@lucide/vue';
// Default theme variables (e.g. --accent), so the panel is tinted even where the host defines only some of them.
import '../theme.css';
import './map-controls.css';
import type { AddLayerLabels } from '../labels';
import type { BuiltinLayerOption } from '../viewer/geometry';
import type { CustomPolygonMode, CustomPolygonPreview, LonLat, MapHoverTarget } from '../viewer/custom-polygon';
import { isDlmTrendOperation, isLinearTrendOperation, validateDlmTrendOperation, validateLinearTrendOperation, validComputeSelection, type ComputeInputOption, type ComputeLayer, type ComputeOperation, type GeometryLayer } from '../viewer/layers';
import ComputeInputs from './ComputeInputs.vue';
import CustomGeometryInputs from './CustomGeometryInputs.vue';
import { validateUnitConversion } from '../viewer/unit-conversion';

const props = withDefaults(defineProps<{
  builtins: readonly BuiltinLayerOption[];
  layers: readonly ComputeInputOption[];
  computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  labels: AddLayerLabels;
  locale?: string;
  catalogHref?: string;
  drawnBounds?: readonly [number, number, number, number];
  drawnPoint?: { point: LonLat; seq: number };
  movedPoint?: { index: number; point: LonLat; seq: number };
  clickedEdge?: { edgeIndex: number; seq: number };
  hoverPoint?: LonLat;
  mapHoverTarget?: MapHoverTarget;
}>(), { locale: 'en' });
const emit = defineEmits<{
  add: [layer: Omit<GeometryLayer, 'id'> | Omit<ComputeLayer, 'id'>];
  'polygon-draft': [draft: { mode: CustomPolygonMode; preview: CustomPolygonPreview } | undefined];
  close: [];
  'open-catalog': [event: MouseEvent];
}>();
const id = useId();
const panel = ref<HTMLElement>();
const geometryInputs = ref<InstanceType<typeof CustomGeometryInputs>>();
const choice = ref('');
const builtin = computed(() => props.builtins.find(option => choice.value === `builtin:${option.name}`));
const customPolygonMode = computed<CustomPolygonMode | undefined>(() =>
  choice.value === 'custom:rectangle' ? 'rectangle'
    : choice.value === 'custom:polygon' ? 'polygon'
    : choice.value === 'custom:geojson' ? 'geojson' : undefined);
const geometryReady = ref(false);
const geojsonDerivedName = ref<string>();
watch(customPolygonMode, mode => {
  if (!mode) {
    geometryReady.value = false;
    geojsonDerivedName.value = undefined;
    emit('polygon-draft', undefined);
  }
});
function onGeometryPreview(preview: CustomPolygonPreview) {
  if (customPolygonMode.value) emit('polygon-draft', { mode: customPolygonMode.value, preview });
}
function onDerivedGeojsonName(derived: string | undefined) {
  geojsonDerivedName.value = derived;
}
function onPanelEscape() {
  if (geometryInputs.value?.closeInfoIfOpen()) return;
  emit('close');
}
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
const preset = computed(() => {
  if (!choice.value) return '';
  if (builtin.value) return selectedOption.value?.title ?? builtin.value.title;
  if (customPolygonMode.value === 'rectangle') return props.labels.rectangleName;
  if (customPolygonMode.value === 'polygon') return props.labels.polygonName;
  if (customPolygonMode.value === 'geojson') return geojsonDerivedName.value ?? props.labels.geojsonName;
  if (choice.value === 'compute') {
    if (computation.value.kind === 'linear-trend') return props.labels.linearTrend;
    if (computation.value.kind === 'dlm-trend') return dlmPresetName.value;
    return props.labels.computeName;
  }
  return '';
});
const name = ref(preset.value);
const nameEdited = ref(false);
const editingComputeText = ref(false);
function onFormPointerDown(event: PointerEvent) {
  if (editingComputeText.value && event.target !== document.activeElement) {
    editingComputeText.value = false;
  }
}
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
const canAdd = computed(() => {
  if (!choice.value || !name.value.trim()) return false;
  if (customPolygonMode.value) return geometryReady.value;
  if (builtin.value) return !builtin.value.selector || !!selectedOption.value;
  return choice.value === 'compute' && !conversionError.value && validComputeSelection(computation.value, props.layers);
});
function submit() {
  editingComputeText.value = false;
  if (!canAdd.value) return;
  const value = name.value.trim();
  if (customPolygonMode.value) {
    const fields = geometryInputs.value?.buildLayerFields();
    if (!fields) return;
    emit('add', { ...fields, name: value });
    return;
  }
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
  <section ref="panel" class="add-layer-panel map-floating-panel map-control-surface" role="dialog" :aria-labelledby="`${id}-title`" tabindex="-1" data-selector-escape data-overlay-drag-ignore @keydown.esc.stop.prevent="onPanelEscape">
    <header>
      <h2 :id="`${id}-title`">{{ labels.title }}</h2>
      <button class="control-button close-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="emit('close')"><X :size="18" aria-hidden="true" /></button>
    </header>
    <div v-if="catalogHref" class="catalog">
      <a class="catalog-link" :href="catalogHref" target="_blank" @click="emit('open-catalog', $event)"><FolderTree :size="16" aria-hidden="true" /><span>{{ labels.catalog }}</span><ArrowUpRight :size="16" aria-hidden="true" /></a>
      <p>{{ labels.catalogHint }}</p>
    </div>
    <form @submit.prevent="submit" @pointerdown="onFormPointerDown">
      <div class="category-radios">
        <fieldset v-if="builtins.length">
          <legend>{{ labels.builtins }}</legend>
          <label v-for="option in builtins" :key="option.name" class="option">
            <input v-model="choice" type="radio" :name="`${id}-choice`" :value="`builtin:${option.name}`" />
            <Pentagon :size="16" aria-hidden="true" /><span>{{ option.title }}</span>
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
        </fieldset>
      </div>
      <template v-if="choice">
        <hr class="options-divider" />
        <div class="category-options">
          <label v-if="builtin?.selector" class="name builtin-selection">{{ builtin.selector.label }}
            <select v-model="selection" required>
              <option v-for="option in builtin.selector.options" :key="option.value" :value="option.value">{{ option.title }}</option>
            </select>
          </label>
          <CustomGeometryInputs
            v-else-if="customPolygonMode"
            ref="geometryInputs"
            v-model:ready="geometryReady"
            :mode="customPolygonMode"
            :labels="labels"
            :drawn-bounds="drawnBounds"
            :drawn-point="drawnPoint"
            :moved-point="movedPoint"
            :clicked-edge="clickedEdge"
            :hover-point="hoverPoint"
            :map-hover-target="mapHoverTarget"
            @preview="onGeometryPreview"
            @derived-name="onDerivedGeojsonName"
          />
          <div v-else-if="choice === 'compute'" class="compute">
            <ComputeInputs v-model="computation" v-model:editing-text="editingComputeText" :layers="layers" :computed-metadata="computedMetadata" :labels="labels" :locale="locale" />
            <p v-if="conversionError && !editingComputeText" role="alert">{{ conversionError }}</p>
            <p class="pending" role="status">{{ labels.computePending }}</p>
          </div>
          <label class="name">{{ labels.name }}<input v-model="name" type="text" required @input="nameEdited = true" /></label>
          <button class="add-button" type="submit" :disabled="!canAdd"><Plus :size="16" aria-hidden="true" />{{ labels.add }}</button>
        </div>
      </template>
    </form>
  </section>
</template>

<style scoped>
.add-layer-panel { --control-active: var(--accent); left: auto; right: 0; width: min(22rem, calc(100vw - 1rem)); max-height: var(--map-floating-max-height, calc(100svh - 4.5rem)); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 0.75rem; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-glass)); cursor: auto; user-select: text; touch-action: auto; }
:global(.overlay-left) .add-layer-panel { left: 0; right: auto; }
.add-layer-panel:focus { outline: none; }
header { display: flex; align-items: center; gap: 0.5rem; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
.panel-close { width: 2rem; height: 2rem; margin: -0.25rem -0.25rem 0 0; }
.catalog { margin-top: 0.5rem; padding-bottom: 0.75rem; border-bottom: 1px solid color-mix(in srgb, var(--text) 18%, var(--border)); }
.catalog-link { display: inline-flex; align-items: center; gap: 0.4rem; color: var(--link); font-weight: 600; text-decoration: underline; }
.catalog p { margin: 0.35rem 0 0; color: var(--text-muted); }
form { display: grid; gap: 0.75rem; margin-top: 0.75rem; }
.category-radios, .category-options { display: grid; gap: 0.75rem; min-width: 0; }
.options-divider { width: 100%; margin: 0.1rem 0; border: 0; border-top: 1px solid color-mix(in srgb, var(--text) 18%, var(--border)); }
fieldset { display: grid; gap: 0.4rem; margin: 0; padding: 0; border: 0; min-width: 0; }
legend { margin-bottom: 0.4rem; padding: 0; font-size: 0.75rem; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
.option { display: flex; align-items: center; gap: 0.4rem; min-width: 0; cursor: pointer; }
.option input { flex: none; margin: 0; accent-color: var(--accent); }
.option svg { flex: none; color: var(--accent); }
.compute { display: grid; gap: 0.5rem; min-width: 0; }
.compute-inputs legend { text-transform: none; letter-spacing: 0; }
.pending { margin: 0; color: var(--text-muted); font-style: italic; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input, .name select { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
.add-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem; justify-self: end; min-height: 2.25rem; padding: 0.4rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.add-button:disabled { opacity: 0.45; cursor: default; }
</style>

<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { X } from '@lucide/vue';
import { parseUnit } from '@observatory/data/units';
import ComputeInputs from './ComputeInputs.vue';
import RightsSources from './RightsSources.vue';
import { isComputeLayer, validComputeSelection, validateLayerGraph, type ComputeInputOption, type ComputeOperation, type LayerRow, type ViewerLayer } from '../viewer/layers';
import { computationExpression, layerDependsOn, layerRights, type LayerDetails } from '../viewer/layer-info';
import type { AddLayerLabels, LayerInfoLabels } from '../labels';

const props = defineProps<{ row: LayerRow; title: string; layers: readonly ViewerLayer[]; inputs: readonly ComputeInputOption[]; details: LayerDetails; labels: LayerInfoLabels; computeLabels: AddLayerLabels }>();
const emit = defineEmits<{ close: []; save: [layers: ViewerLayer[]] }>();
const id = useId();
const panel = ref<HTMLElement>();
const layer = computed(() => props.row.layers.find(isComputeLayer));
const computation = ref<ComputeOperation>({ kind: 'sum', input: '' });
const name = ref('');
const unit = ref('');
watch(layer, value => { if (value) { computation.value = { ...value.compute }; name.value = value.name ?? ''; unit.value = value.unit ?? ''; } }, { immediate: true });
const inputs = computed(() => props.inputs.filter(input => !layer.value || !layerDependsOn(input.id, layer.value.id, props.layers)));
const candidate = computed(() => props.layers.map(value => layer.value?.id === value.id ? { ...layer.value, compute: computation.value, name: name.value.trim() || undefined, unit: unit.value.trim() || undefined } : value));
const error = computed(() => {
  if (!layer.value) return '';
  if (!validComputeSelection(computation.value, inputs.value)) return props.labels.invalid;
  try { if (unit.value.trim()) parseUnit(unit.value.trim()); validateLayerGraph(candidate.value); return ''; }
  catch (error) { return error instanceof Error ? error.message : String(error); }
});
const titles = computed(() => new Map(props.inputs.map(input => [input.id, input.title])));
const expression = computed(() => layer.value ? computationExpression(layer.value.id, candidate.value, titles.value) : '');
const sources = computed(() => layerRights(props.row.layers.map(layer => layer.id), error.value ? props.layers : candidate.value, props.details));
function save() { if (layer.value && !error.value) emit('save', candidate.value); }
onMounted(() => panel.value?.focus({ preventScroll: true }));
</script>

<template>
  <section ref="panel" class="layer-info-panel map-floating-panel map-control-surface" role="dialog" :aria-labelledby="`${id}-title`" tabindex="-1" data-selector-escape data-overlay-drag-ignore @keydown.esc.stop.prevent="emit('close')">
    <header><h2 :id="`${id}-title`">{{ labels.title }}: {{ title }}</h2><button class="control-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="emit('close')"><X :size="18" aria-hidden="true" /></button></header>
    <form v-if="layer" @submit.prevent="save">
      <h3>{{ labels.computation }}</h3>
      <code class="expression">{{ expression }}</code>
      <ComputeInputs v-model="computation" :layers="inputs" :labels="computeLabels" />
      <p>{{ computeLabels.computePending }}</p>
      <label class="name">{{ computeLabels.name }}<input v-model="name" type="text" /></label>
      <label class="name unit-override">{{ labels.unit }}<input v-model="unit" type="text" :placeholder="labels.automaticUnit" :aria-describedby="`${id}-unit-hint`" /></label>
      <p :id="`${id}-unit-hint`">{{ labels.unitHint }}</p>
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
      <RightsSources :sources="sources.slice(0, 1)" :labels="labels" compact />
      <details v-if="sources.length" class="rights-details"><summary>{{ labels.moreRights }}</summary><RightsSources :sources="sources" :labels="labels" /></details>
    </template>
  </section>
</template>

<style scoped>
.layer-info-panel { --control-active: var(--accent); left: auto; right: 0; box-sizing: border-box; width: min(27rem, calc(100vw - 1rem)); max-height: min(36rem, var(--map-floating-max-height, calc(100svh - 1rem))); overflow: auto; padding: 0.75rem; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-glass)); cursor: auto; user-select: text; touch-action: auto; }
:global(.overlay-left) .layer-info-panel { left: 0; right: auto; }
.layer-info-panel:focus { outline: none; }
header { display: flex; align-items: center; gap: 0.5rem; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
h3 { font-size: 0.85rem; margin: 0.75rem 0 0.4rem; }
p { margin: 0.4rem 0; }
form { display: grid; gap: 0.5rem; }
.expression { white-space: pre-wrap; overflow-wrap: anywhere; }
.rights-details { margin-top: 0.75rem; }
summary { cursor: pointer; font-weight: 600; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input { box-sizing: border-box; width: 100%; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; }
.save-computation { justify-self: end; padding: 0.5rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.save-computation:disabled { opacity: 0.45; cursor: default; }
</style>

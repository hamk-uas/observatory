<script setup lang="ts">
import { computed, watch } from 'vue';
import LayerInputSelect from './LayerInputSelect.vue';
import type { AddLayerLabels } from '../labels';
import type { ComputeInputOption, ComputeOperation } from '../viewer/layers';

const props = defineProps<{ layers: readonly ComputeInputOption[]; labels: AddLayerLabels }>();
const model = defineModel<ComputeOperation>({ required: true });
const rasterInputs = computed(() => props.layers.filter(layer => layer.kind === 'raster'));
const secondInputs = computed(() => props.layers.filter(layer => layer.kind === (model.value.kind === 'mask' ? 'geometry' : 'raster')));
const first = computed({
  get: () => model.value.kind === 'multiply' ? model.value.left : model.value.input,
  set: (value: string) => { model.value = model.value.kind === 'multiply' ? { ...model.value, left: value } : { ...model.value, input: value }; },
});
const second = computed({
  get: () => model.value.kind === 'multiply' ? model.value.right : model.value.kind === 'mask' ? model.value.geometry : '',
  set: (value: string) => {
    if (model.value.kind === 'multiply') model.value = { ...model.value, right: value };
    else if (model.value.kind === 'mask') model.value = { ...model.value, geometry: value };
  },
});
const operation = computed({
  get: () => model.value.kind,
  set: (kind: ComputeOperation['kind']) => {
    const input = first.value;
    const other = props.layers.find(layer => layer.kind === (kind === 'mask' ? 'geometry' : 'raster'))?.id ?? '';
    model.value = kind === 'mask' ? { kind, input, geometry: other } : kind === 'multiply' ? { kind, left: input, right: other } : { kind, input };
  },
});
watch([rasterInputs, secondInputs], () => {
  const input = first.value || rasterInputs.value[0]?.id || '';
  const other = second.value || secondInputs.value[0]?.id || '';
  const kind = model.value.kind;
  if (input === first.value && (kind === 'sum' || kind === 'area' || other === second.value)) return;
  model.value = kind === 'mask' ? { kind, input, geometry: other } : kind === 'multiply' ? { kind, left: input, right: other } : { kind, input };
}, { immediate: true });
</script>

<template>
  <div class="compute-inputs">
    <label>{{ labels.operation }}<select v-model="operation"><option value="mask">{{ labels.mask }}</option><option value="multiply">{{ labels.multiply }}</option><option value="sum">{{ labels.sum }}</option><option value="area">{{ labels.area }}</option></select></label>
    <LayerInputSelect v-model="first" :options="rasterInputs" :label="labels.rasterInput" />
    <LayerInputSelect v-if="operation === 'mask' || operation === 'multiply'" v-model="second" :options="secondInputs" :label="operation === 'mask' ? labels.geometryInput : labels.secondInput" />
    <p v-if="operation === 'area'">{{ labels.areaHint }}</p>
  </div>
</template>

<style scoped>
.compute-inputs { display: grid; gap: 0.5rem; }
label { display: grid; gap: 0.3rem; font-weight: 600; }
select { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
</style>

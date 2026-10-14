<script setup lang="ts">
import { computed, watch } from 'vue';
import LayerInputSelect from './LayerInputSelect.vue';
import type { AddLayerLabels } from '../labels';
import type { ComputeInputOption, ComputeOperation } from '../viewer/layers';
import { unitConversionPresets } from '../viewer/unit-conversion';

const props = defineProps<{ layers: readonly ComputeInputOption[]; labels: AddLayerLabels }>();
const model = defineModel<ComputeOperation>({ required: true });
const rasterInputs = computed(() => props.layers.filter(layer => layer.kind === 'raster'));
const firstInputs = computed(() => model.value.kind === 'convert'
  ? props.layers.filter(layer => layer.kind === 'raster' || (layer.kind === 'series' && layer.computed)) : rasterInputs.value);
const presets = unitConversionPresets();
const presetId = computed(() => {
  const op = model.value;
  return op.kind === 'convert' ? presets.find(preset => preset.fromUnit === op.fromUnit && preset.toValue === op.toValue && preset.toUnit === op.toUnit)?.id ?? '' : '';
});
function usePreset(event: Event) {
  const preset = presets.find(value => value.id === (event.target as HTMLSelectElement).value);
  if (preset && model.value.kind === 'convert') model.value = { kind: 'convert', input: model.value.input,
    fromUnit: preset.fromUnit, toValue: preset.toValue, toUnit: preset.toUnit };
}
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
    model.value = kind === 'mask' ? { kind, input, geometry: other } : kind === 'multiply' ? { kind, left: input, right: other }
      : kind === 'convert' ? { kind, input, fromUnit: '', toValue: '1', toUnit: '' } : { kind, input };
  },
});
watch([firstInputs, secondInputs], () => {
  const input = first.value || firstInputs.value[0]?.id || '';
  const other = second.value || secondInputs.value[0]?.id || '';
  const kind = model.value.kind;
  if (input === first.value && (kind !== 'mask' && kind !== 'multiply' || other === second.value)) return;
  model.value = kind === 'mask' ? { kind, input, geometry: other } : kind === 'multiply' ? { kind, left: input, right: other } : { ...model.value, input };
}, { immediate: true });
</script>

<template>
  <div class="compute-inputs">
    <label>{{ labels.operation }}<select v-model="operation"><option value="mask">{{ labels.mask }}</option><option value="multiply">{{ labels.multiply }}</option><option value="sum">{{ labels.sum }}</option><option value="mean">{{ labels.mean }}</option><option value="weighted-sum">{{ labels.weightedSum }}</option><option value="weighted-mean">{{ labels.weightedMean }}</option><option value="area">{{ labels.area }}</option><option value="convert">{{ labels.convert }}</option></select></label>
    <LayerInputSelect v-model="first" :options="firstInputs" :label="operation === 'convert' ? labels.computeInputs : labels.rasterInput" />
    <LayerInputSelect v-if="operation === 'mask' || operation === 'multiply'" v-model="second" :options="secondInputs" :label="operation === 'mask' ? labels.geometryInput : labels.secondInput" />
    <p v-if="operation === 'area'">{{ labels.areaHint }}</p>
    <p v-if="operation === 'weighted-sum' || operation === 'weighted-mean'">{{ labels.weightedHint }}</p>
    <template v-if="model.kind === 'convert'">
      <label v-if="presets.length">{{ labels.conversionPreset }}<select :value="presetId" @change="usePreset"><option value="">{{ labels.customConversion }}</option><option v-for="preset in presets" :key="preset.id" :value="preset.id">{{ preset.title }}</option></select></label>
      <label>{{ labels.fromUnit }}<input v-model="model.fromUnit" data-conversion="fromUnit" type="text" required /></label>
      <label>{{ labels.toValue }}<input v-model="model.toValue" data-conversion="toValue" type="text" required /></label>
      <label>{{ labels.toUnit }}<input v-model="model.toUnit" data-conversion="toUnit" type="text" required /></label>
      <p>{{ labels.conversionHint }}</p>
    </template>
  </div>
</template>

<style scoped>
.compute-inputs { display: grid; gap: 0.5rem; }
label { display: grid; gap: 0.3rem; font-weight: 600; }
select, input { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
</style>

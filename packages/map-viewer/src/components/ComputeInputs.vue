<script setup lang="ts">
import { computed, watch } from 'vue';
import LayerInputSelect from './LayerInputSelect.vue';
import type { AddLayerLabels } from '../labels';
import { isLinearTrendOperation, isSpatialReduction, isSpatialReductionOperation, isTrendObsNoiseMode, type ComputeInputOption, type ComputeOperation, type CorrelationAssumption } from '../viewer/layers';
import { useViewerContext } from '../viewer/context';

const props = defineProps<{ layers: readonly ComputeInputOption[]; labels: AddLayerLabels }>();
const model = defineModel<ComputeOperation>({ required: true });
const viewerContext = useViewerContext();
const supportsLinearTrend = computed(() =>
  viewerContext.seriesPlugins.some(plugin => plugin.operations.includes('linear-trend')) || model.value.kind === 'linear-trend',
);
const rasterInputs = computed(() => props.layers.filter(layer => layer.kind === 'raster'));
const seriesInputs = computed(() => props.layers.filter(layer => layer.kind === 'series'));
const firstInputs = computed(() => model.value.kind === 'linear-trend'
  ? seriesInputs.value
  : model.value.kind === 'convert'
    ? props.layers.filter(layer => layer.kind === 'raster' || (layer.kind === 'series' && layer.computed))
    : rasterInputs.value);
const presets = viewerContext.unitConversions;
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
    const allowedFirst = kind === 'linear-trend'
      ? seriesInputs.value
      : kind === 'convert'
        ? props.layers.filter(layer => layer.kind === 'raster' || (layer.kind === 'series' && layer.computed))
        : rasterInputs.value;
    const input = allowedFirst.some(option => option.id === first.value) ? first.value : (allowedFirst[0]?.id ?? '');
    const other = props.layers.find(layer => layer.kind === (kind === 'mask' ? 'geometry' : 'raster'))?.id ?? '';
    const existingCorr = isSpatialReductionOperation(model.value) ? model.value.spatialCorrelation : undefined;
    model.value = kind === 'mask' ? { kind, input, geometry: other }
      : kind === 'multiply' ? { kind, left: input, right: other }
      : kind === 'convert' ? { kind, input, fromUnit: '', toValue: '1', toUnit: '' }
      : kind === 'linear-trend' ? { kind, input }
      : isSpatialReduction(kind) ? { kind, input, ...(existingCorr ? { spatialCorrelation: existingCorr } : {}) }
      : { kind, input };
  },
});
const selectedInputOption = computed(() => firstInputs.value.find(option => option.id === first.value));
const showSpatialCorrelation = computed(() => isSpatialReductionOperation(model.value)
  && !!(selectedInputOption.value?.hasUncertainty || selectedInputOption.value?.needsSpatialCorrelation || selectedInputOption.value?.pending || model.value.spatialCorrelation));
const spatialCorrelation = computed({
  get: () => isSpatialReductionOperation(model.value) ? (model.value.spatialCorrelation ?? '') : '',
  set: (value: string) => {
    if (!isSpatialReductionOperation(model.value)) return;
    const corr: CorrelationAssumption | undefined = value === 'independent' || value === 'correlated' ? value : undefined;
    const { kind, input } = model.value;
    model.value = corr ? { kind, input, spatialCorrelation: corr } : { kind, input };
  },
});
const trendStartDate = computed({
  get: () => isLinearTrendOperation(model.value) ? (model.value.startDate ?? '') : '',
  set: (value: string) => {
    if (!isLinearTrendOperation(model.value)) return;
    const trimmed = value.trim();
    const { startDate: _s, ...rest } = model.value;
    model.value = trimmed ? { ...rest, startDate: trimmed } : rest;
  },
});
const trendEndDate = computed({
  get: () => isLinearTrendOperation(model.value) ? (model.value.endDate ?? '') : '',
  set: (value: string) => {
    if (!isLinearTrendOperation(model.value)) return;
    const trimmed = value.trim();
    const { endDate: _e, ...rest } = model.value;
    model.value = trimmed ? { ...rest, endDate: trimmed } : rest;
  },
});
const trendObsNoise = computed({
  get: () => isLinearTrendOperation(model.value) ? (model.value.obsNoise ?? 'auto') : 'auto',
  set: (value: string) => {
    if (!isLinearTrendOperation(model.value) || !isTrendObsNoiseMode(value)) return;
    const { obsNoise: _o, ...rest } = model.value;
    model.value = value === 'auto' ? rest : { ...rest, obsNoise: value };
  },
});
watch([firstInputs, secondInputs], () => {
  const input = (first.value && firstInputs.value.some(option => option.id === first.value)) ? first.value : (firstInputs.value[0]?.id || '');
  const other = (second.value && secondInputs.value.some(option => option.id === second.value)) ? second.value : (secondInputs.value[0]?.id || '');
  const kind = model.value.kind;
  if (input === first.value && (kind !== 'mask' && kind !== 'multiply' || other === second.value)) return;
  model.value = kind === 'mask' ? { kind, input, geometry: other } : kind === 'multiply' ? { kind, left: input, right: other } : { ...model.value, input };
}, { immediate: true });
</script>

<template>
  <div class="compute-inputs">
    <label>{{ labels.operation }}<select v-model="operation"><option value="mask">{{ labels.mask }}</option><option value="multiply">{{ labels.multiply }}</option><option value="sum">{{ labels.sum }}</option><option value="mean">{{ labels.mean }}</option><option value="weighted-sum">{{ labels.weightedSum }}</option><option value="weighted-mean">{{ labels.weightedMean }}</option><option value="area">{{ labels.area }}</option><option value="convert">{{ labels.convert }}</option><option v-if="supportsLinearTrend" value="linear-trend">{{ labels.linearTrend }}</option></select></label>
    <LayerInputSelect v-model="first" :options="firstInputs" :label="operation === 'linear-trend' ? labels.seriesInput : operation === 'convert' ? labels.computeInputs : labels.rasterInput" />
    <LayerInputSelect v-if="operation === 'mask' || operation === 'multiply'" v-model="second" :options="secondInputs" :label="operation === 'mask' ? labels.geometryInput : labels.secondInput" />
    <label v-if="showSpatialCorrelation">{{ labels.spatialCorrelation }}<select v-model="spatialCorrelation" data-spatial-correlation :required="!!selectedInputOption?.needsSpatialCorrelation"><option value="">{{ labels.correlationChoose }}</option><option value="independent">{{ labels.correlationIndependent }}</option><option value="correlated">{{ labels.correlationCorrelated }}</option></select></label>
    <p v-if="showSpatialCorrelation && selectedInputOption?.needsSpatialCorrelation">{{ labels.spatialCorrelationHint }}</p>
    <p v-if="operation === 'area'">{{ labels.areaHint }}</p>
    <p v-if="operation === 'weighted-sum' || operation === 'weighted-mean'">{{ labels.weightedHint }}</p>
    <template v-if="model.kind === 'linear-trend'">
      <label>{{ labels.trendObsNoise }}<select v-model="trendObsNoise" data-trend-obs-noise><option value="auto">{{ labels.trendObsNoiseAuto }}</option><option value="input">{{ labels.trendObsNoiseInput }}</option><option value="residuals">{{ labels.trendObsNoiseResiduals }}</option></select></label>
      <label>{{ labels.trendStartDate }}<input v-model="trendStartDate" data-trend-start type="text" inputmode="numeric" placeholder="YYYY-MM-DD" /></label>
      <label>{{ labels.trendEndDate }}<input v-model="trendEndDate" data-trend-end type="text" inputmode="numeric" placeholder="YYYY-MM-DD" /></label>
      <p>{{ labels.linearTrendHint }}</p>
    </template>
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

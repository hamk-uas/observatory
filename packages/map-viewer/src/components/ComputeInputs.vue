<script setup lang="ts">
import { computed, ref, toRaw, watch } from 'vue';
import LayerInputSelect from './LayerInputSelect.vue';
import { defaultViewerLabels, formatLabel, type AddLayerLabels } from '../labels';
import {
  expectedDlmStateCount, formatMultiscaleLevelLabel, isDlmSeasonalProcessGrouping, isDlmTrendComponent, isDlmTrendOperation,
  isSpatialReduction, isSpatialReductionOperation, isTrendObsNoiseMode, isTrendOperation, matchingMultiscalePyramids,
  type ComputeInputOption, type ComputeOperation, type CorrelationAssumption, type DlmSeasonalProcessGrouping,
  type DlmTrendComponent, type DlmTrendOperation, type LinearTrendOperation, type TrendObsNoiseMode,
} from '../viewer/layers';
import { useViewerContext } from '../viewer/context';

const props = withDefaults(defineProps<{
  layers: readonly ComputeInputOption[];
  computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  labels: AddLayerLabels;
  locale?: string;
}>(), { locale: 'en' });
const model = defineModel<ComputeOperation>({ required: true });
const editingText = defineModel<boolean>('editingText', { default: false });

let lastEmittedRaw: ComputeOperation | undefined;
function emitModel(next: ComputeOperation) {
  lastEmittedRaw = toRaw(next);
  model.value = next;
}
function beginTextEdit() {
  editingText.value = true;
}
function finishTextEdit() {
  editingText.value = false;
}
const viewerContext = useViewerContext();
const fallbackLabels = defaultViewerLabels.addLayer;
const supportsLinearTrend = computed(() =>
  viewerContext.seriesPlugins.some(plugin => plugin.operations.includes('linear-trend')) || model.value.kind === 'linear-trend',
);
const supportsDlmTrend = computed(() =>
  viewerContext.seriesPlugins.some(plugin => plugin.operations.includes('dlm-trend')) || model.value.kind === 'dlm-trend',
);
const rasterInputs = computed(() => props.layers.filter(layer => layer.kind === 'raster'));
const seriesInputs = computed(() => props.layers.filter(layer => layer.kind === 'series'));
const firstInputs = computed(() => isTrendOperation(model.value)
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
  finishTextEdit();
  const preset = presets.find(value => value.id === (event.target as HTMLSelectElement).value);
  if (preset && model.value.kind === 'convert') emitModel({ kind: 'convert', input: model.value.input,
    fromUnit: preset.fromUnit, toValue: preset.toValue, toUnit: preset.toUnit });
}
function updateConversionField(field: 'fromUnit' | 'toValue' | 'toUnit', event: Event) {
  if (model.value.kind !== 'convert') return;
  beginTextEdit();
  emitModel({ ...model.value, [field]: (event.target as HTMLInputElement).value });
}
const secondInputs = computed(() => props.layers.filter(layer => layer.kind === (model.value.kind === 'mask' ? 'geometry' : 'raster')));
const first = computed({
  get: () => model.value.kind === 'multiply' ? model.value.left : model.value.input,
  set: (value: string) => {
    finishTextEdit();
    const nextOpt = firstInputs.value.find(option => option.id === value);
    const hasMultiscales = (nextOpt?.multiscaleLevels?.length ?? 0) > 1 || !!nextOpt?.pending;
    const current = model.value;
    if (current.kind === 'multiply') {
      const rightOpt = secondInputs.value.find(option => option.id === current.right && option.kind === 'raster');
      const matched = matchingMultiscalePyramids(nextOpt?.multiscaleLevels, rightOpt?.multiscaleLevels);
      const { leftMultiscaleLevel: prevLeft, rightMultiscaleLevel: prevRight, ...rest } = current;
      const keepLeft = !matched && hasMultiscales && prevLeft !== undefined
        && (!nextOpt?.multiscaleLevels || prevLeft < nextOpt.multiscaleLevels.length) ? prevLeft : undefined;
      const keepRight = !matched && prevRight !== undefined
        && (((rightOpt?.multiscaleLevels?.length ?? 0) > 1 && prevRight < rightOpt!.multiscaleLevels!.length) || !!rightOpt?.pending) ? prevRight : undefined;
      emitModel({
        ...rest,
        left: value,
        ...(keepLeft !== undefined ? { leftMultiscaleLevel: keepLeft } : {}),
        ...(keepRight !== undefined ? { rightMultiscaleLevel: keepRight } : {}),
      });
      return;
    }
    if ('multiscaleLevel' in current) {
      const { multiscaleLevel: prevLevel, ...rest } = current;
      const keepLevel = hasMultiscales && prevLevel !== undefined
        && (!nextOpt?.multiscaleLevels || prevLevel < nextOpt.multiscaleLevels.length) ? prevLevel : undefined;
      emitModel({ ...rest, input: value, ...(keepLevel !== undefined ? { multiscaleLevel: keepLevel } : {}) } as ComputeOperation);
      return;
    }
    emitModel({ ...current, input: value });
  },
});
const second = computed({
  get: () => model.value.kind === 'multiply' ? model.value.right : model.value.kind === 'mask' ? model.value.geometry : '',
  set: (value: string) => {
    finishTextEdit();
    const current = model.value;
    if (current.kind === 'multiply') {
      const leftOpt = firstInputs.value.find(option => option.id === current.left);
      const rightOpt = secondInputs.value.find(option => option.id === value && option.kind === 'raster');
      const matched = matchingMultiscalePyramids(leftOpt?.multiscaleLevels, rightOpt?.multiscaleLevels);
      const { leftMultiscaleLevel: prevLeft, rightMultiscaleLevel: prevRight, ...rest } = current;
      const keepLeft = !matched && prevLeft !== undefined
        && (((leftOpt?.multiscaleLevels?.length ?? 0) > 1 && prevLeft < leftOpt!.multiscaleLevels!.length) || !!leftOpt?.pending) ? prevLeft : undefined;
      const keepRight = !matched && prevRight !== undefined
        && (((rightOpt?.multiscaleLevels?.length ?? 0) > 1 && prevRight < rightOpt!.multiscaleLevels!.length) || !!rightOpt?.pending) ? prevRight : undefined;
      emitModel({
        ...rest,
        right: value,
        ...(keepLeft !== undefined ? { leftMultiscaleLevel: keepLeft } : {}),
        ...(keepRight !== undefined ? { rightMultiscaleLevel: keepRight } : {}),
      });
    } else if (model.value.kind === 'mask') {
      emitModel({ ...model.value, geometry: value });
    }
  },
});
const operation = computed({
  get: () => model.value.kind,
  set: (kind: ComputeOperation['kind']) => {
    const allowedFirst = kind === 'linear-trend' || kind === 'dlm-trend'
      ? seriesInputs.value
      : kind === 'convert'
        ? props.layers.filter(layer => layer.kind === 'raster' || (layer.kind === 'series' && layer.computed))
        : rasterInputs.value;
    const input = allowedFirst.some(option => option.id === first.value) ? first.value : (allowedFirst[0]?.id ?? '');
    const other = props.layers.find(layer => layer.kind === (kind === 'mask' ? 'geometry' : 'raster'))?.id ?? '';
    const existingCorr = isSpatialReductionOperation(model.value) ? model.value.spatialCorrelation : undefined;
    const rawLevel = 'multiscaleLevel' in model.value ? model.value.multiscaleLevel
      : model.value.kind === 'multiply' ? model.value.leftMultiscaleLevel : undefined;
    const inputOpt = allowedFirst.find(option => option.id === input);
    const keepLevel = rawLevel !== undefined && ((inputOpt?.multiscaleLevels?.length ?? 0) > 1 && rawLevel < inputOpt!.multiscaleLevels!.length)
      ? rawLevel : undefined;
    const nextOp: ComputeOperation = kind === 'mask' ? { kind, input, geometry: other, ...(keepLevel !== undefined ? { multiscaleLevel: keepLevel } : {}) }
      : kind === 'multiply' ? { kind, left: input, right: other }
      : kind === 'convert' ? { kind, input, fromUnit: '', toValue: '1', toUnit: '' }
      : kind === 'linear-trend' ? { kind, input }
      : kind === 'dlm-trend' ? { kind, input }
      : isSpatialReduction(kind) ? {
        kind,
        input,
        ...(existingCorr ? { spatialCorrelation: existingCorr } : {}),
        ...(keepLevel !== undefined ? { multiscaleLevel: keepLevel } : {}),
      }
      : { kind, input, ...(keepLevel !== undefined ? { multiscaleLevel: keepLevel } : {}) };
    finishTextEdit();
    syncDraftsFromOperation(nextOp);
    emitModel(nextOp);
  },
});
const selectedInputOption = computed(() => firstInputs.value.find(option => option.id === first.value));
const selectedSecondOption = computed(() => secondInputs.value.find(option => option.id === second.value));
const singleInputNeedsMultiscale = computed(() =>
  (model.value.kind === 'mask' || model.value.kind === 'area' || isSpatialReductionOperation(model.value))
  && (((selectedInputOption.value?.multiscaleLevels?.length ?? 0) > 1) || ('multiscaleLevel' in model.value && model.value.multiscaleLevel !== undefined)));
const singleInputMultiscaleOptions = computed(() => {
  const levels = selectedInputOption.value?.multiscaleLevels ?? [];
  return levels.map(entry => ({ value: String(entry.level), label: formatMultiscaleLevelLabel(entry, props.locale) }));
});
const multiscaleLevel = computed({
  get: () => ('multiscaleLevel' in model.value && model.value.multiscaleLevel !== undefined) ? String(model.value.multiscaleLevel) : '',
  set: (value: string) => {
    if (model.value.kind !== 'mask' && model.value.kind !== 'area' && !isSpatialReductionOperation(model.value)) return;
    finishTextEdit();
    const parsed = value !== '' && /^\d+$/.test(value) ? Number(value) : undefined;
    const { multiscaleLevel: _prev, ...rest } = model.value;
    emitModel(parsed !== undefined ? { ...rest, multiscaleLevel: parsed } as ComputeOperation : rest as ComputeOperation);
  },
});
const multiplyPyramidsMatch = computed(() =>
  model.value.kind === 'multiply'
  && matchingMultiscalePyramids(selectedInputOption.value?.multiscaleLevels, selectedSecondOption.value?.multiscaleLevels));
const showLeftMultiscale = computed(() =>
  model.value.kind === 'multiply'
  && ((!multiplyPyramidsMatch.value && (selectedInputOption.value?.multiscaleLevels?.length ?? 0) > 1)
    || model.value.leftMultiscaleLevel !== undefined));
const showRightMultiscale = computed(() =>
  model.value.kind === 'multiply'
  && ((!multiplyPyramidsMatch.value && (selectedSecondOption.value?.multiscaleLevels?.length ?? 0) > 1)
    || model.value.rightMultiscaleLevel !== undefined));
const leftMultiscaleOptions = computed(() =>
  (selectedInputOption.value?.multiscaleLevels ?? []).map(entry => ({ value: String(entry.level), label: formatMultiscaleLevelLabel(entry, props.locale) })));
const rightMultiscaleOptions = computed(() =>
  (selectedSecondOption.value?.multiscaleLevels ?? []).map(entry => ({ value: String(entry.level), label: formatMultiscaleLevelLabel(entry, props.locale) })));
const leftMultiscaleLevel = computed({
  get: () => model.value.kind === 'multiply' && model.value.leftMultiscaleLevel !== undefined ? String(model.value.leftMultiscaleLevel) : '',
  set: (value: string) => {
    if (model.value.kind !== 'multiply') return;
    finishTextEdit();
    const parsed = value !== '' && /^\d+$/.test(value) ? Number(value) : undefined;
    const { leftMultiscaleLevel: _prev, ...rest } = model.value;
    emitModel(parsed !== undefined ? { ...rest, leftMultiscaleLevel: parsed } : rest);
  },
});
const rightMultiscaleLevel = computed({
  get: () => model.value.kind === 'multiply' && model.value.rightMultiscaleLevel !== undefined ? String(model.value.rightMultiscaleLevel) : '',
  set: (value: string) => {
    if (model.value.kind !== 'multiply') return;
    finishTextEdit();
    const parsed = value !== '' && /^\d+$/.test(value) ? Number(value) : undefined;
    const { rightMultiscaleLevel: _prev, ...rest } = model.value;
    emitModel(parsed !== undefined ? { ...rest, rightMultiscaleLevel: parsed } : rest);
  },
});
const showSpatialCorrelation = computed(() => isSpatialReductionOperation(model.value)
  && !!(selectedInputOption.value?.hasUncertainty || selectedInputOption.value?.needsSpatialCorrelation || selectedInputOption.value?.pending || model.value.spatialCorrelation));
const spatialCorrelation = computed({
  get: () => isSpatialReductionOperation(model.value) ? (model.value.spatialCorrelation ?? '') : '',
  set: (value: string) => {
    if (!isSpatialReductionOperation(model.value)) return;
    finishTextEdit();
    const corr: CorrelationAssumption | undefined = value === 'independent' || value === 'correlated' ? value : undefined;
    const { spatialCorrelation: _prev, ...rest } = model.value;
    emitModel(corr ? { ...rest, spatialCorrelation: corr } : rest);
  },
});

// Free-form draft state for trend and DLM parameters: user text is kept verbatim
// while editing (never reformatted or wiped on keystrokes/Backspace) and synced
// only from external model replacements, operation switches, or parameter transfer.
const draftComponent = ref<DlmTrendComponent>('level');
const draftHarmonics = ref(2);
const draftArOrder = ref(1);
const draftObsNoiseMode = ref<TrendObsNoiseMode>('auto');
const draftGroupingMode = ref<DlmSeasonalProcessGrouping | 'custom'>('tied');
const rawPeriodText = ref('');
const rawForecastText = ref('');
const rawFixedObsText = ref('');
const rawStartDateText = ref('');
const rawEndDateText = ref('');
const rawProcessGroupsText = ref('');
const rawFixedProcessText = ref('');
const rawFixedArText = ref('');
const advancedOpen = ref(false);

function formatFixedVector(val: number | readonly (number | null)[] | undefined): string {
  if (val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : '';
  return val.map(v => v === null ? '_' : Number.isFinite(v) ? String(v) : '').join(', ');
}

function syncDraftsFromOperation(op: ComputeOperation) {
  if (!isTrendOperation(op)) {
    draftComponent.value = 'level';
    draftHarmonics.value = 2;
    draftArOrder.value = 1;
    draftObsNoiseMode.value = 'auto';
    draftGroupingMode.value = 'tied';
    rawPeriodText.value = '';
    rawForecastText.value = '';
    rawFixedObsText.value = '';
    rawStartDateText.value = '';
    rawEndDateText.value = '';
    rawProcessGroupsText.value = '';
    rawFixedProcessText.value = '';
    rawFixedArText.value = '';
    advancedOpen.value = false;
    return;
  }
  draftObsNoiseMode.value = op.fixedObsStd !== undefined || op.obsNoise === 'fixed' ? 'fixed' : (op.obsNoise ?? 'auto');
  rawForecastText.value = op.forecastDays !== undefined && op.forecastDays !== 0 && Number.isFinite(op.forecastDays) ? String(op.forecastDays) : '';
  rawFixedObsText.value = op.fixedObsStd !== undefined && Number.isFinite(op.fixedObsStd) ? String(op.fixedObsStd) : '';
  rawStartDateText.value = op.startDate ?? '';
  rawEndDateText.value = op.endDate ?? '';
  if (!isDlmTrendOperation(op)) {
    draftComponent.value = 'level';
    draftHarmonics.value = 2;
    draftArOrder.value = 1;
    draftGroupingMode.value = 'tied';
    rawPeriodText.value = '';
    rawProcessGroupsText.value = '';
    rawFixedProcessText.value = '';
    rawFixedArText.value = '';
    advancedOpen.value = false;
    return;
  }
  draftComponent.value = op.component ?? 'level';
  draftHarmonics.value = op.harmonics ?? 2;
  draftArOrder.value = op.arOrder ?? 1;
  draftGroupingMode.value = op.processStdGroups !== undefined ? 'custom' : (op.seasonalProcessGrouping ?? 'tied');
  rawPeriodText.value = op.periodDays !== undefined && Number.isFinite(op.periodDays) ? String(op.periodDays) : '';
  rawProcessGroupsText.value = op.processStdGroups && op.processStdGroups.every(v => Number.isFinite(v) && v >= 0) ? op.processStdGroups.join(', ') : '';
  rawFixedProcessText.value = formatFixedVector(op.fixedProcessStd);
  rawFixedArText.value = formatFixedVector(op.fixedArCoefficients);
  if (op.seasonalProcessGrouping !== undefined || op.processStdGroups !== undefined || op.fixedProcessStd !== undefined || op.fixedArCoefficients !== undefined) {
    advancedOpen.value = true;
  }
}

watch(() => toRaw(model.value), raw => {
  if (raw === lastEmittedRaw) return;
  finishTextEdit();
  syncDraftsFromOperation(raw);
}, { immediate: true });

function parseDecimalScalar(raw: string, allowNegative: boolean): number {
  const normalized = raw.trim().replace(',', '.');
  const pattern = allowNegative ? /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i : /^\+?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
  return pattern.test(normalized) ? Number(normalized) : NaN;
}

function parseListNumberToken(raw: string, allowNegative: boolean): number {
  const trimmed = raw.trim();
  const pattern = allowNegative ? /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i : /^\+?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
  return pattern.test(trimmed) ? Number(trimmed) : NaN;
}

function parseOptionalListToken(raw: string, allowNegative: boolean): number | null {
  const tok = raw.trim();
  if (tok === '_' || /^null$/i.test(tok)) return null;
  if (tok === '') return NaN;
  return parseListNumberToken(tok, allowNegative);
}

const dlmStateCount = computed(() => expectedDlmStateCount({ harmonics: draftHarmonics.value, arOrder: draftArOrder.value }));
const dlmEffectiveArOrder = computed(() => draftArOrder.value);
const extraHarmonicCount = computed(() => draftHarmonics.value > 3 ? draftHarmonics.value : undefined);
const extraArCount = computed(() => draftArOrder.value > 2 ? draftArOrder.value : undefined);

function buildTrendOperationFromDrafts(kind: 'linear-trend' | 'dlm-trend', input: string): LinearTrendOperation | DlmTrendOperation {
  const obsMode = draftObsNoiseMode.value;
  const fixedObsTrimmed = rawFixedObsText.value.trim();
  const obsFields: Pick<LinearTrendOperation, 'obsNoise' | 'fixedObsStd'> = obsMode === 'fixed'
    ? { obsNoise: 'fixed', ...(fixedObsTrimmed ? { fixedObsStd: parseDecimalScalar(fixedObsTrimmed, false) } : {}) }
    : obsMode === 'auto' ? {} : { obsNoise: obsMode };

  const forecastTrimmed = rawForecastText.value.trim();
  const forecastFields: Pick<LinearTrendOperation, 'forecastDays'> = !forecastTrimmed || forecastTrimmed === '0'
    ? {}
    : { forecastDays: /^\d+$/.test(forecastTrimmed) ? Number(forecastTrimmed) : NaN };

  const startTrimmed = rawStartDateText.value.trim();
  const endTrimmed = rawEndDateText.value.trim();
  const dateFields: Pick<LinearTrendOperation, 'startDate' | 'endDate'> = {
    ...(startTrimmed ? { startDate: startTrimmed } : {}),
    ...(endTrimmed ? { endDate: endTrimmed } : {}),
  };

  if (kind === 'linear-trend') {
    return { kind: 'linear-trend', input, ...obsFields, ...forecastFields, ...dateFields };
  }

  const harmonics = draftHarmonics.value;
  const arOrder = draftArOrder.value;
  const comp = harmonics === 0 && (draftComponent.value === 'seasonal' || draftComponent.value === 'level+seasonal')
    ? 'level'
    : draftComponent.value;
  const periodTrimmed = rawPeriodText.value.trim();
  const periodFields: Pick<DlmTrendOperation, 'periodDays'> = harmonics > 0 && periodTrimmed
    ? { periodDays: parseDecimalScalar(periodTrimmed, false) }
    : {};

  let groupingFields: Pick<DlmTrendOperation, 'seasonalProcessGrouping' | 'processStdGroups'> = {};
  if (draftGroupingMode.value === 'custom') {
    const tokens = rawProcessGroupsText.value.split(',').map(s => s.trim());
    groupingFields = !rawProcessGroupsText.value.trim() || tokens.some(t => !/^\d+$/.test(t))
      ? { processStdGroups: [-1] }
      : { processStdGroups: tokens.map(Number) };
  } else if (draftGroupingMode.value !== 'tied') {
    groupingFields = { seasonalProcessGrouping: draftGroupingMode.value };
  }

  let fixedProcessFields: Pick<DlmTrendOperation, 'fixedProcessStd'> = {};
  const fixedProcTrimmed = rawFixedProcessText.value.trim();
  if (fixedProcTrimmed) {
    if (!fixedProcTrimmed.includes(',')) {
      fixedProcessFields = fixedProcTrimmed === '_' || /^null$/i.test(fixedProcTrimmed)
        ? { fixedProcessStd: new Array<null>(dlmStateCount.value).fill(null) }
        : { fixedProcessStd: parseListNumberToken(fixedProcTrimmed, false) };
    } else {
      const parsed = fixedProcTrimmed.split(',').map(item => parseOptionalListToken(item, false));
      const isCanonicalDefault = parsed.length === dlmStateCount.value && parsed[0] === 0 && parsed.slice(1).every(v => v === null);
      if (!isCanonicalDefault) fixedProcessFields = { fixedProcessStd: parsed };
    }
  }

  let fixedArFields: Pick<DlmTrendOperation, 'fixedArCoefficients'> = {};
  const fixedArTrimmed = rawFixedArText.value.trim();
  if (arOrder > 0 && fixedArTrimmed) {
    if (!fixedArTrimmed.includes(',')) {
      if (fixedArTrimmed !== '_' && !/^null$/i.test(fixedArTrimmed)) {
        fixedArFields = { fixedArCoefficients: parseListNumberToken(fixedArTrimmed, true) };
      }
    } else {
      const parsed = fixedArTrimmed.split(',').map(item => parseOptionalListToken(item, true));
      if (!(parsed.length === arOrder && parsed.every(v => v === null))) {
        fixedArFields = { fixedArCoefficients: parsed };
      }
    }
  }

  return {
    kind: 'dlm-trend',
    input,
    ...(comp !== 'level' ? { component: comp } : {}),
    ...(harmonics !== 2 ? { harmonics } : {}),
    ...(arOrder !== 1 ? { arOrder } : {}),
    ...periodFields,
    ...forecastFields,
    ...obsFields,
    ...dateFields,
    ...groupingFields,
    ...fixedProcessFields,
    ...fixedArFields,
  };
}

function emitTrendFromDrafts() {
  if (!isTrendOperation(model.value)) return;
  emitModel(buildTrendOperationFromDrafts(model.value.kind, model.value.input));
}

const trendObsNoise = computed({
  get: () => isTrendOperation(model.value) ? draftObsNoiseMode.value : 'auto',
  set: (value: string) => {
    if (!isTrendOperation(model.value) || !isTrendObsNoiseMode(value)) return;
    finishTextEdit();
    draftObsNoiseMode.value = value;
    emitTrendFromDrafts();
  },
});
const dlmComponent = computed({
  get: () => isDlmTrendOperation(model.value) ? draftComponent.value : 'level',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value) || !isDlmTrendComponent(value)) return;
    finishTextEdit();
    draftComponent.value = value;
    emitTrendFromDrafts();
  },
});
const dlmHarmonics = computed({
  get: () => isDlmTrendOperation(model.value) ? String(draftHarmonics.value) : '2',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value)) return;
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < 0 || num > 32) return;
    finishTextEdit();
    draftHarmonics.value = num;
    if (num === 0 && (draftComponent.value === 'seasonal' || draftComponent.value === 'level+seasonal')) {
      draftComponent.value = 'level';
    }
    emitTrendFromDrafts();
  },
});
const dlmArOrder = computed({
  get: () => isDlmTrendOperation(model.value) ? String(draftArOrder.value) : '1',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value)) return;
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < 0 || num > 12) return;
    finishTextEdit();
    draftArOrder.value = num;
    emitTrendFromDrafts();
  },
});
const dlmGroupingMode = computed({
  get: () => isDlmTrendOperation(model.value) ? draftGroupingMode.value : 'tied',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value)) return;
    finishTextEdit();
    if (value === 'custom') {
      draftGroupingMode.value = 'custom';
      if (!rawProcessGroupsText.value.trim()) {
        const defaultGroups = Array.from({ length: dlmStateCount.value }, (_, idx) =>
          idx === 0 ? 0 : idx === 1 ? 1 : idx < dlmStateCount.value - dlmEffectiveArOrder.value ? 2 : 3 + (idx - (dlmStateCount.value - dlmEffectiveArOrder.value)));
        rawProcessGroupsText.value = defaultGroups.join(', ');
      }
    } else if (value === 'tied' || isDlmSeasonalProcessGrouping(value)) {
      draftGroupingMode.value = value;
      rawProcessGroupsText.value = '';
    } else {
      return;
    }
    emitTrendFromDrafts();
  },
});

type TrendDraftField = 'period' | 'forecast' | 'fixedObs' | 'startDate' | 'endDate' | 'processGroups' | 'fixedProcess' | 'fixedAr';
const trendDraftRefs: Record<TrendDraftField, typeof rawPeriodText> = {
  period: rawPeriodText,
  forecast: rawForecastText,
  fixedObs: rawFixedObsText,
  startDate: rawStartDateText,
  endDate: rawEndDateText,
  processGroups: rawProcessGroupsText,
  fixedProcess: rawFixedProcessText,
  fixedAr: rawFixedArText,
};

function updateDraftText(field: TrendDraftField, event: Event) {
  if (!isTrendOperation(model.value)) return;
  beginTextEdit();
  trendDraftRefs[field].value = (event.target as HTMLInputElement).value;
  emitTrendFromDrafts();
}

function onAdvancedToggle(event: Event) {
  advancedOpen.value = (event.target as HTMLDetailsElement).open;
}

interface FittedDlmCandidate {
  id: string;
  title: string;
  harmonics: number;
  arOrder: number;
  processStd: number[];
  arCoefficients: number[];
}

const dlmTransferCandidates = computed<FittedDlmCandidate[]>(() => {
  if (!props.computedMetadata) return [];
  const candidates: FittedDlmCandidate[] = [];
  for (const opt of props.layers) {
    const summary = props.computedMetadata[opt.id]?.['dlm:summary'] as Record<string, unknown> | undefined;
    if (!summary || summary.kind !== 'dlm-trend' || !Array.isArray(summary.processStd)) continue;
    const processStd = summary.processStd.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
    if (processStd.length !== summary.processStd.length || processStd.length < 2) continue;
    const harmonics = typeof summary.harmonics === 'number' && Number.isSafeInteger(summary.harmonics) ? summary.harmonics : 2;
    const arOrder = typeof summary.arOrder === 'number' && Number.isSafeInteger(summary.arOrder) ? summary.arOrder : 0;
    const arCoefficients = Array.isArray(summary.arCoefficients)
      ? summary.arCoefficients.filter((v): v is number => typeof v === 'number' && Number.isFinite(v))
      : typeof summary.arCoefficient === 'number' && Number.isFinite(summary.arCoefficient) ? [summary.arCoefficient] : [];
    candidates.push({ id: opt.id, title: opt.title, harmonics, arOrder, processStd, arCoefficients });
  }
  return candidates;
});

function applyTransferredDlmParams(event: Event) {
  if (!isDlmTrendOperation(model.value)) return;
  finishTextEdit();
  const sourceId = (event.target as HTMLSelectElement).value;
  if (!sourceId) {
    rawFixedProcessText.value = '';
    rawFixedArText.value = '';
    emitTrendFromDrafts();
    return;
  }
  const cand = dlmTransferCandidates.value.find(c => c.id === sourceId);
  if (!cand) return;
  draftHarmonics.value = cand.harmonics;
  draftArOrder.value = cand.arOrder;
  if (cand.harmonics === 0 && (draftComponent.value === 'seasonal' || draftComponent.value === 'level+seasonal')) {
    draftComponent.value = 'level';
  }
  draftGroupingMode.value = 'tied';
  rawProcessGroupsText.value = '';
  const fmt = (v: number) => Number(v.toPrecision(6));
  const nextFixedProcess = cand.processStd.map(fmt);
  const nextFixedAr = cand.arOrder > 0 && cand.arCoefficients.length === cand.arOrder ? cand.arCoefficients.map(fmt) : undefined;
  rawFixedProcessText.value = nextFixedProcess.join(', ');
  rawFixedArText.value = nextFixedAr ? nextFixedAr.join(', ') : '';
  advancedOpen.value = true;
  emitTrendFromDrafts();
}

watch([firstInputs, secondInputs], () => {
  const input = (first.value && firstInputs.value.some(option => option.id === first.value)) ? first.value : (firstInputs.value[0]?.id || '');
  const other = (second.value && secondInputs.value.some(option => option.id === second.value)) ? second.value : (secondInputs.value[0]?.id || '');
  const kind = model.value.kind;
  if (input === first.value && (kind !== 'mask' && kind !== 'multiply' || other === second.value)) return;
  emitModel(kind === 'mask' ? { kind, input, geometry: other } : kind === 'multiply' ? { kind, left: input, right: other } : { ...model.value, input });
}, { immediate: true });
</script>

<template>
  <div class="compute-inputs">
    <label>{{ labels.operation }}<select v-model="operation"><option value="mask">{{ labels.mask }}</option><option value="multiply">{{ labels.multiply }}</option><option value="sum">{{ labels.sum }}</option><option value="mean">{{ labels.mean }}</option><option value="weighted-sum">{{ labels.weightedSum }}</option><option value="weighted-mean">{{ labels.weightedMean }}</option><option value="area">{{ labels.area }}</option><option value="convert">{{ labels.convert }}</option><option v-if="supportsLinearTrend" value="linear-trend">{{ labels.linearTrend }}</option><option v-if="supportsDlmTrend" value="dlm-trend">{{ labels.dlmTrend }}</option></select></label>
    <LayerInputSelect v-model="first" :options="firstInputs" :label="operation === 'linear-trend' || operation === 'dlm-trend' ? labels.seriesInput : operation === 'convert' ? labels.computeInputs : labels.rasterInput" />
    <label v-if="singleInputNeedsMultiscale">{{ labels.multiscaleLevel ?? fallbackLabels.multiscaleLevel }}<select v-model="multiscaleLevel" data-multiscale-level required><option value="">{{ labels.multiscaleChoose ?? fallbackLabels.multiscaleChoose }}</option><option v-for="opt in singleInputMultiscaleOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option><option v-if="multiscaleLevel !== '' && !singleInputMultiscaleOptions.some(o => o.value === multiscaleLevel)" :value="multiscaleLevel">{{ multiscaleLevel }}</option></select></label>
    <label v-if="showLeftMultiscale">{{ labels.leftMultiscaleLevel ?? fallbackLabels.leftMultiscaleLevel }}<select v-model="leftMultiscaleLevel" data-left-multiscale-level :required="!multiplyPyramidsMatch"><option value="">{{ labels.multiscaleChoose ?? fallbackLabels.multiscaleChoose }}</option><option v-for="opt in leftMultiscaleOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option><option v-if="leftMultiscaleLevel !== '' && !leftMultiscaleOptions.some(o => o.value === leftMultiscaleLevel)" :value="leftMultiscaleLevel">{{ leftMultiscaleLevel }}</option></select></label>
    <LayerInputSelect v-if="operation === 'mask' || operation === 'multiply'" v-model="second" :options="secondInputs" :label="operation === 'mask' ? labels.geometryInput : labels.secondInput" />
    <label v-if="showRightMultiscale">{{ labels.rightMultiscaleLevel ?? fallbackLabels.rightMultiscaleLevel }}<select v-model="rightMultiscaleLevel" data-right-multiscale-level :required="!multiplyPyramidsMatch"><option value="">{{ labels.multiscaleChoose ?? fallbackLabels.multiscaleChoose }}</option><option v-for="opt in rightMultiscaleOptions" :key="opt.value" :value="opt.value">{{ opt.label }}</option><option v-if="rightMultiscaleLevel !== '' && !rightMultiscaleOptions.some(o => o.value === rightMultiscaleLevel)" :value="rightMultiscaleLevel">{{ rightMultiscaleLevel }}</option></select></label>
    <p v-if="singleInputNeedsMultiscale || showLeftMultiscale || showRightMultiscale">{{ labels.multiscaleLevelHint ?? fallbackLabels.multiscaleLevelHint }}</p>
    <label v-if="showSpatialCorrelation">{{ labels.spatialCorrelation }}<select v-model="spatialCorrelation" data-spatial-correlation :required="!!selectedInputOption?.needsSpatialCorrelation"><option value="">{{ labels.correlationChoose }}</option><option value="independent">{{ labels.correlationIndependent }}</option><option value="correlated">{{ labels.correlationCorrelated }}</option></select></label>
    <p v-if="showSpatialCorrelation && selectedInputOption?.needsSpatialCorrelation">{{ labels.spatialCorrelationHint }}</p>
    <p v-if="operation === 'area'">{{ labels.areaHint }}</p>
    <p v-if="operation === 'weighted-sum' || operation === 'weighted-mean'">{{ labels.weightedHint }}</p>
    <template v-if="model.kind === 'dlm-trend'">
      <label>{{ labels.dlmComponent }}<select v-model="dlmComponent" data-dlm-component><option value="level">{{ labels.dlmComponentLevel }}</option><option value="slope">{{ labels.dlmComponentSlope }}</option><option value="level+seasonal" :disabled="dlmHarmonics === '0'">{{ labels.dlmComponentLevelSeasonal }}</option><option value="seasonal" :disabled="dlmHarmonics === '0'">{{ labels.dlmComponentSeasonal }}</option></select></label>
      <label>{{ labels.dlmHarmonics }}<select v-model="dlmHarmonics" data-dlm-harmonics><option v-if="extraHarmonicCount !== undefined" :value="String(extraHarmonicCount)">{{ formatLabel(labels.dlmHarmonicsCount ?? fallbackLabels.dlmHarmonicsCount!, { count: extraHarmonicCount }) }}</option><option value="3">{{ labels.dlmHarmonics3 ?? fallbackLabels.dlmHarmonics3 }}</option><option value="2">{{ labels.dlmHarmonics2 }}</option><option value="1">{{ labels.dlmHarmonics1 }}</option><option value="0">{{ labels.dlmHarmonics0 }}</option></select></label>
      <label>{{ labels.dlmArOrder }}<select v-model="dlmArOrder" data-dlm-ar><option v-if="extraArCount !== undefined" :value="String(extraArCount)">{{ formatLabel(labels.dlmArCount ?? fallbackLabels.dlmArCount!, { count: extraArCount }) }}</option><option value="2">{{ labels.dlmAr2 ?? fallbackLabels.dlmAr2 }}</option><option value="1">{{ labels.dlmAr1 }}</option><option value="0">{{ labels.dlmAr0 }}</option></select></label>
      <label v-if="dlmHarmonics !== '0'">{{ labels.dlmPeriodDays }}<input :value="rawPeriodText" data-dlm-period type="text" inputmode="decimal" :placeholder="labels.dlmPeriodAutoPlaceholder" @input="updateDraftText('period', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.dlmForecastDays }}<input :value="rawForecastText" data-dlm-forecast type="text" inputmode="numeric" placeholder="0" @input="updateDraftText('forecast', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.trendObsNoise }}<select v-model="trendObsNoise" data-trend-obs-noise><option value="auto">{{ labels.trendObsNoiseAuto }}</option><option value="input">{{ labels.trendObsNoiseInput }}</option><option value="residuals">{{ labels.trendObsNoiseResiduals }}</option><option value="fixed">{{ labels.trendObsNoiseFixed ?? fallbackLabels.trendObsNoiseFixed }}</option></select></label>
      <label v-if="trendObsNoise === 'fixed'">{{ labels.trendFixedObsStd ?? fallbackLabels.trendFixedObsStd }}<input :value="rawFixedObsText" data-trend-fixed-obs type="text" inputmode="decimal" required @input="updateDraftText('fixedObs', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.trendStartDate }}<input :value="rawStartDateText" data-trend-start type="text" inputmode="numeric" placeholder="YYYY-MM-DD" @input="updateDraftText('startDate', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.trendEndDate }}<input :value="rawEndDateText" data-trend-end type="text" inputmode="numeric" placeholder="YYYY-MM-DD" @input="updateDraftText('endDate', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <details class="dlm-advanced" data-dlm-advanced :open="advancedOpen || undefined" @toggle="onAdvancedToggle">
        <summary>{{ labels.dlmAdvancedParams ?? fallbackLabels.dlmAdvancedParams }}</summary>
        <div class="dlm-advanced-body">
          <label v-if="dlmTransferCandidates.length">{{ labels.dlmTransferFrom ?? fallbackLabels.dlmTransferFrom }}<select data-dlm-transfer value="" @change="applyTransferredDlmParams"><option value="">{{ labels.dlmTransferNone ?? fallbackLabels.dlmTransferNone }}</option><option v-for="cand in dlmTransferCandidates" :key="cand.id" :value="cand.id">{{ cand.title }}</option></select></label>
          <label>{{ labels.dlmProcessGrouping ?? fallbackLabels.dlmProcessGrouping }}<select v-model="dlmGroupingMode" data-dlm-grouping><option value="tied">{{ labels.dlmGroupingTied ?? fallbackLabels.dlmGroupingTied }}</option><option value="per-harmonic">{{ labels.dlmGroupingPerHarmonic ?? fallbackLabels.dlmGroupingPerHarmonic }}</option><option value="free">{{ labels.dlmGroupingFree ?? fallbackLabels.dlmGroupingFree }}</option><option value="custom">{{ labels.dlmGroupingCustom ?? fallbackLabels.dlmGroupingCustom }}</option></select></label>
          <label v-if="dlmGroupingMode === 'custom'">{{ formatLabel(labels.dlmProcessGroups ?? fallbackLabels.dlmProcessGroups!, { count: dlmStateCount }) }}<input :value="rawProcessGroupsText" data-dlm-process-groups type="text" placeholder="0, 1, 2, 2, 2, 2, 3" @input="updateDraftText('processGroups', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
          <label>{{ formatLabel(labels.dlmFixedProcessStd ?? fallbackLabels.dlmFixedProcessStd!, { count: dlmStateCount }) }}<input :value="rawFixedProcessText" data-dlm-fixed-process type="text" :placeholder="`0${', _'.repeat(Math.max(1, dlmStateCount - 1))}`" @input="updateDraftText('fixedProcess', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
          <label v-if="dlmEffectiveArOrder > 0">{{ formatLabel(labels.dlmFixedArCoeffs ?? fallbackLabels.dlmFixedArCoeffs!, { count: dlmEffectiveArOrder }) }}<input :value="rawFixedArText" data-dlm-fixed-ar type="text" :placeholder="Array(dlmEffectiveArOrder).fill('_').join(', ')" @input="updateDraftText('fixedAr', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
        </div>
      </details>
      <p>{{ labels.dlmTrendHint }}</p>
    </template>
    <template v-if="model.kind === 'linear-trend'">
      <label>{{ labels.dlmForecastDays }}<input :value="rawForecastText" data-dlm-forecast type="text" inputmode="numeric" placeholder="0" @input="updateDraftText('forecast', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.trendObsNoise }}<select v-model="trendObsNoise" data-trend-obs-noise><option value="auto">{{ labels.trendObsNoiseAuto }}</option><option value="input">{{ labels.trendObsNoiseInput }}</option><option value="residuals">{{ labels.trendObsNoiseResiduals }}</option><option value="fixed">{{ labels.trendObsNoiseFixed ?? fallbackLabels.trendObsNoiseFixed }}</option></select></label>
      <label v-if="trendObsNoise === 'fixed'">{{ labels.trendFixedObsStd ?? fallbackLabels.trendFixedObsStd }}<input :value="rawFixedObsText" data-trend-fixed-obs type="text" inputmode="decimal" required @input="updateDraftText('fixedObs', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.trendStartDate }}<input :value="rawStartDateText" data-trend-start type="text" inputmode="numeric" placeholder="YYYY-MM-DD" @input="updateDraftText('startDate', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.trendEndDate }}<input :value="rawEndDateText" data-trend-end type="text" inputmode="numeric" placeholder="YYYY-MM-DD" @input="updateDraftText('endDate', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <p>{{ labels.linearTrendHint }}</p>
    </template>
    <template v-if="model.kind === 'convert'">
      <label v-if="presets.length">{{ labels.conversionPreset }}<select :value="presetId" @change="usePreset"><option value="">{{ labels.customConversion }}</option><option v-for="preset in presets" :key="preset.id" :value="preset.id">{{ preset.title }}</option></select></label>
      <label>{{ labels.fromUnit }}<input :value="model.fromUnit" data-conversion="fromUnit" type="text" required @input="updateConversionField('fromUnit', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.toValue }}<input :value="model.toValue" data-conversion="toValue" type="text" required @input="updateConversionField('toValue', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <label>{{ labels.toUnit }}<input :value="model.toUnit" data-conversion="toUnit" type="text" required @input="updateConversionField('toUnit', $event)" @change="finishTextEdit" @blur="finishTextEdit" /></label>
      <p>{{ labels.conversionHint }}</p>
    </template>
  </div>
</template>

<style scoped>
.compute-inputs { display: grid; gap: 0.5rem; }
label { display: grid; gap: 0.3rem; font-weight: 600; }
select, input { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
.dlm-advanced { border: 1px solid var(--border); border-radius: 4px; padding: 0.45rem 0.55rem; background: var(--surface); }
.dlm-advanced summary { cursor: pointer; font-weight: 600; user-select: none; }
.dlm-advanced-body { display: grid; gap: 0.5rem; margin-top: 0.5rem; }
</style>

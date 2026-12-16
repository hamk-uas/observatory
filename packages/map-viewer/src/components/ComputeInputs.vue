<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import LayerInputSelect from './LayerInputSelect.vue';
import { defaultViewerLabels, formatLabel, type AddLayerLabels } from '../labels';
import {
  expectedDlmStateCount, formatMultiscaleLevelLabel, isDlmSeasonalProcessGrouping, isDlmTrendComponent, isDlmTrendOperation,
  isSpatialReduction, isSpatialReductionOperation, isTrendObsNoiseMode, isTrendOperation, matchingMultiscalePyramids,
  type ComputeInputOption, type ComputeOperation, type CorrelationAssumption,
} from '../viewer/layers';
import { useViewerContext } from '../viewer/context';

const props = withDefaults(defineProps<{
  layers: readonly ComputeInputOption[];
  computedMetadata?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  labels: AddLayerLabels;
  locale?: string;
}>(), { locale: 'en' });
const model = defineModel<ComputeOperation>({ required: true });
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
  const preset = presets.find(value => value.id === (event.target as HTMLSelectElement).value);
  if (preset && model.value.kind === 'convert') model.value = { kind: 'convert', input: model.value.input,
    fromUnit: preset.fromUnit, toValue: preset.toValue, toUnit: preset.toUnit };
}
const secondInputs = computed(() => props.layers.filter(layer => layer.kind === (model.value.kind === 'mask' ? 'geometry' : 'raster')));
const first = computed({
  get: () => model.value.kind === 'multiply' ? model.value.left : model.value.input,
  set: (value: string) => {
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
      model.value = {
        ...rest,
        left: value,
        ...(keepLeft !== undefined ? { leftMultiscaleLevel: keepLeft } : {}),
        ...(keepRight !== undefined ? { rightMultiscaleLevel: keepRight } : {}),
      };
      return;
    }
    if ('multiscaleLevel' in current) {
      const { multiscaleLevel: prevLevel, ...rest } = current;
      const keepLevel = hasMultiscales && prevLevel !== undefined
        && (!nextOpt?.multiscaleLevels || prevLevel < nextOpt.multiscaleLevels.length) ? prevLevel : undefined;
      model.value = { ...rest, input: value, ...(keepLevel !== undefined ? { multiscaleLevel: keepLevel } : {}) } as ComputeOperation;
      return;
    }
    model.value = { ...current, input: value };
  },
});
const second = computed({
  get: () => model.value.kind === 'multiply' ? model.value.right : model.value.kind === 'mask' ? model.value.geometry : '',
  set: (value: string) => {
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
      model.value = {
        ...rest,
        right: value,
        ...(keepLeft !== undefined ? { leftMultiscaleLevel: keepLeft } : {}),
        ...(keepRight !== undefined ? { rightMultiscaleLevel: keepRight } : {}),
      };
    } else if (model.value.kind === 'mask') {
      model.value = { ...model.value, geometry: value };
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
    model.value = kind === 'mask' ? { kind, input, geometry: other, ...(keepLevel !== undefined ? { multiscaleLevel: keepLevel } : {}) }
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
    const parsed = value !== '' && /^\d+$/.test(value) ? Number(value) : undefined;
    const { multiscaleLevel: _prev, ...rest } = model.value;
    model.value = parsed !== undefined ? { ...rest, multiscaleLevel: parsed } as ComputeOperation : rest as ComputeOperation;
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
    const parsed = value !== '' && /^\d+$/.test(value) ? Number(value) : undefined;
    const { leftMultiscaleLevel: _prev, ...rest } = model.value;
    model.value = parsed !== undefined ? { ...rest, leftMultiscaleLevel: parsed } : rest;
  },
});
const rightMultiscaleLevel = computed({
  get: () => model.value.kind === 'multiply' && model.value.rightMultiscaleLevel !== undefined ? String(model.value.rightMultiscaleLevel) : '',
  set: (value: string) => {
    if (model.value.kind !== 'multiply') return;
    const parsed = value !== '' && /^\d+$/.test(value) ? Number(value) : undefined;
    const { rightMultiscaleLevel: _prev, ...rest } = model.value;
    model.value = parsed !== undefined ? { ...rest, rightMultiscaleLevel: parsed } : rest;
  },
});
const showSpatialCorrelation = computed(() => isSpatialReductionOperation(model.value)
  && !!(selectedInputOption.value?.hasUncertainty || selectedInputOption.value?.needsSpatialCorrelation || selectedInputOption.value?.pending || model.value.spatialCorrelation));
const spatialCorrelation = computed({
  get: () => isSpatialReductionOperation(model.value) ? (model.value.spatialCorrelation ?? '') : '',
  set: (value: string) => {
    if (!isSpatialReductionOperation(model.value)) return;
    const corr: CorrelationAssumption | undefined = value === 'independent' || value === 'correlated' ? value : undefined;
    const { spatialCorrelation: _prev, ...rest } = model.value;
    model.value = corr ? { ...rest, spatialCorrelation: corr } : rest;
  },
});
const trendStartDate = computed({
  get: () => isTrendOperation(model.value) ? (model.value.startDate ?? '') : '',
  set: (value: string) => {
    if (!isTrendOperation(model.value)) return;
    const trimmed = value.trim();
    const { startDate: _s, ...rest } = model.value;
    model.value = trimmed ? { ...rest, startDate: trimmed } : rest;
  },
});
const trendEndDate = computed({
  get: () => isTrendOperation(model.value) ? (model.value.endDate ?? '') : '',
  set: (value: string) => {
    if (!isTrendOperation(model.value)) return;
    const trimmed = value.trim();
    const { endDate: _e, ...rest } = model.value;
    model.value = trimmed ? { ...rest, endDate: trimmed } : rest;
  },
});
const trendObsNoise = computed({
  get: () => {
    if (!isTrendOperation(model.value)) return 'auto';
    if (model.value.fixedObsStd !== undefined) return 'fixed';
    return model.value.obsNoise ?? 'auto';
  },
  set: (value: string) => {
    if (!isTrendOperation(model.value) || !isTrendObsNoiseMode(value)) return;
    const { obsNoise: _o, fixedObsStd: currentFixed, ...rest } = model.value;
    if (value === 'fixed') {
      model.value = { ...rest, obsNoise: 'fixed', ...(currentFixed !== undefined ? { fixedObsStd: currentFixed } : {}) };
    } else if (value === 'auto') {
      model.value = rest;
    } else {
      model.value = { ...rest, obsNoise: value };
    }
  },
});
const dlmComponent = computed({
  get: () => isDlmTrendOperation(model.value) ? (model.value.component ?? 'level') : 'level',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value) || !isDlmTrendComponent(value)) return;
    const { component: _c, ...rest } = model.value;
    model.value = value === 'level' ? rest : { ...rest, component: value };
  },
});
const dlmHarmonics = computed({
  get: () => isDlmTrendOperation(model.value) ? String(model.value.harmonics ?? 2) : '2',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value)) return;
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < 0 || num > 32) return;
    const { harmonics: _h, component: currentComp, ...rest } = model.value;
    const keepComp = num === 0 && (currentComp === 'seasonal' || currentComp === 'level+seasonal') ? undefined : currentComp;
    model.value = {
      ...rest,
      ...(keepComp ? { component: keepComp } : {}),
      ...(num === 2 ? {} : { harmonics: num }),
    };
  },
});
const extraHarmonicCount = computed(() => {
  if (!isDlmTrendOperation(model.value)) return undefined;
  const h = model.value.harmonics;
  return h !== undefined && h > 3 ? h : undefined;
});
const dlmArOrder = computed({
  get: () => isDlmTrendOperation(model.value) ? String(model.value.arOrder ?? 1) : '1',
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value)) return;
    const num = Number(value);
    if (!Number.isSafeInteger(num) || num < 0 || num > 12) return;
    const { arOrder: _a, fixedArCoefficients: currentFixedAr, ...rest } = model.value;
    model.value = {
      ...rest,
      ...(num === 1 ? {} : { arOrder: num }),
      ...(num > 0 && currentFixedAr !== undefined ? { fixedArCoefficients: currentFixedAr } : {}),
    };
  },
});
const extraArCount = computed(() => {
  if (!isDlmTrendOperation(model.value)) return undefined;
  const a = model.value.arOrder;
  return a !== undefined && a > 2 ? a : undefined;
});
const dlmStateCount = computed(() => isDlmTrendOperation(model.value) ? expectedDlmStateCount(model.value) : 7);
const dlmEffectiveArOrder = computed(() => isDlmTrendOperation(model.value) ? (model.value.arOrder ?? 1) : 1);

const customGroupEditing = ref(false);
const dlmGroupingMode = computed({
  get: () => {
    if (!isDlmTrendOperation(model.value)) return 'tied';
    if (model.value.processStdGroups !== undefined || customGroupEditing.value) return 'custom';
    return model.value.seasonalProcessGrouping ?? 'tied';
  },
  set: (value: string) => {
    if (!isDlmTrendOperation(model.value)) return;
    const { seasonalProcessGrouping: _g, processStdGroups: _pg, ...rest } = model.value;
    if (value === 'custom') {
      customGroupEditing.value = true;
      const defaultGroups = Array.from({ length: dlmStateCount.value }, (_, idx) =>
        idx === 0 ? 0 : idx === 1 ? 1 : idx < dlmStateCount.value - dlmEffectiveArOrder.value ? 2 : 3 + (idx - (dlmStateCount.value - dlmEffectiveArOrder.value)));
      rawProcessGroupsText.value = defaultGroups.join(', ');
      model.value = { ...rest, processStdGroups: defaultGroups };
      return;
    }
    customGroupEditing.value = false;
    rawProcessGroupsText.value = '';
    if (value === 'tied' || !isDlmSeasonalProcessGrouping(value)) {
      model.value = rest;
    } else {
      model.value = { ...rest, seasonalProcessGrouping: value };
    }
  },
});

const rawPeriodText = ref('');
const rawForecastText = ref('');
const rawFixedObsText = ref('');
const rawProcessGroupsText = ref('');
const rawFixedProcessText = ref('');
const rawFixedArText = ref('');

watch(() => isDlmTrendOperation(model.value) ? model.value.periodDays : undefined, val => {
  if (val === undefined) {
    if (!Number.isNaN(Number(rawPeriodText.value)) || rawPeriodText.value === '') rawPeriodText.value = '';
  } else if (Number.isFinite(val)) {
    rawPeriodText.value = String(val);
  }
}, { immediate: true });

watch(() => isTrendOperation(model.value) ? model.value.forecastDays : undefined, val => {
  if (val === undefined || val === 0) {
    if (!Number.isNaN(Number(rawForecastText.value)) || rawForecastText.value === '' || rawForecastText.value === '0') rawForecastText.value = '';
  } else if (Number.isFinite(val)) {
    rawForecastText.value = String(val);
  }
}, { immediate: true });

watch(() => isTrendOperation(model.value) ? model.value.fixedObsStd : undefined, val => {
  if (val === undefined) {
    if (!Number.isNaN(Number(rawFixedObsText.value)) || rawFixedObsText.value === '') rawFixedObsText.value = '';
  } else if (Number.isFinite(val)) {
    rawFixedObsText.value = String(val);
  }
}, { immediate: true });

watch(() => isDlmTrendOperation(model.value) ? model.value.processStdGroups : undefined, val => {
  if (!val) {
    if (!customGroupEditing.value) rawProcessGroupsText.value = '';
  } else if (val.every(v => Number.isFinite(v) && v >= 0)) {
    const formatted = val.join(', ');
    if (rawProcessGroupsText.value.split(',').map(s => s.trim()).join(', ') !== formatted) {
      rawProcessGroupsText.value = formatted;
    }
  }
}, { immediate: true });

function formatFixedVector(val: number | readonly (number | null)[] | undefined): string {
  if (val === undefined) return '';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : rawFixedProcessText.value;
  return val.map(v => v === null ? '_' : String(v)).join(', ');
}

watch(() => isDlmTrendOperation(model.value) ? model.value.fixedProcessStd : undefined, val => {
  if (val === undefined) {
    if (rawFixedProcessText.value && !rawFixedProcessText.value.includes('invalid')) {
      const trimmed = rawFixedProcessText.value.trim();
      if (!trimmed || /^0(?:\s*,\s*(?:_|null))+$/i.test(trimmed) || !Number.isNaN(Number(trimmed))) rawFixedProcessText.value = '';
    }
  } else if (typeof val === 'number' ? Number.isFinite(val) : val.every(v => v === null || Number.isFinite(v))) {
    const next = formatFixedVector(val);
    if (rawFixedProcessText.value.split(',').map(s => s.trim() || '_').join(', ') !== next) {
      rawFixedProcessText.value = next;
    }
  }
}, { immediate: true });

watch(() => isDlmTrendOperation(model.value) ? model.value.fixedArCoefficients : undefined, val => {
  if (val === undefined) {
    const trimmed = rawFixedArText.value.trim();
    if (!trimmed || /^(?:_|null)(?:\s*,\s*(?:_|null))*$/i.test(trimmed) || !Number.isNaN(Number(trimmed))) rawFixedArText.value = '';
  } else if (typeof val === 'number' ? Number.isFinite(val) : val.every(v => v === null || Number.isFinite(v))) {
    const next = typeof val === 'number' ? String(val) : val.map(v => v === null ? '_' : String(v)).join(', ');
    if (rawFixedArText.value.split(',').map(s => s.trim() || '_').join(', ') !== next) {
      rawFixedArText.value = next;
    }
  }
}, { immediate: true });

function parseDecimalToken(token: string, allowNegative: boolean): number {
  const normalized = token.trim().replace(',', '.');
  const pattern = allowNegative ? /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i : /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
  return pattern.test(normalized) ? Number(normalized) : NaN;
}

function updateDlmPeriod(event: Event) {
  if (!isDlmTrendOperation(model.value)) return;
  const raw = (event.target as HTMLInputElement).value;
  rawPeriodText.value = raw;
  const trimmed = raw.trim();
  const { periodDays: _p, ...rest } = model.value;
  if (!trimmed) { model.value = rest; return; }
  model.value = { ...rest, periodDays: parseDecimalToken(trimmed, false) };
}

function updateTrendForecast(event: Event) {
  if (!isTrendOperation(model.value)) return;
  const raw = (event.target as HTMLInputElement).value;
  rawForecastText.value = raw;
  const trimmed = raw.trim();
  const { forecastDays: _f, ...rest } = model.value;
  if (!trimmed || trimmed === '0') { model.value = rest; return; }
  const parsed = /^\d+$/.test(trimmed) ? Number(trimmed) : NaN;
  model.value = { ...rest, forecastDays: parsed };
}

function updateTrendFixedObs(event: Event) {
  if (!isTrendOperation(model.value)) return;
  const raw = (event.target as HTMLInputElement).value;
  rawFixedObsText.value = raw;
  const trimmed = raw.trim();
  const { fixedObsStd: _fo, ...rest } = model.value;
  if (!trimmed) { model.value = { ...rest, obsNoise: 'fixed' }; return; }
  model.value = { ...rest, obsNoise: 'fixed', fixedObsStd: parseDecimalToken(trimmed, false) };
}

function updateDlmProcessGroups(event: Event) {
  if (!isDlmTrendOperation(model.value)) return;
  const raw = (event.target as HTMLInputElement).value;
  rawProcessGroupsText.value = raw;
  const { seasonalProcessGrouping: _sg, processStdGroups: _pg, ...rest } = model.value;
  const tokens = raw.split(',').map(s => s.trim());
  if (!raw.trim() || tokens.some(t => !/^\d+$/.test(t))) {
    model.value = { ...rest, processStdGroups: [-1] };
    return;
  }
  model.value = { ...rest, processStdGroups: tokens.map(Number) };
}

function updateDlmFixedProcess(event: Event) {
  if (!isDlmTrendOperation(model.value)) return;
  const raw = (event.target as HTMLInputElement).value;
  rawFixedProcessText.value = raw;
  const trimmed = raw.trim();
  const { fixedProcessStd: _fp, ...rest } = model.value;
  if (!trimmed) { model.value = rest; return; }
  if (!trimmed.includes(',')) {
    model.value = { ...rest, fixedProcessStd: parseDecimalToken(trimmed, false) };
    return;
  }
  const parsed = trimmed.split(',').map(item => {
    const tok = item.trim();
    if (tok === '' || tok === '_' || /^null$/i.test(tok)) return null;
    return parseDecimalToken(tok, false);
  });
  if (parsed.length === dlmStateCount.value && parsed[0] === 0 && parsed.slice(1).every(v => v === null)) {
    model.value = rest;
    return;
  }
  model.value = { ...rest, fixedProcessStd: parsed };
}

function updateDlmFixedAr(event: Event) {
  if (!isDlmTrendOperation(model.value)) return;
  const raw = (event.target as HTMLInputElement).value;
  rawFixedArText.value = raw;
  const trimmed = raw.trim();
  const { fixedArCoefficients: _fa, ...rest } = model.value;
  if (!trimmed) { model.value = rest; return; }
  if (!trimmed.includes(',')) {
    model.value = { ...rest, fixedArCoefficients: parseDecimalToken(trimmed, true) };
    return;
  }
  const parsed = trimmed.split(',').map(item => {
    const tok = item.trim();
    if (tok === '' || tok === '_' || /^null$/i.test(tok)) return null;
    return parseDecimalToken(tok, true);
  });
  if (parsed.every(v => v === null)) {
    model.value = rest;
    return;
  }
  model.value = { ...rest, fixedArCoefficients: parsed };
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
  const sourceId = (event.target as HTMLSelectElement).value;
  if (!sourceId) {
    const { fixedProcessStd: _fp, fixedArCoefficients: _fa, ...rest } = model.value;
    rawFixedProcessText.value = '';
    rawFixedArText.value = '';
    model.value = rest;
    return;
  }
  const cand = dlmTransferCandidates.value.find(c => c.id === sourceId);
  if (!cand) return;
  const { harmonics: _h, arOrder: _a, seasonalProcessGrouping: _sg, processStdGroups: _pg, fixedProcessStd: _fp, fixedArCoefficients: _fa, component: currentComp, ...rest } = model.value;
  customGroupEditing.value = false;
  rawProcessGroupsText.value = '';
  const keepComp = cand.harmonics === 0 && (currentComp === 'seasonal' || currentComp === 'level+seasonal') ? undefined : currentComp;
  const fmt = (v: number) => Number(v.toPrecision(6));
  const nextFixedProcess = cand.processStd.map(fmt);
  const nextFixedAr = cand.arOrder > 0 && cand.arCoefficients.length === cand.arOrder ? cand.arCoefficients.map(fmt) : undefined;
  rawFixedProcessText.value = nextFixedProcess.join(', ');
  rawFixedArText.value = nextFixedAr ? nextFixedAr.join(', ') : '';
  model.value = {
    ...rest,
    ...(keepComp ? { component: keepComp } : {}),
    ...(cand.harmonics === 2 ? {} : { harmonics: cand.harmonics }),
    ...(cand.arOrder === 1 ? {} : { arOrder: cand.arOrder }),
    fixedProcessStd: nextFixedProcess,
    ...(nextFixedAr ? { fixedArCoefficients: nextFixedAr.length === 1 ? nextFixedAr[0]! : nextFixedAr } : {}),
  };
}

const hasAdvancedDlmSettings = computed(() => {
  if (!isDlmTrendOperation(model.value)) return false;
  return model.value.seasonalProcessGrouping !== undefined
    || model.value.processStdGroups !== undefined
    || model.value.fixedProcessStd !== undefined
    || model.value.fixedArCoefficients !== undefined
    || customGroupEditing.value;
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
      <label v-if="dlmHarmonics !== '0'">{{ labels.dlmPeriodDays }}<input :value="rawPeriodText" data-dlm-period type="text" inputmode="decimal" :placeholder="labels.dlmPeriodAutoPlaceholder" @input="updateDlmPeriod" /></label>
      <label>{{ labels.dlmForecastDays }}<input :value="rawForecastText" data-dlm-forecast type="text" inputmode="numeric" placeholder="0" @input="updateTrendForecast" /></label>
      <label>{{ labels.trendObsNoise }}<select v-model="trendObsNoise" data-trend-obs-noise><option value="auto">{{ labels.trendObsNoiseAuto }}</option><option value="input">{{ labels.trendObsNoiseInput }}</option><option value="residuals">{{ labels.trendObsNoiseResiduals }}</option><option value="fixed">{{ labels.trendObsNoiseFixed ?? fallbackLabels.trendObsNoiseFixed }}</option></select></label>
      <label v-if="trendObsNoise === 'fixed'">{{ labels.trendFixedObsStd ?? fallbackLabels.trendFixedObsStd }}<input :value="rawFixedObsText" data-trend-fixed-obs type="text" inputmode="decimal" required @input="updateTrendFixedObs" /></label>
      <label>{{ labels.trendStartDate }}<input v-model="trendStartDate" data-trend-start type="text" inputmode="numeric" placeholder="YYYY-MM-DD" /></label>
      <label>{{ labels.trendEndDate }}<input v-model="trendEndDate" data-trend-end type="text" inputmode="numeric" placeholder="YYYY-MM-DD" /></label>
      <details class="dlm-advanced" data-dlm-advanced :open="hasAdvancedDlmSettings || undefined">
        <summary>{{ labels.dlmAdvancedParams ?? fallbackLabels.dlmAdvancedParams }}</summary>
        <div class="dlm-advanced-body">
          <label v-if="dlmTransferCandidates.length">{{ labels.dlmTransferFrom ?? fallbackLabels.dlmTransferFrom }}<select data-dlm-transfer value="" @change="applyTransferredDlmParams"><option value="">{{ labels.dlmTransferNone ?? fallbackLabels.dlmTransferNone }}</option><option v-for="cand in dlmTransferCandidates" :key="cand.id" :value="cand.id">{{ cand.title }}</option></select></label>
          <label>{{ labels.dlmProcessGrouping ?? fallbackLabels.dlmProcessGrouping }}<select v-model="dlmGroupingMode" data-dlm-grouping><option value="tied">{{ labels.dlmGroupingTied ?? fallbackLabels.dlmGroupingTied }}</option><option value="per-harmonic">{{ labels.dlmGroupingPerHarmonic ?? fallbackLabels.dlmGroupingPerHarmonic }}</option><option value="free">{{ labels.dlmGroupingFree ?? fallbackLabels.dlmGroupingFree }}</option><option value="custom">{{ labels.dlmGroupingCustom ?? fallbackLabels.dlmGroupingCustom }}</option></select></label>
          <label v-if="dlmGroupingMode === 'custom'">{{ formatLabel(labels.dlmProcessGroups ?? fallbackLabels.dlmProcessGroups!, { count: dlmStateCount }) }}<input :value="rawProcessGroupsText" data-dlm-process-groups type="text" placeholder="0, 1, 2, 2, 2, 2, 3" @input="updateDlmProcessGroups" /></label>
          <label>{{ formatLabel(labels.dlmFixedProcessStd ?? fallbackLabels.dlmFixedProcessStd!, { count: dlmStateCount }) }}<input :value="rawFixedProcessText" data-dlm-fixed-process type="text" :placeholder="`0${', _'.repeat(Math.max(1, dlmStateCount - 1))}`" @input="updateDlmFixedProcess" /></label>
          <label v-if="dlmEffectiveArOrder > 0">{{ formatLabel(labels.dlmFixedArCoeffs ?? fallbackLabels.dlmFixedArCoeffs!, { count: dlmEffectiveArOrder }) }}<input :value="rawFixedArText" data-dlm-fixed-ar type="text" placeholder="0.5" @input="updateDlmFixedAr" /></label>
        </div>
      </details>
      <p>{{ labels.dlmTrendHint }}</p>
    </template>
    <template v-if="model.kind === 'linear-trend'">
      <label>{{ labels.dlmForecastDays }}<input :value="rawForecastText" data-dlm-forecast type="text" inputmode="numeric" placeholder="0" @input="updateTrendForecast" /></label>
      <label>{{ labels.trendObsNoise }}<select v-model="trendObsNoise" data-trend-obs-noise><option value="auto">{{ labels.trendObsNoiseAuto }}</option><option value="input">{{ labels.trendObsNoiseInput }}</option><option value="residuals">{{ labels.trendObsNoiseResiduals }}</option><option value="fixed">{{ labels.trendObsNoiseFixed ?? fallbackLabels.trendObsNoiseFixed }}</option></select></label>
      <label v-if="trendObsNoise === 'fixed'">{{ labels.trendFixedObsStd ?? fallbackLabels.trendFixedObsStd }}<input :value="rawFixedObsText" data-trend-fixed-obs type="text" inputmode="decimal" required @input="updateTrendFixedObs" /></label>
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
.dlm-advanced { border: 1px solid var(--border); border-radius: 4px; padding: 0.45rem 0.55rem; background: var(--surface); }
.dlm-advanced summary { cursor: pointer; font-weight: 600; user-select: none; }
.dlm-advanced-body { display: grid; gap: 0.5rem; margin-top: 0.5rem; }
</style>

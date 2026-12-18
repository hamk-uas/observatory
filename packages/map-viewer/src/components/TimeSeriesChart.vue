<script setup lang="ts">
import LoadingDots from './LoadingDots.vue';
import { computed, inject, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, useId, watch } from 'vue';
import { CalendarCheck, Calculator, Camera, ChartNoAxesColumnIncreasing, ChevronLeft, ChevronRight, Download, Info, Map as MapIcon, Maximize2, Minimize2 } from '@lucide/vue';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { parseTimeStep } from '@observatory/data/temporal';
import type { ChartLayer, ChartLegendMoveTarget } from '../viewer/layers';
import { overlayItemHandleKey } from '../viewer/overlay-layout';
import { useFullscreenItem } from '../viewer/fullscreen-stack';
import { triggerBlobDownload } from '../download';
import type { SeriesClient } from '../viewer/series-client';
import type { ChartColumn, ChartDrawingMode, ChartFrame, ChartItemInfoContext, ChartLayerSpec, ChartSpec, ChartUncertaintyMode, ChartUncertaintySigma, ColumnColors, ProbeInterval, ProbeResult, SeriesDisplayOptions } from '../viewer/series-protocol';
import { columnColor, layerColor } from '../viewer/series-data';
import { exportChartSvg } from '../viewer/series-render';
import DescriptionText from './DescriptionText.vue';
import { clampRange, type TimeRange } from '../time-range';
import { formatUnit } from '../units';
import { formatAlignedQuantities, formatIntervalBounds, formatNumber, formatQuantity, formatScalarValue, formatUncertaintyComponent, uncertaintyCoverageFactor, type FormattedQuantity, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { useUncertaintyFormat } from '../viewer/context';
import { buildChartDescriptionGroups, markdownText, type MarkdownSource } from '../markdown';
import { defaultChartAggregationLevels, type ChartAggregationLevel } from '../viewer/chart-aggregation';
import { defaultChartAggregationLabels, defaultChartDrawingLabels, defaultChartLabels, formatLabel, type ChartAggregationLabels, type ChartDrawingLabels, type ChartLabels } from '../labels';
import { useBoundaryFeedback } from '../boundary-feedback';
import { useDarkTheme } from '../viewer/theme';
import RangeBoundaryFeedback from './RangeBoundaryFeedback.vue';
import './map-controls.css';

const HEIGHT = 260;
const props = withDefaults(defineProps<{ chartId?: string; chartTitle?: string; chartDescriptions?: readonly MarkdownSource[]; draggableSeries?: readonly string[]; highlightedIds?: readonly string[]; dropState?: 'compatible' | 'active' | 'incompatible'; client: SeriesClient; variable: ChunkVariable; series: readonly ChartLayer[]; bounds: TimeRange; mapTime?: number; rasterYears?: readonly number[]; loading?: boolean; loadingLabel?: string; locale?: string; uncertaintyFormat?: UncertaintyDisplayFormat; more?: string; less?: string; baseHref?: string; colors?: Record<string, number>; columnColors?: ColumnColors; aggregationLevels?: readonly ChartAggregationLevel[]; aggregationLabels?: ChartAggregationLabels; drawingLabels?: ChartDrawingLabels; notice?: string; fullDescription?: boolean; infoLabel?: string; labels?: ChartLabels }>(), { locale: 'en', loadingLabel: 'Loading...', labels: () => defaultChartLabels });
const emit = defineEmits<{ selectYear: [year: number]; selectTime: [time: number]; aggregationStep: [step: string | undefined]; hasUncertainty: [value: boolean]; minimumSpan: [span: number]; highlight: [ids: string[]]; 'legend-drag-start': [layerId: string]; 'legend-drag-hover': [target: ChartLegendMoveTarget | undefined]; 'legend-drag-end': [target: ChartLegendMoveTarget | undefined] }>();
const range = defineModel<TimeRange>('range', { required: true });
const cursorTime = defineModel<number | undefined>('cursorTime');
const drawingMode = defineModel<ChartDrawingMode>('drawingMode', { default: 'stepped-line' });
const uncertaintyMode = defineModel<ChartUncertaintyMode>('uncertaintyMode', { default: 'auto' });
const uncertaintySigma = defineModel<ChartUncertaintySigma | undefined>('uncertaintySigma');
const aggregationStep = defineModel<string | undefined>('aggregationStep');
const methodOverride = defineModel<'mean' | 'sum' | undefined>('aggregationMethod');
const seriesOptions = defineModel<Readonly<Record<string, SeriesDisplayOptions>>>('seriesOptions', { default: () => ({}) });
const drawingLabel = computed(() => (props.drawingLabels ?? defaultChartDrawingLabels)[drawingMode.value === 'columns' ? 'showSteppedLine' : 'showColumns']);
const displayedColumns = computed(() => frame.value?.drawingMode === 'columns');
const expanded = ref(true);
const contentId = useId();
const { fullscreen, isTop: isTopFullscreen } = useFullscreenItem(() => `series:${props.chartId || contentId}`);
const sectionRef = ref<HTMLElement>();
const fullscreenButton = ref<HTMLButtonElement>();
const overlayHandle = inject(overlayItemHandleKey, undefined);
const canDragChart = computed(() => !fullscreen.value && !!overlayHandle?.draggable.value);
const fullscreenLabel = computed(() => fullscreen.value
  ? (props.labels.exitFullscreen ?? defaultChartLabels.exitFullscreen!)
  : (props.labels.enterFullscreen ?? defaultChartLabels.enterFullscreen!));
const host = ref<HTMLDivElement>();
const width = ref(0);
const height = ref(HEIGHT);
const frame = shallowRef<ChartFrame>();
const renderPending = ref(false);
const probe = shallowRef<ProbeResult>();
const panning = ref(false);
const draggingMapTime = ref(false);
const pointerActive = ref(false);
let mapTimeDragPointer: number | undefined;
const { pulses: boundaryPulses, check: checkBoundary, reset: resetBoundary } = useBoundaryFeedback();
const dark = useDarkTheme();
const chart = props.client.chart();
let resize: ResizeObserver | undefined;
let pointerFrame = 0;
let pointerX = 0;
let pointerY = 0;
// The floating readout follows the pointer (or a focused column) in this chart only; the cursor time is shared.
const readout = ref<HTMLElement>();
const readoutAnchor = shallowRef<{ x: number; y: number }>();
const readoutPosition = ref({ left: '0px', top: '0px', visibility: 'hidden' as 'visible' | 'hidden' });
let dragged = false;
let pressedColumn: number | undefined;
let probeRevision = 0;
let disposed = false;
const pointers = new Map<number, { x: number; y: number }>();
let gesture: { range: TimeRange; x: number; distance: number; width: number; left: number } | undefined;

const tracks = computed(() => props.series);
const trackOptionsOf = (trackId: string): SeriesDisplayOptions => seriesOptions.value[trackId] ?? {};
const trackEffectiveDrawingMode = (track: { id: string }): ChartDrawingMode =>
  trackOptionsOf(track.id).drawingMode ?? drawingMode.value;
const trackColor = (track: { id: string; featureId?: string }) => layerColor(track.featureId || track.id, dark.value, props.colors);
const pointColor = (track: ChartLayer, value: number | null) =>
  columnColor(value, trackColor(track), trackEffectiveDrawingMode(track) === 'columns' ? props.columnColors : undefined);
const aggregationLevels = computed(() => props.aggregationLevels ?? defaultChartAggregationLevels);
function levelWithMethod(step: string | undefined, method?: 'mean' | 'sum') {
  const level = aggregationLevels.value.find(level => level.step === step);
  return level && method ? { ...level, method, unit: method === (level.method ?? 'mean') ? level.unit : undefined } : level;
}
function trackEffectiveLevel(track: ChartLayer, useDisplayed = false): ChartAggregationLevel | undefined {
  const opts = trackOptionsOf(track.id);
  const baseStep = useDisplayed ? frame.value?.aggregationStep : aggregationStep.value;
  const baseMethod = useDisplayed ? frame.value?.aggregationMethod : methodOverride.value;
  const step = opts.aggregationStep === 'native' ? undefined : (opts.aggregationStep ?? baseStep);
  if (!step) return undefined;
  return levelWithMethod(step, opts.aggregationMethod ?? baseMethod);
}
const rawUnit = (track: ChartLayer, level?: ChartAggregationLevel) => level?.unit ?? String(track.definition.metadata?.unit ?? track.definition.metadata?.units ?? '');
const trackUnit = (track: ChartLayer) => formatUnit(rawUnit(track, trackEffectiveLevel(track, true)));
const scaleKey = (track: ChartLayer, level?: ChartAggregationLevel) => rawUnit(track, level) || `unknown:${track.id}`;
const unitEntries = (useDisplayed = false) => [
  ...new Map(tracks.value.map(track => {
    const lvl = trackEffectiveLevel(track, useDisplayed);
    return [scaleKey(track, lvl), formatUnit(rawUnit(track, lvl))] as const;
  })).entries(),
];
const units = computed(() => unitEntries(true));
const unit = computed(() => units.value.map(([, label]) => label || props.labels.noUnit).join(' · '));
const trackBaseName = (track: ChartLayer): string => track.sourceTitle || track.featureId || track.variable || track.id;
const trackDisplayLabel = (track: ChartLayer): string => {
  const base = trackBaseName(track);
  if (tracks.value.length <= 1 || track.computed || base === track.variable) return base;
  return `${base}: ${track.variable}`;
};
const heading = computed(() => {
  if (tracks.value.length <= 1) return props.variable.name;
  if (props.chartTitle) return props.chartTitle;
  const standardName = props.variable.metadata?.['cf:standard_name'] ?? props.variable.metadata?.standard_name;
  return typeof standardName === 'string' && standardName.trim()
    ? standardName.trim()
    : [...new Set(tracks.value.map(track => track.variable))].join(', ');
});
const descriptionResolution = computed(() => {
  const allLabel = props.labels.allSeries ?? defaultChartLabels.allSeries ?? 'All series';
  const shared: MarkdownSource[] = [...(props.chartDescriptions ?? [])];
  const chartVarDesc = typeof props.variable.metadata?.description === 'string' ? props.variable.metadata.description.trim() : '';
  const isStandaloneSharedVar = chartVarDesc !== ''
    && tracks.value[0]?.definition !== props.variable
    && tracks.value.every(t => !t.definition.metadata?.description);
  if (isStandaloneSharedVar) {
    shared.push({ text: chartVarDesc, baseHref: props.baseHref, scope: 'all' });
  }
  const items = tracks.value.map(track => {
    const fallbackHref = track.baseHref ?? props.baseHref;
    const varDesc = !isStandaloneSharedVar && typeof track.definition.metadata?.description === 'string'
      ? track.definition.metadata.description.trim()
      : '';
    const itemSources: MarkdownSource[] = [
      ...(varDesc ? [{ text: varDesc, baseHref: fallbackHref }] : []),
      ...(track.descriptions ?? []).map(source => source.baseHref || !fallbackHref ? source : { ...source, baseHref: fallbackHref }),
    ];
    return {
      id: track.id,
      label: trackDisplayLabel(track),
      color: trackColor(track),
      sources: itemSources,
    };
  });
  return buildChartDescriptionGroups(items, shared, allLabel);
});
const allPlainDescriptionTexts = computed(() => descriptionResolution.value.labeled
  ? descriptionResolution.value.groups.flatMap(g => g.sources.map(s => s.text))
  : descriptionResolution.value.flatSources.map(s => s.text));
const title = computed(() => markdownText(allPlainDescriptionTexts.value.join('\n\n') || heading.value));
const activeUncertaintyFormat = useUncertaintyFormat(() => props.uncertaintyFormat);
const effectiveChartSigma = computed<ChartUncertaintySigma>(() =>
  uncertaintySigma.value ?? (uncertaintyCoverageFactor(activeUncertaintyFormat.value) === 2 ? '2' : '1'),
);
const standardUncertaintyLabel = computed(() => props.labels.standardUncertaintyLabel ?? defaultChartLabels.standardUncertaintyLabel!);
const expandedUncertaintyLabel = computed(() => props.labels.expandedUncertaintyLabel ?? defaultChartLabels.expandedUncertaintyLabel!);
const date = computed(() => new Intl.DateTimeFormat(props.locale, { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }));
const samples = computed(() => frame.value?.samples ?? 0);
const effectiveUncertaintyMode = computed<'band' | 'bars' | 'hidden'>(() =>
  uncertaintyMode.value === 'auto'
    ? (frame.value?.uncertaintyMode ?? (drawingMode.value === 'columns' ? 'bars' : 'band'))
    : uncertaintyMode.value,
);
const hasSigmaUncertainty = computed(() => frame.value?.hasSigmaUncertainty ?? !!frame.value?.hasUncertainty);
const uncertaintyDisplayLabel = computed(() => props.labels.uncertaintyDisplay ?? defaultChartLabels.uncertaintyDisplay!);
const uncertaintyCoverageLabel = computed(() => props.labels.uncertaintyCoverage ?? defaultChartLabels.uncertaintyCoverage!);
const uncertaintyBandOptionLabel = computed(() => {
  if (!hasSigmaUncertainty.value) return props.labels.uncertaintyBandInterval ?? defaultChartLabels.uncertaintyBandInterval!;
  if (effectiveChartSigma.value === '2') return props.labels.uncertaintyBandExpanded ?? defaultChartLabels.uncertaintyBandExpanded!;
  if (effectiveChartSigma.value === '1+2') return props.labels.uncertaintyBandDual ?? defaultChartLabels.uncertaintyBandDual!;
  return props.labels.uncertaintyBand ?? defaultChartLabels.uncertaintyBand!;
});
const uncertaintyBarsOptionLabel = computed(() => {
  if (!hasSigmaUncertainty.value) return props.labels.uncertaintyBarsInterval ?? defaultChartLabels.uncertaintyBarsInterval!;
  if (effectiveChartSigma.value === '2') return props.labels.uncertaintyBarsExpanded ?? defaultChartLabels.uncertaintyBarsExpanded!;
  if (effectiveChartSigma.value === '1+2') return props.labels.uncertaintyBarsDual ?? defaultChartLabels.uncertaintyBarsDual!;
  return props.labels.uncertaintyBars ?? defaultChartLabels.uncertaintyBars!;
});
const uncertaintyModeLabel = computed(() => {
  switch (uncertaintyMode.value) {
    case 'band': return uncertaintyBandOptionLabel.value;
    case 'bars': return uncertaintyBarsOptionLabel.value;
    case 'hidden': return props.labels.uncertaintyHidden ?? defaultChartLabels.uncertaintyHidden!;
    default: return props.labels.uncertaintyAuto ?? defaultChartLabels.uncertaintyAuto!;
  }
});
function onSigmaChange(event: Event) {
  const val = (event.target as HTMLSelectElement).value;
  if (val === '1' || val === '2' || val === '1+2') uncertaintySigma.value = val;
}
const trackEffectiveSigma = (track: ChartLayer): ChartUncertaintySigma =>
  trackOptionsOf(track.id).uncertaintySigma ?? effectiveChartSigma.value;
function trackReadoutFormat(track: ChartLayer): UncertaintyDisplayFormat {
  const sigma = trackEffectiveSigma(track);
  if (sigma === '2') return 'expanded-2sigma';
  return activeUncertaintyFormat.value === 'expanded-2sigma' ? 'plus-minus-1sigma' : activeUncertaintyFormat.value;
}
function formatSeriesQuantity(value: number | null, uncertainty: number | null | undefined, track: ChartLayer): FormattedQuantity {
  const rawPdf = track.definition.metadata?.pdf_shape;
  return formatQuantity(value, {
    locale: props.locale,
    unit: trackUnit(track),
    uncertainty,
    uncertaintyFormat: trackReadoutFormat(track),
    pdfShape: typeof rawPdf === 'string' ? rawPdf : undefined,
  });
}
function formatDualExpandedDetail(uncertainty: number | null | undefined, track: ChartLayer): string | undefined {
  if (trackEffectiveSigma(track) !== '1+2' || uncertainty == null || !Number.isFinite(uncertainty)) return undefined;
  return formatUncertaintyComponent(uncertainty, {
    locale: props.locale,
    unit: trackUnit(track),
    uncertaintyFormat: 'expanded-2sigma',
  });
}
function formatSeriesComponent(value: number | null, track: ChartLayer): string {
  return formatUncertaintyComponent(value, {
    locale: props.locale,
    unit: trackUnit(track),
    uncertaintyFormat: trackReadoutFormat(track),
  });
}
function formatProbeIntervalLabel(interval: ProbeInterval): string {
  if (interval.label) return interval.label;
  if (interval.coverage !== undefined && Number.isFinite(interval.coverage) && interval.coverage > 0 && interval.coverage < 1) {
    const coverage = new Intl.NumberFormat(props.locale, { style: 'percent', maximumFractionDigits: 1 }).format(interval.coverage);
    return formatLabel(props.labels.uncertaintyCoverageIntervalLabel ?? defaultChartLabels.uncertaintyCoverageIntervalLabel!, { coverage });
  }
  return props.labels.uncertaintyIntervalLabel ?? defaultChartLabels.uncertaintyIntervalLabel!;
}
function formatProbeIntervalBounds(interval: ProbeInterval, track: ChartLayer): string {
  return formatIntervalBounds(interval.lower, interval.upper, {
    locale: props.locale,
    unit: trackUnit(track),
  });
}
function formatQualityValue(value: number | null): string {
  return value == null ? '—' : formatScalarValue(value, props.locale, 6);
}
const hasUncertainty = computed(() => !!frame.value?.hasUncertainty);
watch(hasUncertainty, value => emit('hasUncertainty', value), { immediate: true });
const missingCorrelationTrack = computed(() => {
  const missingId = frame.value?.missingTemporalCorrelationLayers?.[0];
  return missingId ? tracks.value.find(track => track.id === missingId) : undefined;
});
const correlationPromptMessage = computed(() => frame.value?.needsTemporalCorrelationPrompt
  ? (aggregationLabels.value.correlationRequired ?? defaultChartAggregationLabels.correlationRequired!)
  : '');
const uncertaintyNotes = computed(() => {
  const meta = frame.value?.uncertaintyMetadata;
  if (!meta) return [];
  const items: string[] = [];
  const parts: string[] = [];
  for (const s of meta.spaceAssumptions ?? []) {
    parts.push((s === 'independent' ? props.labels.uncertaintySpaceIndependent : props.labels.uncertaintySpaceCorrelated)
      ?? (s === 'independent' ? defaultChartLabels.uncertaintySpaceIndependent! : defaultChartLabels.uncertaintySpaceCorrelated!));
  }
  for (const t of meta.timeAssumptions ?? []) {
    parts.push((t === 'independent' ? props.labels.uncertaintyTimeIndependent : props.labels.uncertaintyTimeCorrelated)
      ?? (t === 'independent' ? defaultChartLabels.uncertaintyTimeIndependent! : defaultChartLabels.uncertaintyTimeCorrelated!));
  }
  if (parts.length) {
    items.push(formatLabel(props.labels.uncertaintyAssumptions ?? defaultChartLabels.uncertaintyAssumptions!, { assumptions: parts.join(', ') }));
  }
  if (meta.uncharacterised?.length) {
    items.push(formatLabel(props.labels.uncertaintyPartial ?? defaultChartLabels.uncertaintyPartial!, { variables: meta.uncharacterised.join(', ') }));
  }
  return items;
});
const aggregationSelection = computed({
  get: () => aggregationStep.value ?? '',
  set: (value: string) => { aggregationStep.value = value || undefined; },
});
const selectedLevel = computed(() => levelWithMethod(aggregationStep.value, methodOverride.value));
const aggregationMethod = computed({
  get: () => selectedLevel.value?.method ?? methodOverride.value ?? 'mean',
  set: (value: 'mean' | 'sum') => { methodOverride.value = value; },
});
const aggregationLabels = computed(() => props.aggregationLabels ?? defaultChartAggregationLabels);
const aggregationMethodLabel = (level?: ChartAggregationLevel) => (methodOverride.value ?? level?.method) === 'sum'
  ? aggregationLabels.value.sum ?? defaultChartAggregationLabels.sum : aggregationLabels.value.mean;
const availableLevels = computed(() => aggregationLevels.value.filter(level => frame.value?.availableAggregationSteps?.includes(level.step)));
const aggregationLabel = computed(() => aggregationStep.value
  ? `${aggregationMethodLabel(selectedLevel.value)}: ${selectedLevel.value?.label ?? aggregationStep.value}`
  : aggregationLabels.value.native);
const aggregationSymbol = computed(() => {
  if (!aggregationStep.value) return '';
  const { unit, count } = parseTimeStep(aggregationStep.value);
  const symbol = { year: 'Y', month: 'M', day: 'D', hour: 'h', minute: 'min', second: 's', millisecond: 'ms' }[unit];
  return `${count === 1 && ['year', 'month', 'day'].includes(unit) ? '' : count}${symbol}`;
});
watch(aggregationLevels, levels => {
  if (aggregationStep.value && !levels.some(level => level.step === aggregationStep.value)) aggregationStep.value = undefined;
});
// Hosts extend computed requests to whole periods of the selected aggregation.
watch(aggregationStep, step => emit('aggregationStep', step));
const contentSpec = computed<Omit<ChartSpec, 'width' | 'height' | 'range'>>(() => ({
  locale: props.locale,
  columnColors: props.columnColors,
  drawingMode: drawingMode.value,
  ...(uncertaintyMode.value !== 'auto' ? { uncertaintyMode: uncertaintyMode.value } : {}),
  uncertaintySigma: effectiveChartSigma.value,
  ...(effectiveChartSigma.value === '2' ? { uncertaintyCoverageFactor: 2 as const } : {}),
  aggregationSteps: aggregationLevels.value.map(level => level.step),
  aggregationStep: aggregationStep.value,
  aggregationMethod: selectedLevel.value?.method,
  aggregationPartial: selectedLevel.value?.partial,
  layers: tracks.value.map((track): ChartLayerSpec => {
    const opts = trackOptionsOf(track.id);
    const lvl = trackEffectiveLevel(track, false);
    return {
      id: track.id,
      source: track.source,
      variable: track.variable,
      color: trackColor(track),
      scale: scaleKey(track, lvl),
      title: track.sourceTitle,
      ...(opts.drawingMode ? { drawingMode: opts.drawingMode } : {}),
      ...(opts.uncertaintyMode ? { uncertaintyMode: opts.uncertaintyMode } : {}),
      ...(opts.uncertaintySigma ? { uncertaintySigma: opts.uncertaintySigma } : {}),
      ...(opts.aggregationStep !== undefined ? { aggregationStep: opts.aggregationStep === 'native' ? null : opts.aggregationStep } : {}),
      ...(opts.aggregationMethod ? { aggregationMethod: opts.aggregationMethod } : {}),
      ...(opts.temporalCorrelation ? { temporalCorrelation: opts.temporalCorrelation } : {}),
    };
  }),
  scales: unitEntries(false).map(([key, label]) => ({ key, label: label || props.labels.unknownUnit })),
}));
const contentKey = computed(() => JSON.stringify(contentSpec.value));
const plotWidth = computed(() => Math.max(240, width.value));
const plotHeight = computed(() => fullscreen.value ? Math.max(220, height.value) : HEIGHT);
// Unchanged charts are not re-rendered when sibling layers change. Only content changes show the loading dots; zooming
// and panning keep showing the latest frame until the next one arrives.
let lastContent = '';
watch([contentKey, plotWidth, plotHeight, () => range.value[0], () => range.value[1]], ([content, currentWidth, currentHeight, start, end]) => {
  if (content !== lastContent) { lastContent = content; renderPending.value = true; }
  probeRevision++; probe.value = undefined;
  chart.update({ width: currentWidth, height: currentHeight, range: [start, end], ...contentSpec.value });
}, { immediate: true });
// The zoom limit follows the displayed samples, so it is re-estimated when the series or aggregation change.
watch(() => JSON.stringify([contentSpec.value.layers.map(layer => [layer.source, layer.variable]), contentSpec.value.aggregationStep]), () => { finestSpacing.value = Infinity; });

const active = computed(() => {
  const result = probe.value;
  if (result?.time === undefined) return undefined;
  return { time: result.time, series: tracks.value.map(track => result.layers.find(layer => layer.id === track.id) ?? { id: track.id, value: null, quality: {} }) };
});
const xOf = (time: number) => {
  const { plot, range: shown } = frame.value!;
  return plot.left + (time - shown[0]) / (shown[1] - shown[0]) * plot.width;
};
function columnSelected(column: ChartColumn): boolean {
  const time = props.mapTime ?? cursorTime.value;
  if (time === undefined) return false;
  if (!column.interval) return column.time === time;
  if (column.interval[0] <= time && time < column.interval[1]) return true;
  // A nominal start can precede effective coverage; interval ends remain exclusive.
  return column.time === time && time < column.interval[0] && !frame.value?.columns?.some(candidate =>
    candidate.interval && candidate.interval[0] <= time && time < candidate.interval[1]);
}
const columnTargets = computed(() => {
  if (!frame.value?.columns?.length) return [];
  const { plot } = frame.value;
  const trackById = new Map(tracks.value.map(track => [track.id, track]));
  const byTime = new Map<number, ChartColumn[]>();
  for (const column of frame.value.columns) {
    if (!trackById.has(column.layer)) continue;
    let group = byTime.get(column.time);
    if (!group) { group = []; byTime.set(column.time, group); }
    group.push(column);
  }
  const rasterYears = props.rasterYears ? new Set(props.rasterYears) : undefined;
  return [...byTime.entries()].sort((left, right) => left[0] - right[0]).map(([time, columns]) => {
    const year = new Date(time).getUTCFullYear();
    const previous = new Date(time); previous.setUTCFullYear(year - 1);
    const next = new Date(time); next.setUTCFullYear(year + 1);
    const bounded = columns.some(column => column.interval);
    const left = bounded ? Math.min(...columns.map(column => column.x)) : Math.max(plot.left, xOf((previous.getTime() + time) / 2));
    const right = bounded ? Math.max(...columns.map(column => column.x + column.width)) : Math.min(plot.left + plot.width, xOf((next.getTime() + time) / 2));
    const label = columns.map(column => {
      const track = trackById.get(column.layer)!;
      return `${tracks.value.length > 1 ? `${trackDisplayLabel(track)}: ` : ''}${formatScalarValue(column.value, props.locale, 6)} ${trackUnit(track)}`;
    }).join(', ');
    const disabled = rasterYears !== undefined && !rasterYears.has(year);
    const stamp = bounded && props.rasterYears === undefined ? new Date(time).toISOString() : year;
    return { time, year, selected: columns.some(columnSelected),
      x: left, width: Math.max(0, right - left), disabled, label: `${stamp}: ${label}${disabled ? ' (no raster coverage)' : ''}` };
  });
});
function selectColumn(time: number) {
  const target = columnTargets.value.find(target => target.time === time);
  if (!target || target.disabled) return;
  cursorTime.value = time;
  emit('selectTime', time);
  if (props.rasterYears !== undefined) emit('selectYear', target.year);
}
function selectInstant(instant: number) {
  const year = new Date(instant).getUTCFullYear();
  if (props.rasterYears !== undefined && !props.rasterYears.includes(year)) return;
  cursorTime.value = instant;
  emit('selectTime', instant);
  if (props.rasterYears !== undefined) emit('selectYear', year);
}
function clickColumn(time: number) {
  if (!dragged) selectColumn(time);
  dragged = false;
  pressedColumn = undefined;
}
function clickPlot(event: MouseEvent) {
  if (dragged) { dragged = false; pressedColumn = undefined; return; }
  if (pressedColumn !== undefined) {
    const time = pressedColumn;
    pressedColumn = undefined;
    selectColumn(time);
    return;
  }
  if (!frame.value || !host.value) return;
  const { plot } = frame.value;
  const localX = event.clientX - host.value.getBoundingClientRect().left;
  const targetEl = event.target as Element | null;
  const onPlotHit = targetEl?.classList?.contains('hit') || targetEl?.classList?.contains('annual-target');
  if (!onPlotHit && (localX < plot.left || localX > plot.left + plot.width)) return;
  if (columnTargets.value.length) {
    let nearest: typeof columnTargets.value[number] | undefined;
    let bestDist = Infinity;
    for (const candidate of columnTargets.value) {
      const dist = Math.max(candidate.x - localX, 0, localX - (candidate.x + candidate.width));
      const tolerance = candidate.width < 4 ? 2 : 0;
      if (dist <= tolerance && dist < bestDist) {
        nearest = candidate;
        bestDist = dist;
      }
    }
    if (nearest) {
      selectColumn(nearest.time);
      return;
    }
  }
  if (active.value?.time !== undefined && Math.abs(xOf(active.value.time) - localX) <= 6) {
    selectInstant(active.value.time);
    return;
  }
  const instant = timeOf(event.clientX);
  if (instant !== undefined) selectInstant(instant);
}
function navigateColumn(event: KeyboardEvent, time: number) {
  const available = columnTargets.value.filter(target => !target.disabled);
  const index = available.findIndex(target => target.time === time);
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? available.length - 1
    : event.key === 'ArrowLeft' ? Math.max(0, index - 1) : event.key === 'ArrowRight' ? Math.min(available.length - 1, index + 1) : undefined;
  if (next === undefined || !available[next]) return;
  event.preventDefault();
  selectColumn(available[next].time);
  host.value?.querySelector<SVGElement>(`[data-column-time="${available[next].time}"]`)?.focus();
}
const cursorX = computed(() => {
  const instant = active.value?.time ?? cursorTime.value;
  if (!frame.value || instant === undefined || instant < frame.value.range[0] || instant > frame.value.range[1]) return undefined;
  return xOf(instant);
});
const mapTimeX = computed(() => {
  const instant = props.mapTime;
  if (!frame.value || instant === undefined || !Number.isFinite(instant)) return undefined;
  return xOf(Math.max(frame.value.range[0], Math.min(frame.value.range[1], instant)));
});
const mapTimeOutside = computed(() => !frame.value || props.mapTime === undefined ? 0 : props.mapTime < frame.value.range[0] ? -1 : props.mapTime >= frame.value.range[1] ? 1 : 0);
// Charts may include projections, so the current date is marked; refreshed hourly for long-open pages.
const now = ref(Date.now());
const nowTimer = setInterval(() => { now.value = Date.now(); }, 3_600_000);
const todayX = computed(() => !frame.value || now.value < frame.value.range[0] || now.value >= frame.value.range[1] ? undefined : xOf(now.value));
const todayLabel = computed(() => new Intl.DateTimeFormat(props.locale, { dateStyle: 'medium' }).format(now.value));
const mapDate = computed(() => props.mapTime === undefined ? '' : new Intl.DateTimeFormat(props.locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(props.mapTime));
const loadingPosition = computed(() => {
  const plot = frame.value?.plot;
  return plot ? { left: `${plot.left + plot.width / 2}px`, top: `${plot.top + plot.height / 2}px` } : { left: '50%', top: '50%' };
});

function timeOf(clientX: number): number | undefined {
  if (!frame.value || !host.value) return;
  const { plot, range: shown } = frame.value;
  const offset = (clientX - host.value.getBoundingClientRect().left - plot.left) / plot.width;
  return Math.round(shown[0] + Math.min(1, Math.max(0, offset)) * (shown[1] - shown[0]));
}
function resetZoom() {
  range.value = props.bounds;
}
// Zooming in stops at two of the finest displayed sample intervals seen (1/1000 of the full range before data arrives),
// so the range cannot collapse towards zero, from which zooming back out takes many gestures.
// Hosts receive it (minimumSpan event) so other range controls, such as the Time control's handles, stop there too.
// Each legend item has its own ⓘ button opening the host's information panel (info slot) for that specific series.
const inspectedTrackId = ref<string>();
const inspectedTrack = computed(() => tracks.value.find(track => track.id === inspectedTrackId.value));
watch(inspectedTrack, track => { if (!track) inspectedTrackId.value = undefined; });
const infoOpen = computed(() => inspectedTrackId.value !== undefined && !!inspectedTrack.value);
const infoAnchor = shallowRef<HTMLButtonElement>();
function toggleTrackInfo(trackId: string, event?: MouseEvent) {
  if (inspectedTrackId.value === trackId) {
    inspectedTrackId.value = undefined;
    return;
  }
  const legendBtn = sectionRef.value?.querySelector<HTMLButtonElement>(`[data-legend-layer-id="${CSS.escape(trackId)}"] .legend-info-button`);
  infoAnchor.value = (event?.currentTarget as HTMLButtonElement | null) ?? legendBtn ?? undefined;
  inspectedTrackId.value = trackId;
}
function closeInfo() { inspectedTrackId.value = undefined; infoAnchor.value?.focus(); }
const trackInfoLabel = (track: ChartLayer) => {
  const base = props.infoLabel ?? 'Layer information';
  return tracks.value.length > 1 ? `${base}: ${trackDisplayLabel(track)}` : base;
};
const inspectedChartItemContext = computed<ChartItemInfoContext | undefined>(() => {
  const track = inspectedTrack.value;
  if (!track) return undefined;
  const hasTrackSigmaUnc = Boolean(
    frame.value?.layerHasSigmaUncertainty?.[track.id]
    ?? (frame.value?.hasSigmaUncertainty ?? (
      frame.value?.layerNeedsTemporalCorrelation?.[track.id]
      || track.definition.related?.some(r => ['standard_error', 'random_uncertainty', 'systematic_uncertainty'].includes(r.relation))
    )),
  );
  const hasTrackUnc = Boolean(
    hasTrackSigmaUnc
    || frame.value?.hasUncertainty
    || track.definition.related?.some(r => ['lower_bound', 'upper_bound'].includes(r.relation)),
  );
  return {
    options: trackOptionsOf(track.id),
    chartDrawingMode: drawingMode.value,
    chartUncertaintyMode: uncertaintyMode.value,
    chartUncertaintySigma: effectiveChartSigma.value,
    chartAggregationStep: aggregationStep.value,
    chartAggregationMethod: selectedLevel.value?.method ?? methodOverride.value,
    aggregationLevels: aggregationLevels.value,
    availableAggregationSteps: frame.value?.layerAvailableAggregationSteps?.[track.id] ?? frame.value?.availableAggregationSteps,
    hasUncertainty: hasTrackUnc,
    hasSigmaUncertainty: hasTrackSigmaUnc,
    needsTemporalCorrelation: Boolean(frame.value?.layerNeedsTemporalCorrelation?.[track.id]),
    missingTemporalCorrelation: Boolean(frame.value?.missingTemporalCorrelationLayers?.includes(track.id)),
  };
});
function updateInspectedTrackOptions(next: SeriesDisplayOptions) {
  const track = inspectedTrack.value;
  if (!track) return;
  const copy: Record<string, SeriesDisplayOptions> = { ...seriesOptions.value };
  if (Object.keys(next).length) copy[track.id] = next;
  else delete copy[track.id];
  seriesOptions.value = copy;
}

// Hovering a legend item (or matching Layers row) highlights its rendered series in the plot and on the map.
const hoveredLegendId = ref<string>();
const draggingLegendId = ref<string>();
watch(hoveredLegendId, id => emit('highlight', id ? [id] : []));
const highlightedSeriesIds = computed<ReadonlySet<string>>(() => {
  if (draggingLegendId.value) return new Set([draggingLegendId.value]);
  if (hoveredLegendId.value) return new Set([hoveredLegendId.value]);
  const external = (props.highlightedIds ?? []).filter(id => tracks.value.some(track => track.id === id));
  return new Set(external);
});
function syncPlotHighlight() {
  const root = host.value;
  if (!root) return;
  const targets = highlightedSeriesIds.value;
  const hasTarget = targets.size > 0;
  const multi = tracks.value.length > 1;
  for (const el of root.querySelectorAll<SVGElement>('[data-series-layer]')) {
    const id = el.getAttribute('data-series-layer') ?? '';
    const isHit = hasTarget && targets.has(id);
    el.classList.toggle('is-series-highlighted', isHit);
    el.classList.toggle('is-series-dimmed', hasTarget && multi && !isHit);
  }
}
watch([highlightedSeriesIds, frame, () => tracks.value.length], () => { void nextTick(syncPlotHighlight); }, { flush: 'post' });
function onLegendFocusOut(trackId: string, event: FocusEvent) {
  const item = event.currentTarget as HTMLElement | null;
  if (item && event.relatedTarget instanceof Node && item.contains(event.relatedTarget)) return;
  if (hoveredLegendId.value === trackId) hoveredLegendId.value = undefined;
}

// Legend item pointer drag-and-drop (reordering drawing order within a chart, combining across same-unit charts, or splitting).
const legendHoverTarget = shallowRef<ChartLegendMoveTarget>();
let legendDragOrigin: { pointerId: number; x: number; y: number; layerId: string; element: HTMLElement; started: boolean } | undefined;
const isSeriesDraggable = (layerId: string) => props.draggableSeries?.includes(layerId) ?? false;
const isLegendDropBefore = (trackId: string) =>
  !!legendHoverTarget.value
  && legendHoverTarget.value.kind === 'chart'
  && legendHoverTarget.value.chartId === props.chartId
  && legendHoverTarget.value.beforeLayerId === trackId
  && legendDragOrigin?.layerId !== trackId;
const isLegendDropAfter = (trackId: string) =>
  !!legendHoverTarget.value
  && legendHoverTarget.value.kind === 'chart'
  && legendHoverTarget.value.chartId === props.chartId
  && legendHoverTarget.value.afterLayerId === trackId
  && legendDragOrigin?.layerId !== trackId;

function resolveLegendDropTarget(clientX: number, clientY: number): ChartLegendMoveTarget | undefined {
  const hit = document.elementFromPoint?.(clientX, clientY);
  if (!hit) return undefined;
  const splitEl = hit.closest<HTMLElement>('[data-chart-drop-new]');
  if (splitEl) {
    return { kind: 'new', afterChartId: splitEl.dataset.chartDropNew || props.chartId };
  }
  const chartEl = hit.closest<HTMLElement>('[data-chart-id]');
  if (!chartEl?.dataset.chartId) return undefined;
  const chartId = chartEl.dataset.chartId;
  const legendEl = hit.closest<HTMLElement>('[data-legend-layer-id]');
  const targetId = legendEl?.dataset.legendLayerId;
  if (!legendEl || !targetId) {
    return { kind: 'chart', chartId };
  }
  const movingId = legendDragOrigin?.layerId;
  if (targetId === movingId) {
    return { kind: 'chart', chartId, beforeLayerId: targetId };
  }
  const rect = legendEl.getBoundingClientRect();
  let after = false;
  if (rect.width > 0) {
    after = clientX >= rect.left + rect.width / 2;
  } else if (chartId === props.chartId && movingId) {
    const fromIdx = tracks.value.findIndex(t => t.id === movingId);
    const toIdx = tracks.value.findIndex(t => t.id === targetId);
    after = fromIdx >= 0 && toIdx > fromIdx;
  }
  return after
    ? { kind: 'chart', chartId, afterLayerId: targetId }
    : { kind: 'chart', chartId, beforeLayerId: targetId };
}
function startLegendDrag(track: ChartLayer, event: PointerEvent) {
  if (!isSeriesDraggable(track.id) || event.button !== 0 || (event.target as Element).closest('button, a')) return;
  const element = event.currentTarget as HTMLElement;
  legendDragOrigin = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, layerId: track.id, element, started: false };
  element.setPointerCapture?.(event.pointerId);
}
function moveLegendDrag(event: PointerEvent) {
  if (!legendDragOrigin || event.pointerId !== legendDragOrigin.pointerId) return;
  if (!legendDragOrigin.started) {
    if (Math.hypot(event.clientX - legendDragOrigin.x, event.clientY - legendDragOrigin.y) < 4) return;
    legendDragOrigin.started = true;
    draggingLegendId.value = legendDragOrigin.layerId;
    document.documentElement.classList.add('observatory-grabbing');
    emit('legend-drag-start', legendDragOrigin.layerId);
  }
  const nextTarget = resolveLegendDropTarget(event.clientX, event.clientY);
  legendHoverTarget.value = nextTarget;
  emit('legend-drag-hover', nextTarget);
}
function finishLegendDrag(event: PointerEvent, cancel = false) {
  if (!legendDragOrigin || event.pointerId !== legendDragOrigin.pointerId) return;
  const { element, pointerId, started } = legendDragOrigin;
  if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
  const finalTarget = !cancel && started ? resolveLegendDropTarget(event.clientX, event.clientY) ?? legendHoverTarget.value : undefined;
  legendDragOrigin = undefined;
  draggingLegendId.value = undefined;
  legendHoverTarget.value = undefined;
  if (started) {
    document.documentElement.classList.remove('observatory-grabbing');
    emit('legend-drag-end', finalTarget);
  }
}
function keyLegendItem(track: ChartLayer, event: KeyboardEvent) {
  if (event.key === 'Escape' && legendDragOrigin?.started) {
    event.stopPropagation();
    const { element, pointerId } = legendDragOrigin;
    if (element.hasPointerCapture?.(pointerId)) element.releasePointerCapture(pointerId);
    legendDragOrigin = undefined;
    draggingLegendId.value = undefined;
    legendHoverTarget.value = undefined;
    document.documentElement.classList.remove('observatory-grabbing');
    emit('legend-drag-end', undefined);
    return;
  }
  if (event.target !== event.currentTarget || !props.chartId || tracks.value.length <= 1 || !isSeriesDraggable(track.id)) return;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const idx = tracks.value.findIndex(t => t.id === track.id);
  if (idx < 0) return;
  const neighbor = tracks.value[idx + (event.key === 'ArrowLeft' ? -1 : 1)];
  if (!neighbor) return;
  event.preventDefault();
  emit('legend-drag-start', track.id);
  emit('legend-drag-end', event.key === 'ArrowLeft'
    ? { kind: 'chart', chartId: props.chartId, beforeLayerId: neighbor.id }
    : { kind: 'chart', chartId: props.chartId, afterLayerId: neighbor.id });
  void nextTick(() => {
    sectionRef.value?.querySelector<HTMLElement>(`[data-legend-layer-id="${CSS.escape(track.id)}"]`)?.focus({ preventScroll: true });
  });
}
const finestSpacing = ref(Infinity);
function noteSampleSpacing(value: ChartFrame) {
  if (value.samples >= 2) finestSpacing.value = Math.min(finestSpacing.value, (value.range[1] - value.range[0]) / value.samples);
}
const minimumSpan = computed(() => {
  const full = props.bounds[1] - props.bounds[0];
  return Math.max(1, Math.min(full, Number.isFinite(finestSpacing.value) ? 2 * finestSpacing.value : full / 1000));
});
watch(minimumSpan, span => emit('minimumSpan', span), { immediate: true });
const clampSpan = (span: number) => Math.max(minimumSpan.value, span);
function setViewport(start: number, span: number) {
  checkBoundary([start, start + span], props.bounds);
  const duration = Math.max(1, Math.min(props.bounds[1] - props.bounds[0], Math.round(clampSpan(span))));
  const from = Math.max(props.bounds[0], Math.min(props.bounds[1] - duration, Math.round(start)));
  const next = clampRange([from, from + duration], props.bounds);
  if (next[0] !== range.value[0] || next[1] !== range.value[1]) range.value = next;
}
function clearCursor() {
  cancelAnimationFrame(pointerFrame); pointerFrame = 0;
  cursorTime.value = undefined;
  readoutAnchor.value = undefined;
}
async function placeReadout() {
  await nextTick();
  const anchor = readoutAnchor.value;
  const element = readout.value;
  if (!anchor || !element) return;
  const width = element.offsetWidth;
  const height = element.offsetHeight;
  let x = anchor.x + 14;
  let y = anchor.y + 18;
  if (x + width > window.innerWidth - 8) x = anchor.x - width - 14;
  if (y + height > window.innerHeight - 8) y = anchor.y - height - 18;
  readoutPosition.value = {
    left: `${Math.max(8, Math.min(window.innerWidth - width - 8, x))}px`,
    top: `${Math.max(8, Math.min(window.innerHeight - height - 8, y))}px`,
    visibility: 'visible',
  };
}
watch([() => active.value, readoutAnchor], placeReadout);
function focusColumn(time: number, event: FocusEvent) {
  cursorTime.value = time;
  const bounds = (event.target as Element).getBoundingClientRect();
  readoutAnchor.value = { x: bounds.left + bounds.width / 2, y: bounds.top };
}
function pointerGeometry() {
  const [first, second] = [...pointers.values()];
  return { x: second ? (first!.x + second.x) / 2 : first!.x,
    distance: second ? Math.hypot(second.x - first!.x, second.y - first!.y) : 0 };
}
function startGesture() {
  if (!pointers.size || !frame.value || !host.value) { gesture = undefined; return; }
  gesture = { ...pointerGeometry(), range: [...range.value], width: frame.value.plot.width,
    left: host.value.getBoundingClientRect().left + frame.value.plot.left };
}
function zoomAt(clientX: number, base: TimeRange, factor: number) {
  const { plot } = frame.value!;
  const span = base[1] - base[0];
  const anchor = Math.max(0, Math.min(1, (clientX - host.value!.getBoundingClientRect().left - plot.left) / plot.width));
  const duration = clampSpan(Math.max(1, span * factor));
  setViewport(base[0] + anchor * (span - duration), duration);
}
// Over the inner plotting area (`frame.plot`), the mouse wheel and vertical two-finger trackpad scrolling zoom time;
// horizontal scrolling and Shift+wheel pan; trackpad pinches (Ctrl+wheel) and Ctrl+wheel zoom. Gestures over the axis
// margins pass through to scroll the chart lane or page. A scroll gesture keeps the axis it starts on, decided after a
// few pixels of travel, so a slightly diagonal trackpad swipe does not alternate between panning and zooming.
function isInsidePlotArea(event: { target?: EventTarget | null; clientX?: number; clientY?: number }): boolean {
  if (!frame.value || !host.value) return false;
  const rect = host.value.getBoundingClientRect();
  const { plot } = frame.value;
  const hasClientX = typeof event.clientX === 'number' && (event.clientX !== 0 || rect.width > 0);
  if (hasClientX) {
    const x = event.clientX! - rect.left;
    if (x < plot.left || x > plot.left + plot.width) return false;
  }
  const hasClientY = typeof event.clientY === 'number' && rect.height > 0;
  if (hasClientY) {
    const y = event.clientY! - rect.top;
    if (y < plot.top || y > plot.top + plot.height) return false;
  }
  if (!hasClientX && !hasClientY) {
    const targetEl = event.target instanceof Element ? event.target : null;
    return Boolean(targetEl?.closest('.hit, .annual-target, .map-time-hit'));
  }
  return true;
}

const WHEEL_AXIS_TRAVEL = 6;
const WHEEL_GESTURE_GAP_MS = 200;
let wheelGesture: { axis?: 'x' | 'y'; x: number; y: number; timer?: ReturnType<typeof setTimeout> } | undefined;
function wheel(event: WheelEvent) {
  if (!frame.value || !host.value || pointers.size || pinch || !isInsidePlotArea(event)) return;
  const { plot } = frame.value;
  const span = range.value[1] - range.value[0];
  const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? plot.width : 1;
  event.preventDefault();
  clearCursor();
  if (event.ctrlKey || event.shiftKey) {
    if (wheelGesture) clearTimeout(wheelGesture.timer);
    wheelGesture = undefined;
    if (event.shiftKey) { setViewport(range.value[0] + (event.deltaX || event.deltaY) * unit / plot.width * span, span); return; }
    // Trackpad pinches arrive as small pixel deltas (scale ≈ e^(-deltaY/100) in Chromium), so they get the proportional
    // rate that matches the fingers, like a touchscreen pinch; Ctrl+mouse wheel notches (about ±100) stay gentler.
    const pinch = event.deltaMode === 0 && Math.abs(event.deltaY) < 50;
    zoomAt(event.clientX, range.value, Math.exp(Math.max(-2, Math.min(2, event.deltaY * unit * (pinch ? 0.01 : 0.002)))));
    return;
  }
  const gesture = wheelGesture ??= { x: 0, y: 0 };
  clearTimeout(gesture.timer);
  gesture.timer = setTimeout(() => { if (wheelGesture === gesture) wheelGesture = undefined; }, WHEEL_GESTURE_GAP_MS);
  if (!gesture.axis) {
    gesture.x += Math.abs(event.deltaX * unit);
    gesture.y += Math.abs(event.deltaY * unit);
    if (Math.max(gesture.x, gesture.y) < WHEEL_AXIS_TRAVEL) return;
    gesture.axis = gesture.x > gesture.y ? 'x' : 'y';
  }
  if (gesture.axis === 'x') setViewport(range.value[0] + event.deltaX * unit / plot.width * span, span);
  else zoomAt(event.clientX, range.value, Math.exp(Math.max(-2, Math.min(2, event.deltaY * unit * 0.002))));
}
// Safari reports trackpad pinches as gesture events (with a cumulative scale) instead of Ctrl+wheel.
type PinchEvent = Event & { scale: number; clientX?: number; clientY?: number };
let pinch: { range: TimeRange } | undefined;
function pinchStart(event: Event) {
  if (!frame.value || !host.value || pointers.size || !isInsidePlotArea(event as PinchEvent)) return;
  event.preventDefault();
  clearCursor();
  pinch = { range: [...range.value] };
}
function pinchChange(event: Event) {
  if (!pinch || !frame.value || !host.value) return;
  event.preventDefault();
  const { scale, clientX } = event as PinchEvent;
  if (!(scale > 0)) return;
  const { plot } = frame.value;
  zoomAt(clientX ?? host.value.getBoundingClientRect().left + plot.left + plot.width / 2, pinch.range, 1 / scale);
}
function pinchEnd(event: Event) {
  if (!pinch) return;
  event.preventDefault();
  pinch = undefined;
}
function onPlotDblClick(event: MouseEvent) {
  if (isInsidePlotArea(event)) resetZoom();
}
function pointerMove(event: PointerEvent) {
  if (draggingMapTime.value && event.pointerId === mapTimeDragPointer) {
    const instant = timeOf(event.clientX);
    if (instant !== undefined) {
      cursorTime.value = instant;
      readoutAnchor.value = { x: event.clientX, y: event.clientY };
      selectInstant(instant);
    }
    return;
  }
  if (pointers.has(event.pointerId) && gesture) {
    pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const current = pointerGeometry();
    const delta = current.x - gesture.x;
    if (!dragged && pointers.size === 1 && Math.abs(delta) < 4) return;
    dragged = true;
    panning.value = true;
    clearCursor();
    const span = gesture.range[1] - gesture.range[0];
    const duration = clampSpan(Math.max(1, gesture.distance > 0 && current.distance > 0 ? span * gesture.distance / current.distance : span));
    const anchor = (gesture.x - gesture.left) / gesture.width;
    setViewport(gesture.range[0] + anchor * span - (anchor + delta / gesture.width) * duration, duration);
    return;
  }
  if (pointers.size) return;
  if (!isInsidePlotArea(event)) {
    clearCursor();
    return;
  }
  pointerX = event.clientX;
  pointerY = event.clientY;
  pointerFrame ||= requestAnimationFrame(() => { pointerFrame = 0; cursorTime.value = timeOf(pointerX); readoutAnchor.value = { x: pointerX, y: pointerY }; });
}
function pointerLeave() {
  if (!pointers.size && !draggingMapTime.value) clearCursor();
}
function pointerDown(event: PointerEvent) {
  if (event.button !== 0 || !frame.value || pointers.size >= 2 || draggingMapTime.value) return;
  const onMarker = !pointers.size && Boolean((event.target as Element | null)?.closest?.('[data-map-time-marker]'));
  if (!onMarker && !isInsidePlotArea(event)) return;
  if (onMarker) {
    dragged = true;
    pressedColumn = undefined;
    resetBoundary();
    mapTimeDragPointer = event.pointerId;
    draggingMapTime.value = true;
    pointerActive.value = true;
    (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
    return;
  }
  if (!pointers.size) {
    dragged = false;
    resetBoundary();
    const column = (event.target as Element).getAttribute('data-column-time');
    pressedColumn = column === null ? undefined : Number(column);
  }
  pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
  pointerActive.value = true;
  if (pointers.size > 1) { dragged = true; clearCursor(); }
  startGesture();
  (event.currentTarget as Element).setPointerCapture?.(event.pointerId);
}
function pointerUp(event: PointerEvent) {
  if (draggingMapTime.value && event.pointerId === mapTimeDragPointer) {
    const element = event.currentTarget as Element;
    if (element.hasPointerCapture?.(event.pointerId)) element.releasePointerCapture(event.pointerId);
    draggingMapTime.value = false;
    mapTimeDragPointer = undefined;
    pointerActive.value = pointers.size > 0;
    return;
  }
  if (!pointers.delete(event.pointerId)) return;
  const element = event.currentTarget as Element;
  if (element.hasPointerCapture?.(event.pointerId)) element.releasePointerCapture(event.pointerId);
  pointerActive.value = pointers.size > 0;
  panning.value = pointers.size > 0 && dragged;
  startGesture();
}

function pointerCancel(event: PointerEvent) {
  if (draggingMapTime.value && event.pointerId === mapTimeDragPointer) {
    clearCursor();
    pointerUp(event);
    return;
  }
  if (!pointers.has(event.pointerId)) return;
  dragged = true;
  clearCursor();
  pointerUp(event);
}

let probing = false;
let stale = false;
async function refreshProbe() {
  if (disposed) return;
  const time = cursorTime.value;
  if (time === undefined || time < range.value[0] || time > range.value[1]) { probeRevision++; probe.value = undefined; stale = false; return; }
  if (probing) { stale = true; return; }
  const revision = probeRevision;
  probing = true;
  try {
    const result = await chart.probe(time);
    if (!disposed && revision === probeRevision) probe.value = result;
  } finally {
    probing = false;
    if (stale) { stale = false; void refreshProbe(); }
  }
}
chart.onFrame(value => { renderPending.value = false; probeRevision++; probe.value = undefined; frame.value = value; noteSampleSpacing(value); void refreshProbe(); });
chart.onWorking?.(() => { renderPending.value = true; });
watch(cursorTime, refreshProbe);

function measureHost(element: HTMLDivElement) {
  if (element.clientWidth > 0) width.value = element.clientWidth;
  if (fullscreen.value) {
    height.value = element.clientHeight > 0 ? element.clientHeight : Math.max(HEIGHT, window.innerHeight - 180);
  }
}
watch(host, element => {
  resize?.disconnect();
  if (!element) return;
  measureHost(element);
  resize = new ResizeObserver(() => measureHost(element));
  resize.observe(element);
}, { flush: 'post' });
let previousBodyOverflow = '';
let fullscreenAttached = false;
function onFullscreenKeydown(event: KeyboardEvent) {
  if (event.key !== 'Escape' || !fullscreen.value || !isTopFullscreen.value || infoOpen.value) return;
  event.stopPropagation();
  event.preventDefault();
  fullscreen.value = false;
}
function setFullscreenPopover(open: boolean) {
  const el = sectionRef.value;
  if (!el) return;
  if (open) {
    if (el.showPopover && !el.hasAttribute('popover')) {
      el.setAttribute('popover', 'manual');
      el.showPopover();
    }
  } else if (el.hasAttribute('popover')) {
    el.hidePopover?.();
    el.removeAttribute('popover');
  }
}
function toggleFullscreen() {
  if (!fullscreen.value) {
    expanded.value = true;
    fullscreen.value = true;
  } else {
    fullscreen.value = false;
  }
}
async function applyFullscreenState(activeFullscreen: boolean, focusButton: boolean) {
  if (activeFullscreen) {
    expanded.value = true;
    if (!fullscreenAttached) {
      previousBodyOverflow = document.body.style.overflow;
      document.body.style.overflow = 'hidden';
      window.addEventListener('keydown', onFullscreenKeydown, true);
      fullscreenAttached = true;
    }
    setFullscreenPopover(true);
    await nextTick();
    if (!disposed) {
      if (host.value) measureHost(host.value);
      if (focusButton) fullscreenButton.value?.focus({ preventScroll: true });
    }
  } else {
    setFullscreenPopover(false);
    if (fullscreenAttached) {
      document.body.style.overflow = previousBodyOverflow;
      window.removeEventListener('keydown', onFullscreenKeydown, true);
      fullscreenAttached = false;
    }
    height.value = HEIGHT;
    await nextTick();
    if (!disposed) {
      if (host.value) measureHost(host.value);
      if (focusButton) fullscreenButton.value?.focus({ preventScroll: true });
    }
  }
}
onMounted(() => {
  if (fullscreen.value) void applyFullscreenState(true, false);
});
watch(fullscreen, (activeFullscreen, wasFullscreen) => {
  if (activeFullscreen !== Boolean(wasFullscreen)) {
    void applyFullscreenState(activeFullscreen, true);
  }
});
onBeforeUnmount(() => {
  disposed = true;
  if (hoveredLegendId.value) emit('highlight', []);
  if (legendDragOrigin?.started) document.documentElement.classList.remove('observatory-grabbing');
  if (fullscreenAttached) {
    setFullscreenPopover(false);
    document.body.style.overflow = previousBodyOverflow;
    window.removeEventListener('keydown', onFullscreenKeydown, true);
    fullscreenAttached = false;
  }
  clearInterval(nowTimer);
  resize?.disconnect();
  cancelAnimationFrame(pointerFrame);
  chart.dispose();
});

const downloadSvgLabel = computed(() => props.labels.downloadSvg ?? defaultChartLabels.downloadSvg!);

const alignedChartTooltipRows = computed(() => {
  const current = active.value;
  if (!current || current.series.length <= 1) return [];
  const aligned = formatAlignedQuantities(current.series.map((entry, index) => {
    const track = tracks.value[index]!;
    const rawPdf = track.definition.metadata?.pdf_shape;
    return {
      value: entry.value,
      locale: props.locale,
      unit: trackUnit(track),
      uncertainty: entry.uncertainty,
      coverageFactor: trackEffectiveSigma(track) === '2' ? 2 : 1,
      pdfShape: typeof rawPdf === 'string' ? rawPdf : undefined,
    };
  }));
  return current.series.map((entry, index) => {
    const track = tracks.value[index]!;
    const dualExpanded = formatDualExpandedDetail(entry.uncertainty, track);
    const details: string[] = [];
    if (dualExpanded) details.push(`${expandedUncertaintyLabel.value}: ${dualExpanded}`);
    for (const [compName, uVal] of Object.entries(entry.uncertaintyComponents ?? {})) {
      details.push(`${compName}: ${formatSeriesComponent(uVal, track)}`);
    }
    for (const interval of entry.uncertaintyIntervals ?? []) {
      details.push(`${formatProbeIntervalLabel(interval)}: ${formatProbeIntervalBounds(interval, track)}`);
    }
    for (const [name, qVal] of Object.entries(entry.quality)) {
      details.push(`${name}: ${formatQualityValue(qVal)}`);
    }
    return {
      id: entry.id,
      label: trackDisplayLabel(track),
      color: trackColor(track),
      parts: aligned[index]!,
      details,
    };
  });
});
const alignedChartTooltipDetails = computed(() => alignedChartTooltipRows.value.flatMap(row =>
  row.details.map((detail, index) => ({ key: `${row.id}:${index}`, label: row.label, color: row.color, detail })),
));

async function download() {
  triggerBlobDownload([await chart.exportCSV()], `${props.variable.name.replace(/[^a-zA-Z0-9_-]/g, '_')}.csv`);
}

function downloadSvg() {
  if (!frame.value) return;
  const computedStyle = sectionRef.value ? getComputedStyle(sectionRef.value) : undefined;
  const svgMarkup = exportChartSvg({
    frame: frame.value,
    width: plotWidth.value,
    height: plotHeight.value,
    title: heading.value,
    unit: unit.value,
    dark: dark.value,
    theme: computedStyle ? {
      background: computedStyle.getPropertyValue('--surface-raised'),
      heading: computedStyle.getPropertyValue('--heading'),
      text: computedStyle.getPropertyValue('--text'),
      textMuted: computedStyle.getPropertyValue('--text-muted'),
      border: computedStyle.getPropertyValue('--border'),
      fontFamily: computedStyle.fontFamily,
    } : undefined,
    legend: tracks.value.map(track => ({
      label: `${trackDisplayLabel(track)}${tracks.value.length > 1 ? ` (${trackUnit(track) || props.labels.noUnit})` : ''}`,
      color: trackColor(track),
      ...(props.columnColors && trackEffectiveDrawingMode(track) === 'columns' ? { columnColors: props.columnColors } : {}),
    })),
  });
  const baseName = (heading.value || props.variable.name).replace(/[^a-zA-Z0-9_-]/g, '_') || 'plot';
  triggerBlobDownload([svgMarkup], `${baseName}.svg`);
}
</script>

<template>
  <section ref="sectionRef" class="series-chart" :class="{ 'is-fullscreen': fullscreen, 'is-drop-compatible': dropState === 'compatible', 'is-drop-active': dropState === 'active', 'is-drop-incompatible': dropState === 'incompatible' }" :data-chart-id="chartId" :data-drop-state="dropState" :aria-label="title" :aria-busy="renderPending || loading || frame?.pending || undefined" :data-range-start="range[0]" :data-range-end="range[1]" :data-cursor-time="cursorTime">
    <header><div><h2 :title="title"><button class="chart-toggle" :class="{ 'is-draggable': canDragChart, 'is-moving': !!overlayHandle?.moving.value }" type="button" data-overlay-drag-handle :aria-expanded="expanded" :aria-controls="contentId" @click="expanded = !expanded"><ChartNoAxesColumnIncreasing :size="16" aria-hidden="true" /><span class="chart-heading" data-overlay-title>{{ heading }}&#8288;<ChevronRight class="chart-chevron" :size="18" :class="{ expanded }" aria-hidden="true" /></span></button></h2><span v-show="expanded">{{ unit }}</span></div>
      <div class="chart-actions">
        <button class="drawing-mode" type="button" :title="drawingLabel" :aria-label="drawingLabel" :data-drawing-mode="drawingMode" @click="drawingMode = drawingMode === 'columns' ? 'stepped-line' : 'columns'">
          <ChartNoAxesColumnIncreasing v-if="drawingMode === 'columns'" :size="18" aria-hidden="true" />
          <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 18h6v-6h6V6h6" /></svg>
        </button>
        <div v-if="hasUncertainty" class="aggregation-control uncertainty-control" :class="{ active: uncertaintyMode !== 'auto' }" :data-uncertainty-display="effectiveUncertaintyMode">
          <svg v-if="effectiveUncertaintyMode === 'band'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 9h6V5h6V1h6v14h-6v4h-6v4H3Z" fill="currentColor" fill-opacity="0.28" stroke="none" />
            <path d="M3 16h6v-4h6V8h6" />
          </svg>
          <svg v-else-if="effectiveUncertaintyMode === 'bars'" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 17h6v-5h6V7h6" stroke-opacity="0.45" />
            <path d="M6 13.5v7M4.5 13.5h3M4.5 20.5h3M12 8.5v7M10.5 8.5h3M10.5 15.5h3M18 3.5v7M16.5 3.5h3M16.5 10.5h3" stroke-width="1.35" />
          </svg>
          <svg v-else width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M3 9h6V5h6V1h6v14h-6v4h-6v4H3Z" fill="currentColor" fill-opacity="0.14" stroke="none" />
            <path d="M3 16h6v-4h6V8h6" stroke-opacity="0.45" />
            <path d="M4 4l16 16" />
          </svg>
          <select v-model="uncertaintyMode" class="uncertainty-select"
            data-uncertainty-mode
            :aria-label="`${uncertaintyDisplayLabel}: ${uncertaintyModeLabel}`"
            :title="`${uncertaintyDisplayLabel}: ${uncertaintyModeLabel}`">
            <option value="auto">{{ labels.uncertaintyAuto ?? defaultChartLabels.uncertaintyAuto }}</option>
            <option value="band">{{ uncertaintyBandOptionLabel }}</option>
            <option value="bars">{{ uncertaintyBarsOptionLabel }}</option>
            <option value="hidden">{{ labels.uncertaintyHidden ?? defaultChartLabels.uncertaintyHidden }}</option>
          </select>
        </div>
        <select v-if="hasUncertainty && hasSigmaUncertainty && effectiveUncertaintyMode !== 'hidden'" :value="effectiveChartSigma" class="aggregation-method uncertainty-sigma"
          data-uncertainty-sigma
          :aria-label="uncertaintyCoverageLabel"
          :title="uncertaintyCoverageLabel"
          @change="onSigmaChange">
          <option value="1">{{ labels.uncertaintySigma1 ?? defaultChartLabels.uncertaintySigma1 }}</option>
          <option value="2">{{ labels.uncertaintySigma2 ?? defaultChartLabels.uncertaintySigma2 }}</option>
          <option value="1+2">{{ labels.uncertaintySigmaDual ?? defaultChartLabels.uncertaintySigmaDual }}</option>
        </select>
        <div v-if="availableLevels.length || aggregationStep" class="aggregation-control" :class="{ active: aggregationStep }">
          <svg :class="{ native: !aggregationStep }" width="22" height="22" viewBox="0 0 24 24" aria-hidden="true">
            <rect x="2" y="3" width="20" height="19" rx="2" fill="none" stroke="currentColor" stroke-width="1.5" />
            <path d="M7 1v4M17 1v4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" />
            <text v-if="aggregationStep" x="12" y="17" text-anchor="middle" fill="currentColor" :font-size="Math.min(11, 32 / aggregationSymbol.length)" font-weight="600">{{ aggregationSymbol }}</text>
            <g v-else class="native-data" fill="currentColor">
              <circle cx="5" cy="13" r="0.9" />
              <circle cx="7.3" cy="10.4" r="0.9" />
              <circle cx="9.7" cy="10.4" r="0.9" />
              <circle cx="12" cy="13" r="0.9" />
              <circle cx="14.3" cy="15.6" r="0.9" />
              <circle cx="16.7" cy="15.6" r="0.9" />
              <circle cx="19" cy="13" r="0.9" />
            </g>
          </svg>
          <select v-model="aggregationSelection" class="aggregation-select"
            :title="`${aggregationLabels.title}: ${aggregationLabel}\n${aggregationLabels.hint}`"
            :aria-label="`${aggregationLabels.title}: ${aggregationLabel}`">
            <option value="">{{ aggregationLabels.native }}</option>
            <option v-for="level in availableLevels" :key="level.step" :value="level.step">{{ aggregationMethodLabel(level) }}: {{ level.label }}</option>
          </select>
        </div>
        <select v-if="aggregationStep" v-model="aggregationMethod" class="aggregation-method"
          :aria-label="aggregationLabels.method ?? defaultChartAggregationLabels.method"
          :title="aggregationLabels.hint">
          <option value="mean">{{ aggregationLabels.mean }}</option>
          <option value="sum">{{ aggregationLabels.sum ?? defaultChartAggregationLabels.sum }}</option>
        </select>
        <button type="button" :title="labels.resetZoom" :aria-label="labels.resetZoom" @click="resetZoom">
          <svg class="reset-zoom-icon" width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <circle cx="10" cy="10" r="7" />
            <path d="m15 15 6 6M6 10h8m-6-2-2 2 2 2m4-4 2 2-2 2" />
          </svg>
        </button>
        <button type="button" :title="downloadSvgLabel" :aria-label="downloadSvgLabel" :disabled="!frame || !samples || renderPending" @click="downloadSvg"><Camera :size="18" aria-hidden="true" /></button>
        <button type="button" :title="labels.download" :aria-label="labels.download" :disabled="!samples || renderPending" @click="download"><Download :size="18" /></button>
        <button ref="fullscreenButton" class="chart-fullscreen" type="button" :aria-pressed="fullscreen" :title="fullscreenLabel" :aria-label="fullscreenLabel" @click="toggleFullscreen">
          <Minimize2 v-if="fullscreen" :size="18" aria-hidden="true" />
          <Maximize2 v-else :size="18" aria-hidden="true" />
        </button>
      </div>
    </header>
    <Teleport to="body" :disabled="fullscreen">
      <div v-if="infoOpen" class="chart-info"><slot name="info" :layer="inspectedTrack" :anchor-el="infoAnchor" :close="closeInfo" :chart-fullscreen="fullscreen" :chart-item-context="inspectedChartItemContext" :update-chart-item-options="updateInspectedTrackOptions" /></div>
    </Teleport>
    <div v-show="expanded" :id="contentId" class="chart-content">
    <p v-if="notice" class="chart-notice" role="note"><Calculator class="chart-notice-icon" :size="16" aria-hidden="true" /><span>{{ notice }}</span></p>
    <p v-for="note in uncertaintyNotes" :key="note" class="chart-notice chart-uncertainty-note" role="note"><Calculator class="chart-notice-icon" :size="16" aria-hidden="true" /><span>{{ note }}</span></p>
    <p v-if="correlationPromptMessage" class="chart-notice chart-correlation-prompt" role="alert"><span>{{ correlationPromptMessage }}</span><button v-if="$slots.info && missingCorrelationTrack" type="button" class="open-correlation-info" @click="toggleTrackInfo(missingCorrelationTrack.id, $event)"><Info :size="14" aria-hidden="true" /><span>{{ trackInfoLabel(missingCorrelationTrack) }}</span></button></p>
    <p v-if="frame?.aggregationError" role="alert">{{ frame.aggregationError }}</p>
    <div ref="host" class="plot" :role="columnTargets.length ? 'group' : 'img'" :aria-label="formatLabel(labels.summary, { heading, samples: formatNumber(samples, locale) })">
      <svg v-if="frame" class="plot-grid" aria-hidden="true"><path class="grid" fill="none" :d="frame.gridPath" /></svg>
      <RangeBoundaryFeedback v-if="frame" :pulses="boundaryPulses"
        :style="{ left: `${frame.plot.left}px`, top: `${frame.plot.top}px`, width: `${frame.plot.width}px`, height: `${frame.plot.height}px` }" />
      <div class="plot-svg" v-html="frame?.svg ?? ''" />
      <svg v-if="frame" class="plot-overlay" :class="{ panning, 'dragging-map-time': draggingMapTime, 'pointer-active': pointerActive }" :aria-hidden="columnTargets.length ? undefined : true"
        @wheel="wheel" @gesturestart="pinchStart" @gesturechange="pinchChange" @gestureend="pinchEnd" @pointermove="pointerMove" @pointerleave="pointerLeave" @pointerdown="pointerDown" @pointerup="pointerUp"
        @pointercancel="pointerCancel" @lostpointercapture="pointerCancel" @dblclick="onPlotDblClick"
        @click="clickPlot">
        <template v-for="column in frame.columns ?? []" :key="`${column.layer}:${column.time}`">
          <template v-if="columnSelected(column)">
            <rect v-if="(column.drawingMode ?? frame.drawingMode) === 'columns'" class="selected-column" :x="column.x" :y="column.y" :width="column.width" :height="column.height" />
            <line v-else class="selected-column selected-step" :x1="column.x" :x2="column.x + column.width" :y1="column.y" :y2="column.y" />
          </template>
        </template>
        <g v-if="todayX !== undefined" class="today-marker">
          <title>{{ formatLabel(labels.today, { date: todayLabel }) }}</title>
          <line :x1="todayX" :x2="todayX" :y1="frame.plot.top" :y2="frame.plot.top + frame.plot.height - 22" />
          <CalendarCheck :x="Math.max(frame.plot.left, Math.min(frame.plot.left + frame.plot.width - 18, todayX - 9))" :y="frame.plot.top + frame.plot.height - 20" :size="18" />
        </g>
        <g v-if="mapTimeX !== undefined" class="map-time-marker">
          <title>{{ formatLabel(labels.mapTime, { date: date.format(mapTime!) }) }}{{ mapTimeOutside ? ` ${labels.outsideRange}` : '' }}</title>
          <line v-if="!mapTimeOutside" :x1="mapTimeX" :x2="mapTimeX" :y1="frame.plot.top + 22" :y2="frame.plot.top + frame.plot.height" stroke-dasharray="5 4" />
          <MapIcon :x="Math.max(frame.plot.left, Math.min(frame.plot.left + frame.plot.width - 20, mapTimeX - 10))" :y="frame.plot.top" :size="20" />
          <template v-if="mapTimeOutside">
            <component :is="mapTimeOutside < 0 ? ChevronLeft : ChevronRight" :x="mapTimeOutside < 0 ? frame.plot.left + 20 : frame.plot.left + frame.plot.width - 36" :y="frame.plot.top + 2" :size="16" />
            <text class="map-time-outside" :x="mapTimeOutside < 0 ? frame.plot.left + 4 : frame.plot.left + frame.plot.width - 4" :y="frame.plot.top + 36" :text-anchor="mapTimeOutside < 0 ? 'start' : 'end'">{{ mapDate }}</text>
          </template>
        </g>
        <line v-if="cursorX !== undefined" class="cursor" :x1="cursorX" :x2="cursorX" :y1="frame.plot.top" :y2="frame.plot.top + frame.plot.height" />
        <template v-if="cursorX !== undefined && active"><template v-for="(layer, index) in active.series" :key="layer.id"><circle v-if="layer.y !== undefined" class="cursor-point" :cx="cursorX" :cy="layer.y" r="3.5" :fill="pointColor(tracks[index]!, layer.value)" /></template></template>
        <rect class="hit" :class="{ selectable: mapTime !== undefined }" :x="frame.plot.left" :y="frame.plot.top" :width="frame.plot.width" :height="frame.plot.height" />
        <rect v-for="target in columnTargets" :key="target.time" class="annual-target" role="button" :data-column-time="target.time" :aria-label="target.label" :aria-disabled="target.disabled || undefined"
          :aria-pressed="target.selected" :tabindex="target.disabled ? -1 : 0"
          :x="target.x" :y="frame.plot.top" :width="target.width" :height="frame.plot.height"
          @click.stop="clickColumn(target.time)" @keydown.enter.prevent="selectColumn(target.time)" @keydown.space.prevent="selectColumn(target.time)" @keydown="navigateColumn($event, target.time)" @focus="focusColumn(target.time, $event)" @blur="readoutAnchor = undefined" />
        <rect v-if="mapTimeX !== undefined" class="map-time-hit" data-map-time-marker
          :x="Math.max(frame.plot.left, Math.min(frame.plot.left + frame.plot.width - 20, mapTimeX - 10))" :y="frame.plot.top" width="20" :height="frame.plot.height">
          <title>{{ formatLabel(labels.mapTime, { date: date.format(mapTime!) }) }}{{ mapTimeOutside ? ` ${labels.outsideRange}` : '' }}</title>
        </rect>
      </svg>
      <LoadingDots v-if="renderPending || loading || frame?.pending" class="loading" :label="loadingLabel" :style="loadingPosition" />
    </div>
    <ul class="series-legend" data-overlay-fit-end>
      <li v-for="track in tracks" :key="track.id"
        :data-legend-layer-id="track.id"
        data-overlay-drag-ignore
        :tabindex="isSeriesDraggable(track.id) && tracks.length > 1 ? 0 : undefined"
        :class="{
          'is-draggable': isSeriesDraggable(track.id),
          'is-dragging': draggingLegendId === track.id,
          'is-hovered': highlightedSeriesIds.has(track.id),
          'is-drop-before': isLegendDropBefore(track.id),
          'is-drop-after': isLegendDropAfter(track.id),
        }"
        :title="isSeriesDraggable(track.id) ? (labels.dragSeriesHint ?? defaultChartLabels.dragSeriesHint) : undefined"
        @pointerenter="hoveredLegendId = track.id"
        @pointerleave="hoveredLegendId === track.id && (hoveredLegendId = undefined)"
        @focusin="hoveredLegendId = track.id"
        @focusout="onLegendFocusOut(track.id, $event)"
        @pointerdown.stop="startLegendDrag(track, $event)"
        @pointermove.stop="moveLegendDrag"
        @pointerup.stop="finishLegendDrag($event)"
        @pointercancel.stop="finishLegendDrag($event, true)"
        @keydown="keyLegendItem(track, $event)">
        <template v-if="columnColors && trackEffectiveDrawingMode(track) === 'columns'"><span class="series-swatch" :style="{ background: columnColors.positive }" aria-hidden="true" /><span>&gt; 0</span><span class="series-swatch" :style="{ background: columnColors.negative }" aria-hidden="true" /><span>&lt; 0</span></template>
        <span v-else class="series-swatch" :style="{ background: trackColor(track) }" aria-hidden="true" />
        <span class="legend-label">{{ trackDisplayLabel(track) }}<template v-if="tracks.length > 1"> ({{ trackUnit(track) || labels.noUnit }})</template></span>
        <button v-if="$slots.info" type="button" class="chart-info-button legend-info-button" aria-haspopup="dialog" :aria-expanded="inspectedTrackId === track.id" :title="trackInfoLabel(track)" :aria-label="trackInfoLabel(track)" @click.stop="toggleTrackInfo(track.id, $event)"><Info :size="14" aria-hidden="true" /></button>
      </li>
    </ul>
    <output class="readout-status"><template v-if="active"><time>{{ date.format(active.time) }} UTC</time><template v-for="(series, index) in active.series" :key="series.id"><strong><template v-if="tracks.length > 1">{{ `${trackDisplayLabel(tracks[index]!)} ` }}</template>{{ formatSeriesQuantity(series.value, series.uncertainty, tracks[index]!).text }}</strong><span v-if="formatDualExpandedDetail(series.uncertainty, tracks[index]!)" class="dual-expanded-readout">{{ expandedUncertaintyLabel }}: {{ formatDualExpandedDetail(series.uncertainty, tracks[index]!) }}</span><span v-for="(uVal, compName) in series.uncertaintyComponents ?? {}" :key="`unc-${compName}`">{{ compName }}: {{ formatSeriesComponent(uVal, tracks[index]!) }}</span><span v-for="interval in series.uncertaintyIntervals ?? []" :key="`int-${interval.id}`">{{ formatProbeIntervalLabel(interval) }}: {{ formatProbeIntervalBounds(interval, tracks[index]!) }}</span><span v-for="(value, name) in series.quality" :key="name">{{ name }}: {{ formatQualityValue(value) }}</span></template></template></output>
    <Teleport to="body" :disabled="fullscreen">
      <div v-if="active && readoutAnchor" ref="readout" class="viewer-tooltip chart-tooltip" :class="{ 'is-multi-value': active.series.length > 1 }" aria-hidden="true" :style="readoutPosition">
        <time class="chart-tooltip-time">{{ date.format(active.time) }} UTC</time>
        <template v-if="active.series.length > 1">
          <div class="tooltip-value-grid">
            <template v-for="row in alignedChartTooltipRows" :key="row.id">
              <span class="tooltip-row-label"><span class="chart-tooltip-swatch" :style="{ background: row.color }" />{{ row.label }}</span>
              <span class="tooltip-num-lead">{{ row.parts.lead }}</span>
              <span class="tooltip-num-pm">{{ row.parts.plusMinus }}</span>
              <span class="tooltip-num-tail">{{ row.parts.tail }}</span>
              <span class="tooltip-num-unit"><strong v-if="row.parts.unit">{{ row.parts.unit }}</strong><span v-if="row.parts.qualifier" class="uncertainty-qualifier">{{ row.parts.unit ? ` (${row.parts.qualifier})` : `(${row.parts.qualifier})` }}</span></span>
            </template>
          </div>
          <div v-if="alignedChartTooltipDetails.length" class="tooltip-details">
            <span v-for="item in alignedChartTooltipDetails" :key="item.key" class="chart-tooltip-quality"><span class="chart-tooltip-swatch" :style="{ background: item.color }" />{{ item.label }} · {{ item.detail }}</span>
          </div>
        </template>
        <template v-else>
          <template v-for="(series, index) in active.series" :key="series.id">
            <span class="chart-tooltip-value"><strong>{{ formatSeriesQuantity(series.value, series.uncertainty, tracks[index]!).primary }}</strong><span v-if="formatSeriesQuantity(series.value, series.uncertainty, tracks[index]!).qualifier" class="uncertainty-qualifier"> ({{ formatSeriesQuantity(series.value, series.uncertainty, tracks[index]!).qualifier }})</span></span>
            <span v-if="formatSeriesQuantity(series.value, series.uncertainty, tracks[index]!).uncertaintyDetail" class="chart-tooltip-quality">{{ trackEffectiveSigma(tracks[index]!) === '2' ? expandedUncertaintyLabel : standardUncertaintyLabel }}: {{ formatSeriesQuantity(series.value, series.uncertainty, tracks[index]!).uncertaintyDetail }}</span>
            <span v-if="formatDualExpandedDetail(series.uncertainty, tracks[index]!)" class="chart-tooltip-quality">{{ expandedUncertaintyLabel }}: {{ formatDualExpandedDetail(series.uncertainty, tracks[index]!) }}</span>
            <span v-for="(uVal, compName) in series.uncertaintyComponents ?? {}" :key="`unc-${compName}`" class="chart-tooltip-quality">{{ compName }}: {{ formatSeriesComponent(uVal, tracks[index]!) }}</span>
            <span v-for="interval in series.uncertaintyIntervals ?? []" :key="`int-${interval.id}`" class="chart-tooltip-quality">{{ formatProbeIntervalLabel(interval) }}: {{ formatProbeIntervalBounds(interval, tracks[index]!) }}</span>
            <span v-for="(value, name) in series.quality" :key="name" class="chart-tooltip-quality">{{ name }}: {{ formatQualityValue(value) }}</span>
          </template>
        </template>
      </div>
    </Teleport>
    <DescriptionText :sources="descriptionResolution.flatSources" :groups="descriptionResolution.groups" :more="more" :less="less" :full="fullDescription || fullscreen" />
    </div>
  </section>
</template>

<style scoped>
.series-chart { container-type: inline-size; width: 100%; min-width: 0; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 2px 6px rgb(0 0 0 / 25%), 0 8px 24px rgb(0 0 0 / 35%); padding: 1rem 0.75rem; box-sizing: border-box; }
.series-chart.is-fullscreen { position: fixed; inset: 0; z-index: 22; display: flex; flex-direction: column; width: 100vw; height: 100dvh; max-width: none; margin: 0; border: 0; border-radius: 0; padding: 1.25rem 1.5rem; overflow-y: auto; box-shadow: none; }
.series-chart.is-fullscreen .chart-content { display: flex; flex-direction: column; flex: 1; min-height: 0; }
.series-chart.is-fullscreen .plot { flex: 1 1 260px; height: auto; min-height: 220px; }
header { position: relative; display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.75rem; padding: 0 0.25rem; }

header > div:first-child { min-width: 0; }
h2 { margin: 0; font-size: 1rem; color: var(--heading); overflow-wrap: anywhere; }
header span { color: var(--text-muted); font-size: 0.75rem; }
.chart-actions { display: flex; flex-wrap: wrap; gap: 0.25rem; flex-shrink: 0; max-width: 100%; }
.aggregation-control { position: relative; }
.aggregation-control.active { background: color-mix(in srgb, var(--text) 12%, transparent); }
.aggregation-control:focus-within { outline: 2px solid var(--text); outline-offset: 2px; }
.aggregation-select, .uncertainty-select { position: absolute; inset: 0; width: 100%; height: 100%; opacity: 0; cursor: pointer; }
.series-chart.is-drop-compatible { border-style: dashed; border-color: color-mix(in srgb, var(--accent, var(--text)) 65%, var(--border)); }
.series-chart.is-drop-active { border-style: solid; border-color: var(--accent, var(--text)); box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent, var(--text)) 35%, transparent), 0 2px 6px rgb(0 0 0 / 25%); }
.series-chart.is-drop-incompatible { opacity: 0.55; }
.series-legend { display: flex; flex-wrap: wrap; gap: 0.4rem 0.85rem; margin: 0.75rem 0 0; padding: 0; list-style: none; font-size: 0.75rem; overflow-wrap: anywhere; }
.series-legend li { position: relative; display: inline-flex; align-items: center; gap: 0.35rem; min-width: 0; max-width: 100%; padding: 0.1rem 0.25rem; border-radius: 4px; transition: background 120ms ease; }
.series-legend li:hover, .series-legend li.is-hovered { background: color-mix(in srgb, var(--text) 10%, transparent); }
.series-legend li.is-draggable { cursor: grab; touch-action: none; -webkit-user-select: none; user-select: none; }
.series-legend li.is-dragging { opacity: 0.5; cursor: grabbing; }
.series-legend li.is-drop-before::before,
.series-legend li.is-drop-after::after {
  content: '';
  position: absolute;
  top: 0.05rem;
  bottom: 0.05rem;
  width: 2px;
  border-radius: 2px;
  background: var(--accent, var(--link));
  pointer-events: none;
}
.series-legend li.is-drop-before::before { left: -0.35rem; }
.series-legend li.is-drop-after::after { right: -0.35rem; }
.legend-label { min-width: 0; }
.series-legend .legend-info-button { width: 1.45rem; height: 1.45rem; border: 0; border-radius: 4px; color: var(--text-muted); flex: none; }
.series-legend .legend-info-button:hover, .series-legend .legend-info-button[aria-expanded="true"] { color: var(--text); background: color-mix(in srgb, var(--text) 10%, transparent); }
.series-swatch { display: inline-block; flex: none; width: 0.75rem; height: 0.2rem; }
button, .aggregation-control { display: grid; place-items: center; width: 2.25rem; height: 2.25rem; box-sizing: border-box; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; }
button:disabled { opacity: 0.5; cursor: default; }
.aggregation-method { flex: none; box-sizing: border-box; min-width: 0; max-width: 9rem; height: 2.25rem; padding: 0 0.4rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.8125rem; }
.uncertainty-sigma { max-width: 8.5rem; }
.chart-correlation-prompt { flex-wrap: wrap; align-items: center; justify-content: space-between; }
.open-correlation-info { display: inline-flex; align-items: center; gap: 0.3rem; width: auto; height: auto; min-height: 1.75rem; padding: 0.2rem 0.55rem; font: inherit; font-size: 0.78rem; font-weight: 600; background: var(--surface-raised); }
.open-correlation-info:hover { border-color: var(--accent, var(--text)); }
.chart-toggle { display: inline-flex; align-items: center; gap: 0.35rem; width: auto; height: auto; min-height: 2.25rem; max-width: calc(100% + 0.5rem); padding: 0.1rem 0.25rem; margin: -0.1rem -0.25rem; border: 0; border-radius: 4px; color: inherit; font: inherit; text-align: left; overflow-wrap: anywhere; }
.chart-toggle.is-draggable { cursor: grab; -webkit-user-select: none; user-select: none; }
.chart-toggle.is-draggable:hover { background: color-mix(in srgb, var(--text) 7%, transparent); }
.chart-toggle.is-moving { cursor: grabbing; }
.chart-toggle svg { flex: none; }
.chart-info { position: fixed; z-index: 25; width: 0; height: 0; }
.chart-info :deep(.map-control-surface) { background: color-mix(in srgb, var(--accent) 12%, var(--surface-raised)); }
/* A host-supplied disclaimer (e.g. for values computed on the fly), always shown above the plot. */
.chart-notice { display: flex; align-items: flex-start; gap: 0.5rem; margin: 0.5rem 0.25rem 0.25rem; padding: 0.5rem 0.65rem; border-left: 3px solid var(--warning-border, currentColor); border-radius: 4px; background: var(--warning-bg, transparent); color: var(--text); font-size: 0.8125rem; font-weight: 600; line-height: 1.4; }
.chart-notice-icon { flex: none; margin-top: 0.1rem; color: var(--warning, currentColor); }
/* The chevron stays in the text flow (joined by U+2060) so a wrapped title keeps it after its last word. */
header .chart-heading { min-width: 0; color: inherit; font-size: inherit; }
.chart-chevron { margin-left: 0.35rem; vertical-align: -0.2em; }
.chart-toggle .expanded { transform: rotate(90deg); }
.plot { position: relative; height: 260px; min-width: 0; margin-top: 0.75rem; overflow: hidden; }
.plot > .range-boundary-feedback { opacity: 0.5; }
.plot-grid, .plot-svg, .plot-overlay { position: absolute; inset: 0; }
.plot-grid, .plot-svg { pointer-events: none; }
.plot-grid { width: 100%; height: 100%; }
.plot-svg :deep(.grid) { display: none; }
/* Axis margins pass wheel and touch gestures through to scroll the chart lane or page; only the inner plotting area zooms/pans time. */
.plot-overlay { width: 100%; height: 100%; pointer-events: none; user-select: none; }
.plot-overlay.pointer-active { pointer-events: auto; touch-action: pan-y; }
.hit, .annual-target, .map-time-hit { pointer-events: all; touch-action: pan-y; }
.plot :deep(.grid) { stroke: var(--border); stroke-width: 1; }
.plot :deep([data-series-layer]) { transition: opacity 120ms ease, filter 120ms ease; }
.plot :deep([data-series-layer].is-series-dimmed) { opacity: 0.22; }
.plot :deep([data-series-layer].is-series-highlighted) { filter: drop-shadow(0 0 3.5px rgb(255 243 106 / 65%)); }
.plot :deep([data-series-layer].is-series-highlighted .series) { stroke-width: 2.75; }
.plot :deep([data-series-layer].is-series-highlighted .series-column) { fill-opacity: 1; stroke: var(--heading); stroke-width: 1; }
.plot :deep([data-series-layer].is-series-highlighted .series-uncertainty-band:not(.series-uncertainty-band-2sigma)) { fill-opacity: 0.3; }
.plot :deep([data-series-layer].is-series-highlighted .series-uncertainty-band-2sigma) { fill-opacity: 0.2; }
.plot :deep([data-series-layer].is-series-highlighted .series-error-bars:not(.series-error-bars-2sigma)) { stroke-width: 2.3; stroke-opacity: 0.72; }
.plot :deep([data-series-layer].is-series-highlighted .series-error-bars-2sigma) { stroke-width: 1.3; stroke-opacity: 0.52; }
.plot :deep(.tick), .plot :deep(.axis-label) { fill: var(--text-muted); font-size: 12px; }
.hit { fill: transparent; cursor: grab; }
.hit.selectable { cursor: pointer; }
.annual-target { fill: transparent; cursor: pointer; outline: none; }
.map-time-hit { fill: transparent; cursor: ew-resize; }
.plot-overlay.panning, .plot-overlay.panning .hit, .plot-overlay.panning .annual-target { cursor: grabbing; }
.plot-overlay.dragging-map-time, .plot-overlay.dragging-map-time .hit, .plot-overlay.dragging-map-time .annual-target, .plot-overlay.dragging-map-time .map-time-hit { cursor: ew-resize; }
.annual-target:hover, .annual-target:focus-visible { fill: color-mix(in srgb, var(--text) 7%, transparent); }
.annual-target[aria-disabled='true'] { cursor: default; }
.selected-column { fill: none; stroke: var(--text); stroke-width: 2; pointer-events: none; }
.selected-step { stroke-width: 3; stroke-linecap: round; }
.cursor { stroke: var(--text-muted); stroke-dasharray: 4 3; pointer-events: none; }
.cursor-point { stroke: var(--surface-raised); stroke-width: 1.5; pointer-events: none; transition-property: none; }
.map-time-marker { color: var(--heading); pointer-events: none; }
.map-time-marker, .map-time-marker :deep(*) { transition-property: none; }
.map-time-marker > line { stroke: currentColor; stroke-width: 1.5; }
.today-marker { color: var(--text-muted); pointer-events: none; }
.today-marker, .today-marker :deep(*) { transition-property: none; }
.today-marker > line { stroke: currentColor; stroke-width: 1.5; }
.map-time-outside { fill: currentColor; stroke: var(--surface-raised); stroke-width: 3px; paint-order: stroke; font-size: 11px; }
.loading { position: absolute; display: flex; transform: translate(-50%, -50%); pointer-events: none; }
/* The readout is announced from here and shown in the floating .chart-tooltip. */
.readout-status { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.chart-tooltip-time { color: #cbd0d5; font-size: 0.7rem; }
.chart-tooltip-quality { color: #cbd0d5; font-size: 0.7rem; font-variant-numeric: tabular-nums; }
.uncertainty-qualifier { font-size: 0.78em; color: rgb(203 208 213 / 78%); font-weight: 400; }
.chart-tooltip-swatch { display: inline-block; width: 0.6rem; height: 0.6rem; margin-right: 0.35rem; border-radius: 2px; }
</style>

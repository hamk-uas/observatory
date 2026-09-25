import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import type { DataFeature } from '@observatory/data';
import type { ChunkVariable, CSVSampling, LazyDataCube } from '@observatory/data/ndarray';
import { assetMetadata, csvAssets, createFeatureSource, type InspectedCSV } from './feature-source';
import { ndarray } from './ndarray';
import { clampRange, type TimeRange } from '../time-range';

export interface SeriesChunk {
  id: string;
  start: number;
  end: number;
  time: Float64Array;
  values: ReadonlyMap<string, Float32Array | Float64Array>;
  related: ReadonlyMap<string, readonly string[]>;
}

export function useFeatureViewer(href: () => string, requested: () => readonly string[] | undefined, collection: () => string | undefined, resolveHref: (href: string) => string = href => href, source = createFeatureSource()) {
  const { forgetFeature, inspectFeatureCSV, loadViewerFeature } = source;
  const feature = shallowRef<DataFeature>();
  const variables = shallowRef<readonly ChunkVariable[]>([]);
  const selected = ref<string[]>([]);
  const chunks = shallowRef<readonly SeriesChunk[]>([]);
  const warnings = ref<string[]>([]);
  const failures = ref<{ id: string; message: string }[]>([]);
  const error = ref('');
  const status = ref<'idle' | 'preparing' | 'loading' | 'ready' | 'paused' | 'error'>('idle');
  const start = ref('');
  const end = ref('');
  const minimum = ref('');
  const maximum = ref('');
  const timeRange = shallowRef<TimeRange>([0, 1]);
  const timeBounds = shallowRef<TimeRange>([0, 1]);
  const cursorTime = ref<number>();
  let rangeTimer: ReturnType<typeof setTimeout> | undefined;
  const expected = ref(0);
  const quality = reactive<Record<string, string>>({});
  const sampling = reactive<CSVSampling>({ startColumn: '', periodMilliseconds: 0, timestampFormat: 'iso8601' });
  const settings = reactive({ minutes: 0, offset: '', startColumn: '', endColumn: '', timestampFormat: 'iso8601' as CSVSampling['timestampFormat'], assetEnd: 'inclusive' as 'inclusive' | 'exclusive' });
  let inspection: InspectedCSV | undefined;
  let cube: LazyDataCube | undefined;
  let controller: AbortController | undefined;
  let generation = 0;
  let featureGeneration = 0;
  let disposed = false;
  let preparation: AbortController | undefined;
  const reload = ref(0);
  const title = computed(() => String(feature.value?.effectiveProperties.title ?? feature.value?.id ?? 'Data viewer'));
  const warn = (message: string) => { if (!warnings.value.includes(message)) warnings.value = [...warnings.value, message]; };
  const dateValue = (value: unknown) => typeof value === 'string' ? value.slice(0, 10) : '';

  function cancel() {
    clearTimeout(rangeTimer);
    generation++;
    controller?.abort();
    if (status.value === 'loading') status.value = 'paused';
  }

  async function load() {
    cancel();
    if (!cube || !selected.value.length) { chunks.value = []; status.value = 'idle'; return; }
    const current = generation;
    const active = cube;
    const signal = (controller = new AbortController()).signal;
    const [from, until] = timeRange.value;
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from) { error.value = 'Choose a valid date range.'; status.value = 'error'; return; }
    status.value = 'loading'; error.value = ''; failures.value = [];
    expected.value = active.sources.filter(source => source.start < until && source.end > from).length;
    chunks.value = chunks.value.filter(chunk => chunk.start < until && chunk.end > from);
    try {
      for await (const event of active.stream({ variables: selected.value, start: from, end: until, signal })) {
        if (current !== generation) return;
        if (event.status === 'error') {
          failures.value = [...failures.value, { id: event.source.id, message: String(event.error instanceof Error ? event.error.message : event.error) }];
          continue;
        }
        const chunk = event.chunk;
        const entries = await Promise.all([...chunk.variables].map(async ([name, array]) => [name, await array.toTypedArray()] as const));
        if (current !== generation) return;
        const time = chunk.variables.values().next().value?.coords.get('time')?.values;
        if (!time) throw new Error('The loaded variable has no time coordinate.');
        chunks.value = [...chunks.value.filter(existing => existing.id !== chunk.source.id), { id: chunk.source.id, start: chunk.source.start, end: chunk.source.end, time,
          values: new Map(entries), related: new Map([...chunk.measurements].map(([name, measurement]) => [name, measurement.related.map(relation => relation.metadata.column)])) }]
          .sort((left, right) => left.start - right.start);
      }
      if (current === generation) status.value = 'ready';
    } catch (cause) {
      if (current !== generation || signal.aborted) return;
      error.value = cause instanceof Error ? cause.message : String(cause); status.value = 'error';
    }
  }

  async function apply() {
    cancel(); cube?.dispose(); cube = undefined;
    chunks.value = [];
    if (!feature.value || !inspection) return;
    const current = featureGeneration;
    const request = generation;
    try {
      const api = await ndarray();
      if (disposed || current !== featureGeneration || request !== generation) return;
      const offset = settings.offset.trim() === '' ? undefined : Number(settings.offset);
      if (offset !== undefined) warnings.value = warnings.value.filter(message => !message.startsWith('CSV timestamps have no timezone'));
      const configured = { startColumn: settings.startColumn, endColumn: settings.endColumn || undefined,
        timestampFormat: settings.timestampFormat, periodMilliseconds: settings.minutes * 60000, timezoneOffsetMinutes: offset };
      Object.assign(sampling, configured);
      cube = api.createCSVFeatureCube(feature.value, { sampling: configured, assetEnd: settings.assetEnd,
        variables: variables.value.map(variable => ({ ...variable, related: [...(variable.related ?? []),
          ...(quality[variable.name] && !variable.related?.some(relation => relation.column === quality[variable.name]) ? [{ column: quality[variable.name]!, relation: 'quality_flag' }] : [])] })),
        documents: new Map([[inspection.key, inspection.document]]), loadDocument: inspection.loadDocument,
        resolveHref, onWarning: warn });
      timeBounds.value = cube.sources.reduce<TimeRange>((bounds, source) => [Math.min(bounds[0], source.start), Math.max(bounds[1], source.end)], [Infinity, -Infinity]);
      timeRange.value = clampRange(timeRange.value, timeBounds.value);
      clearTimeout(rangeTimer);
      await load();
    } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); status.value = 'error'; }
  }

  function choose(names: readonly string[] | undefined) {
    const available = new Set(variables.value.map(variable => variable.name));
    if (names?.some(name => !available.has(name))) warn('Some selected catalog variables are absent from the CSV. Choose actual column names below.');
    selected.value = names === undefined ? variables.value.slice(0, 1).map(variable => variable.name) : [...new Set(names.filter(name => available.has(name)))];
  }

  function retry() {
    if (cube) return load();
    if (inspection) return apply();
    reload.value++;
  }

  watch([href, reload], async ([value]) => {
    const current = ++featureGeneration;
    preparation?.abort();
    const signal = (preparation = new AbortController()).signal;
    cancel(); cube?.dispose(); cube = undefined; inspection = undefined;
    if (feature.value && feature.value.href !== value) forgetFeature(feature.value.href);
    feature.value = undefined; chunks.value = []; variables.value = []; selected.value = []; warnings.value = []; failures.value = []; error.value = '';
    for (const name of Object.keys(quality)) delete quality[name];
    status.value = 'preparing';
    try {
      if (!value) throw new Error('Open an Item from the STAC Browser.');
      const loaded = await loadViewerFeature(value, collection(), signal);
      if (disposed || current !== featureGeneration) return;
      feature.value = loaded;
      const inspected = await inspectFeatureCSV(loaded, resolveHref);
      if (disposed || current !== featureGeneration) return;
      inspection = inspected;
      variables.value = inspection.variables;
      inspection.warnings.forEach(warn);
      Object.assign(settings, { startColumn: inspection.sampling.startColumn, endColumn: inspection.sampling.endColumn ?? '',
        timestampFormat: inspection.sampling.timestampFormat, minutes: inspection.sampling.periodMilliseconds / 60000, offset: '' });
      const assets = csvAssets(loaded);
      minimum.value = dateValue(assetMetadata(loaded, assets[0]!.key).start_datetime);
      maximum.value = dateValue(assetMetadata(loaded, assets.at(-1)!.key).end_datetime);
      start.value = minimum.value;
      const boundary = new Date(`${minimum.value}T00:00:00Z`);
      boundary.setUTCMonth(boundary.getUTCMonth() + 3);
      end.value = Number.isFinite(boundary.getTime()) ? new Date(Math.min(boundary.getTime() - 86400000, Date.parse(`${maximum.value}T00:00:00Z`))).toISOString().slice(0, 10) : maximum.value;
      timeRange.value = [Date.parse(`${start.value}T00:00:00Z`), Date.parse(`${end.value}T00:00:00Z`) + 86400000];
      cursorTime.value = undefined;
      choose(requested());
      if (settings.minutes > 0) await apply(); else status.value = 'idle';
    } catch (cause) {
      if (disposed || current !== featureGeneration) return;
      error.value = cause instanceof Error ? cause.message : String(cause); status.value = 'error';
    }
  }, { immediate: true });

  watch(requested, names => { if (inspection) { choose(names); void load(); } }, { deep: true });
  watch(timeRange, () => {
    clearTimeout(rangeTimer);
    if (cube) rangeTimer = setTimeout(() => void load(), 100);
  }, { flush: 'sync' });
  onScopeDispose(() => { disposed = true; featureGeneration++; clearTimeout(rangeTimer); preparation?.abort(); cancel(); cube?.dispose(); if (feature.value) forgetFeature(feature.value.href); });
  return { feature, variables, selected, chunks, warnings, failures, error, status, title, start, end, minimum, maximum, expected, settings, sampling, quality, timeRange, timeBounds, cursorTime, load, apply, cancel, retry };
}
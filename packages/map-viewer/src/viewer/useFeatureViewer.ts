import { computed, onScopeDispose, reactive, ref, shallowRef, watch } from 'vue';
import type { DataFeature } from '@observatory/data';
import { csvSampleTime, parseCSVTimestamp, planCSVFeatureCube, type CSVSampling } from '@observatory/data/csv';
import { parseUTC } from '@observatory/data/temporal';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { assetMetadata, csvAssets, createFeatureSource, hasRasterAssets, type HrefResolver, type InspectedCSV } from './feature-source';
import { createSeriesClient, type SeriesClient } from './series-client';
import type { SeriesSourceSpec, SourceEvent } from './series-protocol';
import { clampRange, type TimeRange } from '../time-range';
import { type MetadataRewrite, type NetCDFSource } from './netcdf-source';
import type { LayerUncertaintyBinding, LayerUncertaintyInterval, UncertaintyBindingRole } from './layers';

const UNCERTAINTY_RELATIONS = new Set(['standard_error', 'random_uncertainty', 'systematic_uncertainty']);
const INTERVAL_RELATIONS = new Set(['lower_bound', 'upper_bound']);
function relationToBindingRole(relation: string): UncertaintyBindingRole {
  return relation === 'random_uncertainty' ? 'random' : relation === 'systematic_uncertainty' ? 'systematic' : 'standard_error';
}
function bindingRoleToRelation(role: UncertaintyBindingRole): string {
  return role === 'random' ? 'random_uncertainty' : role === 'systematic' ? 'systematic_uncertainty' : 'standard_error';
}

let sessions = 0;

/** One feature's CSV session. Data lives in the series engine; pass a shared client so charts can combine features. */
export function useFeatureViewer(
  href: () => string,
  requested: () => readonly string[] | undefined,
  collection: () => string | undefined,
  resolveHref: HrefResolver = href => href,
  source = createFeatureSource(),
  series?: SeriesClient,
  requestedUncertainty?: () => Readonly<Record<string, readonly LayerUncertaintyBinding[] | undefined>> | undefined,
  requestedUncertaintyIntervals?: () => Readonly<Record<string, readonly LayerUncertaintyInterval[] | undefined>> | undefined,
) {
  const { forgetFeature, inspectFeatureCSV, loadViewerFeature, retainFeature } = source;
  const sourceId = `feature-${++sessions}`;
  // The feature href this viewer holds in the shared source; released when the viewer moves on or is disposed.
  let held: string | undefined;
  const release = () => { if (held !== undefined) { forgetFeature(held); held = undefined; } };
  let ownedClient: SeriesClient | undefined;
  const client = () => series ?? (ownedClient ??= createSeriesClient());
  let unlisten: (() => void) | undefined;
  const feature = shallowRef<DataFeature>();
  const variables = shallowRef<readonly ChunkVariable[]>([]);
  const selected = ref<string[]>([]);
  const loaded = ref(0);
  const warnings = ref<string[]>([]);
  const rewrites = ref<MetadataRewrite[]>([]);
  const raster = shallowRef<NetCDFSource>();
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
  const uncertainty = reactive<Record<string, LayerUncertaintyBinding[]>>({});
  const uncertaintyIntervals = reactive<Record<string, LayerUncertaintyInterval[]>>({});
  const sampling = reactive<CSVSampling>({ startColumn: '', periodMilliseconds: 0, timestampFormat: 'iso8601' });
  const settings = reactive({ minutes: 0, calendarStep: '', irregular: false, origin: '', offset: '', startColumn: '', endColumn: '', timestampFormat: 'iso8601' as CSVSampling['timestampFormat'], assetEnd: 'inclusive' as 'inclusive' | 'exclusive' });
  let inspection: InspectedCSV | undefined;
  let rangeInitialized = false;
  let spec: SeriesSourceSpec | undefined;
  let opened = false;
  let generation = 0;
  let finish: (() => void) | undefined;
  let featureGeneration = 0;
  let disposed = false;
  let preparation: AbortController | undefined;
  const reload = ref(0);
  const title = computed(() => String(feature.value?.effectiveProperties.title ?? feature.value?.id ?? 'Data viewer'));
  const warn = (message: string) => { if (!warnings.value.includes(message)) warnings.value = [...warnings.value, message]; };
  const resolve = (href: string) => resolveHref(href, warn);
  const dateValue = (value: unknown) => typeof value === 'string' ? value.slice(0, 10) : '';

  function settle() {
    finish?.();
    finish = undefined;
  }

  function supersede() {
    clearTimeout(rangeTimer);
    generation++;
    settle();
  }

  function cancel() {
    const loading = status.value === 'loading';
    supersede();
    if (loading) { client().cancel(sourceId); status.value = 'paused'; }
  }

  function receive(event: SourceEvent) {
    if (event.type === 'warning') { warn(event.message); return; }
    if (event.generation !== generation) return;
    if (event.type === 'loaded') {
      loaded.value++;
      if (event.coverage) {
        const entireRange = timeRange.value[0] === timeBounds.value[0] && timeRange.value[1] === timeBounds.value[1];
        const expanded: TimeRange = [Math.min(timeBounds.value[0], event.coverage[0]), Math.max(timeBounds.value[1], event.coverage[1])];
        if (expanded[0] !== timeBounds.value[0] || expanded[1] !== timeBounds.value[1]) {
          timeBounds.value = expanded;
          if (entireRange) timeRange.value = expanded;
        }
      }
    }
    else if (event.type === 'failed') failures.value = [...failures.value, { id: event.chunk, message: event.message }];
    else if (event.type === 'done') { status.value = 'ready'; settle(); }
    else { error.value = event.message; status.value = 'error'; settle(); }
  }

  function close() {
    cancel();
    spec = undefined;
    if (!opened) return;
    opened = false;
    client().close(sourceId);
  }

  /** Resolves when this load finishes, fails or is superseded. The engine replaces a running load itself. */
  function load(): Promise<void> {
    if (raster.value) { status.value = 'ready'; return Promise.resolve(); }
    const loading = status.value === 'loading';
    supersede();
    loaded.value = 0;
    const stop = (next: 'idle' | 'error') => { if (loading && opened) client().cancel(sourceId); status.value = next; return Promise.resolve(); };
    if (!spec || !selected.value.length) { expected.value = 0; return stop('idle'); }
    const [from, until] = timeRange.value;
    if (!Number.isFinite(from) || !Number.isFinite(until) || until <= from) { error.value = 'Choose a valid date range.'; return stop('error'); }
    status.value = 'loading'; error.value = ''; failures.value = [];
    expected.value = spec.plan.sources.filter(chunk => chunk.coverage === null || (chunk.coverage?.[0] ?? chunk.start) < until && (chunk.coverage?.[1] ?? chunk.end) > from).length;
    unlisten ??= client().listen(sourceId, receive);
    if (!opened) { client().open(sourceId, spec); opened = true; }
    const done = new Promise<void>(resolve => { finish = resolve; });
    client().load(sourceId, generation, selected.value, [from, until]);
    return done;
  }

  async function apply() {
    close();
    if (!feature.value || !inspection) return;
    try {
      const offset = settings.offset.trim() === '' ? undefined : Number(settings.offset);
      if (offset !== undefined) warnings.value = warnings.value.filter(message => !message.startsWith('CSV timestamps have no timezone'));
      const configured: CSVSampling = { ...inspection.sampling, startColumn: settings.startColumn, endColumn: settings.endColumn || undefined,
        timestampFormat: settings.timestampFormat, periodMilliseconds: settings.minutes * 60000,
        calendarStep: settings.irregular ? undefined : settings.calendarStep || undefined, step: undefined, irregular: settings.irregular,
        origin: settings.irregular || !settings.origin.trim() ? undefined : parseUTC(settings.origin.trim()),
        toleranceMilliseconds: settings.irregular ? undefined : inspection.sampling.toleranceMilliseconds, timezoneOffsetMinutes: offset };
      Object.assign(sampling, configured);
      const plan = planCSVFeatureCube(feature.value, { sampling: configured, assetEnd: settings.assetEnd, resolveHref: resolve, onWarning: warn,
        interval: asset => {
          if (asset.key === inspection!.key && configured.calendarStep === 'P1Y' && configured.timestampFormat === 'yyyy' && configured.startColumn === inspection!.sampling.startColumn && inspection!.interval) {
            const column = inspection!.document.header.indexOf(configured.startColumn);
            const times = inspection!.document.rows.map(row => row[column]!.trim()).filter(Boolean).map(value => parseCSVTimestamp(value, configured, () => warn('CSV timestamps have no timezone; UTC is assumed.')));
            const start = times.reduce((minimum, time) => Math.min(minimum, time), Infinity);
            const last = times.reduce((maximum, time) => Math.max(maximum, time), -Infinity);
            return { start, end: csvSampleTime(last, 1, configured) };
          }
          return undefined;
        },
        variables: variables.value.map(variable => {
          const baseNonUnc = (variable.related ?? []).filter(relation =>
            !UNCERTAINTY_RELATIONS.has(relation.relation) && !INTERVAL_RELATIONS.has(relation.relation));
          const chosenUnc = uncertainty[variable.name];
          const uncRels = chosenUnc !== undefined
            ? chosenUnc.filter(b => b.variable && b.variable !== variable.name).map(binding => {
              const existing = variable.related?.find(rel => rel.column === binding.variable && UNCERTAINTY_RELATIONS.has(rel.relation));
              return existing && relationToBindingRole(existing.relation) === binding.role
                ? existing
                : { column: binding.variable, relation: bindingRoleToRelation(binding.role), provenance: 'selected' };
            })
            : (variable.related ?? []).filter(relation => UNCERTAINTY_RELATIONS.has(relation.relation));
          const chosenIntervals = uncertaintyIntervals[variable.name];
          const intervalRels = chosenIntervals !== undefined
            ? chosenIntervals.filter(b => b.lower && b.upper && b.lower !== variable.name && b.upper !== variable.name).flatMap((interval, idx) => {
              const intervalId = interval.id || `interval_${idx + 1}`;
              const meta = {
                intervalId,
                provenance: 'selected',
                ...(interval.coverage !== undefined ? { coverage: interval.coverage } : {}),
                ...(interval.label ? { label: interval.label } : {}),
              };
              return [
                { column: interval.lower, relation: 'lower_bound', ...meta },
                { column: interval.upper, relation: 'upper_bound', ...meta },
              ];
            })
            : (variable.related ?? []).filter(relation => INTERVAL_RELATIONS.has(relation.relation));
          return {
            ...variable,
            related: [
              ...baseNonUnc,
              ...uncRels,
              ...intervalRels,
              ...(quality[variable.name] && !baseNonUnc.some(relation => relation.column === quality[variable.name])
                ? [{ column: quality[variable.name]!, relation: 'quality_flag' }] : []),
            ],
          };
        }) });
      spec = { plan, sampling: configured, documents: { [inspection.key]: inspection.document } };
      timeBounds.value = plan.sources.reduce<TimeRange>((bounds, chunk) => [Math.min(bounds[0], chunk.coverage?.[0] ?? chunk.start), Math.max(bounds[1], chunk.coverage?.[1] ?? chunk.end)], [Infinity, -Infinity]);
      timeRange.value = rangeInitialized ? clampRange(timeRange.value, timeBounds.value) : timeBounds.value;
      rangeInitialized = true;
      clearTimeout(rangeTimer);
      await load();
    } catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); status.value = 'error'; }
  }

  function choose(names: readonly string[] | undefined) {
    names = names?.map(name => raster.value?.resolveSelection(name) ?? name);
    const available = new Set(variables.value.map(variable => variable.name));
    if (names?.some(name => !available.has(name))) warn(raster.value ? 'Some selected catalog variables are absent from the NetCDF. Choose actual variable names below.' : 'Some selected catalog variables are absent from the CSV. Choose actual column names below.');
    selected.value = names === undefined ? variables.value.slice(0, 1).map(variable => variable.name) : [...new Set(names.filter(name => available.has(name)))];
  }

  function syncUncertaintyDefaults(vars: readonly ChunkVariable[]) {
    const external = requestedUncertainty?.() ?? {};
    const externalIntervals = requestedUncertaintyIntervals?.() ?? {};
    for (const variable of vars) {
      const override = external[variable.name];
      if (override !== undefined) {
        uncertainty[variable.name] = override.map(b => ({ ...b }));
      } else if (uncertainty[variable.name] === undefined) {
        const declared = (variable.related ?? []).filter(r => UNCERTAINTY_RELATIONS.has(r.relation));
        if (declared.length) {
          uncertainty[variable.name] = declared.map(r => ({ variable: r.column, role: relationToBindingRole(r.relation) }));
        }
      }
      const intervalOverride = externalIntervals[variable.name];
      if (intervalOverride !== undefined) {
        uncertaintyIntervals[variable.name] = intervalOverride.map(b => ({ ...b }));
      } else {
        delete uncertaintyIntervals[variable.name];
      }
    }
  }

  function setVariableUncertainty(name: string, bindings: readonly LayerUncertaintyBinding[]) {
    uncertainty[name] = bindings.filter(b => b.variable && b.variable !== name).map(b => ({ ...b }));
    if (inspection && spec) void apply();
  }

  function retry() {
    if (spec) return load();
    if (inspection) return apply();
    reload.value++;
  }

  watch([href, reload], async ([value]) => {
    const current = ++featureGeneration;
    preparation?.abort();
    const signal = (preparation = new AbortController()).signal;
    close(); inspection = undefined; raster.value = undefined; rewrites.value = [];
    rangeInitialized = false;
    if (held !== undefined && held !== value) release();
    feature.value = undefined; loaded.value = 0; variables.value = []; selected.value = []; warnings.value = []; failures.value = []; error.value = '';
    for (const name of Object.keys(quality)) delete quality[name];
    for (const name of Object.keys(uncertainty)) delete uncertainty[name];
    for (const name of Object.keys(uncertaintyIntervals)) delete uncertaintyIntervals[name];
    status.value = 'preparing';
    try {
      if (!value) throw new Error('Open an Item from the STAC Browser.');
      const item = await loadViewerFeature(value, collection(), signal);
      if (disposed || current !== featureGeneration) return;
      if (held !== item.href) { release(); retainFeature(item.href); held = item.href; }
      feature.value = item;
      rewrites.value = [...item.metadataRewrites];
      if (hasRasterAssets(item, source.context.sourceAdapters)) {
        const inspected = await source.inspectFeatureNetCDF(item, resolve, rewrite => {
          if (!disposed && current === featureGeneration) rewrites.value = [...rewrites.value.filter(value => value.asset !== rewrite.asset), rewrite];
        });
        if (disposed || current !== featureGeneration) return;
        raster.value = inspected;
        rewrites.value = [...item.metadataRewrites, ...inspected.rewrites];
        variables.value = inspected.variables;
        syncUncertaintyDefaults(inspected.variables);
        const assets = inspected.groups.flatMap(group => group.assets).filter(asset => Number.isFinite(asset.start) && Number.isFinite(asset.end));
        if (assets.length) timeBounds.value = [Math.min(...assets.map(asset => asset.start)), Math.max(...assets.map(asset => asset.end))];
        choose(requested());
        status.value = 'ready';
        return;
      }
      const inspected = await inspectFeatureCSV(item, resolveHref);
      if (disposed || current !== featureGeneration) return;
      inspection = inspected;
      variables.value = inspection.variables;
      syncUncertaintyDefaults(inspection.variables);
      inspection.warnings.forEach(warn);
      Object.assign(settings, { startColumn: inspection.sampling.startColumn, endColumn: inspection.sampling.endColumn ?? '',
        timestampFormat: inspection.sampling.timestampFormat, minutes: inspection.sampling.periodMilliseconds / 60000,
        calendarStep: inspection.sampling.step ?? inspection.sampling.calendarStep ?? '', irregular: inspection.sampling.irregular ?? false,
        origin: inspection.sampling.origin === undefined ? '' : new Date(inspection.sampling.origin).toISOString(),
        offset: inspection.sampling.timezoneOffsetMinutes === undefined ? '' : String(inspection.sampling.timezoneOffsetMinutes) });
      const assets = csvAssets(item);
      minimum.value = dateValue(assetMetadata(item, assets[0]!.key).start_datetime);
      maximum.value = dateValue(assetMetadata(item, assets.at(-1)!.key).end_datetime);
      start.value = minimum.value;
      end.value = maximum.value;
      timeRange.value = [Date.parse(`${start.value}T00:00:00Z`), Date.parse(`${end.value}T00:00:00Z`) + 86400000];
      cursorTime.value = undefined;
      choose(requested());
      if (settings.irregular || settings.minutes > 0 || settings.calendarStep) await apply();
      else { error.value = 'Data loading blocked: CSV sampling period is not defined. Set the sampling interval in the STAC Browser for this viewer session.'; status.value = 'error'; }
    } catch (cause) {
      if (disposed || current !== featureGeneration) return;
      error.value = cause instanceof Error ? cause.message : String(cause); status.value = 'error';
    }
  }, { immediate: true });

  watch(requested, names => { if (inspection || raster.value) { choose(names); void load(); } }, { deep: true });
  watch(() => JSON.stringify([requestedUncertainty?.() ?? null, requestedUncertaintyIntervals?.() ?? null]), () => {
    if (!variables.value.length) return;
    syncUncertaintyDefaults(variables.value);
    if (inspection && spec) void apply();
  });
  watch(timeRange, () => {
    clearTimeout(rangeTimer);
    if (spec) rangeTimer = setTimeout(() => void load(), 100);
  }, { flush: 'sync' });
  onScopeDispose(() => {
    disposed = true; featureGeneration++; clearTimeout(rangeTimer); preparation?.abort(); close(); unlisten?.();
    ownedClient?.dispose();
    release();
  });
  return { sourceId, feature, variables, selected, loaded, warnings, rewrites, raster, failures, error, status, title, start, end, minimum, maximum, expected, settings, sampling, quality, uncertainty, setVariableUncertainty, timeRange, timeBounds, cursorTime, load, apply, cancel, retry };
}
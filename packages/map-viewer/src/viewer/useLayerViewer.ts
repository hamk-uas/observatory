import { computed, effectScope, markRaw, onScopeDispose, reactive, ref, shallowRef, watch, type EffectScope } from 'vue';
import { createFeatureSource, type FeatureSource, type HrefResolver } from './feature-source';
import { useFeatureViewer } from './useFeatureViewer';
import { createSeriesClient } from './series-client';
import { computeInputs, groupLayerCharts, isComputeLayer, isDataLayer, isGeometryLayer, isSeriesLayer, layerUncertaintyInfo, rasterScaleId, type ChartLayer, type ComputeLayer, type LayerUncertaintyBinding, type ViewerFeature, type ViewerLayer } from './layers';
import { attachDataFrameUncertainty, SpatialComputation } from './spatial-computation';
import { layerDependsOn } from './layer-info';
import { addCoverage, clampRange, spreadInstants, uncoveredRanges, type TimeRange } from '../time-range';
import { rasterLayout, type RasterDisplay } from './raster-tiles';
import { isAnnualRasterGroup } from './netcdf-source';
import { rasterSourceAdaptersFor, type RasterColorRange, type RasterSourceAdapter } from './source-adapters';
import type { DataFeature } from '@observatory/data';
import type { GeometryFeature } from './geometry';
import { isGlobalSpatialRecord, spatialGeometries } from '../catalog/spatial';
import { createEmpty, extend, isEmpty } from 'ol/extent';
import type { MarkdownSource } from '../markdown';
import type { TemporalSeries } from '@observatory/data/computation';
import { floorSampleIndex, sampleTime } from '@observatory/data/temporal';

export interface GeometryState { status: 'loading' | 'ready' | 'error'; title: string; features: readonly GeometryFeature[]; convertedEvenOdd?: boolean; error?: string }
export type ComputedSeriesTransform = (range: TimeRange, read: (range: TimeRange) => AsyncIterable<TemporalSeries>) => AsyncIterable<TemporalSeries>;
const annualMolarFluxMaximum = 15;

/** The first adapter default color scale for a layer, if any. */
function defaultColorRange(adapters: readonly RasterSourceAdapter[], feature: DataFeature | undefined, selection: string, units: string, sequential: boolean): RasterColorRange | undefined {
  for (const adapter of rasterSourceAdaptersFor(adapters, feature)) {
    const range = adapter.defaultColorRange?.({ feature, selection, units, sequential });
    if (range) return range;
  }
}
/**
 * Computed series with more native samples than `threshold` in view first load `points` spread-out samples, `concurrency`
 * at a time, and then the gaps between them in time order, `fillConcurrency` neighbouring gaps at a time.
 */
export const computedSeriesPreview = { threshold: 2048, points: 64, concurrency: 8, fillConcurrency: 4 };

/** Time span represented by an emitted series part: its cell bounds, or its first to last sample. */
function seriesSupport(part: TemporalSeries): TimeRange {
  const { values, bounds } = part.axis;
  if (!values.length) return [0, 0];
  if (bounds) {
    let start = Infinity, end = -Infinity;
    for (let index = 0; index < bounds.start.length; index++) { start = Math.min(start, bounds.start[index]!); end = Math.max(end, bounds.end[index]!); }
    return [start, end];
  }
  return [values[0]!, values.at(-1)! + 1];
}

/** Extends a range to whole UTC aggregation periods (the chart's calendar bins for computed series), so edge bins can complete. */
export function aggregationPeriodRange(range: TimeRange, step: string | undefined): TimeRange {
  if (!step || !(range[1] > range[0])) return range;
  const sampling = { origin: 0, step, timezoneOffsetMinutes: 0 };
  return [sampleTime(sampling, floorSampleIndex(sampling, range[0])), sampleTime(sampling, floorSampleIndex(sampling, range[1] - 1) + 1)];
}

export function useLayerViewer(features: () => readonly ViewerFeature[], layers: () => readonly ViewerLayer[], resolveHref: HrefResolver, source: FeatureSource = createFeatureSource(), hidden: () => readonly string[] = () => [],
  seriesTransforms: () => Readonly<Record<string, ComputedSeriesTransform | undefined>> = () => ({}),
  /** Chart aggregation step per computed layer id; requests then extend to whole aggregation periods. */
  aggregationSteps: () => Readonly<Record<string, string | undefined>> = () => ({})) {
  const series = createSeriesClient();
  const visibleLayers = computed(() => layers().filter(layer => !hidden().includes(layer.id)));
  const dataLayers = computed(() => layers().filter(isDataLayer));
  const createState = (entry: ViewerFeature) => {
    const requested = computed(() => {
      const aliases = new Set(features().filter(feature => feature.href === entry.href).map(feature => feature.id));
      return JSON.stringify([...new Set(dataLayers.value.filter(layer => aliases.has(layer.featureId)).map(layer => layer.variable))].sort());
    });
    const requestedUnc = computed<Record<string, readonly LayerUncertaintyBinding[] | undefined>>(() => {
      const aliases = new Set(features().filter(feature => feature.href === entry.href).map(feature => feature.id));
      const map: Record<string, readonly LayerUncertaintyBinding[] | undefined> = {};
      for (const layer of dataLayers.value) {
        if (aliases.has(layer.featureId) && layer.uncertainty !== undefined) map[layer.variable] = layer.uncertainty;
      }
      return map;
    });
    return reactive(useFeatureViewer(() => entry.href, () => JSON.parse(requested.value) as string[], () => entry.collectionHref, resolveHref, source, series, () => requestedUnc.value));
  };
  type Session = { href: string; state: ReturnType<typeof createState>; scope: EffectScope };
  const sessions = shallowRef<Session[]>([]);
  const timeRange = shallowRef<TimeRange>([0, 1]);
  const cursorTime = ref<number>();
  const mapTime = ref<number>();
  const rasters = shallowRef<RasterDisplay[]>([]);
  const rasterErrors = ref<Record<string, string>>({});
  const rasterLoading = ref(false);
  const colorMaximum = reactive<Record<string, number>>({});
  const colorMinimum = reactive<Record<string, number>>({});
  // The scale each raster started with, so legends can reset user edits.
  const colorDefaults = reactive<Record<string, { maximum: number; minimum?: number }>>({});
  let rasterGeneration = 0;
  let initialized = false;
  const allRasterLayers = computed(() => dataLayers.value.flatMap(layer => {
    const entry = features().find(feature => feature.id === layer.featureId);
    const state = sessions.value.find(session => session.href === entry?.href)?.state;
    const variable = state?.raster?.resolveSelection(layer.variable) ?? layer.variable;
    const bbox = createEmpty();
    if (state?.feature) spatialGeometries(state.feature.stac.raw).forEach(geometry => extend(bbox, geometry.getExtent()));
    return state?.raster && state.variables.some(definition => definition.name === variable) ? [{ ...layer, variable, source: state.raster, sourceTitle: state.title, bbox: isEmpty(bbox) ? undefined : bbox }] : [];
  }));
  const computation = shallowRef<SpatialComputation>();
  const computationErrors = ref<Record<string, string>>({});
  const computationLoading = ref<string[]>([]);
  const computedMetadata = shallowRef<Record<string, Readonly<Record<string, unknown>>>>({});
  const computeLayers = computed(() => layers().filter(isComputeLayer));
  watch([() => layers(), allRasterLayers], (_value, previous) => {
    const definition = (values: readonly ViewerLayer[]) => JSON.stringify(values.map(({ hidden: _hidden, keepListed: _keepListed, hideFootprint: _hideFootprint, hideLabel: _hideLabel, colorMinimum: _colorMinimum, colorMaximum: _colorMaximum, ...layer }) => layer));
    if (previous?.[0] && layers() !== previous[0] && definition(layers()) === definition(previous[0])
      && allRasterLayers.value.length === previous[1]?.length
      && allRasterLayers.value.every((layer, index) => {
        const old = previous[1]![index]!;
        return layer.id === old.id && layer.source === old.source && layer.variable === old.variable && layer.sourceTitle === old.sourceTitle;
      })) return;
    // A removed layer, or a data layer whose source or variable changed under the same id (for example a thematic method
    // switch), no longer owns its scale: forget it, so the next data gets its own default.
    const dataKey = (layer: ViewerLayer | undefined) => layer && isDataLayer(layer) ? JSON.stringify([layer.featureId, layer.variable]) : undefined;
    for (const old of previous?.[0] ?? []) {
      const current = layers().find(layer => layer.id === old.id);
      if (!current || dataKey(current) !== dataKey(old)) { delete colorMaximum[old.id]; delete colorMinimum[old.id]; delete colorDefaults[old.id]; }
    }
    const prior = previous?.[0]?.filter(isComputeLayer) ?? [];
    const changed = layers().filter(isComputeLayer).filter(layer => {
      const old = prior.find(old => old.id === layer.id);
      return JSON.stringify(layer.compute) !== JSON.stringify(old?.compute) || layer.unit !== old?.unit;
    });
    for (const layer of layers()) if (changed.some(input => layerDependsOn(layer.id, input.id, layers()))) {
      delete colorMaximum[layer.id]; delete colorMinimum[layer.id]; delete colorDefaults[layer.id];
    }
    computation.value?.dispose();
    computation.value = undefined;
    computationErrors.value = {};
    computedMetadata.value = {};
    if (!computeLayers.value.length) return;
    try { computation.value = new SpatialComputation(layers(), new Map(allRasterLayers.value.map(layer => [layer.id, layer])), { geometries: source.context.geometries }); }
    catch (error) { computationErrors.value.graph = error instanceof Error ? error.message : String(error); }
  }, { immediate: true });
  const uncertaintyInputs = computed<Record<string, { hasUncertainty: boolean; needsSpatialCorrelation: boolean }>>(() => {
    const currentLayers = layers();
    const resolveVar = (dataLayer: Extract<ViewerLayer, { featureId: string }>) => {
      const entry = features().find(f => f.id === dataLayer.featureId);
      const state = sessions.value.find(s => s.href === entry?.href)?.state;
      if (!state) return undefined;
      const varName = state.raster?.resolveSelection(dataLayer.variable) ?? dataLayer.variable;
      return state.variables.find(v => v.name === varName);
    };
    return Object.fromEntries(currentLayers.map(layer => [layer.id, layerUncertaintyInfo(layer.id, currentLayers, resolveVar)]));
  });
  // Visibility edits elsewhere (and republished layer objects) keep the same selection, so running series are not restarted.
  const reductions = computed<ComputeLayer[]>(previous => {
    const next = computeLayers.value.filter(layer => isSeriesLayer(layer, layers()) && !hidden().includes(layer.id));
    const depSignature = (id: string) => dataLayers.value
      .filter(dl => layerDependsOn(id, dl.id, layers()))
      .map(dl => [dl.id, dl.variable, dl.uncertainty ?? null]);
    const definition = (layer: ComputeLayer) => JSON.stringify([layer.id, layer.compute, layer.name, layer.unit, depSignature(layer.id)]);
    return previous && previous.length === next.length && previous.every((layer, index) => definition(layer) === definition(next[index]!)) ? previous : next;
  });
  const computationBounds = computed<TimeRange[]>(() => reductions.value.flatMap(layer => {
    if (!computation.value?.dependenciesReady(layer.id)) return [];
    const { source, variable } = computation.value.source(layer.id);
    return source.groups.filter(group => group.variables.some(value => value.name === variable)).flatMap(group => group.assets)
      .filter(asset => Number.isFinite(asset.start) && asset.end > asset.start).map(asset => [asset.start, asset.end] as TimeRange);
  }));
  const timeBounds = computed<TimeRange>(() => {
    const bounds = [...sessions.value.filter(session => !session.state.raster).map(session => session.state.timeBounds), ...computationBounds.value].filter(bounds => bounds[1] > 1);
    return bounds.length ? [Math.min(...bounds.map(bounds => bounds[0])), Math.max(...bounds.map(bounds => bounds[1]))] : [0, 1];
  });
  watch(() => features().map(feature => `${feature.id}\n${feature.href}\n${feature.collectionHref ?? ''}`).join('\n'), () => {
    const remaining = new Set(features().map(feature => feature.href));
    const next = sessions.value.filter(session => {
      if (remaining.has(session.href)) return true;
      session.scope.stop();
      return false;
    });
    for (const entry of features()) {
      if (next.some(session => session.href === entry.href)) continue;
      if (entry.feature) source.rememberFeature(entry.feature);
      const scope = effectScope(true);
      const state = scope.run(() => createState(entry))!;
      next.push({ href: entry.href, state, scope });
    }
    sessions.value = next;
    if (!next.length) { initialized = false; timeRange.value = [0, 1]; }
  }, { immediate: true });
  watch(timeBounds, (bounds, previousBounds) => {
    if (bounds[1] <= 1) return;
    if (!initialized || (timeRange.value[0] === previousBounds[0] && timeRange.value[1] === previousBounds[1])) {
      timeRange.value = bounds;
      initialized = true;
    } else timeRange.value = clampRange(timeRange.value, bounds);
  }, { flush: 'sync' });
  watch([timeRange, () => sessions.value.map(session => session.state.timeBounds)], () => {
    if (!initialized) return;
    for (const session of sessions.value) {
      if (session.state.timeBounds[1] <= 1) continue;
      if (session.state.timeRange[0] !== timeRange.value[0] || session.state.timeRange[1] !== timeRange.value[1]) session.state.timeRange = timeRange.value;
    }
  }, { deep: true });
  const sourceDescriptions = (id: string): MarkdownSource[] => dataLayers.value
    .filter(layer => layerDependsOn(id, layer.id, layers()))
    .flatMap(layer => {
      const entry = features().find(feature => feature.id === layer.featureId);
      const feature = sessions.value.find(session => session.href === entry?.href)?.state.feature;
      const text = feature?.effectiveProperties.description;
      if (!feature || typeof text !== 'string' || !text.trim()) return [];
      const links = feature.stac.raw.links;
      const collectionHref = entry?.collectionHref ?? (Array.isArray(links) ? links.find(link => link && link.rel === 'collection' && typeof link.href === 'string')?.href : undefined);
      const inherited = !Object.hasOwn(feature.ownProperties, 'description');
      return [{ text, baseHref: inherited && collectionHref ? new URL(collectionHref, feature.href).href : feature.href }];
    });
  const allChartLayers = computed<ChartLayer[]>(() => layers().flatMap((layer, order) => {
    if (isComputeLayer(layer)) {
      if (!isSeriesLayer(layer, layers()) || !computation.value?.dependenciesReady(layer.id)) return [];
      const name = layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})`;
      return [{ id: layer.id, featureId: layer.id, variable: name, definition: { name, metadata: computedMetadata.value[layer.id] },
        sourceTitle: name, source: `compute:${layer.id}`, descriptions: sourceDescriptions(layer.id), order }];
    }
    if (!isDataLayer(layer)) return [];
    const entry = features().find(feature => feature.id === layer.featureId);
    const state = sessions.value.find(session => session.href === entry?.href)?.state;
    const definition = state?.variables.find(variable => variable.name === layer.variable);
    return state && definition && !state.raster ? [{ ...layer, definition, sourceTitle: state.title, source: state.sourceId, descriptions: sourceDescriptions(layer.id), order }] : [];
  }));
  const chartLayers = computed(() => allChartLayers.value.filter(layer => !hidden().includes(layer.id)));
  const allCharts = computed(() => groupLayerCharts(allChartLayers.value));
  const charts = computed(() => groupLayerCharts(chartLayers.value));
  const rasterLayers = computed(() => visibleLayers.value.flatMap(layer => {
    if (isDataLayer(layer)) return allRasterLayers.value.filter(candidate => candidate.id === layer.id);
    const runtime = computation.value;
    if (!isComputeLayer(layer) || isSeriesLayer(layer, layers()) || !runtime?.dependenciesReady(layer.id)) return [];
    const base = runtime.source(layer.id);
    const sourceTitle = layer.name ?? `${layer.compute.kind}(${layer.id})`;
    let quantity: ViewerLayer | undefined = layer;
    while (quantity && isComputeLayer(quantity) && quantity.compute.kind === 'mask') {
      const input: string = quantity.compute.input;
      quantity = layers().find(candidate => candidate.id === input);
    }
    const inherited = quantity && isDataLayer(quantity)
      ? base.source.variables.find(value => value.name === base.variable)?.metadata : undefined;
    const groups = base.source.groups.filter(group => group.variables.some(value => value.name === base.variable)).map(group => ({
      ...group, variables: [{ name: layer.id, metadata: { ...inherited, 'viewer:kind': 'raster', 'viewer:time-dependent': group.variables.find(value => value.name === base.variable)?.metadata?.['viewer:time-dependent'] } }],
    }));
    const source = { ...base.source, groups, variables: groups.flatMap(group => group.variables), frames: undefined,
      frame: (_variable: string, instant: number) => runtime.frame(layer.id, instant) };
    return [{ id: layer.id, featureId: layer.id, variable: layer.id, source, sourceTitle, bbox: undefined }];
  }));
  const rasterBounds = computed<TimeRange>(() => {
    const loaded = rasters.value.filter(raster => rasterLayers.value.some(layer => layer.id === raster.id)).map(raster => raster.frame.asset);
    const assets = [...rasterLayers.value.flatMap(layer => layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable)).flatMap(group => group.assets)), ...loaded].filter(asset => Number.isFinite(asset.start) && Number.isFinite(asset.end));
    return assets.length ? [Math.min(...assets.map(asset => asset.start)), Math.max(...assets.map(asset => asset.end))] : [0, 1];
  });
  // New and out-of-range map times start at the latest data: the last year's nominal date for annual groups, the last
  // known native time of an asset, or the end of the bounds when an asset's times are not yet known.
  const latestMapTime = (bounds: TimeRange) => {
    let latest: { end: number; time: number } | undefined;
    for (const layer of rasterLayers.value) for (const group of layer.source.groups) {
      if (!group.variables.some(variable => variable.name === layer.variable)) continue;
      for (const asset of group.assets) {
        if (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || (latest && asset.end <= latest.end)) continue;
        const time = isAnnualRasterGroup(group) ? Date.UTC(new Date(asset.end - 1).getUTCFullYear(), 0, 1)
          : asset.times?.length ? asset.times.at(-1)! : asset.end - 1;
        latest = { end: asset.end, time };
      }
    }
    const time = latest?.time ?? bounds[1] - 1;
    return time >= bounds[0] && time < bounds[1] ? time : bounds[1] - 1;
  };
  watch(rasterBounds, bounds => {
    if (bounds[1] > 1 && (mapTime.value === undefined || mapTime.value < bounds[0] || mapTime.value >= bounds[1])) mapTime.value = latestMapTime(bounds);
  }, { immediate: true, flush: 'sync' });
  watch([rasterLayers, mapTime], async (_values, _old, onCleanup) => {
    const current = ++rasterGeneration;
    rasterLoading.value = !!rasterLayers.value.length;
    rasterErrors.value = {};
    rasters.value = rasters.value.filter(raster => rasterLayers.value.some(layer => layer.id === raster.id));
    let timer: ReturnType<typeof setTimeout> | undefined;
    let resume: (() => void) | undefined;
    onCleanup(() => { clearTimeout(timer); resume?.(); });
    await new Promise<void>(resolve => { resume = resolve; timer = setTimeout(resolve, 80); });
    if (current !== rasterGeneration) return;
    const next = await Promise.all(rasterLayers.value.map(async (layer): Promise<RasterDisplay[]> => {
      try {
        const frames = layer.source.frames ? await layer.source.frames(layer.variable, mapTime.value ?? 0)
          : [await layer.source.frame(layer.variable, mapTime.value ?? 0)].filter((frame): frame is NonNullable<typeof frame> => !!frame);
        if (current !== rasterGeneration) return [];
        const frame = frames[0];
        if (!frame) return [];
        frames.forEach(rasterLayout);
        const metadata = layer.source.variables.find(variable => variable.name === layer.variable)?.metadata;
        const sequential = (metadata?.['viewer:color-scale'] ?? frame.variable.attrs['viewer:color-scale']) === 'sequential';
        const scaleId = rasterScaleId(layer.id, layers());
        if (colorMaximum[scaleId] === undefined) {
          const stored = metadata?.['viewer:color-range'] ?? frame.variable.attrs['viewer:color-range'];
          const original = allRasterLayers.value.find(candidate => candidate.id === scaleId);
          const href = features().find(feature => feature.id === (original?.featureId ?? layer.featureId))?.href;
          const feature = sessions.value.find(session => session.href === href)?.state.feature;
          let adapted: RasterColorRange | undefined;
          if (stored !== undefined) {
            if (!Array.isArray(stored) || stored.length !== 2 || !stored.every(value => typeof value === 'number' && Number.isFinite(value))
              || stored[0] >= stored[1] || (!sequential && stored[0] !== -stored[1])) throw new Error('Invalid stored viewer:color-range: expected ordered finite bounds (symmetric for a divergent scale).');
            if (sequential) colorMinimum[scaleId] = stored[0];
            colorMaximum[scaleId] = stored[1];
          } else if ((adapted = defaultColorRange(source.context.sourceAdapters, feature, original?.variable ?? layer.variable, String(frame.variable.attrs.units), sequential))) {
            if (sequential) colorMinimum[scaleId] = adapted.minimum ?? 0;
            colorMaximum[scaleId] = adapted.maximum;
          } else if (!sequential && ['mol m-2 year-1', 'mol m^-2 year^-1'].includes(String(frame.variable.attrs.units))) colorMaximum[scaleId] = annualMolarFluxMaximum;
          else {
            if (sequential) colorMinimum[scaleId] = 0;
            colorMaximum[scaleId] = 1;
          }
          colorDefaults[scaleId] = { maximum: colorMaximum[scaleId]!, minimum: sequential ? colorMinimum[scaleId] : undefined };
          applyColorScale(scaleId);
        }
        const viewerLayer = layers().find(candidate => candidate.id === layer.id);
        return frames.map(rawFrame => ({
          id: layer.id,
          frame: viewerLayer && isDataLayer(viewerLayer) ? attachDataFrameUncertainty(rawFrame, viewerLayer, layer.source) : rawFrame,
          maximum: colorMaximum[scaleId]!,
          minimum: sequential ? colorMinimum[scaleId] : undefined,
          sourceTitle: layer.sourceTitle,
        }));
      } catch (error) {
        if (current === rasterGeneration) rasterErrors.value[layer.id] = error instanceof Error ? error.message : String(error);
        return [];
      }
    }));
    if (current !== rasterGeneration) return;
    rasters.value = next.flat();
    rasterLoading.value = false;
  }, { immediate: true });
  const rasterDisplays = computed(() => rasters.value.filter(raster => !hidden().includes(raster.id)).map(raster => {
    const scaleId = rasterScaleId(raster.id, layers());
    return { ...raster, maximum: colorMaximum[scaleId] ?? raster.maximum, minimum: colorMinimum[scaleId] ?? raster.minimum };
  }));
  /** The layer's saved scale (its `colorMinimum`/`colorMaximum`), falling back to the default; undefined until known. */
  function colorScaleBase(scaleId: string): { maximum: number; minimum?: number } | undefined {
    const initial = colorDefaults[scaleId];
    if (!initial) return undefined;
    const layer = layers().find(candidate => candidate.id === scaleId);
    const maximum = layer?.colorMaximum ?? initial.maximum;
    const minimum = initial.minimum === undefined ? undefined : layer?.colorMinimum ?? initial.minimum;
    // Ignore saved values the scale cannot use (reversed bounds, or a non-positive divergent maximum).
    return (minimum !== undefined ? minimum >= maximum : maximum <= 0) ? initial : { maximum, minimum };
  }
  function applyColorScale(scaleId: string, scale = colorScaleBase(scaleId)) {
    if (!scale) return;
    colorMaximum[scaleId] = scale.maximum;
    if (scale.minimum === undefined) delete colorMinimum[scaleId];
    else colorMinimum[scaleId] = scale.minimum;
  }
  /** Restores the saved scale, or with `toDefault` the default scale. */
  function resetColorScale(scaleId: string, toDefault = false) {
    applyColorScale(scaleId, toDefault ? colorDefaults[scaleId] : colorScaleBase(scaleId));
  }
  // Saved scales that change (for example from the URL) replace the displayed ones. A layer that just appeared gets its
  // saved scale once its default is known (in the raster watcher), not from a default left by a previous layer.
  watch(() => JSON.stringify(Object.fromEntries(layers().map(layer => [layer.id, [layer.colorMinimum ?? null, layer.colorMaximum ?? null]]))), (next, previous) => {
    const now: Record<string, unknown> = JSON.parse(next), before: Record<string, unknown> = previous ? JSON.parse(previous) : {};
    for (const id of Object.keys(now)) if (id in before && JSON.stringify(now[id]) !== JSON.stringify(before[id])) applyColorScale(id);
  });
  // Map time applies to time-dependent variables, frames with a time axis, and dated assets (even a single dated GeoTIFF,
  // whose date is then shown and selectable in the Time control).
  const hasMapTime = computed(() => rasterLayers.value.some(layer => layer.source.variables.find(variable => variable.name === layer.variable)?.metadata?.['viewer:time-dependent']
    || layer.source.groups.some(group => group.variables.some(variable => variable.name === layer.variable)
      && group.assets.some(asset => Number.isFinite(asset.start) && Number.isFinite(asset.end) && asset.end > asset.start)))
    || rasters.value.some(raster => raster.frame.axes.time >= 0));
  function stepMapTime(direction: number) {
    const frame = [...rasters.value].filter(raster => raster.frame.times.length).sort((left, right) => {
      const step = (raster: RasterDisplay) => raster.frame.times.length > 1 ? raster.frame.times[1]! - raster.frame.times[0]! : Infinity;
      return step(left) - step(right);
    })[0]?.frame;
    if (!frame) return;
    const next = frame.times[frame.timeIndex + direction];
    mapTime.value = next ?? (direction > 0 ? frame.asset.end : frame.asset.start - 1);
  }
  // Geometry layers are loaded once per definition and shared by layers repeating it.
  const geometries = shallowRef<Record<string, GeometryState>>({});
  watch(() => [...new Set(layers().filter(isGeometryLayer).map(layer => layer.geometry))].join('\n'), joined => {
    const definitions = joined ? joined.split('\n') : [];
    const next: Record<string, GeometryState> = {};
    for (const definition of definitions) {
      const existing = geometries.value[definition];
      if (existing) { next[definition] = existing; continue; }
      const loading: GeometryState = { status: 'loading', title: source.context.geometries.title(definition), features: [] };
      next[definition] = loading;
      source.context.geometries.load(definition).then(
        result => ({ status: 'ready' as const, title: result.title, features: markRaw(result.features), ...(result.convertedEvenOdd ? { convertedEvenOdd: true } : {}) }),
        error => ({ status: 'error' as const, title: loading.title, features: [], error: `${loading.title}: ${error instanceof Error ? error.message : String(error)}` }),
      ).then(state => {
        if (geometries.value[definition] === loading) geometries.value = { ...geometries.value, [definition]: state };
      });
    }
    geometries.value = next;
  }, { immediate: true });
  const geometryLoading = computed(() => Object.values(geometries.value).some(state => state.status === 'loading'));
  const invalidComputationInputs = computed(() => {
    const used = new Set(computeLayers.value.flatMap(layer => computeInputs(layer.compute)));
    return dataLayers.value.filter(layer => used.has(layer.id) && !allRasterLayers.value.some(raster => raster.id === layer.id)).flatMap(layer => {
      const entry = features().find(feature => feature.id === layer.featureId);
      const state = sessions.value.find(session => session.href === entry?.href)?.state;
      return state && !['idle', 'preparing'].includes(state.status) ? [`Computation input ${layer.id} is not an available raster.`] : [];
    });
  });
  // Graph, layer or transform changes restart reductions. Range-only changes keep computed samples
  // and, after the range settles, compute only spans that are not yet covered.
  watch([computation, reductions, seriesTransforms], ([runtime, selected, transforms], _previous, onCleanup) => {
    const ids = selected.map(layer => `compute:${layer.id}`);
    let controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopRange: (() => void) | undefined;
    onCleanup(() => { stopRange?.(); clearTimeout(timer); controller.abort(); ids.forEach(id => series.close(id)); });
    computationLoading.value = [];
    if (!runtime) return;
    const active = selected.filter(layer => runtime.dependenciesReady(layer.id)).map(layer => ({ layer, id: `compute:${layer.id}`,
      name: layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})`, coverage: [] as TimeRange[] }));
    for (const { layer, id, name } of active) {
      delete computationErrors.value[layer.id];
      series.computed(id, name, undefined, true, true, []);
    }
    const settle = (id: string) => { computationLoading.value = computationLoading.value.filter(source => source !== id); };
    const requested = (entry: typeof active[number], range: TimeRange) => aggregationPeriodRange(range, aggregationSteps()[entry.layer.id]);
    const start = (visible: TimeRange) => {
      controller.abort();
      controller = new AbortController();
      const { signal } = controller;
      for (const entry of active) {
        const { layer, id, name } = entry;
        const range = requested(entry, visible);
        const gaps = uncoveredRanges(range, entry.coverage);
        if (!gaps.length) { settle(id); series.computed(id, name, undefined, false, undefined, entry.coverage); continue; }
        if (!computationLoading.value.includes(id)) computationLoading.value = [...computationLoading.value, id];
        series.computed(id, name, undefined, true, undefined, entry.coverage);
        void (async () => {
          try {
            let metadata = '';
            const read = (span: TimeRange) => runtime.series(layer.id, span, signal);
            const fill = async (span: TimeRange) => {
              let reached = span[0];
              for await (const result of transforms[layer.id]?.(span, read) ?? read(span)) {
                if (signal.aborted) return;
                // Parts usually share attributes; republishing them per part would re-render the viewer for every chunk.
                const attrs = JSON.stringify(result.attrs);
                if (attrs !== metadata) { metadata = attrs; computedMetadata.value = { ...computedMetadata.value, [layer.id]: result.attrs }; }
                // Parts arrive in time order, so everything from the span start to this part is final, including
                // the empty time between point samples; aggregated bins are shown once their period is covered.
                const support = seriesSupport(result);
                reached = Math.max(reached, Math.min(support[1], span[1]));
                entry.coverage = addCoverage(addCoverage(entry.coverage, support), [span[0], reached]);
                series.computed(id, name, result, true, undefined, entry.coverage);
              }
              if (!signal.aborted) entry.coverage = addCoverage(entry.coverage, span);
            };
            // Long native series first get exact samples spread over the visible range, so their overall shape
            // appears within seconds; the remaining gaps are then filled in time order.
            const estimate = runtime.estimateSamples(layer.id, range) ?? 0;
            const preview = estimate > computedSeriesPreview.threshold;
            const each = async (spans: readonly TimeRange[], concurrency: number) => {
              let next = 0;
              await Promise.all(Array.from({ length: Math.min(concurrency, spans.length) }, async () => {
                while (next < spans.length && !signal.aborted) {
                  const span = spans[next++]!;
                  if (uncoveredRanges(span, entry.coverage).length) await fill(span);
                }
              }));
            };
            if (preview) {
              // About two average sample spacings, so instantaneous samples without cell bounds are still hit.
              const width = Math.max(1, Math.ceil(2 * (range[1] - range[0]) / estimate));
              const instants = spreadInstants([range[0], Math.max(range[0] + 1, range[1] - width)], computedSeriesPreview.points);
              await each(instants.map(instant => [instant, instant + width]), computedSeriesPreview.concurrency);
            }
            // The preview leaves many short gaps, each holding only a few unread chunks: filled one at a time they
            // would leave most of the read-ahead window idle, so several are filled at once, still taken in time order.
            await each(uncoveredRanges(range, entry.coverage), preview ? computedSeriesPreview.fillConcurrency : 1);
            if (signal.aborted) return;
            series.computed(id, name, undefined, false, undefined, entry.coverage);
            settle(id);
          } catch (error) {
            if (signal.aborted) return;
            entry.coverage = [];
            computationErrors.value[layer.id] = `${name}: ${error instanceof Error ? error.message : String(error)}`;
            series.computed(id, name, undefined, false, true, []);
            settle(id);
          }
        })();
      }
    };
    let started = false;
    if (timeRange.value[1] > 1) { started = true; start(timeRange.value); }
    // Range or aggregation changes compute only what their (period-extended) ranges still lack.
    stopRange = watch([timeRange, () => active.map(entry => aggregationSteps()[entry.layer.id] ?? '').join('\n')], ([range]) => {
      clearTimeout(timer);
      if (range[1] <= 1 || active.every(entry => !uncoveredRanges(requested(entry, range), entry.coverage).length)) return;
      if (!started) { started = true; start(range); return; }
      // Pointer and wheel gestures emit many ranges; compute once the range has settled.
      timer = setTimeout(() => start(timeRange.value), 150);
    });
  }, { immediate: true });
  const globalFeatures = computed(() => features().filter(entry => {
    const feature = sessions.value.find(session => session.href === entry.href)?.state.feature;
    return feature && isGlobalSpatialRecord(feature.stac.raw);
  }).map(entry => entry.id));
  // Tabular layers of one feature share a single map location, ordered and colored like their Layers row.
  const mapRecords = computed(() => {
    const records: { key: string; record: unknown; order: number; raster: boolean; colorKey: string; label: string; labelOrder: number; hideFootprint?: boolean; hideLabel?: boolean }[] = [];
    const tabular = new Map<string, number>();
    layers().forEach((layer, order) => {
      if (isDataLayer(layer) && !tabular.has(layer.featureId) && !rasterLayers.value.some(candidate => candidate.id === layer.id)) tabular.set(layer.featureId, order);
    });
    layers().forEach((layer, order) => {
      if (hidden().includes(layer.id)) return;
      const appearance = { hideFootprint: layer.hideFootprint, hideLabel: layer.hideLabel, labelOrder: order };
      if (isGeometryLayer(layer)) {
        const label = layer.name ?? source.context.geometries.title(layer.geometry);
        for (const feature of geometries.value[layer.geometry]?.features ?? []) records.push({ key: layer.id, record: feature, order, raster: false, colorKey: layer.id, label, ...appearance });
        return;
      }
      if (!isDataLayer(layer)) {
        if (isComputeLayer(layer)) {
          const bbox = isSeriesLayer(layer, layers()) ? computedMetadata.value[layer.id]?.bbox : rasters.value.find(raster => raster.id === layer.id)?.frame.footprint;
          if (Array.isArray(bbox) && bbox.length === 4 && bbox.every(Number.isFinite)) {
            const label = layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})`;
            records.push({ key: layer.id, record: { type: 'Feature', geometry: null, bbox, properties: {} }, order, raster: !isSeriesLayer(layer, layers()), colorKey: layer.id, label, ...appearance });
          }
        }
        return;
      }
      const entry = features().find(feature => feature.id === layer.featureId);
      const state = sessions.value.find(session => session.href === entry?.href)?.state;
      const feature = state?.feature;
      if (!feature) return;
      const raster = rasterLayers.value.some(candidate => candidate.id === layer.id);
      const label = state!.title;
      if (raster) records.push({ key: layer.id, record: feature.stac.raw, order, raster, colorKey: layer.id, label, ...appearance });
      else {
        const shared = records.find(record => !record.raster && record.colorKey === layer.featureId);
        if (shared) {
          shared.hideFootprint = shared.hideFootprint && layer.hideFootprint;
          if (shared.hideLabel && !layer.hideLabel) shared.labelOrder = order;
          shared.hideLabel = shared.hideLabel && layer.hideLabel;
        }
        else records.push({ key: layer.id, record: feature.stac.raw, order: tabular.get(layer.featureId) ?? order, raster, colorKey: layer.featureId, label, ...appearance });
      }
    });
    return records;
  });
  const canReadRaster = (id: string) => Boolean(computation.value?.dependenciesReady(id));
  const rasterFrame = (id: string) => computation.value?.dependenciesReady(id)
    ? computation.value.frame(id, mapTime.value ?? 0)
    : Promise.resolve(undefined);
  onScopeDispose(() => { rasterGeneration++; computation.value?.dispose(); sessions.value.forEach(session => session.scope.stop()); series.dispose(); });
  return { series, sessions, charts, allCharts, chartLayers, visibleLayers, mapRecords, globalFeatures, timeRange, timeBounds, cursorTime, rasters: rasterDisplays, rasterLayers, mapTime, rasterBounds, rasterErrors, rasterLoading, colorMaximum, colorMinimum, colorDefaults, colorScaleBase, resetColorScale, hasMapTime, stepMapTime, geometries, geometryLoading, computationErrors, computationLoading, invalidComputationInputs, uncertaintyInputs, canReadRaster, rasterFrame };
}
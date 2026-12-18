import { computed, effectScope, markRaw, onScopeDispose, reactive, ref, shallowRef, watch, type EffectScope } from 'vue';
import { createFeatureSource, type FeatureSource, type HrefResolver } from './feature-source';
import { useFeatureViewer } from './useFeatureViewer';
import { createSeriesClient } from './series-client';
import { formatTemporalSeriesCSV } from './series-engine';
import { computeInputs, groupLayerCharts, isComputeLayer, isDataLayer, isDlmTrendOperation, isGeometryLayer, isPluginSeriesLayer, isSeriesLayer, isTrendOperation, layerMultiscaleLevels, layerUncertaintyInfo, parseLinearTrendBounds, rasterScaleId, validateLayerGraph, type ChartLayer, type ComputeLayer, type LayerUncertaintyBinding, type LayerUncertaintyInterval, type RasterMultiscaleLevel, type ViewerFeature, type ViewerLayer } from './layers';
import { resolveLayerSemantics, resolveVariableSemantics, type ResolvedDataLayerVariable } from './variable-semantics';
import { attachDataFrameUncertainty, SpatialComputation } from './spatial-computation';
import { createSeriesGraphRunner, type SeriesTransform } from './series-graph';
import { layerDependsOn } from './layer-info';
import { clampRange, type TimeRange } from '../time-range';
import { rasterLayout, type RasterDisplay } from './raster-tiles';
import { isAnnualRasterGroup, nearestTimeIndex, type NetCDFFrame } from './netcdf-source';
import { rasterSourceAdaptersFor, type RasterColorRange, type RasterSourceAdapter } from './source-adapters';
import { type DataFeature } from '@observatory/data';
import type { GeometryFeature } from './geometry';
import { isGlobalSpatialRecord, spatialGeometries } from '../catalog/spatial';
import { createEmpty, extend, isEmpty } from 'ol/extent';
import type { MarkdownSource } from '../markdown';
import type { TemporalSeries } from '@observatory/data/computation';
import { floorSampleIndex, sampleTime } from '@observatory/data/temporal';

export interface GeometryState { status: 'loading' | 'ready' | 'error'; title: string; features: readonly GeometryFeature[]; convertedEvenOdd?: boolean; error?: string }
export type ComputedSeriesTransform = SeriesTransform;
export const annualMolarFluxMaximum = 15;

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

/** Extends a range to whole UTC aggregation periods (the chart's calendar bins for computed series), so edge bins can complete. */
export function aggregationPeriodRange(range: TimeRange, step: string | undefined): TimeRange {
  if (!step || !(range[1] > range[0])) return range;
  const sampling = { origin: 0, step, timezoneOffsetMinutes: 0 };
  return [sampleTime(sampling, floorSampleIndex(sampling, range[0])), sampleTime(sampling, floorSampleIndex(sampling, range[1] - 1) + 1)];
}

export function useLayerViewer(features: () => readonly ViewerFeature[], layers: () => readonly ViewerLayer[], resolveHref: HrefResolver, source: FeatureSource = createFeatureSource(), hidden: () => readonly string[] = () => [],
  seriesTransforms: () => Readonly<Record<string, ComputedSeriesTransform | undefined>> = () => ({}),
  /** Chart aggregation step per computed layer id; requests then extend to whole aggregation periods. */
  aggregationSteps: () => Readonly<Record<string, string | undefined>> = () => ({}),
  /** Explicit user-arranged chart groups (`charts` URL parameter), overriding automatic semantic grouping for those layers. */
  chartGroups: () => readonly (readonly string[])[] | undefined = () => undefined) {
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
    const requestedIntervals = computed<Record<string, readonly LayerUncertaintyInterval[] | undefined>>(() => {
      const aliases = new Set(features().filter(feature => feature.href === entry.href).map(feature => feature.id));
      const map: Record<string, readonly LayerUncertaintyInterval[] | undefined> = {};
      for (const layer of dataLayers.value) {
        if (aliases.has(layer.featureId) && layer.uncertaintyIntervals !== undefined) map[layer.variable] = layer.uncertaintyIntervals;
      }
      return map;
    });
    return reactive(useFeatureViewer(() => entry.href, () => JSON.parse(requested.value) as string[], () => entry.collectionHref, resolveHref, source, series, () => requestedUnc.value, () => requestedIntervals.value));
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
  const spatialGraphRevision = ref(0);
  const computationErrors = ref<Record<string, string>>({});
  const computationLoading = ref<string[]>([]);
  const computedMetadata = shallowRef<Record<string, Readonly<Record<string, unknown>>>>({});
  const computeLayers = computed(() => layers().filter(isComputeLayer));
  watch([() => layers(), allRasterLayers], (_value, previous) => {
    const definition = (values: readonly ViewerLayer[]) => JSON.stringify(values.map(({ hidden: _hidden, keepListed: _keepListed, hideFootprint: _hideFootprint, hideLabel: _hideLabel, skipFit: _skipFit, colorMinimum: _colorMinimum, colorMaximum: _colorMaximum, ...layer }) => layer));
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
    const currentIds = new Set(layers().map(layer => layer.id));
    for (const id of Object.keys(computationErrors.value)) {
      if (id !== 'graph' && !currentIds.has(id)) delete computationErrors.value[id];
    }
    const nextMeta = { ...computedMetadata.value };
    let metaPruned = false;
    for (const id of Object.keys(nextMeta)) {
      if (!currentIds.has(id)) { delete nextMeta[id]; metaPruned = true; }
    }
    if (metaPruned) computedMetadata.value = nextMeta;

    if (!computeLayers.value.length) {
      delete computationErrors.value.graph;
      if (computation.value) {
        computation.value.dispose();
        computation.value = undefined;
        spatialGraphRevision.value++;
      }
      return;
    }
    try {
      validateLayerGraph(layers());
      delete computationErrors.value.graph;
      const spatialGraphLayers = layers().filter(layer => !isPluginSeriesLayer(layer, layers()));
      const rasterMap = new Map(allRasterLayers.value.map(layer => [layer.id, layer]));
      if (spatialGraphLayers.some(isComputeLayer)) {
        if (!computation.value) {
          computation.value = new SpatialComputation(spatialGraphLayers, rasterMap, { geometries: source.context.geometries });
          spatialGraphRevision.value++;
        } else {
          const { invalidated, changed: spatialChanged } = computation.value.update(spatialGraphLayers, rasterMap);
          for (const id of invalidated) delete computationErrors.value[id];
          if (spatialChanged) spatialGraphRevision.value++;
        }
      } else if (computation.value) {
        computation.value.dispose();
        computation.value = undefined;
        spatialGraphRevision.value++;
      }
    } catch (error) {
      if (computation.value) {
        computation.value.dispose();
        computation.value = undefined;
        spatialGraphRevision.value++;
      }
      computationErrors.value = { graph: error instanceof Error ? error.message : String(error) };
    }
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
  const multiscaleInputs = computed<Record<string, readonly RasterMultiscaleLevel[] | undefined>>(() => {
    const currentLayers = layers();
    const resolveLevels = (dataLayer: Extract<ViewerLayer, { featureId: string }>) => {
      const entry = features().find(f => f.id === dataLayer.featureId);
      const state = sessions.value.find(s => s.href === entry?.href)?.state;
      if (!state) return undefined;
      const varName = state.raster?.resolveSelection(dataLayer.variable) ?? dataLayer.variable;
      const raw = state.variables.find(v => v.name === varName)?.metadata?.['viewer:multiscales'];
      return Array.isArray(raw) ? raw as readonly RasterMultiscaleLevel[] : undefined;
    };
    return Object.fromEntries(currentLayers.map(layer => [layer.id, layerMultiscaleLevels(layer.id, currentLayers, resolveLevels)]));
  });
  const seriesDependenciesReady = (id: string, visited = new Set<string>()): boolean => {
    void spatialGraphRevision.value;
    if (visited.has(id)) return false;
    const layer = layers().find(candidate => candidate.id === id);
    if (!layer) return false;
    if (isDataLayer(layer)) {
      const entry = features().find(feature => feature.id === layer.featureId);
      const state = sessions.value.find(session => session.href === entry?.href)?.state;
      return !!state && !state.raster && state.variables.some(definition => definition.name === layer.variable);
    }
    if (!isComputeLayer(layer)) return false;
    if (isPluginSeriesLayer(layer, layers())) {
      return seriesDependenciesReady(computeInputs(layer.compute)[0]!, new Set(visited).add(id));
    }
    return !!computation.value?.dependenciesReady(layer.id);
  };
  const seriesLayerBounds = (id: string, visited = new Set<string>()): TimeRange[] => {
    void spatialGraphRevision.value;
    if (visited.has(id)) return [];
    const layer = layers().find(candidate => candidate.id === id);
    if (!layer) return [];
    if (isDataLayer(layer)) {
      const entry = features().find(feature => feature.id === layer.featureId);
      const state = sessions.value.find(session => session.href === entry?.href)?.state;
      return state && !state.raster && state.timeBounds[1] > 1 ? [state.timeBounds] : [];
    }
    if (!isComputeLayer(layer)) return [];
    if (!isPluginSeriesLayer(layer, layers())) {
      if (!computation.value?.dependenciesReady(layer.id)) return [];
      const { source: rasterSource, variable } = computation.value.source(layer.id);
      return rasterSource.groups.filter(group => group.variables.some(value => value.name === variable)).flatMap(group => group.assets)
        .filter(asset => Number.isFinite(asset.start) && asset.end > asset.start).map(asset => [asset.start, asset.end] as TimeRange);
    }
    const inner = seriesLayerBounds(computeInputs(layer.compute)[0]!, new Set(visited).add(id));
    if (!inner.length) return [];
    const union: TimeRange = [Math.min(...inner.map(b => b[0])), Math.max(...inner.map(b => b[1]))];
    if (isTrendOperation(layer.compute)) {
      try {
        const { start, end } = parseLinearTrendBounds(layer.compute);
        const from = start !== undefined ? Math.max(union[0], start) : union[0];
        let until = end !== undefined ? Math.min(union[1], end) : union[1];
        if (!(until > from)) return [];
        if (layer.compute.forecastDays && layer.compute.forecastDays > 0) {
          until += layer.compute.forecastDays * 86_400_000;
        }
        return [[from, until]];
      } catch { return []; }
    }
    return [union];
  };
  const depSignature = (id: string) => [
    ...computeLayers.value.filter(cl => cl.id !== id && layerDependsOn(id, cl.id, layers())).map(cl => [cl.id, cl.compute, cl.unit ?? null]),
    ...dataLayers.value.filter(dl => layerDependsOn(id, dl.id, layers())).map(dl => [dl.id, dl.variable, dl.uncertainty ?? null, dl.uncertaintyIntervals ?? null]),
  ];
  // Visibility edits elsewhere (and republished layer objects) keep the same selection, so running series are not restarted.
  const reductions = computed<ComputeLayer[]>(previous => {
    const next = computeLayers.value.filter(layer => isSeriesLayer(layer, layers()) && !isPluginSeriesLayer(layer, layers()) && !hidden().includes(layer.id));
    const definition = (layer: ComputeLayer) => JSON.stringify([layer.id, layer.compute, layer.name, layer.unit, depSignature(layer.id)]);
    return previous && previous.length === next.length && previous.every((layer, index) => definition(layer) === definition(next[index]!)) ? previous : next;
  });
  const pluginSeriesLayers = computed<ComputeLayer[]>(previous => {
    const next = computeLayers.value.filter(layer => isPluginSeriesLayer(layer, layers()) && !hidden().includes(layer.id));
    const definition = (layer: ComputeLayer) => JSON.stringify([layer.id, layer.compute, layer.name, layer.unit, depSignature(layer.id)]);
    return previous && previous.length === next.length && previous.every((layer, index) => definition(layer) === definition(next[index]!)) ? previous : next;
  });
  const computationBounds = computed<TimeRange[]>(() => [
    ...reductions.value.flatMap(layer => seriesLayerBounds(layer.id)),
    ...pluginSeriesLayers.value.flatMap(layer => seriesLayerBounds(layer.id)),
  ]);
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
  const desiredSessionRange = (session: Session): TimeRange => {
    let from = timeRange.value[0];
    let until = timeRange.value[1];
    const aliases = new Set(features().filter(f => f.href === session.href).map(f => f.id));
    const sessionDataIds = new Set(dataLayers.value.filter(dl => aliases.has(dl.featureId)).map(dl => dl.id));
    if (sessionDataIds.size && session.state.timeBounds[1] > 1) {
      for (const pLayer of pluginSeriesLayers.value) {
        if (![...sessionDataIds].some(dlId => layerDependsOn(pLayer.id, dlId, layers()))) continue;
        // Walk to any trend node(s) feeding pLayer to determine required CSV coverage.
        const trendNodes = computeLayers.value.filter(cl => isTrendOperation(cl.compute) && layerDependsOn(pLayer.id, cl.id, layers()));
        for (const tn of trendNodes) {
          if (!isTrendOperation(tn.compute)) continue;
          try {
            const { start, end } = parseLinearTrendBounds(tn.compute);
            from = Math.min(from, start ?? session.state.timeBounds[0]);
            until = Math.max(until, end ?? session.state.timeBounds[1]);
          } catch { /* reported during validation */ }
        }
      }
    }
    return clampRange([from, until], session.state.timeBounds);
  };
  watch([timeRange, () => sessions.value.map(session => session.state.timeBounds), pluginSeriesLayers], () => {
    if (!initialized) return;
    for (const session of sessions.value) {
      if (session.state.timeBounds[1] <= 1) continue;
      const desired = desiredSessionRange(session);
      if (session.state.timeRange[0] !== desired[0] || session.state.timeRange[1] !== desired[1]) session.state.timeRange = desired;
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
  const resolveDataVariable = (dataLayer: Extract<ViewerLayer, { featureId: string }>): ResolvedDataLayerVariable | undefined => {
    const entry = features().find(f => f.id === dataLayer.featureId);
    const state = sessions.value.find(s => s.href === entry?.href)?.state;
    if (!state) return undefined;
    const varName = state.raster?.resolveSelection(dataLayer.variable) ?? dataLayer.variable;
    const definition = state.variables.find(v => v.name === varName);
    return {
      ...(definition ? { definition } : {}),
      ...(entry?.href ? { baseHref: entry.href } : {}),
    };
  };
  const allChartLayers = computed<ChartLayer[]>(() => layers().flatMap<ChartLayer>((layer, order) => {
    if (isComputeLayer(layer)) {
      if (!isSeriesLayer(layer, layers()) || !seriesDependenciesReady(layer.id)) return [];
      const name = layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})`;
      const resolved = resolveLayerSemantics(layer.id, layers(), resolveDataVariable, source.context.variableSemantics);
      const rawComputedMeta = computedMetadata.value[layer.id];
      const metadata: Record<string, unknown> = {
        ...(resolved.unit ? { unit: resolved.unit, units: resolved.unit } : {}),
        ...(rawComputedMeta ?? {}),
      };
      if (metadata.description === name) delete metadata.description;
      if (metadata.description === undefined && resolved.variableDescription) {
        metadata.description = resolved.variableDescription.text;
      }
      const semantic = resolved.semantic ?? resolveVariableSemantics(rawComputedMeta, source.context.variableSemantics);
      return [{
        id: layer.id,
        featureId: layer.id,
        variable: name,
        computed: true,
        ...(semantic ? { semantic } : {}),
        ...(resolved.variableDescription?.baseHref ? { baseHref: resolved.variableDescription.baseHref } : {}),
        definition: { name, metadata },
        sourceTitle: name,
        source: `compute:${layer.id}`,
        descriptions: sourceDescriptions(layer.id),
        order,
      }];
    }
    if (!isDataLayer(layer)) return [];
    const entry = features().find(feature => feature.id === layer.featureId);
    const state = sessions.value.find(session => session.href === entry?.href)?.state;
    const definition = state?.variables.find(variable => variable.name === layer.variable);
    if (!state || !definition || state.raster) return [];
    const semantic = resolveVariableSemantics(definition.metadata, source.context.variableSemantics) ?? {
      key: `layer:${layer.id}`,
      title: definition.name,
    };
    return [{
      ...layer,
      ...(entry?.href ? { baseHref: entry.href } : {}),
      ...(semantic ? { semantic } : {}),
      definition,
      sourceTitle: state.title,
      source: state.sourceId,
      descriptions: sourceDescriptions(layer.id),
      order,
    }];
  }));
  const chartLayers = computed(() => allChartLayers.value.filter(layer => !hidden().includes(layer.id)));
  const allCharts = computed(() => groupLayerCharts(allChartLayers.value, {
    chartGroups: chartGroups(),
    resolvers: source.context.variableSemantics,
  }));
  const charts = computed(() => groupLayerCharts(chartLayers.value, {
    chartGroups: chartGroups(),
    resolvers: source.context.variableSemantics,
  }));
  const rasterLayers = computed(() => {
    void spatialGraphRevision.value;
    return visibleLayers.value.flatMap(layer => {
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
    });
  });
  const rasterBounds = computed<TimeRange>(() => {
    const loaded = rasters.value.filter(raster => rasterLayers.value.some(layer => layer.id === raster.id)).map(raster => raster.frame.asset);
    const assets = [...rasterLayers.value.flatMap(layer => layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable)).flatMap(group => group.assets)), ...loaded].filter(asset => Number.isFinite(asset.start) && Number.isFinite(asset.end));
    return assets.length ? [Math.min(...assets.map(asset => asset.start)), Math.max(...assets.map(asset => asset.end))] : [0, 1];
  });
  // New and out-of-range map times start at the available data closest to the current time: the closest year's nominal
  // date for annual groups, a covering or nearest native timestamp when known, or the closest point in the asset's bounds.
  let autoMapTime: number | undefined;
  let autoLayerKey = '';
  watch(mapTime, value => {
    if (value !== autoMapTime) autoMapTime = undefined;
  }, { flush: 'sync' });
  const closestMapTime = (bounds: TimeRange, target = Date.now()) => {
    let best: { intervalDistance: number; pointDistance: number; time: number } | undefined;
    const consider = (intervalDistance: number, pointDistance: number, time: number) => {
      if (!best
        || intervalDistance < best.intervalDistance
        || (intervalDistance === best.intervalDistance && (pointDistance < best.pointDistance
          || (pointDistance === best.pointDistance && time > best.time)))) {
        best = { intervalDistance, pointDistance, time };
      }
    };
    const targetYear = new Date(target).getUTCFullYear();
    for (const layer of rasterLayers.value) for (const group of layer.source.groups) {
      const groupVar = group.variables.find(variable => variable.name === layer.variable);
      if (!groupVar) continue;
      const annual = isAnnualRasterGroup(group);
      const timed = Boolean(groupVar.metadata?.['viewer:time-dependent']);
      for (const asset of group.assets) {
        if (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start) continue;
        if (annual) {
          if (asset.times?.length) {
            for (const sample of asset.times) {
              const year = new Date(sample).getUTCFullYear();
              const yearStart = Date.UTC(year, 0, 1);
              const yearEnd = Date.UTC(year + 1, 0, 1) - 1;
              const dist = Math.max(yearStart - target, target - yearEnd, 0);
              consider(dist, Math.abs(yearStart - target), yearStart);
            }
          } else {
            const firstYear = new Date(asset.start).getUTCFullYear();
            const lastYear = new Date(asset.end - 1).getUTCFullYear();
            const year = Math.max(firstYear, Math.min(lastYear, targetYear));
            const yearStart = Date.UTC(year, 0, 1);
            const yearEnd = Date.UTC(year + 1, 0, 1) - 1;
            const dist = Math.max(yearStart - target, target - yearEnd, 0);
            consider(dist, Math.abs(yearStart - target), yearStart);
          }
          continue;
        }
        const inferredEnd = asset.times && asset.times.length > 1
          ? Math.min(asset.end, asset.times.at(-1)! + (asset.times.at(-1)! - asset.times.at(-2)!))
          : asset.end;
        const [covStart, covEnd] = asset.coverage && asset.coverage[1] > asset.coverage[0]
          ? asset.coverage
          : [asset.start, Math.max(asset.start + 1, inferredEnd)];
        const intervalDistance = Math.max(covStart - target, target - (covEnd - 1), 0);
        if (asset.times?.length) {
          const cellBounds = asset.timeAxis?.bounds;
          let time: number | undefined;
          if (cellBounds) {
            for (let i = 0; i < asset.times.length; i++) {
              if (cellBounds.start[i]! <= target && target < cellBounds.end[i]!
                && (time === undefined || Math.abs(asset.times[i]! - target) < Math.abs(time - target))) {
                time = asset.times[i]!;
              }
            }
          }
          time ??= asset.times[nearestTimeIndex(asset.times, target)]!;
          consider(intervalDistance, Math.abs(time - target), time);
        } else if (!timed) {
          consider(intervalDistance, Math.abs(asset.start - target), asset.start);
        } else {
          const time = Math.max(asset.start, Math.min(asset.end - 1, target));
          consider(intervalDistance, Math.abs(time - target), time);
        }
      }
    }
    const fallback = Math.max(bounds[0], Math.min(bounds[1] - 1, target));
    const time = best?.time ?? fallback;
    return time >= bounds[0] && time < bounds[1] ? time : fallback;
  };
  watch([rasterBounds, rasterLayers], ([bounds, activeLayers]) => {
    if (bounds[1] <= 1) {
      autoLayerKey = '';
      return;
    }
    const layerKey = activeLayers.map(layer => `${layer.id}\0${layer.variable}\0${layer.source.groups.flatMap(g => g.assets.map(a => a.href)).join('\0')}`).join('\n');
    const outOfBounds = mapTime.value === undefined || mapTime.value < bounds[0] || mapTime.value >= bounds[1];
    if (outOfBounds || (mapTime.value === autoMapTime && layerKey !== autoLayerKey)) {
      const next = closestMapTime(bounds);
      autoMapTime = next;
      autoLayerKey = layerKey;
      if (mapTime.value !== next) mapTime.value = next;
    }
  }, { immediate: true, flush: 'sync' });
  let previousRasterLayerKey = '';
  watch([rasterLayers, mapTime], async (_values, _old, onCleanup) => {
    const current = ++rasterGeneration;
    const nextLayerKey = rasterLayers.value
      .map(layer => `${layer.id}\0${layer.featureId}\0${layer.variable}`)
      .join('\n');
    const sameLayers = nextLayerKey !== '' && nextLayerKey === previousRasterLayerKey;
    previousRasterLayerKey = nextLayerKey;
    rasterLoading.value = !!rasterLayers.value.length;
    rasterErrors.value = {};
    rasters.value = rasters.value.filter(raster =>
      rasterLayers.value.some(layer => layer.id === raster.id && (sameLayers || layer.sourceTitle === raster.sourceTitle)),
    );
    if (sameLayers) {
      let timer: ReturnType<typeof setTimeout> | undefined;
      let resume: (() => void) | undefined;
      onCleanup(() => { clearTimeout(timer); resume?.(); });
      await new Promise<void>(resolve => { resume = resolve; timer = setTimeout(resolve, 80); });
      if (current !== rasterGeneration) return;
    }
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
    const rasterConsumers = computeLayers.value.filter(layer => !isTrendOperation(layer.compute) && !isPluginSeriesLayer(layer, layers()));
    const rasterUsed = new Set(rasterConsumers.flatMap(layer => computeInputs(layer.compute)));
    const seriesUsed = new Set(computeLayers.value.flatMap(layer => isTrendOperation(layer.compute) ? [layer.compute.input] : []));
    const messages: string[] = [];
    for (const layer of dataLayers.value) {
      const entry = features().find(feature => feature.id === layer.featureId);
      const state = sessions.value.find(session => session.href === entry?.href)?.state;
      if (!state || ['idle', 'preparing'].includes(state.status)) continue;
      const isRaster = allRasterLayers.value.some(raster => raster.id === layer.id);
      if (rasterUsed.has(layer.id) && !isRaster) {
        messages.push(`Computation input ${layer.id} is not an available raster.`);
      }
      if (seriesUsed.has(layer.id)) {
        if (isRaster) messages.push(`Computation input ${layer.id} is a raster, not a 1D time series; reduce it spatially first.`);
        else if (!state.variables.some(v => v.name === layer.variable)) messages.push(`Computation input ${layer.id} is not an available time series.`);
      }
    }
    return messages;
  });
  const tabularPluginStatusKey = computed(() => {
    if (!pluginSeriesLayers.value.length) return '';
    return dataLayers.value
      .filter(dl => pluginSeriesLayers.value.some(pl => layerDependsOn(pl.id, dl.id, layers())))
      .map(dl => {
        const entry = features().find(f => f.id === dl.featureId);
        const state = sessions.value.find(s => s.href === entry?.href)?.state;
        if (!state || state.raster) return `${dl.id}:non-tabular`;
        return JSON.stringify([dl.id, state.status, state.error, state.timeBounds, state.uncertainty[dl.variable] ?? null]);
      }).join('\n');
  });
  const seriesGraph = createSeriesGraphRunner({
    series,
    seriesPlugins: source.context.seriesPlugins,
    preview: computedSeriesPreview,
    getLayers: () => layers(),
    getHidden: () => hidden(),
    getSpatialComputation: () => computation.value,
    getTransforms: () => seriesTransforms(),
    getAggregationStepRange: (layerId, range) => aggregationPeriodRange(range, aggregationSteps()[layerId]),
    getSeriesLayerBounds: layerId => seriesLayerBounds(layerId),
    getTabularSession: dataLayer => {
      const entry = features().find(f => f.id === dataLayer.featureId);
      return sessions.value.find(s => s.href === entry?.href)?.state;
    },
    onLoadingChange: loadingIds => { computationLoading.value = loadingIds; },
    onMetadata: (layerId, attrs) => {
      if (attrs === undefined) {
        if (!(layerId in computedMetadata.value)) return;
        const next = { ...computedMetadata.value };
        delete next[layerId];
        computedMetadata.value = next;
      } else {
        computedMetadata.value = { ...computedMetadata.value, [layerId]: attrs };
      }
    },
    onError: (layerId, message) => {
      if (message === undefined) delete computationErrors.value[layerId];
      else computationErrors.value[layerId] = message;
    },
  });
  watch(
    [
      () => layers().map(l => JSON.stringify([l.id, isComputeLayer(l) ? [l.compute, l.name ?? null, l.unit ?? null] : isDataLayer(l) ? [l.featureId, l.variable, l.uncertainty ?? null, l.uncertaintyIntervals ?? null] : [l.geometry]])).join('\n'),
      () => [...hidden()].sort().join('\n'),
      spatialGraphRevision,
      tabularPluginStatusKey,
      seriesTransforms,
    ],
    () => { seriesGraph.sync(); },
    { immediate: true },
  );
  watch(
    [timeRange, () => JSON.stringify(aggregationSteps())],
    ([range]) => { seriesGraph.updateViewRange(range); },
    { immediate: true },
  );
  const globalFeatures = computed(() => features().filter(entry => {
    const feature = sessions.value.find(session => session.href === entry.href)?.state.feature;
    return feature && isGlobalSpatialRecord(feature.stac.raw);
  }).map(entry => entry.id));
  // Tabular layers of one feature share a single map location, ordered and colored like their Layers row.
  const mapRecords = computed(() => {
    const records: { key: string; record: unknown; order: number; raster: boolean; colorKey: string; label: string; labelOrder: number; hideFootprint?: boolean; hideLabel?: boolean; skipFit?: boolean }[] = [];
    const tabular = new Map<string, number>();
    layers().forEach((layer, order) => {
      if (isDataLayer(layer) && !tabular.has(layer.featureId) && !rasterLayers.value.some(candidate => candidate.id === layer.id)) tabular.set(layer.featureId, order);
    });
    layers().forEach((layer, order) => {
      if (hidden().includes(layer.id)) return;
      const appearance = { hideFootprint: layer.hideFootprint, hideLabel: layer.hideLabel, skipFit: layer.skipFit, labelOrder: order };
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
          shared.skipFit = shared.skipFit && layer.skipFit;
        }
        else records.push({ key: layer.id, record: feature.stac.raw, order: tabular.get(layer.featureId) ?? order, raster, colorKey: layer.featureId, label, ...appearance });
      }
    });
    return records;
  });
  const fallbackRasterInstant = () => {
    let latest: { end: number; time: number } | undefined;
    for (const layer of allRasterLayers.value) for (const group of layer.source.groups) {
      if (!group.variables.some(variable => variable.name === layer.variable)) continue;
      for (const asset of group.assets) {
        if (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || (latest && asset.end <= latest.end)) continue;
        const time = isAnnualRasterGroup(group) ? Date.UTC(new Date(asset.end - 1).getUTCFullYear(), 0, 1)
          : asset.times?.length ? asset.times.at(-1)! : asset.end - 1;
        latest = { end: asset.end, time };
      }
    }
    return latest?.time ?? 0;
  };
  const canReadRaster = (id: string) => {
    void spatialGraphRevision.value;
    if (computationErrors.value[id] || rasterErrors.value[id]) return false;
    const raw = allRasterLayers.value.find(candidate => candidate.id === id);
    if (raw) {
      return raw.source.groups.some(group => group.variables.some(variable => variable.name === raw.variable) && group.assets.length > 0);
    }
    return Boolean(computation.value?.dependenciesReady(id));
  };
  const rasterFrame = async (id: string): Promise<NetCDFFrame | undefined> => {
    const instant = mapTime.value ?? fallbackRasterInstant();
    if (computation.value?.dependenciesReady(id)) {
      return computation.value.frame(id, instant);
    }
    const raw = allRasterLayers.value.find(candidate => candidate.id === id);
    if (!raw) return undefined;
    const frames = raw.source.frames
      ? await raw.source.frames(raw.variable, instant)
      : [await raw.source.frame(raw.variable, instant)].filter((frame): frame is NonNullable<typeof frame> => !!frame);
    if (frames.length > 1) {
      throw new Error('Raster mosaics with multiple tiles at the same time cannot be exported as a single GeoTIFF.');
    }
    const frame = frames[0];
    if (!frame) return undefined;
    rasterLayout(frame);
    return frame;
  };
  const canReadSeries = (id: string) => {
    if (computationErrors.value[id]) return false;
    const layer = layers().find(candidate => candidate.id === id);
    if (!layer || isGeometryLayer(layer)) return false;
    if (isDataLayer(layer)) {
      const entry = features().find(f => f.id === layer.featureId);
      const state = sessions.value.find(s => s.href === entry?.href)?.state;
      return !!state && !state.raster && !state.error && state.timeBounds[1] > 1 && state.variables.some(v => v.name === layer.variable);
    }
    return isSeriesLayer(layer, layers()) && seriesDependenciesReady(id) && seriesLayerBounds(id).length > 0;
  };
  const exportSeriesCSV = async (id: string, scope: 'current' | 'full', signal: AbortSignal): Promise<{ csv: string; filename: string }> => {
    const layer = layers().find(candidate => candidate.id === id);
    if (!layer || isGeometryLayer(layer)) throw new Error('Layer is not a 1D time series.');
    const boundsList = seriesLayerBounds(id);
    if (!boundsList.length) throw new Error('No time-series coverage available to download.');
    const fullRange: TimeRange = [Math.min(...boundsList.map(b => b[0])), Math.max(...boundsList.map(b => b[1]))];
    const range: TimeRange = scope === 'current' && timeRange.value[1] > 1
      ? [Math.max(fullRange[0], timeRange.value[0]), Math.min(fullRange[1], timeRange.value[1])]
      : fullRange;
    if (!(range[1] > range[0])) throw new Error('No observations in the current time range.');
    const dateSlug = (ms: number) => new Date(ms).toISOString().slice(0, 10);
    const suffix = scope === 'current' ? `_${dateSlug(range[0])}_${dateSlug(Math.max(range[0], range[1] - 1))}` : '';

    if (isDataLayer(layer)) {
      const entry = features().find(f => f.id === layer.featureId);
      const state = sessions.value.find(s => s.href === entry?.href)?.state;
      if (!state || state.raster) throw new Error('Layer is not a tabular 1D time series.');
      if (state.status === 'idle' || state.status === 'paused') await state.load();
      signal.throwIfAborted();
      const csv = series.exportSeries
        ? await series.exportSeries(state.sourceId, layer.variable, range)
        : formatTemporalSeriesCSV((await series.readSeries(state.sourceId, layer.variable)) ?? { axis: { values: new Float64Array(0) }, values: new Float64Array(0), width: 1, attrs: {} }, layer.variable, range);
      signal.throwIfAborted();
      const slug = `${state.title}_${layer.variable}`.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || layer.variable;
      return { csv, filename: `${slug}${suffix}.csv` };
    }

    if (!isSeriesLayer(layer, layers())) throw new Error('Layer is not a 1D time series.');
    const name = layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})`;
    const slug = name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || layer.id;

    let computed = isPluginSeriesLayer(layer, layers())
      ? await series.readSeries(`compute:${layer.id}`, name)
      : undefined;
    if (!computed) {
      computed = await seriesGraph.readSeries(layer.id, range, signal);
    }
    signal.throwIfAborted();
    return {
      csv: formatTemporalSeriesCSV(
        computed,
        name,
        isPluginSeriesLayer(layer, layers()) && scope === 'full' ? undefined : range,
      ),
      filename: `${slug}${suffix}.csv`,
    };
  };
  onScopeDispose(() => { rasterGeneration++; seriesGraph.dispose(); computation.value?.dispose(); sessions.value.forEach(session => session.scope.stop()); series.dispose(); });
  return { series, sessions, charts, allCharts, chartLayers, allChartLayers, visibleLayers, mapRecords, globalFeatures, timeRange, timeBounds, cursorTime, rasters: rasterDisplays, allRasters: rasters, computedMetadata, rasterLayers, mapTime, rasterBounds, rasterErrors, rasterLoading, colorMaximum, colorMinimum, colorDefaults, colorScaleBase, resetColorScale, hasMapTime, stepMapTime, geometries, geometryLoading, computationErrors, computationLoading, invalidComputationInputs, uncertaintyInputs, multiscaleInputs, canReadRaster, rasterFrame, canReadSeries, exportSeriesCSV };
}
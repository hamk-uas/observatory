import { computed, effectScope, markRaw, onScopeDispose, reactive, ref, shallowRef, watch, type EffectScope } from 'vue';
import { createFeatureSource, type FeatureSource } from './feature-source';
import { useFeatureViewer } from './useFeatureViewer';
import { createSeriesClient } from './series-client';
import { groupLayerCharts, isDataLayer, isGeometryLayer, type ChartLayer, type ViewerFeature, type ViewerLayer } from './layers';
import { clampRange, type TimeRange } from '../time-range';
import { rasterLayout, type RasterDisplay } from './raster-tiles';
import { geometryTitle, loadGeometry, type GeometryFeature } from './geometry';
import { isGlobalSpatialRecord } from '../catalog/spatial';

export interface GeometryState { status: 'loading' | 'ready' | 'error'; title: string; features: readonly GeometryFeature[]; error?: string }

export function useLayerViewer(features: () => readonly ViewerFeature[], layers: () => readonly ViewerLayer[], resolveHref: (href: string) => string, source: FeatureSource = createFeatureSource(), hidden: () => readonly string[] = () => []) {
  const series = createSeriesClient();
  const visibleLayers = computed(() => layers().filter(layer => !hidden().includes(layer.id)));
  const dataLayers = computed(() => layers().filter(isDataLayer));
  const createState = (entry: ViewerFeature) => {
    const requested = computed(() => {
      const aliases = new Set(features().filter(feature => feature.href === entry.href).map(feature => feature.id));
      return JSON.stringify([...new Set(dataLayers.value.filter(layer => aliases.has(layer.featureId)).map(layer => layer.variable))].sort());
    });
    return reactive(useFeatureViewer(() => entry.href, () => JSON.parse(requested.value) as string[], () => entry.collectionHref, resolveHref, source, series));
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
  let rasterGeneration = 0;
  let initialized = false;
  const timeBounds = computed<TimeRange>(() => {
    const bounds = sessions.value.filter(session => !session.state.raster).map(session => session.state.timeBounds).filter(bounds => bounds[1] > 1);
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
  const chartLayers = computed<ChartLayer[]>(() => layers().flatMap((layer, order) => {
    if (hidden().includes(layer.id) || isGeometryLayer(layer)) return [];
    const entry = features().find(feature => feature.id === layer.featureId);
    const state = sessions.value.find(session => session.href === entry?.href)?.state;
    const definition = state?.variables.find(variable => variable.name === layer.variable);
    return state && definition && !state.raster ? [{ ...layer, definition, sourceTitle: state.title, source: state.sourceId, order }] : [];
  }));
  const charts = computed(() => groupLayerCharts(chartLayers.value));
  const rasterLayers = computed(() => visibleLayers.value.filter(isDataLayer).flatMap(layer => {
    const entry = features().find(feature => feature.id === layer.featureId);
    const state = sessions.value.find(session => session.href === entry?.href)?.state;
    const variable = state?.raster?.resolveSelection(layer.variable) ?? layer.variable;
    return state?.raster && state.variables.some(definition => definition.name === variable) ? [{ ...layer, variable, source: state.raster, sourceTitle: state.title }] : [];
  }));
  const rasterBounds = computed<TimeRange>(() => {
    const loaded = rasters.value.filter(raster => rasterLayers.value.some(layer => layer.id === raster.id)).map(raster => raster.frame.asset);
    const assets = [...rasterLayers.value.flatMap(layer => layer.source.groups.filter(group => group.variables.some(variable => variable.name === layer.variable)).flatMap(group => group.assets)), ...loaded].filter(asset => Number.isFinite(asset.start) && Number.isFinite(asset.end));
    return assets.length ? [Math.min(...assets.map(asset => asset.start)), Math.max(...assets.map(asset => asset.end))] : [0, 1];
  });
  watch(rasterBounds, bounds => {
    if (bounds[1] > 1 && (mapTime.value === undefined || mapTime.value < bounds[0] || mapTime.value >= bounds[1])) mapTime.value = bounds[0];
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
        const frame = frames[0];
        if (!frame) return [];
        frames.forEach(rasterLayout);
        const metadata = layer.source.variables.find(variable => variable.name === layer.variable)?.metadata;
        const sequential = metadata?.['viewer:color-scale'] === 'sequential';
        if (colorMaximum[layer.id] === undefined) {
          const stored = metadata?.['viewer:color-range'];
          const href = features().find(feature => feature.id === layer.featureId)?.href;
          const featureId = sessions.value.find(session => session.href === href)?.state.feature?.id;
          if (stored !== undefined) {
            if (!Array.isArray(stored) || stored.length !== 2 || !stored.every(value => typeof value === 'number' && Number.isFinite(value))
              || stored[0] >= stored[1] || (!sequential && stored[0] !== -stored[1])) throw new Error('Invalid stored viewer:color-range: expected ordered finite bounds (symmetric for a divergent scale).');
            if (sequential) colorMinimum[layer.id] = stored[0];
            colorMaximum[layer.id] = stored[1];
          } else if (!sequential && featureId === 'jsbach-himmeli-co2-flux' && layer.variable === 'hourly::CO2_flux_net'
            && frame.variable.attrs.units === 'mol(CO2) m-2(grid box) s-1') colorMaximum[layer.id] = 0.00001;
          else if (!sequential && frame.variable.attrs.units === 'mol m-2 year-1') colorMaximum[layer.id] = 15;
          else {
            if (sequential) colorMinimum[layer.id] = 0;
            colorMaximum[layer.id] = 1;
          }
        }
        return frames.map(frame => ({ id: layer.id, frame, maximum: colorMaximum[layer.id]!, minimum: sequential ? colorMinimum[layer.id] : undefined, sourceTitle: layer.sourceTitle }));
      } catch (error) {
        if (current === rasterGeneration) rasterErrors.value[layer.id] = error instanceof Error ? error.message : String(error);
        return [];
      }
    }));
    if (current !== rasterGeneration) return;
    rasters.value = next.flat();
    rasterLoading.value = false;
  }, { immediate: true });
  const rasterDisplays = computed(() => rasters.value.filter(raster => !hidden().includes(raster.id)).map(raster => ({ ...raster, maximum: colorMaximum[raster.id] ?? raster.maximum, minimum: colorMinimum[raster.id] ?? raster.minimum })));
  const hasMapTime = computed(() => rasterLayers.value.some(layer => layer.source.variables.find(variable => variable.name === layer.variable)?.metadata?.['viewer:time-dependent']) || rasters.value.some(raster => raster.frame.axes.time >= 0));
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
      const loading: GeometryState = { status: 'loading', title: geometryTitle(definition), features: [] };
      next[definition] = loading;
      loadGeometry(definition).then(
        result => ({ status: 'ready' as const, title: result.title, features: markRaw(result.features) }),
        error => ({ status: 'error' as const, title: loading.title, features: [], error: `${loading.title}: ${error instanceof Error ? error.message : String(error)}` }),
      ).then(state => {
        if (geometries.value[definition] === loading) geometries.value = { ...geometries.value, [definition]: state };
      });
    }
    geometries.value = next;
  }, { immediate: true });
  const geometryLoading = computed(() => Object.values(geometries.value).some(state => state.status === 'loading'));
  const globalFeatures = computed(() => features().filter(entry => {
    const feature = sessions.value.find(session => session.href === entry.href)?.state.feature;
    return feature && isGlobalSpatialRecord(feature.stac.raw);
  }).map(entry => entry.id));
  // Tabular layers of one feature share a single map location, ordered and colored like their Layers row.
  const mapRecords = computed(() => {
    const records: { key: string; record: unknown; order: number; raster: boolean; colorKey: string }[] = [];
    const tabular = new Map<string, number>();
    layers().forEach((layer, order) => {
      if (isDataLayer(layer) && !tabular.has(layer.featureId) && !rasterLayers.value.some(candidate => candidate.id === layer.id)) tabular.set(layer.featureId, order);
    });
    layers().forEach((layer, order) => {
      if (hidden().includes(layer.id)) return;
      if (isGeometryLayer(layer)) {
        for (const feature of geometries.value[layer.geometry]?.features ?? []) records.push({ key: layer.id, record: feature, order, raster: false, colorKey: layer.id });
        return;
      }
      const entry = features().find(feature => feature.id === layer.featureId);
      const feature = sessions.value.find(session => session.href === entry?.href)?.state.feature;
      if (!feature) return;
      const raster = rasterLayers.value.some(candidate => candidate.id === layer.id);
      if (raster) records.push({ key: layer.id, record: feature.stac.raw, order, raster, colorKey: layer.id });
      else if (!records.some(record => !record.raster && record.colorKey === layer.featureId)) records.push({ key: layer.id, record: feature.stac.raw, order: tabular.get(layer.featureId) ?? order, raster, colorKey: layer.featureId });
    });
    return records;
  });
  onScopeDispose(() => { rasterGeneration++; sessions.value.forEach(session => session.scope.stop()); series.dispose(); });
  return { series, sessions, charts, chartLayers, visibleLayers, mapRecords, globalFeatures, timeRange, timeBounds, cursorTime, rasters: rasterDisplays, rasterLayers, mapTime, rasterBounds, rasterErrors, rasterLoading, colorMaximum, colorMinimum, hasMapTime, stepMapTime, geometries, geometryLoading };
}
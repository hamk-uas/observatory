import { computed, effectScope, onScopeDispose, reactive, ref, shallowRef, watch, type EffectScope } from 'vue';
import { createFeatureSource, type FeatureSource } from './feature-source';
import { useFeatureViewer } from './useFeatureViewer';
import { createSeriesClient } from './series-client';
import { groupLayerCharts, type ChartLayer, type ViewerFeature, type ViewerLayer } from './layers';
import { clampRange, type TimeRange } from '../time-range';

export function useLayerViewer(features: () => readonly ViewerFeature[], layers: () => readonly ViewerLayer[], resolveHref: (href: string) => string, source: FeatureSource = createFeatureSource()) {
  const series = createSeriesClient();
  const createState = (entry: ViewerFeature) => {
    const requested = computed(() => {
      const aliases = new Set(features().filter(feature => feature.href === entry.href).map(feature => feature.id));
      return JSON.stringify([...new Set(layers().filter(layer => aliases.has(layer.featureId)).map(layer => layer.variable))].sort());
    });
    return reactive(useFeatureViewer(() => entry.href, () => JSON.parse(requested.value) as string[], () => entry.collectionHref, resolveHref, source, series));
  };
  type Session = { href: string; state: ReturnType<typeof createState>; scope: EffectScope };
  const sessions = shallowRef<Session[]>([]);
  const timeRange = shallowRef<TimeRange>([0, 1]);
  const cursorTime = ref<number>();
  let initialized = false;
  const timeBounds = computed<TimeRange>(() => {
    const bounds = sessions.value.map(session => session.state.timeBounds).filter(bounds => bounds[1] > 1);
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
    const entry = features().find(feature => feature.id === layer.featureId);
    const state = sessions.value.find(session => session.href === entry?.href)?.state;
    const definition = state?.variables.find(variable => variable.name === layer.variable);
    return state && definition ? [{ ...layer, definition, sourceTitle: state.title, source: state.sourceId, order }] : [];
  }));
  const charts = computed(() => groupLayerCharts(chartLayers.value));
  const mapRecords = computed(() => layers().flatMap((layer, order) => {
    const entry = features().find(feature => feature.id === layer.featureId);
    const feature = sessions.value.find(session => session.href === entry?.href)?.state.feature;
    return feature ? [{ key: layer.id, record: feature.stac.raw, order }] : [];
  }));
  onScopeDispose(() => { sessions.value.forEach(session => session.scope.stop()); series.dispose(); });
  return { series, sessions, charts, chartLayers, mapRecords, timeRange, timeBounds, cursorTime };
}
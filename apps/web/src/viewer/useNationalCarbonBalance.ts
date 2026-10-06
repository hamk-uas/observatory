import { computed, nextTick, ref, watch, type Ref } from 'vue';
import { useLayerViewer } from '@observatory/map-viewer/viewer/useLayerViewer';
import type { ViewerFeature, ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import { spatialGeometries } from '@observatory/map-viewer/catalog/spatial';
import { metadataRewriteWarning } from '@observatory/map-viewer/viewer/metadata-rewrites.ts';
import { createEmpty, extend } from 'ol/extent';
import { resolveViewerHref } from './asset-href';
import { co2MolesToMegatonnes } from './unit-conversion-presets';
import { finlandRegionOptions } from './builtin-geometries';

export const carbonBalanceFeature: ViewerFeature = {
  id: 'jsbach',
  href: 'https://lake.fmi.fi/hiket-stac/ecosystem-modelling/fmi/jsbach-himmeli/co2-flux/jsbach-himmeli-co2.json',
};
const finland: ViewerLayer = { id: 'finland', geometry: 'builtin(finland_administrative)' };
const regionLayers: ViewerLayer[] = finlandRegionOptions.map(option => ({ id: option.key, geometry: option.definition }));

export function nationalCarbonBalanceLayers(title: string, region = 'FI'): ViewerLayer[] {
  const selected = finlandRegionOptions.find(option => option.value === region);
  if (!selected) throw new Error(`Unknown carbon balance region: ${region}`);
  return [
    ...regionLayers,
    { id: 'flux', featureId: carbonBalanceFeature.id, variable: 'yearly::CO2_flux_net', hideFootprint: true },
    { id: 'masked', compute: { kind: 'mask', input: 'flux', geometry: selected.key }, hidden: true },
    { id: 'area', compute: { kind: 'area', input: 'masked' }, hidden: true },
    { id: 'weighted', compute: { kind: 'multiply', left: 'masked', right: 'area' }, hidden: true },
    { id: 'total', compute: { kind: 'sum', input: 'weighted' }, hidden: true },
    { id: 'mass', name: title, compute: { kind: 'convert', input: 'total', ...co2MolesToMegatonnes }, hideFootprint: true },
  ];
}

/** The thematic view and generic viewer use the same graph, native chunks and chart worker. */
export function useNationalCarbonBalance(active: Ref<boolean>, selectedDate: Ref<string>, title: string, regionsEnabled: Ref<boolean> = active) {
  const restarting = ref(false);
  const region = ref('FI');
  const selectedRegion = computed(() => finlandRegionOptions.find(option => option.value === region.value)!);
  const chartTitle = computed(() => title.replace('{region}', selectedRegion.value.title));
  const enabled = computed(() => active.value && !restarting.value);
  const graph = computed(() => nationalCarbonBalanceLayers(chartTitle.value, region.value));
  const layers = computed(() => restarting.value ? [] : enabled.value ? graph.value : regionsEnabled.value ? regionLayers : [finland]);
  const viewer = useLayerViewer(() => enabled.value ? [carbonBalanceFeature] : [], () => layers.value, resolveViewerHref,
    undefined, () => layers.value.filter(layer => layer.hidden).map(layer => layer.id));
  const years = computed(() => {
    const values = new Set<number>();
    for (const layer of viewer.rasterLayers.value) for (const group of layer.source.groups) {
      if (!group.variables.some(variable => variable.name === layer.variable)) continue;
      for (const asset of group.assets) {
        if (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start) continue;
        for (let year = new Date(asset.start).getUTCFullYear(); year <= new Date(asset.end - 1).getUTCFullYear(); year++) values.add(year);
      }
    }
    return [...values].sort((a, b) => a - b);
  });
  watch([years, selectedDate], ([available, date]) => {
    if (!enabled.value || !available.length) return;
    const year = new Date(date).getUTCFullYear();
    if (!available.includes(year)) selectedDate.value = new Date(Date.UTC(available.at(-1)!, 0, 1)).toISOString();
    viewer.mapTime.value = Date.parse(selectedDate.value);
  }, { immediate: true });
  const errors = computed(() => [...new Set([
    ...viewer.sessions.value.flatMap(({ state }) => [state.error, ...state.failures.map(failure => failure.message)]),
    ...Object.values(viewer.rasterErrors.value), ...Object.values(viewer.computationErrors.value),
    ...Object.values(viewer.geometries.value).map(state => state.error), ...viewer.invalidComputationInputs.value,
  ].filter((message): message is string => !!message))]);
  const warnings = computed(() => [...new Set(viewer.sessions.value.flatMap(({ state }) => [
    ...state.warnings,
    ...(state.rewrites.length || state.raster?.compatibility ? [metadataRewriteWarning(state.rewrites, state.raster?.compatibility)] : []),
  ]))]);
  const extent = computed(() => {
    const bounds = createEmpty();
    for (const feature of viewer.geometries.value['builtin(finland_administrative)']?.features ?? []) {
      for (const geometry of spatialGeometries(feature)) extend(bounds, geometry.getExtent());
    }
    return bounds.every(Number.isFinite) ? bounds : undefined;
  });
  const mapRecords = computed(() => {
    const keys = new Set(finlandRegionOptions.map(option => option.key));
    const records = viewer.mapRecords.value.map(record => {
      if (!keys.has(record.key)) return record;
      const { colorKey: _colorKey, ...area } = record;
      return area;
    });
    // Regions precede the enclosing country in the stable click cycle.
    return [...records.filter(record => record.key !== 'finland'), ...records.filter(record => record.key === 'finland')];
  });
  function selectRegion(keys: string[]) {
    const option = finlandRegionOptions.find(option => keys.includes(option.key));
    if (option) region.value = option.value;
  }
  const loading = computed(() => viewer.rasterLoading.value || viewer.geometryLoading.value
    || viewer.computationLoading.value.length > 0 || viewer.sessions.value.some(({ state }) => ['preparing', 'loading'].includes(state.status)));
  async function retry() {
    restarting.value = true;
    await nextTick();
    restarting.value = false;
  }
  return { ...viewer, mapRecords, region, selectedRegion, regionOptions: finlandRegionOptions, chartTitle, selectRegion, years, errors, warnings, loading, extent, retry };
}

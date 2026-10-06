import { computed, nextTick, ref, watch, type Ref } from 'vue';
import { useLayerViewer } from '@observatory/map-viewer/viewer/useLayerViewer';
import type { ChartLayer, ViewerFeature, ViewerLayer } from '@observatory/map-viewer/viewer/layers';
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

export type NationalMethod = 'jsbach-himmeli-co2' | 'rf-mip-oco2';

/** A ready-made national yearly time series: it has no raster and no regional breakdown. */
export const rfMipFeature: ViewerFeature = {
  id: 'rfmip',
  href: 'https://lake.fmi.fi/hiket-stac/data-driven-methods/fmi/ml-fluxes-satellite/rf-mip-yearly-20180501-20251231/rf-mip-yearly-20180501-20251231.json',
  collectionHref: 'https://lake.fmi.fi/hiket-stac/data-driven-methods/fmi/ml-fluxes-satellite/collection.json',
};
const rfMipLayer: ViewerLayer = { id: 'rf', featureId: rfMipFeature.id, variable: 'predicted_flux', hideFootprint: true };
const rfMipLayers: ViewerLayer[] = [finland, rfMipLayer];
const rfMipDeclaredUnit = 'MtCO2 / day';
const rfMipUnit = co2MolesToMegatonnes.toUnit;
const rfMipUnitWarning = `Emergency STAC metadata fix for this viewer session: table:columns declares predicted_flux in "${rfMipDeclaredUnit}", but this yearly file contains annual national totals, so the chart labels them "${rfMipUnit}". The fix applies only while the published unit is exactly "${rfMipDeclaredUnit}". Source STAC and data values have NOT been changed.`;

function correctedRfMipLayer(layer: ChartLayer, title: string): { layer: ChartLayer; corrected: boolean } {
  const { unit, units, ...metadata } = layer.definition.metadata ?? {};
  const declared = String(unit ?? units ?? '').replace(/\s+/g, ' ').trim();
  const corrected = declared === rfMipDeclaredUnit;
  return { corrected, layer: { ...layer, sourceTitle: title, definition: { ...layer.definition, name: title,
    metadata: corrected ? { ...metadata, unit: rfMipUnit } : layer.definition.metadata } } };
}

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
export function useNationalCarbonBalance(method: Ref<NationalMethod | undefined>, selectedDate: Ref<string>, titles: Record<NationalMethod, string>, regionsEnabled: Ref<boolean> = computed(() => !!method.value)) {
  const restarting = ref(false);
  const nationalOnly = computed(() => method.value === 'rf-mip-oco2');
  const requestedRegion = ref('FI');
  // Selecting a national-only method resets the shared selection, so leaving it later keeps showing Finland.
  watch(nationalOnly, only => { if (only) requestedRegion.value = 'FI'; }, { flush: 'sync' });
  const region = computed({
    get: () => nationalOnly.value ? 'FI' : requestedRegion.value,
    set: (value: string) => { if (!nationalOnly.value && finlandRegionOptions.some(option => option.value === value)) requestedRegion.value = value; },
  });
  const selectedRegion = computed(() => finlandRegionOptions.find(option => option.value === region.value)!);
  const regionOptions = computed(() => nationalOnly.value ? finlandRegionOptions.slice(0, 1) : finlandRegionOptions);
  const chartTitle = computed(() => titles[method.value ?? 'jsbach-himmeli-co2'].replace('{region}', selectedRegion.value.title));
  const rasterEnabled = computed(() => method.value === 'jsbach-himmeli-co2' && !restarting.value);
  const layers = computed(() => restarting.value ? []
    : method.value === 'jsbach-himmeli-co2' ? nationalCarbonBalanceLayers(chartTitle.value, region.value)
      : method.value === 'rf-mip-oco2' ? rfMipLayers : regionsEnabled.value ? regionLayers : [finland]);
  const viewer = useLayerViewer(() => restarting.value ? [] : method.value === 'jsbach-himmeli-co2' ? [carbonBalanceFeature]
    : method.value === 'rf-mip-oco2' ? [rfMipFeature] : [], () => layers.value, resolveViewerHref,
    undefined, () => layers.value.filter(layer => layer.hidden).map(layer => layer.id));
  // Each method spans its own period: show all of it after a switch, once the new method's bounds (not the old one's) exist.
  let resetRange = false;
  watch(method, () => { resetRange = true; }, { flush: 'sync' });
  watch([() => viewer.timeBounds.value, () => viewer.sessions.value], ([bounds]) => {
    if (!resetRange || bounds[1] <= 1) return;
    const rf = viewer.sessions.value.find(session => session.href === rfMipFeature.href);
    if (method.value === 'rf-mip-oco2' ? !(rf && rf.state.timeBounds[1] > 1) : !!rf || !method.value) return;
    resetRange = false;
    viewer.timeRange.value = bounds;
  });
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
    if (!rasterEnabled.value || !available.length) return;
    const year = new Date(date).getUTCFullYear();
    if (!available.includes(year)) selectedDate.value = new Date(Date.UTC(available.at(-1)!, 0, 1)).toISOString();
    viewer.mapTime.value = Date.parse(selectedDate.value);
  }, { immediate: true });
  const errors = computed(() => [...new Set([
    ...viewer.sessions.value.flatMap(({ state }) => [state.error, ...state.failures.map(failure => failure.message)]),
    ...Object.values(viewer.rasterErrors.value), ...Object.values(viewer.computationErrors.value),
    ...Object.values(viewer.geometries.value).map(state => state.error), ...viewer.invalidComputationInputs.value,
  ].filter((message): message is string => !!message))]);
  const corrections = computed(() => viewer.charts.value.map(chart => chart.layers.map(layer => layer.id === rfMipLayer.id ? correctedRfMipLayer(layer, chartTitle.value) : { layer, corrected: false })));
  const charts = computed(() => viewer.charts.value.map((chart, index) => ({ ...chart, layers: corrections.value[index]!.map(({ layer }) => layer) })));
  const warnings = computed(() => [...new Set([
    ...viewer.sessions.value.flatMap(({ state }) => [
      ...state.warnings,
      ...(state.rewrites.length || state.raster?.compatibility ? [metadataRewriteWarning(state.rewrites, state.raster?.compatibility)] : []),
    ]),
    ...(corrections.value.some(chart => chart.some(({ corrected }) => corrected)) ? [rfMipUnitWarning] : []),
  ])]);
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
  return { ...viewer, charts, mapRecords, region, selectedRegion, regionOptions, nationalOnly, chartTitle, selectRegion, years, errors, warnings, loading, extent, retry };
}

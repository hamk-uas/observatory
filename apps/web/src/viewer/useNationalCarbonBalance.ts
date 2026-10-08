import { computed, nextTick, ref, shallowRef, watch, type Ref } from 'vue';
import { useLayerViewer } from '@observatory/map-viewer/viewer/useLayerViewer';
import type { ChartLayer, ViewerFeature, ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import { spatialGeometries } from '@observatory/map-viewer/catalog/spatial';
import { metadataRewriteWarning } from '@observatory/map-viewer/viewer/metadata-rewrites.ts';
import { nearestTimeIndex } from '@observatory/map-viewer/viewer/netcdf-source.ts';
import { createEmpty, extend } from 'ol/extent';
import { resolveViewerHref } from './asset-href';
import { co2MolesToMegatonnes } from './unit-conversion-presets';
import { finlandMainland, finlandRegionOptions } from './builtin-geometries';
import { monthlyCarbonIntegral } from './monthly-carbon-integral';
import { prebasRegions } from './prebas';
import { usePrebasSeries } from './usePrebasSeries';
import { resolveCatalogFeature } from './resolve-feature-path';

/** A fixed source of the national view, identified by its catalog path (resolved like the generic viewer's sources). */
export interface NationalSource { id: string; path: readonly string[] }
export const carbonBalanceFeature: NationalSource = { id: 'jsbach', path: ['ecosystem-modelling', 'jsbach-himmeli-co2', 'jsbach-himmeli-co2-flux'] };
const finland: ViewerLayer = { id: 'finland', geometry: 'builtin(finland_administrative)' };
const regionLayers: ViewerLayer[] = finlandRegionOptions.map(option => ({ id: option.key, geometry: option.definition }));

export type NationalMethod = 'jsbach-himmeli-co2' | 'rf-mip-oco2' | 'cif-flexpart-co2' | 'prebas-nbe';

export const cifFlexpartFeature: NationalSource = { id: 'cif', path: ['inverse-modelling', 'cif-flexpart-co2'] };

/** A ready-made national yearly time series: it has no raster and no regional breakdown. */
export const rfMipFeature: NationalSource = { id: 'rfmip', path: ['data-driven-methods', 'fmi-ml-fluxes-satellite', 'rf-mip-yearly-20180501-20251231'] };
const rfMipLayer: ViewerLayer = { id: 'rf', featureId: rfMipFeature.id, variable: 'predicted_flux', hideFootprint: true };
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

export function nationalCarbonBalanceLayers(title: string, region = 'FI', method: 'jsbach-himmeli-co2' | 'cif-flexpart-co2' = 'jsbach-himmeli-co2'): ViewerLayer[] {
  const selected = finlandRegionOptions.find(option => option.value === region);
  if (!selected) throw new Error(`Unknown carbon balance region: ${region}`);
  return [
    ...regionLayers,
    { id: 'flux', featureId: method === 'cif-flexpart-co2' ? cifFlexpartFeature.id : carbonBalanceFeature.id,
      variable: method === 'cif-flexpart-co2' ? 'monthly::Optimized_CO2_flux' : 'yearly::CO2_flux_net', hideFootprint: true },
    { id: 'masked', compute: { kind: 'mask', input: 'flux', geometry: selected.key }, hidden: true },
    { id: 'area', compute: { kind: 'area', input: 'masked' }, hidden: true },
    { id: 'weighted', compute: { kind: 'multiply', left: 'masked', right: 'area' }, hidden: true },
    ...(method === 'jsbach-himmeli-co2' ? [{ id: 'total', compute: { kind: 'sum' as const, input: 'weighted' }, hidden: true }] : []),
    method === 'cif-flexpart-co2'
      ? { id: 'mass', name: title, compute: { kind: 'sum', input: 'weighted' }, hideFootprint: true }
      : { id: 'mass', name: title, compute: { kind: 'convert', input: 'total', ...co2MolesToMegatonnes }, hideFootprint: true },
  ];
}

/** The thematic view and generic viewer use the same graph, native chunks and chart worker. */
export function useNationalCarbonBalance(method: Ref<NationalMethod | undefined>, selectedDate: Ref<string>, titles: Record<NationalMethod, string>, regionsEnabled: Ref<boolean> = computed(() => !!method.value)) {
  const restarting = ref(false);
  const nationalOnly = computed(() => method.value === 'rf-mip-oco2');
  const requestedRegion = ref('FI');
  const prebasEnabled = computed(() => method.value === 'prebas-nbe' && !restarting.value);
  const regionAvailable = (value: string) => method.value !== 'prebas-nbe' || prebasRegions.includes(value);
  watch(method, () => { if (!regionAvailable(requestedRegion.value)) requestedRegion.value = 'FI'; }, { flush: 'sync' });
  // Selecting a national-only method resets the shared selection, so leaving it later keeps showing Finland.
  watch(nationalOnly, only => { if (only) requestedRegion.value = 'FI'; }, { flush: 'sync' });
  const region = computed({
    get: () => nationalOnly.value ? 'FI' : requestedRegion.value,
    set: (value: string) => { if (!nationalOnly.value && regionAvailable(value) && finlandRegionOptions.some(option => option.value === value)) requestedRegion.value = value; },
  });
  const selectedRegion = computed(() => regionOptions.value.find(option => option.value === region.value) ?? finlandRegionOptions[0]!);
  const mainlandOnly = computed(() => method.value === 'prebas-nbe' || method.value === 'rf-mip-oco2');
  const finlandDefinition = computed(() => mainlandOnly.value ? finlandMainland.definition : 'builtin(finland_administrative)');
  const regionOptions = computed(() => (nationalOnly.value ? finlandRegionOptions.slice(0, 1) : finlandRegionOptions)
    .map(option => ({ ...option, disabled: !regionAvailable(option.value),
      ...(option.value === 'FI' && mainlandOnly.value ? { title: finlandMainland.title, definition: finlandMainland.definition } : {}) })));
  const chartTitle = computed(() => titles[method.value ?? 'jsbach-himmeli-co2'].replace('{region}', selectedRegion.value.title));
  const rasterEnabled = computed(() => (method.value === 'jsbach-himmeli-co2' || method.value === 'cif-flexpart-co2') && !restarting.value);
  // PREBAS NBE and Random Forest OCO-2 MIP national totals exclude Åland (verified with the data producers), so their
  // Finland is the mainland boundary.
  const mainlandLayers = (layers: readonly ViewerLayer[]) => mainlandOnly.value
    ? layers.map(layer => layer.id === finland.id ? { ...layer, geometry: finlandMainland.definition } : layer) : [...layers];
  const layers = computed(() => restarting.value ? []
    : method.value === 'jsbach-himmeli-co2' || method.value === 'cif-flexpart-co2' ? nationalCarbonBalanceLayers(chartTitle.value, region.value, method.value)
      : mainlandLayers(method.value === 'rf-mip-oco2' ? [finland, rfMipLayer] : regionsEnabled.value ? regionLayers : [finland]));
  const source = computed(() => restarting.value ? undefined : method.value === 'jsbach-himmeli-co2' ? carbonBalanceFeature
    : method.value === 'rf-mip-oco2' ? rfMipFeature : method.value === 'cif-flexpart-co2' ? cifFlexpartFeature : undefined);
  // Sources are resolved by catalog path (each path once per page); the resolved Item is reused, not loaded again.
  const features = shallowRef<ViewerFeature[]>([]);
  const resolveError = ref('');
  watch(source, async (value, _previous, onCleanup) => {
    let current = true;
    onCleanup(() => { current = false; });
    features.value = [];
    resolveError.value = '';
    if (!value) return;
    try {
      const feature = await resolveCatalogFeature(value.path);
      if (current) features.value = [{ id: value.id, href: feature.href, catalogPath: value.path, feature }];
    } catch (cause) {
      if (current) resolveError.value = cause instanceof Error ? cause.message : String(cause);
    }
  }, { immediate: true, flush: 'sync' });
  const viewer = useLayerViewer(() => features.value, () => layers.value, resolveViewerHref,
    undefined, () => layers.value.filter(layer => layer.hidden).map(layer => layer.id),
    () => method.value === 'cif-flexpart-co2' ? { mass: monthlyCarbonIntegral } : {});
  const prebas = usePrebasSeries(prebasEnabled, region, chartTitle, viewer.series);
  const timeBounds = computed(() => method.value === 'prebas-nbe' ? prebas.bounds.value : viewer.timeBounds.value);
  watch([method, prebas.bounds], () => {
    if (method.value === 'prebas-nbe' && prebas.bounds.value[1] > 1) viewer.timeRange.value = prebas.bounds.value;
  });
  // Each method spans its own period: show all of it after a switch, once the new method's bounds (not the old one's) exist.
  let resetRange = false;
  watch(method, () => {
    resetRange = true;
    for (const key of Object.keys(viewer.colorMaximum)) delete viewer.colorMaximum[key];
    for (const key of Object.keys(viewer.colorMinimum)) delete viewer.colorMinimum[key];
    for (const key of Object.keys(viewer.colorDefaults)) delete viewer.colorDefaults[key];
  }, { flush: 'sync' });
  watch([() => viewer.timeBounds.value, () => viewer.sessions.value], ([bounds]) => {
    if (!resetRange || bounds[1] <= 1) return;
    const href = features.value[0]?.href;
    if (!method.value || !href || !viewer.sessions.value.some(session => session.href === href && session.state.timeBounds[1] > 1)
      || viewer.sessions.value.some(session => session.href !== href)) return;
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
  const mapTimes = computed(() => method.value === 'cif-flexpart-co2'
    ? [...new Set(viewer.rasterLayers.value.flatMap(layer => layer.source.groups
      .filter(group => group.variables.some(variable => variable.name === layer.variable))
      .flatMap(group => group.assets.flatMap(asset => Array.from(asset.times ?? [])))))].sort((a, b) => a - b)
    : years.value.map(year => Date.UTC(year, 0, 1)));
  watch([mapTimes, selectedDate], ([available, date]) => {
    if (!rasterEnabled.value || !available.length) return;
    const instant = method.value === 'jsbach-himmeli-co2' ? Date.UTC(new Date(date).getUTCFullYear(), 0, 1) : Date.parse(date);
    const selected = method.value === 'cif-flexpart-co2' ? available[nearestTimeIndex(available, instant)]!
      : available.includes(instant) ? instant : available.at(-1)!;
    if (selected !== Date.parse(date)) selectedDate.value = new Date(selected).toISOString();
    viewer.mapTime.value = Date.parse(selectedDate.value);
  }, { immediate: true });
  const errors = computed(() => [...new Set([
    resolveError.value,
    ...viewer.sessions.value.flatMap(({ state }) => [state.error, ...state.failures.map(failure => failure.message)]),
    ...Object.values(viewer.rasterErrors.value), ...Object.values(viewer.computationErrors.value),
    ...Object.values(viewer.geometries.value).map(state => state.error), ...viewer.invalidComputationInputs.value,
    ...(prebasEnabled.value ? [prebas.error.value] : []),
  ].filter((message): message is string => !!message))]);
  const corrections = computed(() => viewer.charts.value.map(chart => chart.layers.map(layer => layer.id === rfMipLayer.id ? correctedRfMipLayer(layer, chartTitle.value) : { layer, corrected: false })));
  const charts = computed(() => prebasEnabled.value ? prebas.charts.value : viewer.charts.value.map((chart, index) => ({ ...chart, layers: corrections.value[index]!.map(({ layer }) => layer) })));
  const warnings = computed(() => [...new Set([
    ...viewer.sessions.value.flatMap(({ state }) => [
      ...state.warnings,
      ...(state.rewrites.length || state.raster?.compatibility ? [metadataRewriteWarning(state.rewrites, state.raster?.compatibility)] : []),
    ]),
    ...(corrections.value.some(chart => chart.some(({ corrected }) => corrected)) ? [rfMipUnitWarning] : []),
    ...(prebasEnabled.value ? prebas.warnings.value : []),
  ])]);
  const extent = computed(() => {
    const bounds = createEmpty();
    for (const feature of viewer.geometries.value[finlandDefinition.value]?.features ?? []) {
      for (const geometry of spatialGeometries(feature)) extend(bounds, geometry.getExtent());
    }
    return bounds.every(Number.isFinite) ? bounds : undefined;
  });
  const mapRecords = computed(() => {
    const records = viewer.mapRecords.value.map(record => {
      const option = regionOptions.value.find(option => option.key === record.key) ?? finlandRegionOptions.find(option => option.key === record.key);
      if (!option) return { ...record, hideLabel: true };
      const { colorKey: _colorKey, ...area } = record;
      // Only the selected region (or Finland) is labelled on the map.
      return { ...area, label: option.title, selectable: regionAvailable(option.value),
        hideLabel: option.value !== region.value || area.hideLabel };
    });
    // Regions precede the enclosing country in the stable click cycle.
    return [...records.filter(record => record.key !== 'finland'), ...records.filter(record => record.key === 'finland')];
  });
  function selectRegion(keys: string[]) {
    const option = finlandRegionOptions.find(option => keys.includes(option.key));
    if (option) region.value = option.value;
  }
  const loading = computed(() => viewer.rasterLoading.value || viewer.geometryLoading.value
    || viewer.computationLoading.value.length > 0 || viewer.sessions.value.some(({ state }) => ['preparing', 'loading'].includes(state.status))
    || (prebasEnabled.value && prebas.loading.value));
  async function retry() {
    restarting.value = true;
    await nextTick();
    restarting.value = false;
  }
  return { ...viewer, layers, features, prebasFeature: prebas.feature, charts, timeBounds, mapRecords, region, selectedRegion, regionOptions, nationalOnly, chartTitle, selectRegion, years, mapTimes, errors, warnings, loading, extent, retry,
    prebasClimate: prebas.climate, prebasHarvest: prebas.harvest };
}

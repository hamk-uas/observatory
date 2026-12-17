<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import MapDataViewer from '@observatory/map-viewer/MapDataViewer.vue';
import { isComputeLayer, isDataLayer, isGeometryLayer, type CatalogLink, type ViewerFeature, type ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import type { ChartDisplayOptions, SeriesDisplayOptions } from '@observatory/map-viewer/viewer/series-protocol';
import { nextViewerAlias, parseLayerQuery, serializeLayerQuery, type ViewerQuery } from '../viewer/layer-query';
import { createFeaturePathResolver } from '../viewer/resolve-feature-path';
import { catalogRootLoader, pathRegistrationQuery, queryRegistrations } from '../catalog/registrations';
import { useExplorer } from '../explorer';
import { encodeNodePath } from '../catalog/node-path';
import { chartAggregationLevels } from '../site';
import { formatLocale, locale } from '../i18n';
import { useWorkspaceRoute } from '../viewer/data-workspace';
import { viewerTimeLabels } from '../viewer/time-labels';
import { addLayerLabels, layerInfoLabels, metadataFixLabels, rasterLegendLabels, samplingLabels, seriesDownloadLabels, viewerNoticeLabels } from '../viewer/viewer-labels';
import { useCatalogLink } from '../viewer/catalog-link';
import { useRouterFullscreenHistory } from '../viewer/fullscreen-history';
import { catalogNavigationKey } from '@observatory/map-viewer/viewer/catalog-navigation';
import { createFullscreenStack, provideFullscreenStack } from '@observatory/map-viewer/viewer/fullscreen-stack';

const router = useRouter();
const explorer = useExplorer();
const { messages, config, featureSource } = explorer;
const aggregationLevels = chartAggregationLevels.map(level => ({ step: level.step, label: level.label[locale] }));
const { query, active, workspace, initialEditing } = useWorkspaceRoute('viewer');
const fullscreenStack = createFullscreenStack();
provideFullscreenStack(fullscreenStack);
const fullscreenHistory = useRouterFullscreenHistory({ router, active, stack: fullscreenStack, workspace });
const previousTitle = document.title;
onMounted(() => { document.title = { en: 'Data viewer', fi: 'Datanäkymä', sv: 'Datavy' }[locale]; });
const parsed = computed<ViewerQuery & { error: string }>(previous => {
  try {
    const next = parseLayerQuery(query.value);
    // Presentation-only URL edits retain graph inputs, so spatial series are not restarted.
    if (previous && JSON.stringify(previous.features) === JSON.stringify(next.features)) next.features = previous.features;
    if (previous && JSON.stringify(previous.layers) === JSON.stringify(next.layers)) next.layers = previous.layers;
    return { ...next, error: '' };
  }
  catch (error) { return { features: [], layers: [], error: String(error instanceof Error ? error.message : error) }; }
});
// `center=<longitude>,<latitude>&zoom=<level>` opens the map at that view instead of fitting the layers (links only, no UI).
const initialView = computed(() => {
  const center = typeof query.value.center === 'string' ? query.value.center.split(',').map(Number) : [];
  const zoom = Number(query.value.zoom);
  return center.length === 2 && center.every(Number.isFinite) && Math.abs(center[1]!) <= 90 && Number.isFinite(zoom)
    ? { center: [center[0]!, center[1]!] as [number, number], zoom } : undefined;
});
const features = shallowRef<ViewerFeature[]>([]);
const loading = ref(false);
const errors = ref<string[]>([]);
// Registered catalogs (`stac.<key>`) form the root that feature paths start in; a new set needs a new resolver.
const registrations = computed(() => JSON.stringify(queryRegistrations(query.value, explorer)));
let resolverRegistrations = '';
let resolveFeature = createFeaturePathResolver(catalogRootLoader([], explorer), explorer.context.sourceAdapters);
const standaloneCatalogLink = useCatalogLink(() => undefined, () => query.value);
// Catalog links carry this tab's workspace, so even a catalog opened by a modified click pairs with this viewer.
const catalogLink: CatalogLink = path => workspace.tabs.value?.href('catalog', { node: encodeNodePath(path), ...pathRegistrationQuery(path, query.value, explorer) }) ?? standaloneCatalogLink(path);
let request: AbortController | undefined;
watch(() => `${JSON.stringify(parsed.value.features)}|${registrations.value}`, async () => {
  if (resolverRegistrations !== registrations.value) {
    resolverRegistrations = registrations.value;
    resolveFeature = createFeaturePathResolver(catalogRootLoader(JSON.parse(registrations.value), explorer), explorer.context.sourceAdapters);
  }
  request?.abort();
  const signal = (request = new AbortController()).signal;
  loading.value = true;
  errors.value = [];
  const requested = parsed.value.features;
  const results = await Promise.allSettled(requested.map(async entry => {
    const feature = await resolveFeature(entry.path, signal);
    return { id: entry.id, href: feature.href, catalogPath: entry.path, feature };
  }));
  if (signal.aborted) return;
  features.value = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  errors.value = results.flatMap((result, index) => result.status === 'rejected' ? [`${requested[index]!.path.join('.')}: ${String(result.reason instanceof Error ? result.reason.message : result.reason)}`] : []);
  loading.value = false;
}, { immediate: true });
onBeforeUnmount(() => { fullscreenStack.dispose(); request?.abort(); document.title = previousTitle; });
const localized = {
  en: { ...viewerTimeLabels.en, source: 'Source', variables: 'Variables', layers: 'Layers', removeLayer: 'Remove layer', downloadLayer: 'Download current time as GeoTIFF', downloadGeometry: 'Download geometry as GeoJSON', showLayer: 'Show', hideLayer: 'Hide',
    addLayer: addLayerLabels.en },
  fi: { ...viewerTimeLabels.fi, source: 'Lähde', variables: 'Muuttujat', layers: 'Tasot', removeLayer: 'Poista taso', downloadLayer: 'Lataa nykyinen ajanhetki GeoTIFF-tiedostona', downloadGeometry: 'Lataa geometria GeoJSON-tiedostona', showLayer: 'Näytä', hideLayer: 'Piilota',
    editLayers: 'Muokkaa tasoja', zoomIn: 'Lähennä ladataksesi tasot: {layers}.',
    customView: { title: 'Oma näkymä käyttäjän määrittelemällä laskennalla', info: 'Tietoa omasta näkymästä', close: 'Sulje', disclaimer: 'Näkymän tulokset eivät ole julkaistuja datatuotteita, vaan käyttäjän määrittelemien laskentojen tuloksia. Palvelu ei hyväksy eikä vahvista laskentoja tai niiden tuloksia. Lähteiden lisenssit ja rajoitukset ovat edelleen voimassa; näkymä ei anna lupaa julkaista tai jakaa johdettua dataa. Tarkista lähdedata, yksiköt, menetelmät ja oikeudet ennen tulosten käyttöä tai jakamista.' },
    addLayer: addLayerLabels.fi },
  sv: { ...viewerTimeLabels.sv, source: 'Källa', variables: 'Variabler', layers: 'Lager', removeLayer: 'Ta bort lager', downloadLayer: 'Ladda ner aktuell tidpunkt som GeoTIFF', downloadGeometry: 'Ladda ner geometri som GeoJSON', showLayer: 'Visa', hideLayer: 'Dölj',
    editLayers: 'Redigera lager', zoomIn: 'Zooma in för att läsa in lager: {layers}.',
    customView: { title: 'Anpassad vy med användardefinierad beräkning', info: 'Om denna anpassade vy', close: 'Stäng', disclaimer: 'Resultaten i denna vy är inte publicerade dataprodukter utan resultat av användardefinierade beräkningar. Beräkningarna och resultaten är inte godkända eller validerade av tjänsten. Källornas licenser och begränsningar gäller fortfarande; vyn ger inte tillstånd att publicera eller distribuera härledda data. Kontrollera källdata, enheter, metoder och rättigheter innan resultaten används eller delas.' },
    addLayer: addLayerLabels.sv },
};
const labels = { ...localized[locale], layerInfo: layerInfoLabels[locale], legend: rasterLegendLabels[locale], metadataFix: metadataFixLabels[locale],
  notices: viewerNoticeLabels[locale], sampling: samplingLabels[locale], seriesDownload: seriesDownloadLabels[locale], time: messages.timelineLabel, readMore: messages.browser.showMore, readLess: messages.browser.showLess,
  retry: messages.browser.retry, loading: messages.browser.loadingNode, hints: messages.browser.hints, back: messages.browser.title,
  resize: messages.resizeMap, attribution: messages.overlay.attribution, overlay: messages.overlay };
const resolveHref = explorer.resolveHref;
function choose(layers: ViewerLayer[]) {
  if (!active.value) return;
  const used = new Set([...parsed.value.features, ...parsed.value.layers].map(entry => entry.id));
  const aliases = new Map<string, string>();
  for (const layer of layers) {
    const id = parsed.value.layers.some(existing => existing.id === layer.id) ? layer.id : nextViewerAlias(used);
    used.add(id); aliases.set(layer.id, id);
  }
  const next = layers.map(layer => {
    const id = aliases.get(layer.id)!;
    if (!isComputeLayer(layer)) return { ...layer, id };
    const input = (value: string) => aliases.get(value) ?? value;
    const op = layer.compute;
    return { ...layer, id, compute: op.kind === 'multiply' ? { ...op, left: input(op.left), right: input(op.right) }
      : op.kind === 'mask' ? { ...op, input: input(op.input), geometry: input(op.geometry) } : { ...op, input: input(op.input) } };
  });
  const extra = Object.fromEntries(Object.entries(query.value).filter(([key]) => !/^[a-z]{1,2}$/.test(key) && !['node', 'collection', 'variable', 'catalog', 'edit', 'hidden', 'units', 'unc', 'listed', 'noOutline', 'noLabels', 'noFit', 'colorMin', 'colorMax', 'columns', 'charts', 'chartOpts', 'seriesOpts'].includes(key)));
  const referenced = new Set(next.filter(isDataLayer).map(layer => layer.featureId));
  const retainedFeatures = parsed.value.features.filter(feature => referenced.has(feature.id));
  const isSeriesEligible = (id: string) => {
    const found = next.find(layer => layer.id === id);
    return Boolean(found && !isGeometryLayer(found));
  };
  const columnLayers = parsed.value.columnLayers?.map(id => aliases.get(id) ?? id).filter(id => next.some(layer => layer.id === id));
  const chartGroups = parsed.value.chartGroups
    ?.map(group => group.map(id => aliases.get(id) ?? id).filter(isSeriesEligible))
    .filter(group => group.length > 0);
  const chartOptions = parsed.value.chartOptions
    ? Object.fromEntries(Object.entries(parsed.value.chartOptions)
      .map(([id, opts]) => [aliases.get(id) ?? id, opts] as const)
      .filter(([id]) => isSeriesEligible(id)))
    : undefined;
  const seriesOptions = parsed.value.seriesOptions
    ? Object.fromEntries(Object.entries(parsed.value.seriesOptions)
      .map(([id, opts]) => [aliases.get(id) ?? id, opts] as const)
      .filter(([id]) => isSeriesEligible(id)))
    : undefined;
  try {
    const nextQuery = { ...extra, ...serializeLayerQuery({ features: retainedFeatures, layers: next, columnLayers, chartGroups, chartOptions, seriesOptions }) };
    void fullscreenHistory.navigateQuery(nextQuery).catch(error => { errors.value = [error instanceof Error ? error.message : String(error)]; });
  }
  catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
function chooseColumns(ids: string[]) {
  if (!active.value) return;
  const next = { ...query.value };
  delete next.columns;
  try {
    const columns = serializeLayerQuery({ ...parsed.value, columnLayers: ids }).columns;
    if (columns) next.columns = columns;
    void fullscreenHistory.navigateQuery(next).catch(error => { errors.value = [error instanceof Error ? error.message : String(error)]; });
  } catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
function chooseCharts(groups: string[][]) {
  if (!active.value) return;
  const next = { ...query.value };
  delete next.charts;
  try {
    const charts = serializeLayerQuery({ ...parsed.value, chartGroups: groups }).charts;
    if (charts) next.charts = charts;
    void fullscreenHistory.navigateQuery(next).catch(error => { errors.value = [error instanceof Error ? error.message : String(error)]; });
  } catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
function chooseChartOptions(options: Record<string, ChartDisplayOptions>, replace = false) {
  if (!active.value) return;
  const next = { ...query.value };
  delete next.chartOpts;
  try {
    const chartOpts = serializeLayerQuery({ ...parsed.value, chartOptions: options }).chartOpts;
    if (chartOpts) next.chartOpts = chartOpts;
    if (JSON.stringify(next) === JSON.stringify(query.value)) return;
    void fullscreenHistory.navigateQuery(next, { replace }).catch(error => { errors.value = [error instanceof Error ? error.message : String(error)]; });
  } catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
function chooseSeriesOptions(options: Record<string, SeriesDisplayOptions>) {
  if (!active.value) return;
  const next = { ...query.value };
  delete next.seriesOpts;
  try {
    const seriesOpts = serializeLayerQuery({ ...parsed.value, seriesOptions: options }).seriesOpts;
    if (seriesOpts) next.seriesOpts = seriesOpts;
    if (JSON.stringify(next) === JSON.stringify(query.value)) return;
    void fullscreenHistory.navigateQuery(next).catch(error => { errors.value = [error instanceof Error ? error.message : String(error)]; });
  } catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
function back(featureId?: string) {
  const feature = parsed.value.features.find(feature => feature.id === featureId) ?? parsed.value.features[0];
  try { workspace.tabs.value?.open('catalog', feature ? { node: encodeNodePath(feature.path), ...pathRegistrationQuery(feature.path, query.value, explorer) } : undefined); }
  catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
const catalogHref = computed(() => workspace.tabs.value?.href('catalog'));
// Switches to the connected data catalog tab, opening it when needed, instead of following the link.
function openCatalog(event: MouseEvent) {
  if (!workspace.tabs.value || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey) return;
  event.preventDefault();
  try { workspace.tabs.value.open('catalog'); }
  catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
// Catalog links inside the viewer (layer and chart information, source notices) open their node in the paired catalog
// tab through the workspace, never as an unconnected new tab.
// Layers added from the catalog are being edited: switch the viewer to edit mode.
const viewer = ref<InstanceType<typeof MapDataViewer>>();
watch(() => workspace.additions.value, () => viewer.value?.startEditing());
provide(catalogNavigationKey, path => {
  if (!workspace.tabs.value) { window.open(standaloneCatalogLink(path), '_blank', 'noopener'); return; }
  try { workspace.tabs.value.open('catalog', { node: encodeNodePath(path), ...pathRegistrationQuery(path, query.value, explorer) }); }
  catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
});
</script>

<template>
  <p v-if="parsed.error" class="viewer-message" role="alert">{{ parsed.error }}</p>
  <p v-for="error in errors" :key="error" class="viewer-message" role="alert">{{ error }}</p>
  <MapDataViewer v-if="!parsed.error" ref="viewer" edit-controls :initial-editing="initialEditing" edit-target="#viewer-edit-slot" settings-target="#viewer-settings-slot" :projection="config.viewer.projection" :roi="config.viewer.roi" :initial-view="initialView" :view-options="{ enableRotation: false, ...(config.viewer.maxZoom ? { maxZoom: config.viewer.maxZoom } : {}) }" :interaction-options="{ altShiftDragRotate: false, pinchRotate: false }" :aggregation-levels="aggregationLevels" :loading="loading" :features="features" :layers="parsed.layers" :column-layers="parsed.columnLayers ?? []" :chart-groups="parsed.chartGroups ?? []" :chart-options="parsed.chartOptions ?? {}" :series-options="parsed.seriesOptions ?? {}" :locale="formatLocale" :labels="labels" :resolve-href="resolveHref" :source="featureSource" :catalog-href="catalogHref" :catalog-link="catalogLink" @update:layers="choose" @update:column-layers="chooseColumns" @update:chart-groups="chooseCharts" @update:chart-options="chooseChartOptions" @update:series-options="chooseSeriesOptions" @back="back" @open-catalog="openCatalog" />
</template>

<style scoped>
.viewer-message { display: block; padding: 1rem; margin: 0; overflow-wrap: anywhere; }
</style>

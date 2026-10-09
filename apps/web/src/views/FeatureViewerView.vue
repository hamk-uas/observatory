<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, provide, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { resolveViewerHref } from '../viewer/asset-href';
import MapDataViewer from '@observatory/map-viewer/MapDataViewer.vue';
import { featureSource } from '@observatory/map-viewer/viewer/feature-source';
import { isComputeLayer, isDataLayer, type CatalogLink, type ViewerFeature, type ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import { nextViewerAlias, parseLayerQuery, serializeLayerQuery } from '../viewer/layer-query';
import { createFeaturePathResolver } from '../viewer/resolve-feature-path';
import { encodeNodePath } from '../catalog/node-path';
import { chartAggregationLevels } from '../site-config';
import { formatLocale, locale, messages } from '../i18n';
import { useWorkspaceRoute } from '../viewer/data-workspace';
import { viewerTimeLabels } from '../viewer/time-labels';
import { addLayerLabels, layerInfoLabels } from '../viewer/viewer-labels';
import { useCatalogLink } from '../viewer/catalog-link';
import { catalogNavigationKey } from '@observatory/map-viewer/viewer/catalog-navigation';

const router = useRouter();
const aggregationLevels = chartAggregationLevels.map(level => ({ step: level.step, label: level.label[locale] }));
const { query, active, workspace } = useWorkspaceRoute('viewer');
const previousTitle = document.title;
onMounted(() => { document.title = { en: 'Data viewer', fi: 'Datanäkymä', sv: 'Datavy' }[locale]; });
const parsed = computed(() => {
  try { return { ...parseLayerQuery(query.value), error: '' }; }
  catch (error) { return { features: [], layers: [], error: String(error instanceof Error ? error.message : error) }; }
});
const features = shallowRef<ViewerFeature[]>([]);
const loading = ref(false);
const errors = ref<string[]>([]);
const resolveFeature = createFeaturePathResolver();
const standaloneCatalogLink = useCatalogLink();
// Catalog links carry this tab's workspace, so even a catalog opened by a modified click pairs with this viewer.
const catalogLink: CatalogLink = path => workspace.tabs.value?.href('catalog', { node: encodeNodePath(path) }) ?? standaloneCatalogLink(path);
let request: AbortController | undefined;
watch(() => JSON.stringify(parsed.value.features), async () => {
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
onBeforeUnmount(() => { request?.abort(); document.title = previousTitle; });
const localized = {
  en: { ...viewerTimeLabels.en, source: 'Source', variables: 'Variables', layers: 'Layers', removeLayer: 'Remove layer',
    addLayer: addLayerLabels.en },
  fi: { ...viewerTimeLabels.fi, source: 'Lähde', variables: 'Muuttujat', layers: 'Tasot', removeLayer: 'Poista taso',
    editLayers: 'Muokkaa tasoja',
    customView: { title: 'Oma näkymä käyttäjän määrittelemällä laskennalla', info: 'Tietoa omasta näkymästä', close: 'Sulje', disclaimer: 'Näkymän tulokset eivät ole julkaistuja datatuotteita, vaan käyttäjän määrittelemien laskentojen tuloksia. Palvelu ei hyväksy eikä vahvista laskentoja tai niiden tuloksia. Lähteiden lisenssit ja rajoitukset ovat edelleen voimassa; näkymä ei anna lupaa julkaista tai jakaa johdettua dataa. Tarkista lähdedata, yksiköt, menetelmät ja oikeudet ennen tulosten käyttöä tai jakamista.' },
    addLayer: addLayerLabels.fi },
  sv: { ...viewerTimeLabels.sv, source: 'Källa', variables: 'Variabler', layers: 'Lager', removeLayer: 'Ta bort lager',
    editLayers: 'Redigera lager',
    customView: { title: 'Anpassad vy med användardefinierad beräkning', info: 'Om denna anpassade vy', close: 'Stäng', disclaimer: 'Resultaten i denna vy är inte publicerade dataprodukter utan resultat av användardefinierade beräkningar. Beräkningarna och resultaten är inte godkända eller validerade av tjänsten. Källornas licenser och begränsningar gäller fortfarande; vyn ger inte tillstånd att publicera eller distribuera härledda data. Kontrollera källdata, enheter, metoder och rättigheter innan resultaten används eller delas.' },
    addLayer: addLayerLabels.sv },
};
const labels = { ...localized[locale], layerInfo: layerInfoLabels[locale], time: messages.timelineLabel, readMore: messages.browser.showMore, readLess: messages.browser.showLess,
  retry: messages.browser.retry, loading: messages.browser.loadingNode, hints: messages.browser.hints, back: messages.browser.title,
  resize: messages.resizeMap, attribution: messages.overlay.attribution, overlay: messages.overlay };
const resolveHref = resolveViewerHref;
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
  const extra = Object.fromEntries(Object.entries(query.value).filter(([key]) => !/^[a-z]{1,2}$/.test(key) && !['node', 'collection', 'variable', 'catalog', 'hidden', 'units', 'listed', 'noOutline', 'noLabels', 'colorMin', 'colorMax'].includes(key)));
  const referenced = new Set(next.filter(isDataLayer).map(layer => layer.featureId));
  const retainedFeatures = parsed.value.features.filter(feature => referenced.has(feature.id));
  try { void router.push({ query: { ...extra, ...serializeLayerQuery({ features: retainedFeatures, layers: next }) } }); }
  catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
}
function back(featureId?: string) {
  const feature = parsed.value.features.find(feature => feature.id === featureId) ?? parsed.value.features[0];
  try { workspace.tabs.value?.open('catalog', feature ? { node: encodeNodePath(feature.path) } : undefined); }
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
  try { workspace.tabs.value.open('catalog', { node: encodeNodePath(path) }); }
  catch (error) { errors.value = [error instanceof Error ? error.message : String(error)]; }
});
</script>

<template>
  <p v-if="parsed.error" class="viewer-message" role="alert">{{ parsed.error }}</p>
  <p v-for="error in errors" :key="error" class="viewer-message" role="alert">{{ error }}</p>
  <MapDataViewer v-if="!parsed.error" ref="viewer" edit-controls edit-target="#viewer-edit-slot" projection="EPSG:3067" roi="builtin(finland_administrative)" :view-options="{ enableRotation: false }" :interaction-options="{ altShiftDragRotate: false, pinchRotate: false }" :aggregation-levels="aggregationLevels" :loading="loading" :features="features" :layers="parsed.layers" :locale="formatLocale" :labels="labels" :resolve-href="resolveHref" :source="featureSource" :catalog-href="catalogHref" :catalog-link="catalogLink" @update:layers="choose" @back="back" @open-catalog="openCatalog" />
</template>

<style scoped>
.viewer-message { display: block; padding: 1rem; margin: 0; overflow-wrap: anywhere; }
</style>

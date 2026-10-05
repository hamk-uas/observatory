<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { resolveViewerHref } from '../viewer/asset-href';
import MapDataViewer from '@observatory/map-viewer/MapDataViewer.vue';
import { featureSource } from '@observatory/map-viewer/viewer/feature-source';
import { isDataLayer, type ViewerFeature, type ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import { defaultViewerLabels } from '@observatory/map-viewer/labels';
import { nextViewerAlias, parseLayerQuery, serializeLayerQuery } from '../viewer/layer-query';
import { createFeaturePathResolver } from '../viewer/resolve-feature-path';
import { encodeNodePath } from '../catalog/node-path';
import { chartAggregationLevels, routePaths } from '../site-config';
import { formatLocale, locale, messages } from '../i18n';
import { useWorkspaceRoute } from '../viewer/data-workspace';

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
let request: AbortController | undefined;
watch(() => JSON.stringify(parsed.value.features), async () => {
  request?.abort();
  const signal = (request = new AbortController()).signal;
  loading.value = true;
  errors.value = [];
  const requested = parsed.value.features;
  const results = await Promise.allSettled(requested.map(async entry => {
    const feature = await resolveFeature(entry.path, signal);
    const catalogHref = router.resolve({ path: routePaths.catalog, query: { node: encodeNodePath(entry.path), workspace: query.value.workspace } }).href;
    return { id: entry.id, href: feature.href, catalogHref, feature };
  }));
  if (signal.aborted) return;
  features.value = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
  errors.value = results.flatMap((result, index) => result.status === 'rejected' ? [`${requested[index]!.path.join('.')}: ${String(result.reason instanceof Error ? result.reason.message : result.reason)}`] : []);
  loading.value = false;
}, { immediate: true });
onBeforeUnmount(() => { request?.abort(); document.title = previousTitle; });
const localized = {
  en: { source: 'Source', variables: 'Variables', layers: 'Layers', removeLayer: 'Remove layer', from: 'From', through: 'Through', invalidDate: 'Enter a valid date.',
    aggregation: defaultViewerLabels.aggregation,
    addLayer: { ...defaultViewerLabels.addLayer, catalog: 'Open HIKET data catalog' } },
  fi: { source: 'Lähde', variables: 'Muuttujat', layers: 'Tasot', removeLayer: 'Poista taso', from: 'Alkaen', through: 'Asti', invalidDate: 'Anna kelvollinen päivämäärä.',
    aggregation: { title: 'Aika-aggregointi', native: 'Alkuperäinen', previous: 'Edellinen aggregointitaso', next: 'Seuraava aggregointitaso', mean: 'Keskiarvo',
      hint: 'Ladattujen havaintojen keskiarvo; vajaat aikavälit käyttävät saatavilla olevia tietoja. Määrät ja ajallinen kattavuus näkyvät osoittamalla tai lataamalla.' },
    addLayer: { open: 'Lisää taso', title: 'Lisää taso', close: 'Sulje', catalog: 'Avaa HIKET-datakatalogi', catalogHint: 'Valitse katalogista datamuuttujia ja lisää ne tähän näkymään.',
      builtins: 'Valmiit tasot', compute: 'Laske tasoista', computeInputs: 'Lähtötasot', computePending: 'Laskenta olemassa olevista tasoista on tulossa.', computeName: 'Laskettu taso', name: 'Tason nimi', add: 'Lisää' } },
  sv: { source: 'Källa', variables: 'Variabler', layers: 'Lager', removeLayer: 'Ta bort lager', from: 'Från', through: 'Till', invalidDate: 'Ange ett giltigt datum.',
    aggregation: { title: 'Tidsaggregering', native: 'Ursprunglig', previous: 'Föregående aggregeringsnivå', next: 'Nästa aggregeringsnivå', mean: 'Medelvärde',
      hint: 'Medelvärde av inlästa observationer; ofullständiga intervall använder tillgängliga data. Antal och tidstäckning visas vid hovring eller nedladdning.' },
    addLayer: { open: 'Lägg till lager', title: 'Lägg till lager', close: 'Stäng', catalog: 'Öppna HIKETs datakatalog', catalogHint: 'Välj datavariabler i katalogen och lägg till dem i den här vyn.',
      builtins: 'Inbyggda lager', compute: 'Beräkna från lager', computeInputs: 'Indatalager', computePending: 'Beräkningar på befintliga lager kommer snart.', computeName: 'Beräknat lager', name: 'Lagrets namn', add: 'Lägg till' } },
};
const labels = { ...localized[locale], time: messages.timelineLabel, readMore: messages.browser.showMore, readLess: messages.browser.showLess,
  retry: messages.browser.retry, loading: messages.browser.loadingNode, hints: messages.browser.hints, back: messages.browser.title,
  resize: messages.resizeMap, attribution: messages.overlay.attribution, overlay: messages.overlay };
const resolveHref = resolveViewerHref;
function choose(layers: ViewerLayer[]) {
  if (!active.value) return;
  const used = new Set([...parsed.value.features, ...parsed.value.layers].map(entry => entry.id));
  const next = layers.map(layer => {
    if (parsed.value.layers.some(existing => existing.id === layer.id)) return layer;
    const id = nextViewerAlias(used);
    used.add(id);
    return { ...layer, id };
  });
  const extra = Object.fromEntries(Object.entries(query.value).filter(([key]) => !/^[a-z]{1,2}$/.test(key) && !['node', 'collection', 'variable', 'catalog'].includes(key)));
  const referenced = new Set(next.filter(isDataLayer).map(layer => layer.featureId));
  const retainedFeatures = parsed.value.features.filter(feature => referenced.has(feature.id));
  void router.push({ query: { ...extra, ...serializeLayerQuery({ features: retainedFeatures, layers: next }) } });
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
</script>

<template>
  <p v-if="parsed.error" class="viewer-message" role="alert">{{ parsed.error }}</p>
  <p v-for="error in errors" :key="error" class="viewer-message" role="alert">{{ error }}</p>
  <MapDataViewer v-if="!parsed.error" projection="EPSG:3067" roi="builtin(finland_administrative)" :view-options="{ enableRotation: false }" :interaction-options="{ altShiftDragRotate: false, pinchRotate: false }" :aggregation-levels="aggregationLevels" :loading="loading" :features="features" :layers="parsed.layers" :locale="formatLocale" :labels="labels" :resolve-href="resolveHref" :source="featureSource" :catalog-href="catalogHref" @update:layers="choose" @back="back" @open-catalog="openCatalog" />
</template>

<style scoped>
.viewer-message { display: block; padding: 1rem; margin: 0; overflow-wrap: anywhere; }
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useRouter } from 'vue-router';
import { resolveViewerHref } from '../viewer/asset-href';
import MapDataViewer from '@observatory/map-viewer/MapDataViewer.vue';
import { featureSource } from '@observatory/map-viewer/viewer/feature-source';
import { isComputeLayer, isDataLayer, type ViewerFeature, type ViewerLayer } from '@observatory/map-viewer/viewer/layers';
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
    editLayers: 'Muokkaa tasoja',
    customView: { title: 'Oma näkymä käyttäjän määrittelemällä laskennalla', info: 'Tietoa omasta näkymästä', disclaimer: 'Näkymän tulokset eivät ole julkaistuja datatuotteita, vaan käyttäjän määrittelemien laskentojen tuloksia. Palvelu ei hyväksy eikä vahvista laskentoja tai niiden tuloksia. Lähteiden lisenssit ja rajoitukset ovat edelleen voimassa; näkymä ei anna lupaa julkaista tai jakaa johdettua dataa. Tarkista lähdedata, yksiköt, menetelmät ja oikeudet ennen tulosten käyttöä tai jakamista.' },
    aggregation: { title: 'Aika-aggregointi', native: 'Alkuperäinen', previous: 'Edellinen aggregointitaso', next: 'Seuraava aggregointitaso', mean: 'Keskiarvo',
      hint: 'Ladattujen havaintojen keskiarvo; vajaat aikavälit käyttävät saatavilla olevia tietoja. Määrät ja ajallinen kattavuus näkyvät osoittamalla tai lataamalla.' },
    addLayer: { open: 'Lisää taso', title: 'Lisää taso', close: 'Sulje', catalog: 'Avaa HIKET-datakatalogi', catalogHint: 'Valitse katalogista datamuuttujia ja lisää ne tähän näkymään.',
      builtins: 'Valmiit tasot', compute: 'Laske tasoista', computeInputs: 'Lähtötasot', computePending: 'Vain yhtenevät ruudukot. Maski käyttää solujen keskipisteitä. Summa poistaa x/y-ulottuvuudet, ohittaa puuttuvat arvot ja säilyttää ajan. Ei pinta-alapainotusta.',
      operation: 'Laskutoimitus', mask: 'Geometriamaski', multiply: 'Alkioittainen kertolasku', sum: 'Spatiaalinen reduktio (summa)',
      area: 'Rasterisolun pinta-ala (m²)', areaHint: 'Pinta-ala WGS84-ellipsoidilla ilman maastokorjausta. Geometriamaskit säilyvät; lähteen puuttuvat arvot ohitetaan. Muut kuin paikkaulottuvuudet supistuvat pituuteen 1 ja laajenevat kertolaskussa.',
      convert: 'Yksikkömuunnos', fromUnit: 'Lähtöyksikkö (1)', toValue: 'Kohdearvo', toUnit: 'Kohdeyksikkö', conversionPreset: 'Valmis muunnos', customConversion: 'Oma',
      conversionHint: '1 lähtöyksikkö = kohdearvo kohdeyksikköä. Arvot kerrotaan positiivisella kertoimella. Lähtötason yksikön on vastattava lähtöyksikköä; ei automaattisia etuliite-, aika-, siirtymä- tai yhdistelmäyksikkömuunnoksia. Tukee rastereita ja paikan yli summattuja aikasarjoja.',
      rasterInput: 'Rasteritaso', secondInput: 'Toinen rasteritaso', geometryInput: 'Geometriataso', dependency: 'Poista ensin tästä riippuvat laskentatasot.',
      computeName: 'Laskettu taso', name: 'Tason nimi', add: 'Lisää' } },
  sv: { source: 'Källa', variables: 'Variabler', layers: 'Lager', removeLayer: 'Ta bort lager', from: 'Från', through: 'Till', invalidDate: 'Ange ett giltigt datum.',
    editLayers: 'Redigera lager',
    customView: { title: 'Anpassad vy med användardefinierad beräkning', info: 'Om denna anpassade vy', disclaimer: 'Resultaten i denna vy är inte publicerade dataprodukter utan resultat av användardefinierade beräkningar. Beräkningarna och resultaten är inte godkända eller validerade av tjänsten. Källornas licenser och begränsningar gäller fortfarande; vyn ger inte tillstånd att publicera eller distribuera härledda data. Kontrollera källdata, enheter, metoder och rättigheter innan resultaten används eller delas.' },
    aggregation: { title: 'Tidsaggregering', native: 'Ursprunglig', previous: 'Föregående aggregeringsnivå', next: 'Nästa aggregeringsnivå', mean: 'Medelvärde',
      hint: 'Medelvärde av inlästa observationer; ofullständiga intervall använder tillgängliga data. Antal och tidstäckning visas vid hovring eller nedladdning.' },
    addLayer: { open: 'Lägg till lager', title: 'Lägg till lager', close: 'Stäng', catalog: 'Öppna HIKETs datakatalog', catalogHint: 'Välj datavariabler i katalogen och lägg till dem i den här vyn.',
      builtins: 'Inbyggda lager', compute: 'Beräkna från lager', computeInputs: 'Indatalager', computePending: 'Endast matchande rutnät. Masken använder cellernas mittpunkter. Summan tar bort x/y, hoppar över saknade värden och behåller tid. Ingen areaviktning.',
      operation: 'Operation', mask: 'Geometrimask', multiply: 'Elementvis multiplikation', sum: 'Rumslig reduktion (summa)',
      area: 'Rastercellens area (m²)', areaHint: 'Ytarea på WGS84-ellipsoiden utan terrängkorrigering. Geometrimasker behålls; saknade källvärden ignoreras. Icke-rumsliga dimensioner får längd 1 och expanderas vid multiplikation.',
      convert: 'Enhetsomvandling', fromUnit: 'Från enhet (1)', toValue: 'Till värde', toUnit: 'Till enhet', conversionPreset: 'Förinställd omvandling', customConversion: 'Egen',
      conversionHint: '1 från-enhet = till-värde till-enhet. Värden multipliceras med den positiva faktorn. Indataenheten måste matcha från-enheten; ingen automatisk prefix-, tids-, offset- eller sammansatt enhetsomvandling. Stöder raster och rumsligt summerade tidsserier.',
      rasterInput: 'Rasterlager', secondInput: 'Andra rasterlagret', geometryInput: 'Geometrilager', dependency: 'Ta bort beroende beräkningslager först.',
      computeName: 'Beräknat lager', name: 'Lagrets namn', add: 'Lägg till' } },
};
const layerInfo = {
  en: defaultViewerLabels.layerInfo,
  fi: { open: 'Tason tiedot', title: 'Tason tiedot', sources: 'Alkuperäiset lähteet ja oikeudet',
    keepListed: 'Näytä taso luettelossa katselutilassa myös piilotettuna',
    hideFootprint: 'Piilota rajauslaatikko / geometria',
    moreRights: 'Lisää oikeustietoja', unit: 'Yksikön korvaus', automaticUnit: 'Automaattinen', unitHint: 'Muuttaa vain yksikkötietoa; lukuarvoja ei muunneta. Jätä tyhjäksi, jos yksikkö lasketaan automaattisesti.',
    metadataHint: 'Lähteiden ilmoittamat tiedot, ei yhdistetty lisenssi tai käyttölupa.', missing: 'Oikeustietoja ei ole ilmoitettu.', noLicense: 'Lisenssiä ei ole ilmoitettu.',
    catalog: 'Näytä STAC-katalogissa', document: 'Lähdedokumentti', computation: 'Laskenta', save: 'Ota muutokset käyttöön', close: 'Sulje', loading: 'Ladataan lähteen tietoja...', invalid: 'Valitse kelvolliset lähtötasot.' },
  sv: { open: 'Lagerinformation', title: 'Lagerinformation', sources: 'Ursprungliga källor och rättigheter',
    keepListed: 'Visa lagret i listan i visningsläge även när det är dolt',
    hideFootprint: 'Dölj begränsningsruta / geometri',
    moreRights: 'Fler rättighetsuppgifter', unit: 'Ersätt enhet', automaticUnit: 'Automatisk', unitHint: 'Ändrar endast enhetsmetadata; numeriska värden konverteras inte. Lämna tomt för automatisk beräkning.',
    metadataHint: 'Uppgifter från varje källa, inte en gemensam licens eller ett tillstånd att återanvända.', missing: 'Inga rättighetsuppgifter har angetts.', noLicense: 'Ingen licens har angetts.',
    catalog: 'Visa i STAC-katalogen', document: 'Källdokument', computation: 'Beräkning', save: 'Tillämpa ändringar', close: 'Stäng', loading: 'Läser källinformation...', invalid: 'Välj giltiga indatalager.' },
};
const labels = { ...localized[locale], layerInfo: layerInfo[locale], time: messages.timelineLabel, readMore: messages.browser.showMore, readLess: messages.browser.showLess,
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
  const extra = Object.fromEntries(Object.entries(query.value).filter(([key]) => !/^[a-z]{1,2}$/.test(key) && !['node', 'collection', 'variable', 'catalog', 'hidden', 'units', 'listed', 'noOutline'].includes(key)));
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
</script>

<template>
  <p v-if="parsed.error" class="viewer-message" role="alert">{{ parsed.error }}</p>
  <p v-for="error in errors" :key="error" class="viewer-message" role="alert">{{ error }}</p>
  <MapDataViewer v-if="!parsed.error" edit-controls projection="EPSG:3067" roi="builtin(finland_administrative)" :view-options="{ enableRotation: false }" :interaction-options="{ altShiftDragRotate: false, pinchRotate: false }" :aggregation-levels="aggregationLevels" :loading="loading" :features="features" :layers="parsed.layers" :locale="formatLocale" :labels="labels" :resolve-href="resolveHref" :source="featureSource" :catalog-href="catalogHref" @update:layers="choose" @back="back" @open-catalog="openCatalog" />
</template>

<style scoped>
.viewer-message { display: block; padding: 1rem; margin: 0; overflow-wrap: anywhere; }
</style>

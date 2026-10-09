<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ChevronDown, Play, X } from '@lucide/vue';
import MapSelector from '../components/MapSelector';
import { BlurHalo } from '@observatory/blur-halo/vue';
import YearTimeline from '../components/YearTimeline.vue';
import TimeSeriesChart from '@observatory/map-viewer/components/TimeSeriesChart.vue';
import type { ChartAggregationLevel } from '@observatory/map-viewer';
import TimeRangeTimeline from '@observatory/map-viewer/components/TimeRangeTimeline.vue';
import RasterLegend from '@observatory/map-viewer/components/RasterLegend.vue';
import { rasterColors } from '@observatory/map-viewer/viewer/raster-tiles';
import LoadingDots from '@observatory/map-viewer/components/LoadingDots.vue';
import MethodSelector, { type CarbonMethod } from '../components/MethodSelector.vue';
import { thematics } from '../thematics';
import { locale, messages } from '../i18n';
import { assetHref } from '../site-links';
import { useNationalCarbonBalance, type NationalMethod } from '../viewer/useNationalCarbonBalance';
import { prebasClimates, prebasHarvests, prebasItemPath } from '../viewer/prebas';
import { useCatalogLink } from '../viewer/catalog-link';
import LayerInfoPanel from '@observatory/map-viewer/components/LayerInfoPanel.vue';
import { buildLayerDetails, layerInfoTitles } from '@observatory/map-viewer/viewer/layer-details';
import type { LayerRow, ViewerFeature, ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import { addLayerLabels, layerInfoLabels } from '../viewer/viewer-labels';
import { chartAggregationLevels } from '../site-config';
import { viewerTimeLabels } from '../viewer/time-labels';
import MapOverlayLayout from '../viewer/MapOverlayLayout';
import type { OverlayItem } from '../viewer/overlay-layout';

const route = useRoute();
const router = useRouter();
const CatalogMap = defineAsyncComponent(() => import('@observatory/map-viewer/components/CatalogMap.vue'));
const strip = ref<HTMLElement | null>(null);
const themeController = ref<HTMLElement | null>(null);
const attributionTarget = ref<HTMLElement>();
const mapPadding = ref<number[]>();
const thematicExpanded = ref(true);
const thematicContentId = useId();
const selectedDate = ref('2024-01-01T00:00:00.000Z');
const nationalMethod = ref<CarbonMethod>('jsbach-himmeli-co2');
const otherMethod = ref<CarbonMethod>('inverse-modeling');
const desktopQuery = window.matchMedia('(min-width: 56.501rem)');
const desktop = ref(desktopQuery.matches);
const timeExpanded = ref(false);
const methodExpanded = ref(false);
const regionExpanded = ref(false);
const climateExpanded = ref(false);
const harvestExpanded = ref(false);
const selectorExpansion = [timeExpanded, methodExpanded, regionExpanded, climateExpanded, harvestExpanded];

function updateSelectorLayout(event: MediaQueryListEvent) {
  desktop.value = event.matches;
  selectorExpansion.forEach(expanded => { expanded.value = false; });
}

selectorExpansion.forEach(selected => watch(selected, expanded => {
  if (expanded && !desktop.value) selectorExpansion.filter(value => value !== selected).forEach(value => { value.value = false; });
}));
const selectedYear = computed(() => new Date(selectedDate.value).getUTCFullYear().toString());
const activeIndex = computed(() => thematics.findIndex(thematic => thematic.id === route.params.thematicId));
const activeThematic = computed(() => thematics[activeIndex.value]);
const isNationalBalance = computed(() => activeThematic.value?.id === 'national-carbon-balance');
const nationalDataMethod = computed<NationalMethod | undefined>(() => isNationalBalance.value
  && (nationalMethod.value === 'jsbach-himmeli-co2' || nationalMethod.value === 'rf-mip-oco2' || nationalMethod.value === 'cif-flexpart-co2' || nationalMethod.value === 'prebas-nbe') ? nationalMethod.value : undefined);
const showPrebas = computed(() => nationalDataMethod.value === 'prebas-nbe');
const showGrid = computed(() => nationalDataMethod.value === 'jsbach-himmeli-co2' || nationalDataMethod.value === 'cif-flexpart-co2');
const showChart = computed(() => !!nationalDataMethod.value);
// The national view opens with its methods listed.
watch(isNationalBalance, national => { if (national) methodExpanded.value = true; }, { immediate: true });
const nationalMethods: CarbonMethod[] = ['jsbach-himmeli-co2', 'rf-mip-oco2', 'cif-flexpart-co2', 'prebas-nbe'];
const selectedMethod = computed({
  get: () => isNationalBalance.value ? nationalMethod.value : otherMethod.value,
  set: (method: CarbonMethod) => {
    if (isNationalBalance.value) nationalMethod.value = method;
    else otherMethod.value = method;
  },
});
const balance = useNationalCarbonBalance(nationalDataMethod, selectedDate, {
  'jsbach-himmeli-co2': messages.chart.title, 'rf-mip-oco2': messages.chart.rfMipTitle,
  'cif-flexpart-co2': `${messages.methods['cif-flexpart-co2']} · {region}`,
  'prebas-nbe': `${messages.methods['prebas-nbe']} · {region}`,
}, isNationalBalance);
const { region, selectedRegion, regionOptions, nationalOnly, chartTitle, prebasClimate, prebasHarvest } = balance;
const { series, charts, rasters, mapRecords, timeRange, timeBounds, cursorTime, mapTime, years, errors, warnings, loading } = balance;
const visibleWarnings = computed(() => isNationalBalance.value ? [] : warnings.value);
const loggedWarnings = new Set<string>();
watch([isNationalBalance, warnings], ([national, values]) => {
  if (!national) return;
  for (const warning of values) {
    if (loggedWarnings.has(warning)) continue;
    console.warn(warning);
    loggedWarnings.add(warning);
  }
}, { immediate: true });
const tileError = ref('');
const tilesLoading = ref(false);
const mapTimes = computed(() => balance.mapTimes.value);
const mapDateLabel = computed(() => nationalDataMethod.value === 'cif-flexpart-co2'
  ? new Date(selectedDate.value).toLocaleDateString(locale, { year: 'numeric', month: 'short', timeZone: 'UTC' }) : selectedYear.value);
const selectedMapTime = computed({
  get: () => Date.parse(selectedDate.value),
  set: (instant: number) => { selectedDate.value = new Date(instant).toISOString(); },
});
const aggregationLevels = computed<ChartAggregationLevel[]>(() => nationalDataMethod.value === 'cif-flexpart-co2'
  ? chartAggregationLevels.filter(level => level.step === 'P1Y').map(level => ({
    step: level.step, label: level.label[locale], method: 'sum', partial: 'reject', unit: 'Mt / year',
  }))
  : chartAggregationLevels.map(level => ({ step: level.step, label: level.label[locale] })));
const timeLabels = viewerTimeLabels[locale];
// The Time control's range handles stop at the chart's minimum zoom span.
const chartMinimumSpan = ref(0);
const loadingLabel = computed(() => nationalDataMethod.value === 'cif-flexpart-co2'
  ? { en: 'Loading CO₂ flux…', fi: 'Ladataan CO₂-vuota…', sv: 'Laddar CO₂-flöde…' }[locale] : messages.chart.loading);
const aggregationLabels = computed(() => nationalDataMethod.value === 'cif-flexpart-co2' ? {
  ...timeLabels.aggregation,
  native: { en: 'Native (monthly)', fi: 'Alkuperäinen (kuukausittainen)', sv: 'Ursprunglig (månadsvis)' }[locale],
  hint: {
    en: 'Monthly totals or calendar-year sums. Incomplete years remain missing; hover or download for counts and coverage.',
    fi: 'Kuukausisummat tai kalenterivuosien summat. Vajaat vuodet jäävät puuttuviksi; määrät ja kattavuus näkyvät osoittamalla tai lataamalla.',
    sv: 'Månadssummor eller kalenderårssummor. Ofullständiga år saknas; antal och täckning visas vid hovring eller nedladdning.',
  }[locale],
} : timeLabels.aggregation);
const hexColor = (rgb: readonly number[]) => `#${rgb.map(channel => channel.toString(16).padStart(2, '0')).join('')}`;
const columnColors = { positive: hexColor(rasterColors.above), negative: hexColor(rasterColors.below), zero: hexColor(rasterColors.centre) };
const warningsLabel = { en: 'Data and metadata warnings', fi: 'Datan ja metatietojen varoitukset', sv: 'Data- och metadatavarningar' }[locale];
// Graph expressions such as "sum(weighted)" (or a description repeating the title) are not useful chart descriptions.
const calculationText = (text: unknown, name: string) => typeof text === 'string' && (/^\w+\([\w\s,]*\)$/.test(text.trim()) || text.trim() === name.trim());
// Every national method except the ready-made Random Forest series is aggregated in the browser.
const computedNotice = computed(() => nationalDataMethod.value && nationalDataMethod.value !== 'rf-mip-oco2' ? messages.chart.computedNotice : undefined);
// Chart information (ⓘ) lists the chart's computation and original sources, as in the generic Data Viewer. PREBAS series are
// not graph layers, so they are described through their STAC Item.
const infoLayers = computed<ViewerLayer[]>(() => [...balance.layers.value, ...charts.value.flatMap(chart => chart.layers)
  .filter(layer => !balance.layers.value.some(value => value.id === layer.id)).map(layer => ({ id: layer.id, featureId: 'prebas', variable: 'NBE' }))]);
const infoSources = computed<ViewerFeature[]>(() => [...balance.features.value,
  ...(balance.prebasFeature.value ? [{ id: 'prebas', href: balance.prebasFeature.value.href, catalogPath: prebasItemPath, feature: balance.prebasFeature.value }] : [])]);
const catalogLink = useCatalogLink();
const infoDetails = computed(() => buildLayerDetails(infoLayers.value, infoSources.value, balance.sessions.value, balance.geometries.value, catalogLink));
const infoTitles = computed(() => layerInfoTitles(infoLayers.value, balance.geometries.value));
const chartInfoRow = (chart: { id: string; layers: readonly { id: string }[] }): LayerRow => ({ id: chart.id, raster: false, geometry: false,
  layers: chart.layers.flatMap(series => infoLayers.value.filter(layer => layer.id === series.id)) });
const annualCharts = computed(() => charts.value.map(chart => ({ ...chart, layers: chart.layers.map(layer => ({
  ...layer,
  definition: calculationText(layer.definition.metadata?.description, layer.definition.name)
    ? { ...layer.definition, metadata: Object.fromEntries(Object.entries(layer.definition.metadata ?? {}).filter(([key]) => key !== 'description')) }
    : layer.definition,
  descriptions: [...(layer.descriptions ?? []).filter(source => !calculationText(source.text, layer.definition.name)), ...(nationalDataMethod.value === 'cif-flexpart-co2' ? [] : [{
    text: showPrebas.value ? messages.prebas.description : nationalDataMethod.value === 'jsbach-himmeli-co2' ? messages.chart.description : messages.chart.rfMipDescription,
  }])],
})) })));
// Without a map layer the selector shows the loaded chart range instead of a map year.
const timeValue = computed(() => showChart.value && !showGrid.value && timeBounds.value[1] > 1
  ? `${new Date(timeRange.value[0]).getUTCFullYear()}–${new Date(timeRange.value[1] - 1).getUTCFullYear()}` : mapDateLabel.value);
function selectYear(year: number) { selectedDate.value = new Date(Date.UTC(year, 0, 1)).toISOString(); }
function selectChartTime(time: number) {
  if (nationalDataMethod.value === 'cif-flexpart-co2') selectedMapTime.value = time;
}
function stepYear(direction: number) {
  const index = mapTimes.value.indexOf(Date.parse(selectedDate.value)) + direction;
  const time = mapTimes.value[index];
  if (time !== undefined) selectedMapTime.value = time;
}
watch(nationalDataMethod, () => { tileError.value = ''; tilesLoading.value = false; });
const overlays = computed<OverlayItem[]>(() => [
  { id: 'theme', label: messages.thematicsLabel, region: 'top', alignment: 'start', minWidth: desktop.value ? '26.5rem' : '23.5rem' },
  ...(errors.value.length || tileError.value || visibleWarnings.value.length
    ? [{ id: 'notices', label: warningsLabel, region: 'top', alignment: 'end', maxWidth: '28rem' } as OverlayItem] : []),
  // Expanded, the method chips may use a phone's full width, so each name fits on one line.
  { id: 'method', label: messages.methodLabel, region: 'bottom', alignment: 'center', ...(methodExpanded.value ? { minWidth: 'min(100%, 22rem)' } : {}) },
  { id: 'time', label: messages.timelineLabel, region: 'bottom', alignment: 'center', grow: timeExpanded.value, maxWidth: '48rem' },
  ...(isNationalBalance.value ? [{ id: 'region', label: messages.region.label, region: 'bottom', alignment: 'center' } as OverlayItem] : []),
  ...(showPrebas.value ? [
    { id: 'climate', label: messages.prebas.climate, region: 'bottom', alignment: 'center' } as OverlayItem,
    { id: 'harvest', label: messages.prebas.harvest, region: 'bottom', alignment: 'center' } as OverlayItem,
  ] : []),
  { id: 'attribution', label: messages.overlay.attribution, region: 'bottom', alignment: 'end', minWidth: 'var(--attribution-min-width, 2.25rem)' },
  ...(showChart.value ? [
    { id: 'annual', label: chartTitle.value, region: 'charts-right', alignment: 'center', kind: 'chart', maxWidth: '64rem' } as OverlayItem,
    ...(showGrid.value && rasters.value.length ? [{ id: 'legend', label: messages.grid.legendVariable, region: 'right', alignment: 'end', minHeight: '12rem' } as OverlayItem] : []),
  ] : []),
]);
let scrollTimer: ReturnType<typeof setTimeout> | undefined;
let pendingIndex: number | undefined;
let resizeObserver: ResizeObserver | undefined;

function closeThematic() {
  thematicExpanded.value = false;
  strip.value?.querySelector<HTMLButtonElement>('.panel[aria-current="page"] .thematic-toggle')?.focus();
}

function nearestIndex(): number {
  const container = strip.value;
  if (!container?.clientWidth) return activeIndex.value;
  return Math.round(container.scrollLeft / container.clientWidth);
}

function scrollToIndex(index: number, behavior: ScrollBehavior) {
  const container = strip.value;
  if (!container || index < 0) return;
  pendingIndex = index;
  container.scrollTo({ behavior, left: index * container.clientWidth });
}

function onScroll() {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    const index = nearestIndex();
    if (pendingIndex !== undefined) {
      if (index === pendingIndex) pendingIndex = undefined;
      return;
    }
    const thematic = thematics[index];
    if (thematic && index !== activeIndex.value) {
      void router.replace({ name: 'data-viewer', params: { thematicId: thematic.id } });
    }
  }, 120);
}

function goTo(index: number) {
  const thematic = thematics[index];
  if (thematic) void router.push({ name: 'data-viewer', params: { thematicId: thematic.id } });
}

watch(activeIndex, async index => {
  await nextTick();
  if (index !== nearestIndex()) scrollToIndex(index, 'smooth');
});
watch(strip, element => {
  resizeObserver?.disconnect();
  if (!element) return;
  scrollToIndex(activeIndex.value, 'auto');
  resizeObserver = new ResizeObserver(() => scrollToIndex(activeIndex.value, 'auto'));
  resizeObserver.observe(element);
}, { flush: 'post' });
onMounted(() => {
  desktopQuery.addEventListener('change', updateSelectorLayout);
});

onBeforeUnmount(() => {
  desktopQuery.removeEventListener('change', updateSelectorLayout);
  clearTimeout(scrollTimer);
  resizeObserver?.disconnect();
});
</script>

<template>
  <MapOverlayLayout v-if="activeIndex !== -1" :items="overlays" resizable :resize-label="messages.resizeMap" :labels="messages.overlay" @padding="mapPadding = $event">
    <template #map>
      <CatalogMap :records="mapRecords" :rasters="rasters" :padding="mapPadding" :attribution-target="attributionTarget"
        :view-options="{ enableRotation: false }" :interaction-options="{ altShiftDragRotate: false, pinchRotate: false }"
        :selected-keys="isNationalBalance ? [selectedRegion.key] : []" :selection-mode="isNationalBalance ? 'cycle' : 'geometry'" @select="balance.selectRegion"
        projection="EPSG:3067" :locale="locale" :label="messages.thematicsLabel" interactive
        :fit-extent="balance.extent.value" :fit-ready="!!balance.extent.value" @loading="tilesLoading = $event" @raster-error="tileError = $event" />
    </template>
    <template #map-status><LoadingDots v-if="loading || tilesLoading" class="map-loading" :label="loadingLabel" /></template>
    <template #notices>
      <div v-if="errors.length || tileError || visibleWarnings.length" class="data-notices map-control-surface">
        <p v-for="error in [...errors, tileError].filter(Boolean)" :key="error" role="alert">{{ error }}</p>
        <button v-if="errors.length || tileError" type="button" @click="tileError = ''; balance.retry()">{{ messages.browser.retry }}</button>
        <details v-if="visibleWarnings.length"><summary>{{ warningsLabel }}</summary><p v-for="warning in visibleWarnings" :key="warning">{{ warning }}</p></details>
      </div>
    </template>
    <template #theme>
      <section ref="themeController" class="theme-controller map-control" :class="{ 'has-floating-content': thematicExpanded }" :aria-label="messages.thematicsLabel" @keydown.esc.capture.stop.prevent="closeThematic">
        <BlurHalo :source="themeController" />
        <div class="theme-card map-control-surface">
          <div
            ref="strip"
            class="strip"
            tabindex="0"
            :aria-label="messages.thematicsLabel"
            @scroll.passive="onScroll"
            @pointerdown="pendingIndex = undefined"
            @wheel.passive="pendingIndex = undefined"
            @keydown.left.prevent="goTo(activeIndex - 1)"
            @keydown.right.prevent="goTo(activeIndex + 1)"
          >
            <article
              v-for="(thematic, index) of thematics"
              :key="thematic.id"
              class="panel map-control-hit"
              :aria-current="index === activeIndex ? 'page' : undefined"
              :aria-hidden="index !== activeIndex"
            >
              <img :src="assetHref(thematic.image)" alt="" class="panel-image" />
              <span class="ai-watermark" aria-hidden="true">AI</span>
              <div class="panel-overlay" />
              <h1 class="panel-title">
                <span v-if="!thematic.featured" class="case-chip">{{ messages.caseLabel }}</span>
                <button class="thematic-toggle" type="button" :tabindex="index === activeIndex ? 0 : -1" :aria-expanded="thematicExpanded" :aria-controls="thematicContentId" :title="thematicExpanded ? messages.browser.showLess : messages.browser.showMore" @click="thematicExpanded = !thematicExpanded">
                  <span :data-overlay-title="index === activeIndex ? '' : undefined">{{ thematic.title[locale] }}</span>
                  <ChevronDown :size="20" :class="{ 'is-expanded': thematicExpanded }" aria-hidden="true" />
                </button>
              </h1>
            </article>
          </div>
        </div>
        <div v-show="thematicExpanded" :id="thematicContentId" class="thematic-content map-floating-panel map-control-surface" tabindex="0" role="region" :aria-label="activeThematic?.title[locale]">
          <button class="control-button close-button thematic-close" type="button" :aria-label="messages.closeThematic" :title="messages.closeThematic" @click="closeThematic">
            <X :size="20" aria-hidden="true" />
          </button>
          <h2>{{ activeThematic?.title[locale] }}</h2>
          <p>{{ activeThematic?.description[locale] }}</p>
          <p>{{ messages.intro.body }}</p>
        </div>
        <nav class="theme-navigation" :aria-label="messages.thematicsLabel">
          <button class="control-button arrow-prev" type="button" :disabled="activeIndex <= 0" :aria-label="messages.previousThematic" :title="messages.previousThematic" @click="goTo(activeIndex - 1)">
            <Play :size="20" fill="currentColor" style="transform: rotate(180deg)" aria-hidden="true" />
          </button>
          <div class="dots">
            <button v-for="(thematic, index) of thematics" :key="thematic.id" class="dot" type="button" :class="{ active: index === activeIndex }" :aria-label="thematic.title[locale]" :title="thematic.title[locale]" :aria-current="index === activeIndex ? 'page' : undefined" @click="goTo(index)"><span class="dot-mark" aria-hidden="true"></span></button>
          </div>
          <button class="control-button arrow-next" type="button" :disabled="activeIndex >= thematics.length - 1" :aria-label="messages.nextThematic" :title="messages.nextThematic" @click="goTo(activeIndex + 1)">
            <Play :size="20" fill="currentColor" aria-hidden="true" />
          </button>
        </nav>
      </section>
    </template>
    <template #legend>
      <RasterLegend v-for="raster in rasters" :key="raster.id" :raster="raster" :locale="locale"
        :scale-changed="!!balance.colorDefaults[raster.id] && (balance.colorMaximum[raster.id] !== balance.colorDefaults[raster.id]!.maximum || balance.colorMinimum[raster.id] !== balance.colorDefaults[raster.id]!.minimum)"
        @scale="balance.colorMaximum[raster.id] = $event" @minimum="balance.colorMinimum[raster.id] = $event" @reset="balance.resetColorScale(raster.id)" />
    </template>
    <template #time>
        <MapSelector v-model:expanded="timeExpanded" class="time-disclosure" :label="messages.timelineLabel" :value="timeValue">
          <TimeRangeTimeline v-if="showGrid && timeBounds[1] > 1" v-model="timeRange" v-model:map-time="selectedMapTime"
            :bounds="timeBounds" :map-bounds="balance.rasterBounds.value" :map-times="mapTimes" :map-time-label="mapDateLabel"
            :map-previous-disabled="selectedMapTime === mapTimes[0]" :map-next-disabled="selectedMapTime === mapTimes.at(-1)"
            :locale="locale" :from-label="timeLabels.from" :through-label="timeLabels.through" :invalid-date-label="timeLabels.invalidDate" :minimum-span="chartMinimumSpan" @step-map-time="stepYear" />
          <TimeRangeTimeline v-else-if="showChart && !showGrid && timeBounds[1] > 1" v-model="timeRange" :bounds="timeBounds" :minimum-span="chartMinimumSpan"
            :locale="locale" :from-label="timeLabels.from" :through-label="timeLabels.through" :invalid-date-label="timeLabels.invalidDate" />
          <YearTimeline v-else-if="showGrid || !showChart" v-model="selectedDate" :show-legend="false" />
        </MapSelector>
    </template>
    <template #method>
        <MapSelector v-model:expanded="methodExpanded" class="method-disclosure" :label="messages.methodLabel" :value="messages.methods[selectedMethod]">
          <MethodSelector v-model="selectedMethod" :show-legend="false" :methods="isNationalBalance ? nationalMethods : undefined" />
        </MapSelector>
    </template>
    <template #region>
      <MapSelector v-model:expanded="regionExpanded" class="region-disclosure" :label="messages.region.label" :value="selectedRegion.title">
        <select v-model="region" :aria-label="messages.region.label" :disabled="nationalOnly" @keydown.stop>
          <option v-for="option in regionOptions" :key="option.value" :value="option.value" :disabled="option.disabled">{{ option.title }}</option>
        </select>
      </MapSelector>
    </template>
    <template #climate>
      <MapSelector v-model:expanded="climateExpanded" class="scenario-disclosure" :label="messages.prebas.climate" :value="prebasClimate">
        <select v-model="prebasClimate" :aria-label="messages.prebas.climate" @keydown.stop>
          <option v-for="climate in prebasClimates" :key="climate" :value="climate">{{ climate }}</option>
        </select>
      </MapSelector>
    </template>
    <template #harvest>
      <MapSelector v-model:expanded="harvestExpanded" class="scenario-disclosure" :label="messages.prebas.harvest" :value="prebasHarvest">
        <select v-model="prebasHarvest" :aria-label="messages.prebas.harvest" @keydown.stop>
          <option v-for="harvest in prebasHarvests" :key="harvest" :value="harvest">{{ messages.prebas.harvests[harvest] }}</option>
        </select>
      </MapSelector>
    </template>
    <template #attribution><div ref="attributionTarget" class="map-attribution"></div></template>
    <template #annual>
      <section class="chart-section" :aria-label="chartTitle">
        <TimeSeriesChart v-for="chart in annualCharts" :key="`${nationalDataMethod}:${chart.id}`" v-model:range="timeRange" v-model:cursor-time="cursorTime"
          :client="series" :variable="chart.layers[0]!.definition" :series="chart.layers" :bounds="timeBounds" :column-colors="columnColors"
          :map-time="showGrid ? mapTime : undefined" :raster-years="nationalDataMethod === 'jsbach-himmeli-co2' ? years : undefined" :loading="loading" :loading-label="loadingLabel"
          :locale="locale" :aggregation-levels="aggregationLevels" :aggregation-labels="aggregationLabels" :more="messages.browser.showMore" :less="messages.browser.showLess" :notice="computedNotice" :full-description="annualCharts.length === 1"
          @select-year="selectYear" @select-time="selectChartTime" @minimum-span="chartMinimumSpan = $event" :info-label="layerInfoLabels[locale].open">
          <template #info="{ close }"><LayerInfoPanel :editable="false" :row="chartInfoRow(chart)" :title="chartTitle" :layers="infoLayers" :inputs="infoTitles" :details="infoDetails" :labels="layerInfoLabels[locale]" :compute-labels="addLayerLabels[locale]" @close="close" /></template>
        </TimeSeriesChart>
        <p v-if="!annualCharts.length && loading" role="status">{{ loadingLabel }}</p>
      </section>
    </template>
  </MapOverlayLayout>
    <div v-else class="viewer not-found">
      <RouterLink :to="{ name: 'data' }">{{ messages.nav.data }}</RouterLink>
      <h1>404</h1>
      <p>{{ messages.notFound }}</p>
    </div>
</template>

<style scoped>
.chart-section { min-width: 0; }
.region-disclosure, .scenario-disclosure { max-width: 20rem; }
/* The expanded Method and Time captions sit close to their content (Method choices keep their 2.5rem touch rows). */
:is(.method-disclosure, .time-disclosure).is-expanded:not(.is-floating) :deep(.selector-toggle) { min-height: 2rem; }
:is(.method-disclosure, .time-disclosure).is-expanded:not(.is-floating) :deep(.selector-content) { margin-top: 0; }
/* Method is the page's main control: a larger caption, and when collapsed the chosen method shows as a filled accent chip. */
.method-disclosure :deep(.selector-caption) { font-size: 0.9375rem; font-weight: 700; letter-spacing: 0.01em; }
.method-disclosure:not(.is-expanded) :deep(.selector-value) { justify-self: start; margin-top: 0.2rem; padding: 0.2rem 0.75rem; border-radius: 999px; background: var(--control-active); color: #0c2414; text-shadow: none; }
.region-disclosure select, .scenario-disclosure select { box-sizing: border-box; width: 100%; min-height: 2.5rem; font: inherit; color: var(--text); background: var(--surface); border: 1px solid var(--border); border-radius: 0.25rem; }
.map-loading { position: absolute; left: 50%; top: 50%; transform: translate(-50%, -50%); }
.data-notices { box-sizing: border-box; max-width: 100%; max-height: 15rem; overflow: auto; padding: 0.75rem; font-size: 0.8125rem; }
.map-attribution { min-width: 2.25rem; min-height: 2.25rem; }
.viewer-layout:has(.ol-attribution:not(.ol-collapsed)) { --attribution-min-width: 10rem; --overlay-center-max: 100%; }

.theme-controller {
  position: relative;
  display: grid;
  grid-template-columns: 2.5rem minmax(0, 1fr) 2.5rem;
  grid-template-rows: auto 2.5rem;
  align-items: center;
  gap: 0.25rem;
  width: 26.5rem;
  max-width: 100%;
}

.theme-card {
  grid-column: 2;
  grid-row: 1;
  min-width: 0;
  overflow: hidden;
}

.strip {
  min-width: 0;
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 100%;
  overflow-x: auto;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  overscroll-behavior-x: contain;
}
.strip::-webkit-scrollbar { display: none; }
.strip:focus-visible { outline-offset: -3px; }

.panel {
  position: relative;
  height: 7rem;
  min-width: 0;
  overflow: hidden;
  scroll-snap-align: start;
  scroll-snap-stop: always;
}

.panel-image { width: 100%; height: 100%; object-fit: cover; }
.ai-watermark {
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 1;
  color: rgb(255 255 255 / 16%);
  font-size: 3.25rem;
  font-weight: 800;
  letter-spacing: 0.2em;
  text-shadow: 0 1px 8px rgb(16 22 43 / 8%);
  transform: translate(-50%, -50%);
}
.panel-overlay { position: absolute; inset: 0; background: linear-gradient(transparent 20%, rgb(16 22 43 / 86%)); }
.panel-title {
  position: absolute;
  inset: auto 0 0;
  z-index: 1;
  margin: 0;
  padding: 0.55rem 0.75rem;
  color: #fff;
  font-size: 1.05rem;
  font-weight: 700;
  line-height: 1.35;
  overflow-wrap: anywhere;
  text-shadow: 0 1px 3px rgb(0 0 0 / 40%);
}
.case-chip {
  display: block;
  width: max-content;
  margin-bottom: 0.25rem;
  padding: 0.1rem 0.45rem;
  border-radius: var(--radius-pill);
  background: var(--green);
  font-size: 0.625rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  line-height: 1.2;
  text-shadow: none;
}

.theme-navigation { display: contents; }
.thematic-toggle { display: inline-flex; align-items: center; gap: 0.35rem; max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; text-shadow: inherit; cursor: pointer; }
.thematic-toggle span { min-width: 0; }
.thematic-toggle svg { flex-shrink: 0; }
.thematic-toggle .is-expanded { transform: rotate(180deg); }
.thematic-content { --map-floating-inset: 2.75rem; padding: 0.75rem; color: var(--text-muted); font-size: 0.875rem; line-height: 1.5; }
.thematic-content h2 { margin: 0 0 0.5rem; padding-right: 2.5rem; color: var(--heading); font-size: 0.95rem; line-height: 1.35; }
.thematic-content .thematic-close { position: absolute; top: 0.375rem; right: 0.375rem; }
.thematic-content p { margin: 0 0 0.75rem; }
.thematic-content p:last-child { margin-bottom: 0; }
.arrow-prev { grid-column: 1; grid-row: 1; }
.arrow-next { grid-column: 3; grid-row: 1; }
.arrow-prev, .arrow-next { align-self: start; margin-top: 2.25rem; }
.dots { grid-column: 2; grid-row: 2; display: flex; justify-content: center; }
.dot { display: grid; place-items: center; width: 1.75rem; height: 2.25rem; padding: 0; border: 0; border-radius: 4px; background: transparent; cursor: pointer; }
.dot-mark { width: 0.45rem; height: 0.45rem; border-radius: 50%; background: var(--control-ink); }
.dot.active .dot-mark { background: var(--control-active); width: 0.65rem; height: 0.65rem; }
.dot:hover .dot-mark { background: var(--control-active); }

.not-found { padding: 2rem; }

/* Short displays: a lower thematic card and tighter dots leave more map height. The narrow-screen rules below still win. */
@media (max-height: 56.25rem) {
  .panel { height: 4rem; }
  .ai-watermark { font-size: 2rem; }
  .panel-title { padding: 0.35rem 0.65rem; font-size: 0.95rem; line-height: 1.25; }
  .case-chip { margin-bottom: 0.15rem; }
  .arrow-prev, .arrow-next { margin-top: 0.75rem; }
  .theme-controller { grid-template-rows: auto 1.75rem; gap: 0.125rem 0.25rem; }
  .dot { height: 1.75rem; }
}

@media (max-width: 56.5rem) {
  .theme-controller { width: 23.5rem; }
  .panel { height: 2.5rem; }
  .ai-watermark { font-size: 1rem; }
  .panel-title { display: flex; align-items: center; gap: 0.25rem; inset: 0; overflow: hidden; padding: 0.25rem 0.5rem; font-size: 0.8125rem; line-height: 1.1; }
  .case-chip { flex-shrink: 0; margin: 0; padding: 0.08rem 0.3rem; font-size: 0.5rem; }
  .thematic-toggle { min-width: 0; }
  .thematic-toggle span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .arrow-prev, .arrow-next { margin-top: 0; }
}
</style>

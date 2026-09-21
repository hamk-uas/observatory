<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ChevronDown, Play } from '@lucide/vue';
import MapSelector from '../components/MapSelector.vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import YearTimeline from '../components/YearTimeline.vue';
import AnnualFluxChart from '../components/AnnualFluxChart.vue';
import MethodSelector, { type CarbonMethod } from '../components/MethodSelector.vue';
import { thematics } from '../thematics';
import { locale, messages } from '../i18n';
import { assetHref } from '../site-links';
import { useCarbonBalanceGrid } from '../viewer/useCarbonBalanceGrid';
import { useAnnualCO2Series } from '../viewer/useAnnualCO2Series';
import { useObservationSeries, useObservationSites, type ObservationSite } from '../viewer/observations';
import DailyObservationChart from '../components/DailyObservationChart.vue';
import { createLocalCatalog } from '../viewer/local-catalog';
import { clipColor, divergingColor } from '../viewer/colormap';

const route = useRoute();
const router = useRouter();
const FinlandMap = defineAsyncComponent(() => import('../components/FinlandMap.vue'));
const viewer = ref<HTMLElement | null>(null);
const strip = ref<HTMLElement | null>(null);
const colorLegend = ref<HTMLElement | null>(null);
const selectorGrid = ref<HTMLElement | null>(null);
const chartSection = ref<HTMLElement | null>(null);
const themeController = ref<HTMLElement | null>(null);
const chartQuery = window.matchMedia('(min-width: 72rem) and (min-height: 46rem) and (min-aspect-ratio: 6/5)');
const wideChart = ref(chartQuery.matches);
const chartOverlay = computed(() => showChart.value && wideChart.value);
const mapPadding = ref<number[]>();
const thematicRoom = ref(0);
const chartTop = ref(0);
const selectorsAside = ref(false);
const thematicExpanded = ref(false);
const thematicContentId = useId();
const selectedDate = ref('2024-01-01T00:00:00.000Z');
const selectedMethod = ref<CarbonMethod>('inventory');
const desktopQuery = window.matchMedia('(min-width: 56.501rem)');
const desktop = ref(desktopQuery.matches);
const timeExpanded = ref(false);
const methodExpanded = ref(false);

function updateSelectorLayout(event: MediaQueryListEvent) {
  desktop.value = event.matches;
  timeExpanded.value = false;
  methodExpanded.value = false;
}

watch(timeExpanded, expanded => {
  if (expanded && !desktop.value) methodExpanded.value = false;
});
watch(methodExpanded, expanded => {
  if (expanded && !desktop.value) timeExpanded.value = false;
});
const selectedYear = computed(() => new Date(selectedDate.value).getUTCFullYear().toString());
const activeIndex = computed(() => thematics.findIndex(thematic => thematic.id === route.params.thematicId));
const activeThematic = computed(() => thematics[activeIndex.value]);
const { state: grid, datasets } = useCarbonBalanceGrid(selectedYear);
const showGrid = computed(() => activeThematic.value?.id === 'national-carbon-balance');
const showObservations = computed(() => activeThematic.value?.kind === 'observation');
const { state: annualSeries, retry: retrySeries } = useAnnualCO2Series(createLocalCatalog(), datasets, showGrid);
const { state: observationSites } = useObservationSites(showObservations);
const selectedObservation = ref<ObservationSite | null>(null);
const { state: observationSeries, selectedSeries: selectedObservationSeries, retry: retryObservationSeries } = useObservationSeries(selectedObservation);
const showChart = computed(() => showGrid.value || (showObservations.value && selectedObservation.value !== null));
const viewerTop = ref(0);
/** Gradient band at the map's bottom edge, and the map strip left visible above the chart. */
const sectionPeek = 48;
const mapPeek = computed(() => showChart.value && !chartOverlay.value ? sectionPeek : 0);
const legendGradient = `linear-gradient(to top, ${[-1, 0, 1].map(value => `rgb(${divergingColor(value).join(' ')})`).join(', ')})`;
const legendClip = { above: `rgb(${clipColor.above.join(' ')})`, below: `rgb(${clipColor.below.join(' ')})` };
const legendNumber = new Intl.NumberFormat(locale, { maximumSignificantDigits: 3 });
const legendTicks = computed(() => {
  if (!grid.raster) return [];
  const [minimum, maximum] = grid.raster.range;
  const span = maximum - minimum;
  const endpointTicks = [maximum, minimum];
  if (span <= 0) return [{ position: 0, label: legendNumber.format(maximum) }];

  const targetStep = span / 4;
  const magnitude = 10 ** Math.floor(Math.log10(targetStep));
  const normalized = targetStep / magnitude;
  const step = (normalized <= 1 ? 1 : normalized <= 2 ? 2 : normalized <= 5 ? 5 : 10) * magnitude;
  const minimumDistance = span * 0.17;
  const integerTicks: number[] = [];
  for (let value = Math.floor(maximum / step) * step; value > minimum; value -= step) {
    if (Number.isInteger(value) && maximum - value >= minimumDistance && value - minimum >= minimumDistance) integerTicks.push(value);
  }
  const ticks = [...endpointTicks.slice(0, 1), ...integerTicks, ...endpointTicks.slice(1)];
  return ticks.map(value => ({
    position: (maximum - value) / span,
    label: legendNumber.format(value),
  }));
});
const legendOffset = ref(0);
/** Explicit map height while the user is resizing it; CSS clamps it to the allowed range. */
const mapHeight = ref<number>();
const mapMinimum = ref<number>();
const resizing = ref(false);
let resizeOrigin = 0;
let resizeOriginHeight = 0;
let scrollTimer: ReturnType<typeof setTimeout> | undefined;
let pendingIndex: number | undefined;
let resizeObserver: ResizeObserver | undefined;
let legendObserver: ResizeObserver | undefined;
let headerObserver: ResizeObserver | undefined;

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

function positionLegend() {
  const legend = colorLegend.value?.getBoundingClientRect();
  const map = viewer.value?.getBoundingClientRect();
  if (!legend || !map || !selectorGrid.value) return;
  const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const baseline = map.bottom - mapPeek.value - 3.25 * rootSize;
  const height = Math.max(legend.height, colorLegend.value?.scrollHeight ?? 0);
  let bottom = baseline;
  const controls = Array.from(selectorGrid.value.querySelectorAll('.selector-toggle, .selector-content'))
    .map(control => control.getBoundingClientRect())
    .filter(control => control.width > 0 && control.height > 0)
    .sort((first, second) => second.bottom - first.bottom);
  for (const control of controls) {
    if (legend.right + 12 <= control.left || legend.left >= control.right + 12) continue;
    if (bottom > control.top - 12 && bottom - height < control.bottom + 12) {
      bottom = control.top - 12;
    }
  }
  legendOffset.value = Math.ceil(baseline - bottom);
}

function positionChart() {
  const map = viewer.value?.getBoundingClientRect();
  const chart = chartSection.value?.getBoundingClientRect();
  const rootSize = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const footer = document.querySelector('.site-footer')?.getBoundingClientRect();
  const chartBelow = chartOverlay.value ? 0 : Math.max(0, (chart?.height ?? 0) - mapPeek.value);
  const pageMinimum = footer ? window.innerHeight - viewerTop.value - footer.height - chartBelow : 0;
  mapMinimum.value = Math.max(22 * rootSize, pageMinimum);
  if (!chartOverlay.value || !map || !chart) {
    mapPadding.value = undefined;
    selectorsAside.value = false;
    return;
  }
  const maximumTop = map.height - chart.height - rootSize;
  const themeBottom = (themeController.value?.getBoundingClientRect().bottom ?? map.top) - map.top;
  // Expanded thematic text is excluded, so opening it cannot push the minimum height up.
  const thematicText = themeController.value?.querySelector('.thematic-content')?.getBoundingClientRect().height ?? 0;
  mapMinimum.value = Math.max(mapMinimum.value, Math.ceil(themeBottom - thematicText + chart.height + 2 * rootSize));
  chartTop.value = Math.max(0, Math.min(maximumTop, Math.max((map.height - chart.height) / 2, themeBottom + rootSize)));
  thematicRoom.value = Math.max(0, maximumTop - 11 * rootSize);
  const selectors = Array.from(selectorGrid.value?.children ?? []).map(control => control.getBoundingClientRect());
  const centeredHeight = Math.max(0, ...selectors.map(control => control.height));
  const centeredWidth = timeExpanded.value ? Math.min(72 * rootSize, map.width - 2 * rootSize)
    : selectors.reduce((width, control) => width + control.width, 0) + 2.5 * rootSize;
  selectorsAside.value = chartTop.value + chart.height + rootSize > map.height - centeredHeight - 0.5 * rootSize
    && (map.width - centeredWidth) / 2 < chart.right - map.left + rootSize;
  const controls = selectorGrid.value?.getBoundingClientRect();
  mapPadding.value = [24, 7 * rootSize, Math.max(64, map.bottom - (controls?.top ?? map.bottom) + 24), chart.right - map.left + 24];
}

function updateChartLayout(event: MediaQueryListEvent) {
  wideChart.value = event.matches;
}

function startResize(event: PointerEvent) {
  const height = viewer.value?.getBoundingClientRect().height;
  if (height === undefined) return;
  resizing.value = true;
  resizeOrigin = event.clientY;
  resizeOriginHeight = height;
  (event.currentTarget as HTMLElement).setPointerCapture(event.pointerId);
}

function trackResize(event: PointerEvent) {
  if (resizing.value) mapHeight.value = resizeOriginHeight + event.clientY - resizeOrigin;
}

function endResize(event: PointerEvent) {
  if (!resizing.value) return;
  resizing.value = false;
  (event.currentTarget as HTMLElement).releasePointerCapture(event.pointerId);
}

/** Steps from the rendered height, so the clamped range applies to keyboard resizing too. */
function nudgeResize(delta: number) {
  const height = viewer.value?.getBoundingClientRect().height;
  if (height !== undefined) mapHeight.value = height + delta;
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

function selectObservation(id: string) {
  selectedObservation.value = observationSites.sites.find(site => site.id === id) ?? null;
}

watch([showObservations, () => observationSites.sites], ([shown, sites]) => {
  if (!shown) {
    selectedObservation.value = null;
    return;
  }
  // Reselect from the cached site list when returning via the thematic arrows.
  if (!selectedObservation.value) selectedObservation.value = sites[0] ?? null;
});

watch(activeIndex, async index => {
  await nextTick();
  if (index !== nearestIndex()) scrollToIndex(index, 'smooth');
});
watch([timeExpanded, methodExpanded, selectedMethod, thematicExpanded, chartOverlay], () => {
  positionLegend();
  positionChart();
}, { flush: 'post' });
watch([viewer, colorLegend, selectorGrid, chartSection, themeController], () => {
  legendObserver?.disconnect();
  legendObserver = new ResizeObserver(() => {
    positionLegend();
    positionChart();
  });
  for (const element of [viewer.value, colorLegend.value, selectorGrid.value, chartSection.value, themeController.value]) {
    if (element) legendObserver.observe(element);
  }
  selectorGrid.value?.querySelectorAll('.selector-toggle, .selector-content').forEach(control => legendObserver?.observe(control));
  positionLegend();
  positionChart();
}, { flush: 'post' });

onMounted(() => {
  const updateViewerTop = () => {
    viewerTop.value = (viewer.value?.getBoundingClientRect().top ?? 0) + window.scrollY;
    positionChart();
  };
  updateViewerTop();
  headerObserver = new ResizeObserver(updateViewerTop);
  const header = document.querySelector('.site-header');
  if (header) headerObserver.observe(header);
  const footer = document.querySelector('.site-footer');
  if (footer) headerObserver.observe(footer);
  window.addEventListener('resize', positionChart);
  desktopQuery.addEventListener('change', updateSelectorLayout);
  chartQuery.addEventListener('change', updateChartLayout);
  scrollToIndex(activeIndex.value, 'auto');
  resizeObserver = new ResizeObserver(() => scrollToIndex(activeIndex.value, 'auto'));
  if (strip.value) resizeObserver.observe(strip.value);
});

onBeforeUnmount(() => {
  headerObserver?.disconnect();
  window.removeEventListener('resize', positionChart);
  desktopQuery.removeEventListener('change', updateSelectorLayout);
  chartQuery.removeEventListener('change', updateChartLayout);
  clearTimeout(scrollTimer);
  resizeObserver?.disconnect();
  legendObserver?.disconnect();
});
</script>

<template>
  <div class="viewer-layout" :class="{ 'chart-overlay': chartOverlay, 'selectors-aside': selectorsAside }" :style="{ '--viewer-top': `${viewerTop}px`, '--section-peek': `${mapPeek}px`, '--thematic-room': `${thematicRoom}px`, '--chart-top': `${chartTop}px`, '--map-height': mapHeight === undefined ? '100svh' : `${mapHeight}px`, '--map-min': mapMinimum === undefined ? '22rem' : `${mapMinimum}px` }">
  <section ref="viewer" class="viewer" tabindex="-1" :class="{ 'viewer-workspace': activeIndex !== -1, 'has-chart': showChart }">
    <template v-if="activeIndex !== -1">
      <FinlandMap :raster="showGrid ? grid.raster : null" :padding="mapPadding" :markers="showObservations ? observationSites.sites : []" :selected-marker-id="selectedObservation?.id" @select-marker="selectObservation" />
      <div v-if="showChart" class="map-fade" aria-hidden="true"></div>
      <section ref="themeController" class="theme-controller map-control" :aria-label="messages.thematicsLabel" @keydown.esc.capture.stop.prevent="closeThematic">
        <BlurHalo :source="themeController" />
        <div class="theme-card" data-blur-halo="ignore">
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
            class="panel"
            :aria-current="index === activeIndex ? 'page' : undefined"
            :aria-hidden="index !== activeIndex"
          >
            <img v-if="thematic.image" :src="assetHref(thematic.image)" alt="" class="panel-image" />
            <div v-else class="panel-image panel-image-placeholder" aria-hidden="true"></div>
            <span class="ai-watermark" aria-hidden="true">AI</span>
            <div class="panel-overlay" />
            <h1 class="panel-title">
              <span v-if="!thematic.featured" class="case-chip" :class="{ 'observation-chip': thematic.kind === 'observation' }">{{ thematic.kind === 'observation' ? messages.observationLabel : messages.caseLabel }}</span>
              <button class="thematic-toggle" type="button" :tabindex="index === activeIndex ? 0 : -1" :aria-expanded="thematicExpanded" :aria-controls="thematicContentId" :title="thematicExpanded ? messages.browser.showLess : messages.browser.showMore" @click="thematicExpanded = !thematicExpanded">
                <span>{{ thematic.title[locale] }}</span>
                <ChevronDown :size="20" :class="{ 'is-expanded': thematicExpanded }" aria-hidden="true" />
              </button>
            </h1>
          </article>
        </div>
        <div v-show="thematicExpanded" :id="thematicContentId" class="thematic-content" tabindex="0" role="region" :aria-label="activeThematic?.title[locale]">
          <h2>{{ activeThematic?.title[locale] }}</h2>
          <p>{{ activeThematic?.description[locale] }}</p>
          <p>{{ messages.intro.body }}</p>
        </div>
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
      <figure v-if="showGrid && grid.raster" ref="colorLegend" class="color-legend map-control" :style="{ bottom: `calc(var(--section-peek) + 3.25rem + ${legendOffset}px)` }">
        <BlurHalo :source="colorLegend" />
        <figcaption>
          <span class="legend-variable">{{ messages.grid.legendVariable }}</span>
          <span class="legend-unit">(mol/m²/a)</span>
        </figcaption>
        <div class="legend-scale">
          <div class="legend-clip legend-clip-above" :style="{ background: legendClip.above }" aria-hidden="true"></div>
          <div class="legend-bar" :style="{ background: legendGradient }" aria-hidden="true"></div>
          <div class="legend-clip legend-clip-below" :style="{ background: legendClip.below }" aria-hidden="true"></div>
          <span v-for="tick of legendTicks" :key="tick.position" class="legend-tick" :style="{ top: `${tick.position * 100}%` }">{{ tick.label }}</span>
        </div>
      </figure>
      <div class="bottom-controls">
        <div ref="selectorGrid" class="selector-grid">
        <MapSelector v-model:expanded="timeExpanded" class="time-disclosure" :label="messages.timelineLabel" :value="selectedYear">
          <YearTimeline v-model="selectedDate" :show-legend="false" />
        </MapSelector>
        <MapSelector v-model:expanded="methodExpanded" class="method-disclosure" :label="messages.methodLabel" :value="messages.methods[selectedMethod]">
          <MethodSelector v-model="selectedMethod" :show-legend="false" />
        </MapSelector>
        </div>
      </div>
      <div
        v-if="showChart && desktop"
        class="map-resizer map-control"
        :class="{ 'is-resizing': resizing }"
        role="separator"
        aria-orientation="horizontal"
        tabindex="0"
        :aria-label="messages.resizeMap"
        :title="messages.resizeMap"
        @pointerdown.prevent="startResize"
        @pointermove="trackResize"
        @pointerup="endResize"
        @pointercancel="endResize"
        @keydown.up.prevent="nudgeResize(-32)"
        @keydown.down.prevent="nudgeResize(32)"
      ></div>
    </template>
    <div v-else class="not-found">
      <RouterLink :to="{ name: 'data' }">{{ messages.nav.data }}</RouterLink>
      <h1>404</h1>
      <p>{{ messages.notFound }}</p>
    </div>
  </section>
  <section v-if="showGrid" ref="chartSection" class="chart-section" :aria-label="messages.chart.title">
    <AnnualFluxChart v-model="selectedDate" :series="annualSeries" @retry="retrySeries()" />
  </section>
  <section v-else-if="showObservations && selectedObservation" ref="chartSection" class="chart-section" aria-label="Daily observation chart">
    <DailyObservationChart v-if="selectedObservationSeries" :series="observationSeries" :variable="selectedObservationSeries" :site-name="selectedObservation.label" @retry="retryObservationSeries()" />
    <DailyObservationChart v-else :series="observationSeries" :variable="{ id: 'co2', label: 'CO2', unit: 'ppm', points: [] }" :site-name="selectedObservation.label" @retry="retryObservationSeries()" />
  </section>
  </div>
</template>

<style scoped>
.viewer-layout { display: flex; flex-direction: column; flex: 1; min-width: 0; min-height: 0; }
.chart-overlay { display: grid; grid-template-columns: minmax(0, 1fr); --chart-width: min(42%, 40rem); }
.chart-overlay > .viewer, .chart-overlay > .chart-section { grid-area: 1 / 1; }
.chart-overlay > .chart-section { align-self: start; width: var(--chart-width); margin: var(--chart-top) 0 1rem 1rem; padding: 0; background: none; }
.chart-overlay.selectors-aside .bottom-controls { left: calc(var(--chart-width) + 2.5rem); }
.chart-overlay.selectors-aside .selector-grid { flex-wrap: wrap; gap: 1rem; }
.chart-overlay.selectors-aside .selector-grid > .time-disclosure.is-expanded { flex-basis: 20rem; }
.chart-overlay .thematic-content { max-height: min(18rem, var(--thematic-room)); }

.viewer-workspace {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  overflow: clip;
  background: #020615;
}

.viewer-workspace > .map { position: absolute; inset: 0; }
/* Shares its band with the chart tease, which overlaps it, so the map edge darkens beside the chart. */
.map-fade { position: absolute; inset: auto 0 0; z-index: 1; height: var(--section-peek); background: linear-gradient(to bottom, transparent, #020615); pointer-events: none; }
.viewer-workspace.has-chart { flex: none; height: clamp(var(--map-min, 22rem), var(--map-height, 100svh), calc(100svh - var(--viewer-top))); }
.map-resizer { position: absolute; inset: auto 0 var(--section-peek) 0; z-index: 4; height: 0.5rem; cursor: ns-resize; touch-action: none; }
.map-resizer::after { content: ''; position: absolute; top: 50%; left: 50%; width: 3rem; height: 0.25rem; border-radius: var(--radius-pill); background: transparent; transform: translate(-50%, -50%); }
.map-resizer:hover::after, .map-resizer:focus-visible::after, .map-resizer.is-resizing::after { background: var(--control-active); box-shadow: 0 1px 3px rgb(0 0 0 / 60%); }
.map-resizer:focus-visible { outline: 2px solid var(--control-active); outline-offset: -2px; }
.chart-section { position: relative; z-index: 2; margin-top: calc(-1 * var(--section-peek)); padding: 0 0.75rem 1rem; background: linear-gradient(to bottom, transparent var(--section-peek), #020615 var(--section-peek)); }

.theme-controller {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 3;
  display: grid;
  grid-template-columns: 2.5rem minmax(0, 1fr) 2.5rem;
  grid-template-rows: auto 2.5rem;
  align-items: center;
  gap: 0.25rem;
  width: min(26.5rem, calc(100% - 1rem));
}

.theme-card {
  grid-column: 2;
  grid-row: 1;
  min-width: 0;
  overflow: hidden;
  border-radius: 8px;
  background: var(--surface-glass);
  backdrop-filter: blur(16px);
  -webkit-backdrop-filter: blur(16px);
  box-shadow: 0 2px 6px rgb(0 0 0 / 25%), 0 8px 24px rgb(0 0 0 / 35%);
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
.panel-image-placeholder { background: linear-gradient(135deg, #7f8995, #2166ac); }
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
.observation-chip { background: var(--observation); }

.theme-navigation { display: contents; }
.thematic-toggle { display: inline-flex; align-items: center; gap: 0.35rem; max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; text-shadow: inherit; cursor: pointer; }
.thematic-toggle span { min-width: 0; }
.thematic-toggle svg { flex-shrink: 0; }
.thematic-toggle .is-expanded { transform: rotate(180deg); }
.thematic-content { min-width: 0; max-height: min(18rem, calc(100dvh - 22rem)); overflow-y: auto; overscroll-behavior: contain; padding: 0.75rem; color: var(--text); text-shadow: none; font-size: 0.875rem; line-height: 1.5; overflow-wrap: anywhere; }
.thematic-content h2 { margin: 0 0 0.5rem; font-size: 0.95rem; line-height: 1.35; }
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

.bottom-controls {
  position: absolute;
  z-index: 2;
  pointer-events: none;
  inset: auto 0 calc(var(--section-peek) + 0.5rem);
  display: flex;
  flex-direction: column;
  gap: 0.75rem;
}
.selector-grid {
  display: flex;
  min-height: 2.5rem;
  justify-content: center;
  align-items: flex-start;
  gap: 1rem 2.5rem;
  width: min(72rem, calc(100% - 2rem));
  margin: 0 auto;
}
.selector-grid > .map-selector { flex: 0 1 auto; pointer-events: auto; }
.selector-grid > .time-disclosure:not(.is-expanded) { flex-shrink: 0; }
.selector-grid > .time-disclosure.is-expanded { flex: 1 1 28rem; }
.selector-grid > .method-disclosure.is-expanded { flex: 0 1 auto; }
.color-legend {
  position: absolute;
  right: 0.5rem;
  bottom: 3.25rem;
  z-index: 2;
  box-sizing: border-box;
  width: 8.5rem;
  max-width: 4.8rem;
  max-height: min(10rem, calc(100% - 4rem));
  margin: 0;
  padding: 0.25rem 0 0.75rem;
  font-size: 0.8125rem;
  line-height: 1.3;
  text-align: right;
}
.legend-variable, .legend-unit { display: block; overflow-wrap: anywhere; }
.legend-variable { font-weight: 600; }
.legend-scale { position: relative; height: 5rem; margin-top: 0.5rem; }
.legend-bar { width: 1rem; height: 100%; margin-left: auto; }
.legend-clip { position: absolute; right: 0; width: 1rem; height: 0.375rem; }
.legend-clip-above { top: -0.5rem; clip-path: polygon(50% 0, 100% 100%, 0 100%); }
.legend-clip-below { bottom: -0.5rem; clip-path: polygon(0 0, 100% 0, 50% 100%); }
.legend-tick { position: absolute; right: 1rem; padding-right: 0.625rem; transform: translateY(-50%); font-variant-numeric: tabular-nums; }
.legend-tick::before { content: ''; position: absolute; right: 0; top: 50%; width: 0.375rem; border-top: 1px solid currentColor; }
.not-found { padding: 2rem; }

@media (max-width: 56.5rem) {
  .theme-controller { width: min(23.5rem, calc(100% - 1rem)); }
  .panel { height: 2.5rem; }
  .ai-watermark { font-size: 1rem; }
  .panel-title { display: flex; align-items: center; gap: 0.25rem; inset: 0; overflow: hidden; padding: 0.25rem 0.5rem; font-size: 0.8125rem; line-height: 1.1; }
  .case-chip { flex-shrink: 0; margin: 0; padding: 0.08rem 0.3rem; font-size: 0.5rem; }
  .thematic-toggle { min-width: 0; }
  .thematic-toggle span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .arrow-prev, .arrow-next { margin-top: 0; }
  .selector-grid { display: grid; grid-template-columns: auto auto; gap: 0 1rem; width: calc(100% - 1.5rem); padding-inline: 2.25rem; box-sizing: border-box; }
  .selector-grid:has(.is-expanded) { row-gap: 1rem; }
  .selector-grid > .map-selector { display: contents; }
  .selector-grid :deep(.selector-toggle) { grid-row: 2; pointer-events: auto; }
  .selector-grid :deep(.selector-content) { position: static; grid-column: 1 / -1; grid-row: 1; pointer-events: auto; }
  .color-legend { right: 0.75rem; }
}

@media (max-width: 26rem) {
  .chart-section { padding-inline: 0; }
}
</style>

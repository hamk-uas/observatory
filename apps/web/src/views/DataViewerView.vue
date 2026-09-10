<script setup lang="ts">
import { computed, defineAsyncComponent, nextTick, onBeforeUnmount, onMounted, ref, useId, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { ChevronDown, Play } from '@lucide/vue';
import MapSelector from '../components/MapSelector.vue';
import YearTimeline from '../components/YearTimeline.vue';
import MethodSelector, { type CarbonMethod } from '../components/MethodSelector.vue';
import { thematics } from '../thematics';
import { locale, messages } from '../i18n';
import { assetHref } from '../site-links';
import { useCarbonBalanceGrid } from '../viewer/useCarbonBalanceGrid';

const route = useRoute();
const router = useRouter();
const FinlandMap = defineAsyncComponent(() => import('../components/FinlandMap.vue'));
const strip = ref<HTMLElement | null>(null);
const thematicExpanded = ref(false);
const thematicContentId = useId();
const selectedDate = ref('2024-01-01T00:00:00.000Z');
const selectedMethod = ref<CarbonMethod>('inventory');
const desktopQuery = window.matchMedia('(min-width: 56.501rem)');
const desktop = ref(desktopQuery.matches);
const timeExpanded = ref(desktop.value);
const methodExpanded = ref(desktop.value);

function updateSelectorLayout(event: MediaQueryListEvent) {
  desktop.value = event.matches;
  timeExpanded.value = event.matches;
  methodExpanded.value = event.matches;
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
const { state: grid, retry: retryGrid } = useCarbonBalanceGrid(selectedYear);
const showGrid = computed(() => activeThematic.value?.id === 'national-carbon-balance');
const gridMessage = computed(() => {
  const year = selectedYear.value;
  if (grid.status === 'loading') return messages.grid.loading.replace('{year}', year);
  if (grid.status === 'error') return messages.grid.error.replace('{year}', year);
  if (grid.status === 'unavailable') return messages.grid.unavailable.replace('{year}', year);
  if (grid.status === 'ready' && grid.raster) return messages.grid.legend.replace('{year}', year).replace('{units}', grid.raster.units);
  return '';
});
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

onMounted(() => {
  desktopQuery.addEventListener('change', updateSelectorLayout);
  scrollToIndex(activeIndex.value, 'auto');
  resizeObserver = new ResizeObserver(() => scrollToIndex(activeIndex.value, 'auto'));
  if (strip.value) resizeObserver.observe(strip.value);
});

onBeforeUnmount(() => {
  desktopQuery.removeEventListener('change', updateSelectorLayout);
  clearTimeout(scrollTimer);
  resizeObserver?.disconnect();
});
</script>

<template>
  <section class="viewer" :class="{ 'viewer-workspace': activeIndex !== -1 }">
    <template v-if="activeIndex !== -1">
      <FinlandMap :raster="showGrid ? grid.raster : null" />
      <div v-if="showGrid && gridMessage" class="grid-status map-control" :class="`is-${grid.status}`" role="status">
        <span>{{ gridMessage }}</span>
        <button v-if="grid.status === 'error'" class="grid-retry" type="button" @click="retryGrid()">{{ messages.browser.retry }}</button>
      </div>
      <section class="theme-controller map-control" :aria-label="messages.thematicsLabel" @keydown.esc.capture.stop.prevent="closeThematic">
        <div class="theme-card">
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
            <img :src="assetHref(thematic.image)" alt="" class="panel-image" />
            <span class="ai-watermark" aria-hidden="true">AI</span>
            <div class="panel-overlay" />
            <h1 class="panel-title">
              <span v-if="!thematic.featured" class="case-chip">{{ messages.caseLabel }}</span>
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
            <button v-for="(thematic, index) of thematics" :key="thematic.id" class="dot" type="button" :class="{ active: index === activeIndex }" :aria-label="thematic.title[locale]" :title="thematic.title[locale]" :aria-current="index === activeIndex ? 'page' : undefined" @click="goTo(index)" />
          </div>
          <button class="control-button arrow-next" type="button" :disabled="activeIndex >= thematics.length - 1" :aria-label="messages.nextThematic" :title="messages.nextThematic" @click="goTo(activeIndex + 1)">
            <Play :size="20" fill="currentColor" aria-hidden="true" />
          </button>
        </nav>
      </section>
      <div class="selector-grid">
        <MapSelector v-model:expanded="timeExpanded" class="time-disclosure" :label="messages.timelineLabel" :value="selectedYear">
          <YearTimeline v-model="selectedDate" :show-legend="false" />
        </MapSelector>
        <MapSelector v-model:expanded="methodExpanded" class="method-disclosure" :label="messages.methodLabel" :value="messages.methods[selectedMethod]">
          <MethodSelector v-model="selectedMethod" :show-legend="false" />
        </MapSelector>
      </div>
    </template>
    <div v-else class="not-found">
      <RouterLink :to="{ name: 'data' }">{{ messages.nav.data }}</RouterLink>
      <h1>404</h1>
      <p>{{ messages.notFound }}</p>
    </div>
  </section>
</template>

<style scoped>
.viewer-workspace {
  position: relative;
  flex: 1;
  min-width: 0;
  min-height: 0;
  background: #35453e;
}

.viewer-workspace > .map { position: absolute; inset: 0; }

.theme-controller {
  position: absolute;
  top: 0.5rem;
  left: 0.5rem;
  z-index: 2;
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
.thematic-content { min-width: 0; max-height: min(18rem, calc(100dvh - 22rem)); overflow-y: auto; overscroll-behavior: contain; padding: 0.75rem; color: var(--text); text-shadow: none; font-size: 0.875rem; line-height: 1.5; overflow-wrap: anywhere; }
.thematic-content h2 { margin: 0 0 0.5rem; font-size: 0.95rem; line-height: 1.35; }
.thematic-content p { margin: 0 0 0.75rem; }
.thematic-content p:last-child { margin-bottom: 0; }
.arrow-prev { grid-column: 1; grid-row: 1; }
.arrow-next { grid-column: 3; grid-row: 1; }
.arrow-prev, .arrow-next { align-self: start; margin-top: 2.25rem; }
.dots { grid-column: 2; grid-row: 2; display: flex; justify-content: center; }
.dot { display: grid; place-items: center; width: 1.75rem; height: 2.25rem; padding: 0; border: 0; border-radius: 4px; background: transparent; cursor: pointer; }
.dot::after { content: ''; width: 0.45rem; height: 0.45rem; border-radius: 50%; background: var(--control-ink); box-shadow: var(--control-shadow); }
.dot.active::after { background: var(--control-active); width: 0.65rem; height: 0.65rem; }
.dot:hover::after { background: var(--control-active); }

.selector-grid {
  position: absolute;
  z-index: 2;
  pointer-events: none;
  inset: auto 1rem 0.5rem;
  display: flex;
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
.grid-status {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  z-index: 2;
  display: flex;
  align-items: center;
  gap: 0.5rem;
  max-width: min(22rem, calc(100% - 28.5rem));
  padding: 0.35rem 0.6rem;
  border-radius: 6px;
  background: var(--surface-glass);
  backdrop-filter: blur(12px);
  -webkit-backdrop-filter: blur(12px);
  color: var(--text);
  text-shadow: none;
  font-size: 0.8125rem;
  line-height: 1.3;
}
.grid-status.is-error { color: #ffb4a8; }
.grid-retry { padding: 0.15rem 0.5rem; border: 1px solid currentColor; border-radius: 4px; background: transparent; color: inherit; font: inherit; cursor: pointer; }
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
  .selector-grid { gap: 1rem; inset-inline: 0.75rem; width: calc(100% - 1.5rem); padding-inline: 2.25rem; box-sizing: border-box; }
  .selector-grid > .time-disclosure.is-expanded { flex: 0 1 auto; }
  .grid-status { top: auto; right: 0.75rem; bottom: 3.75rem; max-width: calc(100% - 1.5rem); }
}
</style>

<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NEmpty } from 'naive-ui';
import { buildSTACFrom, STACCollection } from '../../../../packages/stac/src/index.ts';

import { datasets } from '../datasets';
import { locale, messages } from '../i18n';

interface DebugAssetDatetimeEntry {
  assetDatetime: string;
  assetHref: string;
  assetKey: string;
  itemHref: string;
  itemLabel: string;
}

const tropomiYearlyCollectionHref = 'https://lake.fmi.fi/hiket-stac/fmi/tropomi_stac/tropomi-l3-ch4/collection.json';
const yearlyItemHrefPattern = /\/ch4-\d{4}\/ch4-\d{4}\.json$/;

function toItemLabel(href: string): string {
  const match = new URL(href).pathname.match(/ch4-\d{4}\/ch4-\d{4}\.json$/);
  return match?.[0] ?? href;
}

// All datasets stay mounted in one deck: swiping only swaps the route param,
// so state (e.g. data catalogs loaded later) is shared and never reloaded per case.
const route = useRoute();
const router = useRouter();

const strip = ref<HTMLElement | null>(null);
const debugAssetDatetimes = ref<DebugAssetDatetimeEntry[]>([]);
const debugState = ref<'idle' | 'loading' | 'ready' | 'error'>('idle');
const debugError = ref('');

const activeIndex = computed(() =>
  datasets.findIndex((dataset) => dataset.id === route.params.datasetId),
);

async function ensureDebugAssetDatetimesLoaded() {
  if (debugState.value === 'loading' || debugState.value === 'ready') {
    return;
  }

  debugState.value = 'loading';
  debugError.value = '';

  try {
    const component = await buildSTACFrom(tropomiYearlyCollectionHref);

    if (!(component instanceof STACCollection)) {
      throw new Error(`Expected a STAC Collection at ${tropomiYearlyCollectionHref}`);
    }

    const matchingItems = component.itemNodes.filter((item) => yearlyItemHrefPattern.test(new URL(item.href).pathname));
    const features = await Promise.all(matchingItems.map((item) => item.get()));
    const entries = features.flatMap((feature, index) =>
      feature.dataAssets.flatMap((asset) => {
        const datetime = asset.properties.datetime;

        if (typeof datetime !== 'string' || datetime.length === 0) {
          return [];
        }

        return [{
          assetDatetime: datetime,
          assetHref: asset.href,
          assetKey: asset.key,
          itemHref: matchingItems[index].href,
          itemLabel: toItemLabel(matchingItems[index].href),
        }];
      }),
    );

    entries.sort((left, right) =>
      left.assetDatetime.localeCompare(right.assetDatetime)
      || left.itemLabel.localeCompare(right.itemLabel)
      || left.assetKey.localeCompare(right.assetKey),
    );

    debugAssetDatetimes.value = entries;
    debugState.value = 'ready';
  } catch (error) {
    debugState.value = 'error';
    debugError.value = error instanceof Error ? error.message : String(error);
  }
}

function nearestIndex(): number {
  const container = strip.value;

  if (!container) {
    return -1;
  }

  const center = container.scrollLeft + container.clientWidth / 2;
  let best = 0;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const [index, child] of [...container.children].entries()) {
    const panel = child as HTMLElement;
    const distance = Math.abs(panel.offsetLeft + panel.clientWidth / 2 - center);

    if (distance < bestDistance) {
      bestDistance = distance;
      best = index;
    }
  }

  return best;
}

function scrollToIndex(index: number, behavior: ScrollBehavior) {
  const container = strip.value;
  const panel = container?.children[index] as HTMLElement | undefined;

  if (!container || !panel) {
    return;
  }

  container.scrollTo({
    behavior,
    left: panel.offsetLeft - (container.clientWidth - panel.clientWidth) / 2,
  });
}

let scrollTimer: ReturnType<typeof setTimeout> | undefined;

// Reflect the settled swipe position in the URL without adding history entries.
function onScroll() {
  clearTimeout(scrollTimer);
  scrollTimer = setTimeout(() => {
    const dataset = datasets[nearestIndex()];

    if (dataset && dataset.id !== route.params.datasetId) {
      router.replace({ name: 'data-viewer', params: { datasetId: dataset.id } });
    }
  }, 120);
}

function goTo(index: number) {
  const dataset = datasets[index];

  if (dataset) {
    router.push({ name: 'data-viewer', params: { datasetId: dataset.id } });
  }
}

function step(delta: number) {
  goTo(activeIndex.value + delta);
}

watch(activeIndex, (index) => {
  if (index >= 0 && index !== nearestIndex()) {
    scrollToIndex(index, 'smooth');
  }
});

onMounted(() => {
  void ensureDebugAssetDatetimesLoaded();

  if (activeIndex.value >= 0) {
    scrollToIndex(activeIndex.value, 'auto');
  }
});

onBeforeUnmount(() => {
  clearTimeout(scrollTimer);
});
</script>

<template>
  <section class="viewer">
    <RouterLink class="back-link" :to="{ name: 'data' }">
      ← {{ messages.nav.data }}
    </RouterLink>

    <template v-if="activeIndex !== -1">
      <div class="deck">
        <div
          ref="strip"
          class="strip"
          tabindex="0"
          :aria-label="messages.datasetsLabel"
          @scroll.passive="onScroll"
          @keydown.left.prevent="step(-1)"
          @keydown.right.prevent="step(1)"
        >
          <article
            v-for="(dataset, index) of datasets"
            :key="dataset.id"
            class="panel"
            :aria-current="index === activeIndex ? 'page' : undefined"
          >
            <div class="panel-hero">
              <img :src="dataset.image" alt="" class="panel-image" />
              <div class="panel-overlay" />
              <h2 class="panel-title">
                <span v-if="!dataset.featured" class="case-chip">{{ messages.caseLabel }}</span>
                {{ dataset.title[locale] }}
              </h2>
            </div>
            <p>{{ dataset.description[locale] }}</p>
            <div class="panel-viewer">
              <template v-if="index === activeIndex">
                <div class="debug-panel">
                  <p class="debug-kicker">Debug</p>
                  <h3 class="debug-title">TROPOMI yearly asset datetimes</h3>
                  <p class="debug-copy">
                    Assets loaded from the CH4 yearly collection item URLs matching
                    <code>./ch4-YYYY/ch4-YYYY.json</code>.
                  </p>

                  <p v-if="debugState === 'loading'" class="debug-status">
                    Loading shared STAC item assets...
                  </p>
                  <p v-else-if="debugState === 'error'" class="debug-status debug-status-error">
                    {{ debugError }}
                  </p>
                  <ul v-else-if="debugAssetDatetimes.length > 0" class="debug-list">
                    <li v-for="entry of debugAssetDatetimes" :key="`${entry.itemHref}:${entry.assetKey}:${entry.assetHref}`" class="debug-item">
                      <span class="debug-datetime">{{ entry.assetDatetime }}</span>
                      <span class="debug-separator">•</span>
                      <span class="debug-item-label">{{ entry.itemLabel }}</span>
                      <span class="debug-separator">•</span>
                      <span class="debug-asset-label">{{ entry.assetKey }}</span>
                    </li>
                  </ul>
                  <p v-else class="debug-status">
                    No matching asset datetimes were found.
                  </p>
                </div>
              </template>
              <n-empty v-else :description="messages.dataViewerPlaceholder" size="large" />
            </div>
          </article>
        </div>

        <button
          class="arrow arrow-prev"
          type="button"
          :disabled="activeIndex <= 0"
          :aria-label="messages.previousDataset"
          @click="step(-1)"
        >
          ‹
        </button>
        <button
          class="arrow arrow-next"
          type="button"
          :disabled="activeIndex >= datasets.length - 1"
          :aria-label="messages.nextDataset"
          @click="step(1)"
        >
          ›
        </button>
      </div>

      <nav class="dots" :aria-label="messages.datasetsLabel">
        <button
          v-for="(dataset, index) of datasets"
          :key="dataset.id"
          class="dot"
          type="button"
          :class="{ active: index === activeIndex }"
          :aria-label="dataset.title[locale]"
          :aria-current="index === activeIndex ? 'page' : undefined"
          @click="goTo(index)"
        />
      </nav>
    </template>

    <template v-else>
      <div class="not-found">
        <h1>404</h1>
        <p>{{ messages.notFound }}</p>
      </div>
    </template>
  </section>
</template>

<style scoped>
.viewer {
  --panel: min(56rem, 100vw - 2rem);

  padding: 2rem 0 3rem;
}

.back-link {
  display: inline-block;
  margin: 0 0 1.5rem calc((100% - var(--panel)) / 2);
  color: var(--navy-soft);
  font-weight: 600;
  text-decoration: none;
}

.back-link:hover {
  text-decoration: underline;
}

.deck {
  position: relative;
  /* Clip to the active panel: neighbors stay hidden until swiped in. */
  max-width: var(--panel);
  margin-inline: auto;
}

.strip {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: 100%;
  gap: 1rem;
  overflow-x: auto;
  padding-bottom: 0.5rem;
  scroll-snap-type: x mandatory;
  scrollbar-width: none;
  outline: none;
}

.strip::-webkit-scrollbar {
  display: none;
}

.panel {
  scroll-snap-align: center;
  scroll-snap-stop: always;
  overflow: hidden;
  padding: 0 0 1.5rem;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
}

.panel-hero {
  position: relative;
  overflow: hidden;
  height: 15rem;
  margin-bottom: 1.25rem;
}

.panel-hero::before {
  content: 'AI';
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 1;
  color: rgb(255 255 255 / 34%);
  font-size: clamp(2.3rem, 7.5vw, 4rem);
  font-weight: 800;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  transform: translate(-50%, -50%);
  pointer-events: none;
  text-shadow: 0 1px 8px rgb(16 22 43 / 35%);
}

.panel-image {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.panel-overlay {
  position: absolute;
  inset: 40% 0 0;
  z-index: 2;
  pointer-events: none;
  background: linear-gradient(rgb(16 22 43 / 0%), rgb(16 22 43 / 85%));
}

.panel-title {
  position: absolute;
  inset: auto 0 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.4rem;
  margin: 0;
  padding: 1rem 1.1rem;
  color: #fff;
  font-size: 1.05rem;
  font-weight: 650;
  line-height: 1.3;
  text-shadow: 0 1px 3px rgb(0 0 0 / 40%);
}

.panel p {
  margin: 0;
  padding: 0 1.5rem;
  color: var(--text-muted);
}

.case-chip {
  padding: 0.15rem 0.6rem;
  background: var(--green);
  border-radius: var(--radius-pill);
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  text-shadow: none;
}

.panel-viewer {
  display: grid;
  min-height: 22rem;
  margin: 1.5rem 1.5rem 0;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.debug-panel {
  width: 100%;
  padding: 1.5rem;
}

.debug-kicker {
  margin: 0 0 0.35rem;
  color: var(--green-dark, #2f5d34);
  font-size: 0.76rem;
  font-weight: 700;
  letter-spacing: 0.12em;
  text-transform: uppercase;
}

.debug-title {
  margin: 0;
  color: var(--navy);
  font-size: 1rem;
}

.debug-copy {
  margin: 0.5rem 0 1rem;
  color: var(--text-muted);
  line-height: 1.5;
}

.debug-status {
  margin: 0;
  color: var(--text-muted);
}

.debug-status-error {
  color: #8a2f2f;
}

.debug-list {
  display: grid;
  gap: 0.65rem;
  margin: 0;
  padding: 0;
  list-style: none;
}

.debug-item {
  display: flex;
  flex-wrap: wrap;
  gap: 0.45rem;
  padding: 0.8rem 0.95rem;
  background: #fff;
  border: 1px solid var(--border);
  border-radius: var(--radius-sm);
  color: var(--text);
  line-height: 1.45;
}

.debug-datetime {
  font-family: ui-monospace, 'SFMono-Regular', 'SF Mono', Consolas, 'Liberation Mono', Menlo, monospace;
  font-size: 0.92rem;
  font-weight: 600;
}

.debug-item-label,
.debug-asset-label,
.debug-separator {
  color: var(--text-muted);
}

.arrow {
  position: absolute;
  top: 50%;
  z-index: 1;
  display: grid;
  place-content: center;
  width: 2.75rem;
  height: 2.75rem;
  border: none;
  border-radius: 50%;
  background: var(--navy);
  box-shadow: var(--shadow-card);
  color: #fff;
  font-size: 1.5rem;
  line-height: 1;
  cursor: pointer;
  transform: translateY(-50%);
  transition: background 120ms ease;
}

.arrow:hover:not(:disabled) {
  background: var(--navy-soft);
}

.arrow:disabled {
  opacity: 0.35;
  cursor: default;
}

.arrow-prev {
  left: 0.5rem;
}

.arrow-next {
  right: 0.5rem;
}

/* Enough room beside the panel: move the arrows outside it. */
@media (min-width: 66rem) {
  .arrow-prev {
    left: -3.75rem;
  }

  .arrow-next {
    right: -3.75rem;
  }
}

.dots {
  display: flex;
  gap: 0.6rem;
  justify-content: center;
  margin-top: 1.25rem;
}

.dot {
  width: 0.7rem;
  height: 0.7rem;
  padding: 0;
  border: none;
  border-radius: 50%;
  background: #c3c9dd;
  cursor: pointer;
  transition: background 120ms ease, transform 120ms ease;
}

.dot.active {
  background: var(--navy);
  transform: scale(1.25);
}

.not-found {
  max-width: 64rem;
  margin: 0 auto;
  padding: 0 1.5rem;
}
</style>

<script setup lang="ts">
import { computed, defineAsyncComponent, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { NEmpty } from 'naive-ui';
import YearTimeline from '../components/YearTimeline.vue';
import TropomiDebugPanel from '../debug/TropomiDebugPanel.vue';
import { useTropomiDebug } from '../debug/useTropomiDebug';

import { datasets } from '../datasets';
import { locale, messages } from '../i18n';
import { assetHref } from '../site-links';

// All datasets stay mounted in one deck: swiping only swaps the route param,
// so state (e.g. data catalogs loaded later) is shared and never reloaded per case.
const route = useRoute();
const router = useRouter();
const FinlandMap = defineAsyncComponent(() => import('../components/FinlandMap.vue'));

const strip = ref<HTMLElement | null>(null);
const selectedDate = ref('2024-01-01T00:00:00.000Z');
const debug = useTropomiDebug();

const activeIndex = computed(() =>
  datasets.findIndex((dataset) => dataset.id === route.params.datasetId),
);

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
  if (activeIndex.value >= 0) void debug.load();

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
              <img :src="assetHref(dataset.image)" alt="" class="panel-image" />
              <div class="panel-overlay" />
              <h2 class="panel-title">
                <span v-if="!dataset.featured" class="case-chip">{{ messages.caseLabel }}</span>
                {{ dataset.title[locale] }}
              </h2>
            </div>
            <p>{{ dataset.description[locale] }}</p>
            <div class="panel-viewer">
              <FinlandMap v-if="dataset.id === 'national-carbon-balance' && index === activeIndex" />
              <TropomiDebugPanel v-else-if="index === activeIndex" :state="debug.state" @retry="debug.load" />
              <n-empty v-else :description="messages.dataViewerPlaceholder" size="large" />
            </div>
            <YearTimeline v-model="selectedDate" />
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
  display: flex;
  flex-direction: column;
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
  flex-shrink: 0;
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
  margin: 1.5rem;
  border: 1px dashed var(--border);
  border-radius: var(--radius-md);
  background: var(--surface);
}

.panel > .year-timeline {
  margin-top: auto;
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

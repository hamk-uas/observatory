<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Copy, Share2, X } from '@lucide/vue';
import type { RouteLocationRaw } from 'vue-router';

import { thematics } from './thematics';
import { buildLocaleHref, locale, locales, messages } from './i18n';
import { assetHref } from './site-links';

const hiketProjectHref = 'https://www.helsinki.fi/en/projects/holistic-infrastructure-land-use-sector-carbon-sinks';

const route = useRoute();
const router = useRouter();
const shareText = {
  en: { share: 'Share view', link: 'Share link', copy: 'Copy link', copied: 'Link copied', failed: 'Could not copy. Select and copy the link manually.', close: 'Close' },
  fi: { share: 'Jaa näkymä', link: 'Jakolinkki', copy: 'Kopioi linkki', copied: 'Linkki kopioitu', failed: 'Kopiointi epäonnistui. Valitse ja kopioi linkki käsin.', close: 'Sulje' },
  sv: { share: 'Dela vyn', link: 'Delningslänk', copy: 'Kopiera länk', copied: 'Länken kopierad', failed: 'Kunde inte kopiera. Markera och kopiera länken manuellt.', close: 'Stäng' },
}[locale];
const shareStatus = ref('');
const shareUrl = computed(() => {
  const url = new URL(router.resolve(route.fullPath).href, window.location.href);
  url.searchParams.delete('workspace');
  return url.href;
});
watch(() => route.fullPath, () => { shareStatus.value = ''; });
async function copyShareLink() {
  try { await navigator.clipboard.writeText(shareUrl.value); shareStatus.value = shareText.copied; }
  catch { shareStatus.value = shareText.failed; }
}
function selectShareLink(event: FocusEvent) {
  if (event.target instanceof HTMLInputElement) event.target.select();
}
const openMenu = ref<string>();
const siteNavRef = ref<HTMLElement | null>(null);
watch(() => route.fullPath, () => { openMenu.value = undefined; });
function dismissMenu(event: MouseEvent) {
  if (event.target instanceof Element && event.target.closest('a')) openMenu.value = undefined;
}
function dismissOutsideMenu(event: Event) {
  if (event.target instanceof Node && !siteNavRef.value?.contains(event.target)) openMenu.value = undefined;
}
function closeMenuOnEscape(event: KeyboardEvent) {
  if (!openMenu.value) return;
  const trigger = siteNavRef.value?.querySelector<HTMLButtonElement>('button[aria-expanded="true"]');
  openMenu.value = undefined;
  trigger?.focus();
  event.preventDefault();
}
const friezeRef = ref<HTMLElement | null>(null);
const friezeTileCount = ref(1);
const friezeTileHeightPx = ref(40);
const friezeWidthPx = ref(0);
const friezeTileGapPx = ref(0);
// Baseline geometry read from hiket-frieze-with-baseline.svg, expressed in tile-viewBox units.
const friezeTileViewBoxHeight = 120.11268;
const friezeBaselineStrokeUnits = 4.365;
const friezeBaselineTickUnits = 24.38181;
const friezeAspectRatio = 191.3795 / friezeTileViewBoxHeight;
const friezeTileHeightRem = 2.5;
const friezeTileGapRem = 0.2625;
let friezeResizeObserver: ResizeObserver | undefined;

// Scale the baseline stroke and end-tick length to the current tile size.
const friezeBaselineStrokePx = computed(
  () => (friezeTileHeightPx.value / friezeTileViewBoxHeight) * friezeBaselineStrokeUnits,
);
const friezeBaselineTickPx = computed(
  () => (friezeTileHeightPx.value / friezeTileViewBoxHeight) * friezeBaselineTickUnits,
);

function updateFriezeTileCount() {
  const width = friezeRef.value?.clientWidth ?? 0;
  const rootFontSize = Number.parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
  const preferredFriezeTileWidth = friezeAspectRatio * friezeTileHeightRem * rootFontSize;
  const preferredFriezeTileGap = friezeTileGapRem * rootFontSize;

  if (width <= 0 || preferredFriezeTileWidth <= 0) {
    return;
  }

  friezeWidthPx.value = width;
  friezeTileGapPx.value = preferredFriezeTileGap;

  friezeTileCount.value = Math.max(
    1,
    Math.round((width - preferredFriezeTileGap) / (preferredFriezeTileWidth + preferredFriezeTileGap)),
  );

  const totalGapWidth = preferredFriezeTileGap * (friezeTileCount.value + 1);
  const exactFriezeTileWidth = Math.max(0, (width - totalGapWidth) / friezeTileCount.value);
  friezeTileHeightPx.value = exactFriezeTileWidth / friezeAspectRatio;
}

onMounted(() => {
  document.addEventListener('pointerdown', dismissOutsideMenu);
  document.addEventListener('focusin', dismissOutsideMenu);
  updateFriezeTileCount();

  if (typeof ResizeObserver === 'undefined' || !friezeRef.value) {
    window.addEventListener('resize', updateFriezeTileCount);
    return;
  }

  friezeResizeObserver = new ResizeObserver(updateFriezeTileCount);
  friezeResizeObserver.observe(friezeRef.value);
});

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', dismissOutsideMenu);
  document.removeEventListener('focusin', dismissOutsideMenu);
  friezeResizeObserver?.disconnect();
  window.removeEventListener('resize', updateFriezeTileCount);
});

// Recomputed per navigation so locale switching preserves the current route.
const localeLinks = computed(() =>
  locales.map((value) => ({
    code: value,
    href: buildLocaleHref(value, route.path) + route.fullPath.slice(route.path.length),
  })),
);

const logoSizeRef = 120;

function computeLogoSize(w: number, h: number, mainH: number | undefined = undefined, ref = logoSizeRef) {
  let multiplier;
  
  if (mainH) {
    multiplier = ref * (2 / (mainH * w * (mainH ** 2 + w ** 2))) ** 0.25;
    if (mainH * multiplier < 61.59) {
      multiplier = 61.59 / mainH;
    }
  } else {
    multiplier = ref * (2 / (h * w * (h ** 2 + w ** 2))) ** 0.25;
    if (h * multiplier < 61.59) {
      multiplier = 61.59 / h;
    }
  }

  return {
    height: Math.round(h * multiplier * 10) / 10,
    width: Math.round(w * multiplier * 10) / 10,
  };
}

const partnerLogos = computed(() =>
  [
    { alt: messages.partnerNames.helsinki, h: 887, mainH: 604, src: '/images/helsinki-trimmed.png', w: 2473 },
    { alt: messages.partnerNames.luke, h: 238.764, src: '/images/luke.svg', w: 356.88 },
    { alt: messages.partnerNames.fmi, h: 341, src: '/images/fmi-trimmed.png', w: 1859 },
    { alt: messages.partnerNames.hamk, h: 122, src: '/images/hamk.png', w: 361 },
  ].map((logo) => ({
    ...logo,
    displaySize: computeLogoSize(logo.w, logo.h, logo.mainH),
  })),
);

interface NavChildItem {
  href?: string;
  key: string;
  label: string;
  to?: RouteLocationRaw;
}

interface NavItem {
  children?: NavChildItem[];
  href?: string;
  key: string;
  label: string;
  to?: RouteLocationRaw;
}

const navItems: NavItem[] = [
  {
    children: [
      ...thematics.filter((thematic) => thematic.id === 'national-carbon-balance').map((thematic) => ({
        key: thematic.id,
        label: thematic.title[locale],
        to: { name: 'data-viewer', params: { thematicId: thematic.id } },
      })),
      { key: 'viewer', label: messages.nav.viewer, to: { name: 'viewer' } },
      { key: 'catalog', label: messages.nav.catalog, to: { name: 'catalog' } },
      // The Azure deployment (built with VITE_DEPLOYMENT=azure) omits the debug catalog entry.
      ...(import.meta.env.VITE_DEPLOYMENT === 'azure' ? [] : [
        { key: 'catalog-debug', label: `${messages.nav.catalog} (debug)`, to: { name: 'catalog', query: { debug: 'true' } } },
      ]),
    ],
    key: 'data',
    label: messages.nav.data,
  },
  { href: hiketProjectHref, key: 'project', label: messages.nav.project }
];

</script>

<template>
  <div class="app" :class="{ 'app-viewer': route.name === 'data-viewer' || route.name === 'viewer', 'app-series': route.name === 'viewer' || route.name === 'data-viewer' && route.params.thematicId === 'national-carbon-balance' }">
    <header class="site-header">
      <RouterLink class="brand" :to="{ name: 'home' }">
        <img class="brand-mark" :src="assetHref('/images/hiket-frieze-with-baseline.svg')" alt="" aria-hidden="true" />
        <img class="brand-wordmark" :src="assetHref('/images/hiket.png')" :alt="messages.siteName" />
        <span class="wip-badge">{{ messages.demoNotice }}</span>
      </RouterLink>
      <nav ref="siteNavRef" class="site-nav" aria-label="Main" @keydown.esc="closeMenuOnEscape">
        <div v-for="item of navItems" :key="item.key" class="nav-item" @click="dismissMenu">
          <button v-if="item.children" type="button" class="site-nav-link"
            :class="{ 'section-active': item.key === 'data' && (route.name === 'home' || route.name === 'catalog' || route.name === 'data-viewer' || route.name === 'viewer') }"
            :aria-expanded="openMenu === item.key" :aria-controls="`nav-${item.key}`"
            @click="openMenu = openMenu === item.key ? undefined : item.key">
            {{ item.label }}
          </button>
          <RouterLink v-else-if="item.to" class="site-nav-link" :to="item.to">
            {{ item.label }}
          </RouterLink>
          <a v-else class="site-nav-link" :href="item.href">
            {{ item.label }}
          </a>
          <div v-if="item.children" v-show="openMenu === item.key" :id="`nav-${item.key}`" class="dropdown">
            <template v-for="child of item.children" :key="child.key">
              <RouterLink v-if="child.to" class="dropdown-link" :to="child.to">
                {{ child.label }}
              </RouterLink>
              <a
                v-else
                class="dropdown-link"
                :href="child.href"
                rel="noreferrer"
                target="_blank"
              >
                {{ child.label }}
              </a>
            </template>
          </div>
        </div>
      </nav>
      <div v-if="route.name === 'viewer'" class="viewer-header-actions">
        <!-- The Data Viewer teleports its edit (pen) toggle here. -->
        <span id="viewer-edit-slot" class="viewer-edit-slot"></span>
        <button class="viewer-share-button" type="button" popovertarget="viewer-share" :title="shareText.share" :aria-label="shareText.share"><Share2 :size="18" aria-hidden="true" /></button>
        <div id="viewer-share" class="share-panel" popover role="dialog" :aria-label="shareText.share">
          <button class="share-close" type="button" popovertarget="viewer-share" popovertargetaction="hide" :title="shareText.close" :aria-label="shareText.close"><X :size="18" aria-hidden="true" /></button>
          <label for="viewer-share-link">{{ shareText.link }}</label>
          <div class="share-link-row">
            <input id="viewer-share-link" type="url" :value="shareUrl" readonly autofocus @focus="selectShareLink" />
            <button class="share-copy" type="button" :title="shareText.copy" :aria-label="shareText.copy" @click="copyShareLink"><Copy :size="18" aria-hidden="true" /></button>
          </div>
          <p v-if="shareStatus" role="status">{{ shareStatus }}</p>
        </div>
      </div>
      <nav class="language-nav" aria-label="Languages">
        <a
          v-for="item of localeLinks"
          :key="item.code"
          :href="item.href"
          :aria-current="item.code === locale ? 'page' : undefined"
        >
          {{ item.code.toUpperCase() }}
        </a>
      </nav>
    </header>

    <main class="site-main">
      <RouterView />
    </main>

    <footer class="site-footer" :aria-label="messages.partners">
      <div class="partner-row">
        <img
          v-for="logo of partnerLogos"
          :key="logo.src"
          class="partner-logo"
          :src="assetHref(logo.src)"
          :alt="logo.alt"
          :width="logo.displaySize.width"
          :height="logo.displaySize.height"
          loading="lazy"
          decoding="async"
        />
      </div>
      <div
        ref="friezeRef"
        class="frieze"
        :style="{
          '--frieze-tile-gap': `${friezeTileGapRem}rem`,
          '--frieze-tile-height': `${friezeTileHeightPx}px`,
          '--frieze-baseline-tick': `${friezeBaselineTickPx}px`,
        }"
        aria-hidden="true"
      >
        <img
          v-for="tile of friezeTileCount"
          :key="tile"
          class="frieze-tile"
          :src="assetHref('/images/hiket-frieze.svg')"
          alt=""
          loading="lazy"
          decoding="async"
        />
        <svg
          class="frieze-baseline"
          :viewBox="`0 0 ${friezeWidthPx} ${friezeBaselineTickPx}`"
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          <line
            :x1="friezeTileGapPx"
            :y1="friezeBaselineTickPx / 2"
            :x2="friezeWidthPx - friezeTileGapPx"
            :y2="friezeBaselineTickPx / 2"
            :stroke-width="friezeBaselineStrokePx"
            stroke="#fff"
            stroke-linecap="butt"
          />
          <line
            :x1="friezeTileGapPx"
            :y1="friezeBaselineStrokePx / 2"
            :x2="friezeTileGapPx"
            :y2="friezeBaselineTickPx - friezeBaselineStrokePx / 2"
            :stroke-width="friezeBaselineStrokePx"
            stroke="#fff"
            stroke-linecap="round"
          />
          <line
            :x1="friezeWidthPx - friezeTileGapPx"
            :y1="friezeBaselineStrokePx / 2"
            :x2="friezeWidthPx - friezeTileGapPx"
            :y2="friezeBaselineTickPx - friezeBaselineStrokePx / 2"
            :stroke-width="friezeBaselineStrokePx"
            stroke="#fff"
            stroke-linecap="round"
          />
        </svg>
      </div>
    </footer>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
}

.site-header {
  position: sticky;
  top: 0;
  z-index: 20;
  display: flex;
  align-items: center;
  gap: 2rem;
  padding: 0.65rem 1.5rem;
  background: var(--navy);
  backdrop-filter: blur(12px);
  color: #fff;
  box-shadow: 0 1px 0 rgb(255 255 255 / 8%);
}

.brand {
  display: flex;
  align-items: center;
  gap: 0.6rem;
  color: inherit;
  text-decoration: none;
}

.brand-mark {
  display: block;
  width: auto;
  height: 2.5rem;
  object-fit: contain;
}

.brand-wordmark {
  display: block;
  width: auto;
  height: 1.6rem;
  object-fit: contain;
}

.wip-badge {
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.06em;
  line-height: 1.2;
  text-transform: uppercase;
  white-space: nowrap;
}

.site-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-right: auto;
}

.nav-item {
  position: relative;
}

.site-nav-link {
  display: inline-block;
  padding: 0.45rem 0.85rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: rgb(255 255 255 / 85%);
  font: inherit;
  font-size: 0.9rem;
  font-weight: 500;
  cursor: pointer;
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}

.site-nav-link:hover,
.site-nav-link:focus-visible,
.site-nav-link.section-active,
.site-nav-link.router-link-active {
  color: #fff;
  background: rgb(255 255 255 / 12%);
}

.dropdown {
  position: absolute;
  top: calc(100% + 0.35rem);
  left: 0;
  z-index: 10;
  display: flex;
  flex-direction: column;
  min-width: 16rem;
  max-width: calc(100vw - 3rem);
  padding: 0.4rem;
  background: var(--navy-900);
  border: 1px solid rgb(255 255 255 / 10%);
  border-radius: var(--radius-md);
  box-shadow: 0 16px 40px rgb(0 0 0 / 35%);
}

.dropdown-link {
  padding: 0.55rem 0.8rem;
  border-radius: calc(var(--radius-md) - 0.2rem);
  color: rgb(255 255 255 / 88%);
  font-size: 0.9rem;
  text-decoration: none;
  white-space: normal;
  overflow-wrap: anywhere;
}

.dropdown-link:hover,
.dropdown-link:focus-visible {
  color: #fff;
  background: var(--navy-soft);
}

.viewer-share-button,
.share-panel button { display: grid; place-items: center; flex: none; width: 2.25rem; height: 2.25rem; padding: 0; border: 1px solid currentColor; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
.viewer-share-button { border: 0; border-radius: 50%; }
.viewer-header-actions, .viewer-edit-slot { display: flex; align-items: center; gap: 0.25rem; }
.viewer-share-button:hover { background: rgb(255 255 255 / 12%); }
.share-panel { position: fixed; inset: 4.5rem 1rem auto auto; box-sizing: border-box; width: min(26rem, calc(100vw - 2rem)); margin: 0; padding: 1rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 8px 24px rgb(0 0 0 / 25%); }
.share-panel label { display: block; padding-right: 2.5rem; margin-bottom: 0.75rem; font-weight: 600; }
.share-panel .share-close { position: absolute; top: 0.5rem; right: 0.5rem; border: 0; color: var(--text-muted); }
.share-panel .share-close:hover { color: var(--text); }
.share-panel .share-close:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.share-link-row { display: flex; gap: 0.5rem; }
.share-link-row input { flex: 1; min-width: 0; padding: 0.4rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 0.85rem; }
.share-panel p { margin: 0.75rem 0 0; font-size: 0.85rem; overflow-wrap: anywhere; }

.language-nav {
  display: flex;
  gap: 0.25rem;
  padding: 0.2rem;
  border: 1px solid rgb(255 255 255 / 15%);
  border-radius: var(--radius-pill);
}

.language-nav a {
  padding: 0.2rem 0.6rem;
  border-radius: var(--radius-pill);
  color: rgb(255 255 255 / 75%);
  font-size: 0.8rem;
  font-weight: 600;
  text-decoration: none;
  transition: background 120ms ease, color 120ms ease;
}

.language-nav a:hover {
  color: #fff;
}

.language-nav a[aria-current='page'] {
  color: var(--navy);
  background: #fff;
}

.site-main {
  flex: 1;
}

.app-viewer {
  display: grid;
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto minmax(28rem, 1fr) auto;
  height: 100dvh;
}

.app-viewer .site-main {
  display: flex;
  min-width: 0;
  min-height: 0;
}

.app-viewer .site-footer {
  margin-top: 0;
}

@media (max-width: 56.5rem) {
  .app-viewer {
    grid-template-rows: auto minmax(22rem, calc(100dvh - 6.5rem)) auto;
    height: auto;
  }
}

.app-series { height: auto; grid-template-rows: auto auto auto; align-content: start; }
.app-series .site-main { display: block; }

/* A lazy route chunk leaves <main> empty, which would park the footer mid-viewport until it loads. */
.site-main:empty ~ .site-footer { visibility: hidden; }

.site-footer {
  margin-top: 3rem;
  background: var(--navy);
  color: #fff;
}

.partner-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 1.1rem 2.2rem;
  padding: 2rem 1.5rem;
}

.partner-logo {
  display: block;
  margin: 0.2rem;
  padding: 0.35rem 0.6rem;
  max-width: 100%;
  object-fit: contain;
}

/* Decorative logo ribbon: the trees stand on the bottom line, as in the brand. */
.frieze {
  position: relative;
  display: flex;
  gap: var(--frieze-tile-gap, 0.35rem);
  justify-content: center;
  align-items: flex-end;
  overflow: hidden;
  padding-inline: var(--frieze-tile-gap, 0.35rem);
  padding-bottom: calc(var(--frieze-baseline-tick, 0px) / 2 + 0.3rem);
  height: calc(var(--frieze-tile-height, 2.5rem) + 0.75rem + var(--frieze-baseline-tick, 0px) / 2 + 0.3rem);
  /*background: var(--navy-950);  
  border-top: 1px solid rgb(255 255 255 / 12%);*/
}

.frieze-tile {
  display: block;
  flex: none;
  width: auto;
  height: var(--frieze-tile-height, 2.5rem);
}

/* Line-terminated baseline drawn to span the full ribbon, matching the brand mark. */
.frieze-baseline {
  position: absolute;
  left: 0;
  right: 0;
  bottom: 0.3rem;
  width: 100%;
  height: var(--frieze-baseline-tick, 0px);
  pointer-events: none;
}

@media (max-width: 48rem) {
  .site-header {
    display: grid;
    grid-template-columns: minmax(0, 1fr) auto;
    gap: 0.5rem 0.75rem;
    padding: 0.65rem 1rem;
  }

  .brand {
    gap: 0.4rem;
  }

  .brand-mark {
    height: 2rem;
  }

  .brand-wordmark {
    height: 1.25rem;
  }

  .brand {
    display: grid;
    grid-template-columns: auto auto;
    justify-content: start;
    row-gap: 0.2rem;
  }

  .brand-mark {
    grid-row: span 2;
  }

  .wip-badge {
    justify-self: start;
    font-size: 0.55rem;
    letter-spacing: 0.03em;
    white-space: normal;
  }

  .site-nav {
    grid-row: 2;
    grid-column: 1 / -1;
  }

  .language-nav {
    grid-row: 1;
    grid-column: 2;
  }

  .viewer-header-actions { grid-row: 2; grid-column: 2; justify-self: end; }
  .site-header:has(.viewer-header-actions) .site-nav { grid-column: 1; }

  .language-nav a {
    padding: 0.2rem 0.4rem;
    font-size: 0.8rem;
  }
}
</style>

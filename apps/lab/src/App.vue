<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute } from 'vue-router';
import { isUncertaintyDisplayFormat, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { provideUncertaintyFormat } from '@observatory/map-viewer/viewer/context';
import SiteSettingsMenu from '@observatory/explorer/components/SiteSettingsMenu.vue';
import ViewerHeaderActions from '@observatory/explorer/components/ViewerHeaderActions.vue';

import { languageNames, locale, messages } from './i18n';
import { deploymentBase, localizedHref, locales } from './site';

const uncertaintyStorageKey = 'observatory:uncertainty-format';
function readStoredUncertaintyFormat(): UncertaintyDisplayFormat {
  try {
    const stored = localStorage.getItem(uncertaintyStorageKey);
    if (isUncertaintyDisplayFormat(stored)) return stored;
  } catch {}
  return 'separate';
}

const route = useRoute();
// Temporary selector state for testing uncertainty display options A–D across the viewer UI.
const uncertaintyFormat = ref<UncertaintyDisplayFormat>(readStoredUncertaintyFormat());
provideUncertaintyFormat(uncertaintyFormat);
watch(uncertaintyFormat, value => {
  try { localStorage.setItem(uncertaintyStorageKey, value); } catch {}
});
// API docs are static TypeDoc pages next to the app (outside the router), shared by all languages.
const apiHref = computed(() => `${deploymentBase(window.location.pathname)}api/`);
const schemaExplorerParams = new URLSearchParams([
  ['ext', 'https://sklvarjo.github.io/observatory-stac-extension/schema.json'],
  ['example', 'Arctic TROPOMI CH4 Item (LPCodec multiscales)|https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/stac/arctic-tropomi-ch4-l3-lpcodec-multiscales/arctic-tropomi-ch4-l3-lpcodec-multiscales.json'],
  ['example', 'Arctic TROPOMI CH4 Zarr pyramid|https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/arctic_tropomi_ch4_l3_lpcodec_multiscales.zarr'],
  ['example', 'HIKET CO₂ flux netCDF|https://lake.fmi.fi/hiket-data/fmi/co2-flux-land-finland-jsbach-himmeli/CO2_FLUX_LAND_FINLAND_MOD_2015_HOUR_JSBACH-HIMMELI_FMI_V01.nc'],
]);
const schemaExplorerHref = `https://hamk-uas.github.io/stac-schema-explorer/?${schemaExplorerParams.toString().replaceAll('%2F', '/').replaceAll('%3A', ':').replaceAll('%7C', '|')}`;
const localeLinks = computed(() => locales.map(target => ({
  code: target,
  name: languageNames[target],
  href: `${localizedHref(target, route.path, window.location.pathname)}${route.fullPath.slice(route.path.length)}`,
})));
</script>

<template>
  <div class="app" :class="{ 'app-viewer': route.name === 'viewer' }">
    <header class="site-header">
      <RouterLink class="brand" :to="{ name: 'home' }">{{ messages.siteName }}</RouterLink>
      <nav class="site-nav" :aria-label="messages.mainNav">
        <RouterLink class="site-nav-link" :to="{ name: 'best-practices' }">{{ messages.nav.bestPractices }}</RouterLink>
        <a class="site-nav-link" :href="apiHref">{{ messages.nav.api }}</a>
        <RouterLink class="site-nav-link" :to="{ name: 'catalog' }">{{ messages.nav.catalog }}</RouterLink>
        <RouterLink class="site-nav-link" :to="{ name: 'viewer' }">{{ messages.nav.viewer }}</RouterLink>
        <a class="site-nav-link" :href="schemaExplorerHref" target="_blank" rel="noopener">{{ messages.nav.schemaExplorer }} ↗</a>
      </nav>
      <div class="header-tools">
        <!-- Share links of the STAC Browser and Data viewer; the viewer also teleports its edit (pen) toggle here. -->
        <ViewerHeaderActions v-if="route.name === 'viewer' || route.name === 'catalog'" />
        <SiteSettingsMenu
          v-model:uncertainty-format="uncertaintyFormat"
          :labels="messages.settings"
          :language-label="messages.languageNav"
          :languages="localeLinks"
          :current-locale="locale"
          :theme-labels="messages.theme"
          :uncertainty-labels="messages.uncertaintyFormat"
        />
      </div>
    </header>
    <main class="site-main">
      <RouterView />
    </main>
  </div>
</template>

<style scoped>
.app { display: flex; flex-direction: column; min-height: 100dvh; }
.site-header { position: sticky; top: 0; z-index: 20; display: flex; align-items: center; gap: 1.5rem; padding: 0.65rem 1.5rem; background: var(--navy); color: #fff; box-shadow: 0 1px 0 rgb(255 255 255 / 8%); }
.brand { color: #fff; font-size: 1.1rem; font-weight: 700; letter-spacing: 0.01em; text-decoration: none; white-space: nowrap; }
.site-nav { display: flex; flex-wrap: wrap; gap: 0.35rem; margin-right: auto; }
.site-nav-link { display: inline-block; padding: 0.45rem 0.85rem; border-radius: var(--radius-pill); color: rgb(255 255 255 / 85%); font-size: 0.9rem; font-weight: 500; text-decoration: none; transition: background 120ms ease, color 120ms ease; }
.site-nav-link:hover, .site-nav-link:focus-visible, .site-nav-link.router-link-active { color: #fff; background: rgb(255 255 255 / 12%); }
.header-tools { display: flex; align-items: center; gap: 0.25rem; }
.site-main { flex: 1; min-width: 0; }
/* The Data viewer fills the window below the header; its charts may extend the page. */
.app-viewer .site-main { display: flex; min-height: calc(100dvh - 3.5rem); }
@media (max-width: 48rem) {
  .site-header { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 0.75rem; padding: 0.65rem 1rem; }
  .site-nav { grid-row: 2; grid-column: 1 / -1; }
  .header-tools { grid-row: 1; grid-column: 2; justify-self: end; }
}
</style>
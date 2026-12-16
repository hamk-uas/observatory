<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { UNCERTAINTY_DISPLAY_FORMATS, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { provideUncertaintyFormat } from '@observatory/map-viewer/viewer/context';
import ViewerHeaderActions from '@observatory/explorer/components/ViewerHeaderActions.vue';

import { languageNames, locale, messages } from './i18n';
import { deploymentBase, localizedHref, locales } from './site';

const route = useRoute();
// Temporary selector state for testing uncertainty display options A–D across the viewer UI.
const uncertaintyFormat = ref<UncertaintyDisplayFormat>('separate');
provideUncertaintyFormat(uncertaintyFormat);
// API docs are static TypeDoc pages next to the app (outside the router), shared by all languages.
const apiHref = computed(() => `${deploymentBase(window.location.pathname)}api/`);
const schemaExplorerParams = new URLSearchParams([
  ['ext', 'https://sklvarjo.github.io/observatory-stac-extension/schema.json'],
  ['example', 'Arctic TROPOMI CH4 Item (LPCodec multiscales)|https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/stac/arctic-tropomi-ch4-l3-lpcodec-multiscales/arctic-tropomi-ch4-l3-lpcodec-multiscales.json'],
  ['example', 'Arctic TROPOMI CH4 Zarr pyramid|https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/arctic_tropomi_ch4_l3_lpcodec_multiscales.zarr'],
  ['example', 'HIKET CO₂ flux netCDF|https://lake.fmi.fi/hiket-data/fmi/co2-flux-land-finland-jsbach-himmeli/CO2_FLUX_LAND_FINLAND_MOD_2015_HOUR_JSBACH-HIMMELI_FMI_V01.nc'],
]);
const schemaExplorerHref = `https://hamk-uas.github.io/stac-schema-explorer/?${schemaExplorerParams.toString().replaceAll('%2F', '/').replaceAll('%3A', ':').replaceAll('%7C', '|')}`;
const languageHref = (target: typeof locales[number]) => `${localizedHref(target, route.path, window.location.pathname)}${window.location.search}`;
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
      <!-- Temporary selector for comparing uncertainty display options A–D. -->
      <select v-if="route.name === 'viewer'" v-model="uncertaintyFormat" class="uncertainty-format-select"
        :aria-label="messages.uncertaintyFormat.label" :title="messages.uncertaintyFormat.label">
        <option v-for="option of UNCERTAINTY_DISPLAY_FORMATS" :key="option" :value="option">{{ messages.uncertaintyFormat[option] }}</option>
      </select>
      <!-- Share links of the STAC Browser and Data viewer; the viewer also teleports its edit (pen) toggle here. -->
      <ViewerHeaderActions v-if="route.name === 'viewer' || route.name === 'catalog'" />
      <nav class="language-nav" :aria-label="messages.languageNav">
        <a v-for="target of locales" :key="target" :href="languageHref(target)" :lang="target" :hreflang="target"
          :title="languageNames[target]" :aria-current="target === locale ? 'page' : undefined">{{ target.toUpperCase() }}</a>
      </nav>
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
.language-nav { display: flex; gap: 0.25rem; padding: 0.2rem; border: 1px solid rgb(255 255 255 / 15%); border-radius: var(--radius-pill); }
.language-nav a { padding: 0.2rem 0.6rem; border-radius: var(--radius-pill); color: rgb(255 255 255 / 75%); font-size: 0.8rem; font-weight: 600; text-decoration: none; }
.language-nav a:hover { color: #fff; }
.language-nav a[aria-current='page'] { color: var(--navy); background: #fff; }
.uncertainty-format-select { padding: 0.3rem 0.65rem; border: 1px solid rgb(255 255 255 / 22%); border-radius: var(--radius-pill); background: rgb(255 255 255 / 8%); color: #fff; font: inherit; font-size: 0.8rem; cursor: pointer; }
.uncertainty-format-select:hover, .uncertainty-format-select:focus-visible { background: rgb(255 255 255 / 16%); outline: none; }
.uncertainty-format-select option { background: var(--navy); color: #fff; }
.site-main { flex: 1; min-width: 0; }
/* The Data viewer fills the window below the header; its charts may extend the page. */
.app-viewer .site-main { display: flex; min-height: calc(100dvh - 3.5rem); }
@media (max-width: 48rem) {
  .site-header { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 0.75rem; padding: 0.65rem 1rem; }
  .site-nav { grid-row: 2; grid-column: 1 / -1; }
  .language-nav { grid-row: 1; grid-column: 2; }
  .viewer-header-actions { grid-row: 2; grid-column: 2; justify-self: end; }
  .site-header:has(.viewer-header-actions) .site-nav { grid-column: 1; }
}
</style>
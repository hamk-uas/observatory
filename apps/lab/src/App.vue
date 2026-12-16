<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRoute } from 'vue-router';
import { Settings, X } from '@lucide/vue';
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
      <div class="header-tools">
        <!-- Share links of the STAC Browser and Data viewer; the viewer also teleports its edit (pen) toggle here. -->
        <ViewerHeaderActions v-if="route.name === 'viewer' || route.name === 'catalog'" />
        <button class="site-settings-button" type="button" popovertarget="site-settings" :title="messages.settings.label" :aria-label="messages.settings.label">
          <Settings :size="18" aria-hidden="true" />
        </button>
        <div id="site-settings" class="settings-panel" popover role="dialog" :aria-label="messages.settings.label">
          <button class="settings-close" type="button" popovertarget="site-settings" popovertargetaction="hide" :title="messages.settings.close" :aria-label="messages.settings.close">
            <X :size="18" aria-hidden="true" />
          </button>
          <h2 class="settings-heading">{{ messages.settings.label }}</h2>
          <div class="settings-section">
            <span id="site-language-label" class="settings-label">{{ messages.languageNav }}</span>
            <nav class="language-nav" aria-labelledby="site-language-label">
              <a v-for="target of locales" :key="target" :href="languageHref(target)" :lang="target" :hreflang="target"
                :title="languageNames[target]" :aria-current="target === locale ? 'page' : undefined">{{ languageNames[target] }}</a>
            </nav>
          </div>
          <!-- Temporary selector for comparing uncertainty display options A–D. -->
          <label class="settings-section" for="site-uncertainty-format">
            <span class="settings-label">{{ messages.uncertaintyFormat.label }}</span>
            <select id="site-uncertainty-format" v-model="uncertaintyFormat" class="uncertainty-format-select">
              <option v-for="option of UNCERTAINTY_DISPLAY_FORMATS" :key="option" :value="option">{{ messages.uncertaintyFormat[option] }}</option>
            </select>
          </label>
          <div id="viewer-settings-slot" class="viewer-settings-slot"></div>
        </div>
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
.site-settings-button { display: grid; place-items: center; flex: none; width: 2.25rem; height: 2.25rem; padding: 0; border: 0; border-radius: 50%; background: transparent; color: inherit; cursor: pointer; }
.site-settings-button:hover { background: rgb(255 255 255 / 12%); }
.site-settings-button:focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.settings-panel { position: fixed; inset: 4.5rem 1rem auto auto; box-sizing: border-box; width: min(23rem, calc(100vw - 2rem)); margin: 0; padding: 1rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 8px 24px rgb(0 0 0 / 25%); }
.settings-panel:popover-open { display: grid; gap: 0.85rem; }
.settings-heading { margin: 0; padding-right: 2.25rem; color: var(--heading); font-size: 1rem; font-weight: 700; }
.settings-close { position: absolute; top: 0.5rem; right: 0.5rem; display: grid; place-items: center; width: 2.25rem; height: 2.25rem; padding: 0; border: 0; border-radius: 4px; background: transparent; color: var(--text-muted); cursor: pointer; }
.settings-close:hover { color: var(--text); }
.settings-close:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.settings-section { display: grid; gap: 0.4rem; }
.settings-label { color: var(--text-muted); font-size: var(--font-size-label); font-weight: 600; }
.language-nav { display: flex; flex-wrap: wrap; gap: 0.25rem; padding: 0.2rem; border: 1px solid var(--border); border-radius: var(--radius-pill); background: var(--surface); }
.language-nav a { flex: 1; text-align: center; padding: 0.3rem 0.65rem; border-radius: var(--radius-pill); color: var(--text-muted); font-size: 0.82rem; font-weight: 600; text-decoration: none; white-space: nowrap; }
.language-nav a:hover { color: var(--text); }
.language-nav a[aria-current='page'] { color: #fff; background: var(--green-deep); }
@media (prefers-color-scheme: dark) {
  .language-nav a[aria-current='page'] { color: var(--navy-950); background: var(--green-deep); }
}
.uncertainty-format-select { width: 100%; padding: 0.4rem 0.55rem; border: 1px solid var(--border); border-radius: 6px; background: var(--surface); color: var(--text); font: inherit; font-size: 0.85rem; cursor: pointer; }
.uncertainty-format-select:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.viewer-settings-slot:empty { display: none; }
.site-main { flex: 1; min-width: 0; }
/* The Data viewer fills the window below the header; its charts may extend the page. */
.app-viewer .site-main { display: flex; min-height: calc(100dvh - 3.5rem); }
@media (max-width: 48rem) {
  .site-header { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.5rem 0.75rem; padding: 0.65rem 1rem; }
  .site-nav { grid-row: 2; grid-column: 1 / -1; }
  .header-tools { grid-row: 1; grid-column: 2; justify-self: end; }
}
</style>
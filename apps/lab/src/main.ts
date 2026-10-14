import { createApp } from 'vue';
import { configureExplorer } from '@observatory/explorer/config';
import { registerBuiltinGeometries } from '@observatory/explorer/finland/geometries';
import { registerUnitConversionPresets } from '@observatory/explorer/presets/unit-conversions';
import '@observatory/explorer/style.css';

import App from './App.vue';
import { registerLabCatalogs, registerLocalSiteMirror } from './catalogs';
import { router } from './router';
import { deploymentBase } from './site';

// The lab browses whichever catalogs users register (kept in the page URL, offered with built-in quick picks), and
// fetches the schemas of any STAC extension or Zarr convention they declare, wherever they are published.
// Its map zooms from the whole world down to sub-metre pixels, for 10 m Sentinel-2 and TESSERA data alike.
configureExplorer({ registration: true, schemaHosts: 'any', viewer: { maxZoom: 22 } });
registerBuiltinGeometries();
registerUnitConversionPresets();
registerLabCatalogs();
// Off the published site (development server, preview), the built-in STAC is read from this server's public/stac/.
registerLocalSiteMirror(new URL(deploymentBase(window.location.pathname), window.location.origin).href);

// A tab opened before a deployment may request hashed chunks that no longer exist.
window.addEventListener('vite:preloadError', (event) => {
  const key = 'observatory:preload-reload';
  const last = Number(sessionStorage.getItem(key) ?? 0);
  if (Date.now() - last > 10_000) {
    event.preventDefault();
    sessionStorage.setItem(key, String(Date.now()));
    window.location.reload();
  }
});

createApp(App).use(router).mount('#app');
import '@observatory/data/dispose-polyfill';
import { createApp } from 'vue';
import { createExplorer } from '@observatory/explorer/explorer';
import { finlandGeometries } from '@observatory/explorer/finland/geometries';
import { variableDisplayPresets } from '@observatory/explorer/presets/display-presets';
import { unitConversionPresets } from '@observatory/explorer/presets/unit-conversions';
import { createViewerContext } from '@observatory/map-viewer/viewer/context';
import { dlmTimeSeriesPlugin } from '@observatory/map-viewer/viewer/dlm-plugin';
import '@observatory/explorer/style.css';

import App from './App.vue';
import { labDataContext } from './catalogs';
import { router } from './router';

// The lab browses whichever catalogs users register (kept in the page URL, offered with built-in quick picks), and
// fetches the schemas of any STAC extension or Zarr convention they declare, wherever they are published.
// Its map zooms from the whole world down to sub-metre pixels, for 10 m Sentinel-2 and TESSERA data alike.
const explorer = createExplorer({
  registration: true,
  viewer: { maxZoom: 22 },
  context: createViewerContext({
    data: labDataContext,
    geometries: finlandGeometries,
    unitConversions: unitConversionPresets,
    displayPresets: variableDisplayPresets,
    seriesPlugins: [dlmTimeSeriesPlugin()],
  }),
});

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

createApp(App).use(router).use(explorer).mount('#app');
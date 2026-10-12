import { createApp } from 'vue';
import { configureExplorer } from '@observatory/explorer/config';
import { registerBuiltinGeometries } from '@observatory/explorer/finland/geometries';
import { registerUnitConversionPresets } from '@observatory/explorer/presets/unit-conversions';
import '@observatory/explorer/style.css';

import App from './App.vue';
import { router } from './router';
import { catalogMessages } from './i18n';

// The lab uses the HIKET STAC catalog (the explorer default) and its session-only STAC rewrites until Observatory
// publishes its own catalog.
configureExplorer({ messages: catalogMessages });
registerBuiltinGeometries();
registerUnitConversionPresets();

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
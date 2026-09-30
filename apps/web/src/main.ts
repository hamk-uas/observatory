import { createApp } from 'vue';

import App from './App.vue';
import { router } from './router';
import { registerBuiltinGeometries } from './viewer/builtin-geometries';
import './style.css';

registerBuiltinGeometries();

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

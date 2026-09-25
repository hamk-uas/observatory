import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';

test('component re-exports do not overwrite shared render functions in development', async () => {
  const server = await createServer({
    configFile: false,
    root: fileURLToPath(new URL('../', import.meta.url)),
    cacheDir: 'node_modules/.vite-component-reexports',
    mode: 'development',
    plugins: [vue()],
    optimizeDeps: { noDiscovery: true, include: [] },
    server: { middlewareMode: true, hmr: false, watch: null },
    appType: 'custom',
  });
  try {
    for (const module of ['viewer/MapOverlayLayout', 'components/MapSelector', 'components/CatalogMap', 'components/TimeSeriesChart']) {
      const result = await server.transformRequest(`/src/${module}.ts`);
      assert.ok(result, module);
      assert.match(result.code, /export\s*\{[^}]*default[^}]*\}/, module);
      assert.doesNotMatch(result.code, /__hmrId|_export_sfc/, `${module} must not mutate the re-exported Vue component`);
    }
  } finally { await server.close(); }
});
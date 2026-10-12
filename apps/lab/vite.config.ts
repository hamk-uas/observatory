import { resolve } from 'node:path';

import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { dataHostProxies, serveApiDocs, staticPages, workspaceSourceAliases } from '@observatory/explorer/vite';

import { locales, staticRouteDirs } from './src/site.ts';

// Relative base so assets resolve whether Pages serves at the domain root or a /repo/ subpath.
export default defineConfig({
  base: './',
  server: { proxy: dataHostProxies, fs: { allow: [resolve(import.meta.dirname, '../..')] } },
  plugins: [vue(), staticPages({ routeDirs: staticRouteDirs(), locales }), serveApiDocs()],
  resolve: { alias: workspaceSourceAliases(resolve(import.meta.dirname, '../../packages')), dedupe: ['vue', 'vue-router'] },
  worker: { format: 'es' },
});
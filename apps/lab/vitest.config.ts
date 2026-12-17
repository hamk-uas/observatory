import { resolve } from 'node:path';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { workspaceSourceAliases } from '@observatory/explorer/vite';

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: workspaceSourceAliases(resolve(import.meta.dirname, '../../packages')), dedupe: ['vue', 'vue-router'] },
  test: { environment: 'jsdom', isolate: false, fsModuleCache: true, include: ['test/**/*.test.ts'] },
});
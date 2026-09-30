import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

const halo = (file: string) => fileURLToPath(new URL(`../blur-halo/src/${file}`, import.meta.url));

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: [{ find: /^@observatory\/blur-halo\/vue$/, replacement: halo('vue.ts') }, { find: /^@observatory\/blur-halo$/, replacement: halo('index.ts') }] },
  test: { environment: 'jsdom', include: ['test/**/*.test.ts'] },
});
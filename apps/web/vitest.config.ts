import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: [
    { find: /^@observatory\/blur-halo\/vue$/, replacement: resolve(import.meta.dirname, '../../packages/blur-halo/src/vue.ts') },
    { find: /^@observatory\/blur-halo$/, replacement: resolve(import.meta.dirname, '../../packages/blur-halo/src/index.ts') },
    { find: /^@observatory\/data\/metadata$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/metadata.ts') },
    { find: /^@observatory\/data\/csv$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/csv.ts') },
    { find: /^@observatory\/data\/zarr$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/zarr.ts') },
    { find: /^@observatory\/data\/ndarray$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/ndarray/index.ts') },
    { find: /^@observatory\/data$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/index.ts') },
  ] },
  test: { environment: 'jsdom', include: ['test/**/*.test.ts'] },
});
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';

const pkg = (path: string) => resolve(import.meta.dirname, '..', path);

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: [
    { find: /^@observatory\/blur-halo\/vue$/, replacement: pkg('blur-halo/src/vue.ts') },
    { find: /^@observatory\/blur-halo$/, replacement: pkg('blur-halo/src/index.ts') },
    { find: /^@observatory\/data\/metadata$/, replacement: pkg('data/src/metadata.ts') },
    { find: /^@observatory\/data\/csv$/, replacement: pkg('data/src/csv.ts') },
    { find: /^@observatory\/data\/zarr$/, replacement: pkg('data/src/zarr.ts') },
    { find: /^@observatory\/data\/ndarray$/, replacement: pkg('data/src/ndarray/index.ts') },
    { find: /^@observatory\/data$/, replacement: pkg('data/src/index.ts') },
  ] },
  test: { environment: 'jsdom', include: ['test/**/*.test.ts'] },
});
import { availableParallelism } from 'node:os';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';
import { resolve } from 'node:path';

const pkg = (path: string) => resolve(import.meta.dirname, '..', path);

const nodeShared = [
  'test/asset-href.test.ts',
  'test/catalog-tree.test.ts',
  'test/feature-viewer.test.ts',
  'test/finland-geometries.test.ts',
  'test/layer-query.test.ts',
  'test/unit-conversions.test.ts',
  'test/viewer-labels.test.ts',
  'test/workspace-channel.test.ts',
];
const jsdomShared = [
  'test/catalog-value.test.ts',
  'test/data-workspace.test.ts',
  'test/display-fields.test.ts',
  'test/embedded-fields.test.ts',
  'test/explorer.test.ts',
  'test/registrations.test.ts',
  'test/tab-notification.test.ts',
];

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
  test: {
    fsModuleCache: true,
    maxWorkers: Math.min(4, availableParallelism()),
    projects: [
      { extends: true, test: { name: 'node', environment: 'node', isolate: false, include: nodeShared } },
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', isolate: false, include: jsdomShared } },
      { extends: true, test: { name: 'jsdom-isolated', environment: 'jsdom', include: ['test/**/*.test.ts'], exclude: [...nodeShared, ...jsdomShared] } },
    ],
  },
});
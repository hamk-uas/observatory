import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import vue from '@vitejs/plugin-vue';

const halo = (file: string) => fileURLToPath(new URL(`../blur-halo/src/${file}`, import.meta.url));

const nodeShared = [
  'test/catalog-spatial.test.ts',
  'test/chart-aggregation.test.ts',
  'test/collection-source.test.ts',
  'test/display-presets.test.ts',
  'test/feature-source.test.ts',
  'test/map-controls-build.test.ts',
  'test/mask-raster.test.ts',
  'test/netcdf-client.test.ts',
  'test/number-format.test.ts',
  'test/project-geometry.test.ts',
  'test/raster-cell-area.test.ts',
  'test/series.test.ts',
  'test/source-adapters.test.ts',
  'test/time-range.test.ts',
  'test/unit-conversion.test.ts',
  'test/units.test.ts',
  'test/zarr-conventions.test.ts',
  'test/zarr-source.test.ts',
];
const nodeIsolated = ['test/netcdf-worker.test.ts'];
const jsdomShared = [
  'test/blue-marble.test.ts',
  'test/catalog-link.test.ts',
  'test/chart.test.ts',
  'test/clamped-text.test.ts',
  'test/compute-panel.test.ts',
  'test/description.test.ts',
  'test/dlm-trend-viewer.test.ts',
  'test/layer-info.test.ts',
  'test/layer-input-select.test.ts',
  'test/layer-quantities.test.ts',
  'test/metadata-rewrites.test.ts',
  'test/netcdf.test.ts',
  'test/overlay-layout-dom.test.ts',
  'test/source-notices.test.ts',
  'test/spatial-computation.test.ts',
  'test/timeline.test.ts',
  'test/viewer-edit-mode.test.ts',
];

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: [{ find: /^@observatory\/blur-halo\/vue$/, replacement: halo('vue.ts') }, { find: /^@observatory\/blur-halo$/, replacement: halo('index.ts') }] },
  test: {
    fsModuleCache: true,
    maxWorkers: Math.min(6, availableParallelism()),
    projects: [
      { extends: true, test: { name: 'node', environment: 'node', isolate: false, include: nodeShared } },
      { extends: true, test: { name: 'node-isolated', environment: 'node', include: nodeIsolated } },
      { extends: true, test: { name: 'jsdom', environment: 'jsdom', isolate: false, include: jsdomShared } },
      { extends: true, test: { name: 'jsdom-isolated', environment: 'jsdom', include: ['test/**/*.test.ts'], exclude: [...nodeShared, ...nodeIsolated, ...jsdomShared] } },
    ],
  },
});
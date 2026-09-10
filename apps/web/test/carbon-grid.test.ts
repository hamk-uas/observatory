import { effectScope, nextTick, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import type { NdDataset } from '@observatory/data/ndarray';
import { createGridLoader, useCarbonBalanceGrid, type GridLoader, type GridRaster } from '../src/viewer/useCarbonBalanceGrid';

const raster = (year: string): GridRaster => ({ url: `data:${year}`, extent: [14, 58, 32, 73], projection: 'EPSG:4326', range: [-1, 1], units: 'u', variable: 'v' });

function fakeDataset(): NdDataset & { disposed: number } {
  const dataset = { attrs: {}, variables: new Map(), coords: new Map(), disposed: 0, dispose() { dataset.disposed++; } };
  return dataset;
}

it('maps the timeline year to the yearly S3 asset on lake.fmi.fi', async () => {
  const feature = new DataFeature(new STACFeature({ sourceHref: 'https://lake.fmi.fi/item.json', properties: {}, assets: {
    '2015-yearly': { href: 's3://hiket-data/fmi/x/2015_YEAR.nc', roles: ['data'] },
    '2015-hourly': { href: 's3://hiket-data/fmi/x/2015_HOUR.nc', roles: ['data'] },
  } }));
  const load = vi.fn(async () => feature);
  const loader = createGridLoader(load as never);
  expect(await loader.assetHref('2015')).toBe('https://lake.fmi.fi/hiket-data/fmi/x/2015_YEAR.nc');
  expect(await loader.assetHref('2016')).toBeUndefined();
  expect(load).toHaveBeenCalledTimes(1);
});

it('loads per year, caches datasets, ignores stale results and disposes on scope end', async () => {
  const year = ref('2015');
  const datasets: ReturnType<typeof fakeDataset>[] = [];
  let release: (() => void) | undefined;
  const loader: GridLoader = {
    assetHref: async requested => requested === '2017' ? undefined : `https://example.com/${requested}.nc`,
    loadDataset: vi.fn(async (href: string) => {
      if (href.endsWith('2016.nc')) await new Promise<void>(resolve => { release = resolve; });
      const dataset = fakeDataset();
      datasets.push(dataset);
      return dataset;
    }),
    toRaster: async () => raster(year.value),
  };
  const scope = effectScope();
  const grid = scope.run(() => useCarbonBalanceGrid(year, loader))!;
  expect(grid.state.status).toBe('loading');
  await flushPromises();
  expect(grid.state.status).toBe('ready');
  expect(grid.state.raster?.url).toBe('data:2015');

  year.value = '2016';
  await nextTick();
  await flushPromises();
  expect(grid.state.status).toBe('loading');
  year.value = '2017';
  await nextTick();
  await flushPromises();
  expect(grid.state.status).toBe('unavailable');
  expect(grid.state.raster).toBeNull();
  release?.();
  await flushPromises();
  expect(grid.state.status).toBe('unavailable');

  year.value = '2015';
  await nextTick();
  await flushPromises();
  expect(grid.state.status).toBe('ready');
  expect(loader.loadDataset).toHaveBeenCalledTimes(2);

  scope.stop();
  await flushPromises();
  expect(datasets.every(dataset => dataset.disposed === 1)).toBe(true);
});

it('reports errors and can retry', async () => {
  const year = ref('2015');
  let attempts = 0;
  const loader: GridLoader = {
    assetHref: async () => 'https://example.com/2015.nc',
    loadDataset: async () => { if (++attempts === 1) throw new Error('boom'); return fakeDataset(); },
    toRaster: async () => raster('2015'),
  };
  const scope = effectScope();
  try {
    const grid = scope.run(() => useCarbonBalanceGrid(year, loader))!;
    await flushPromises();
    expect(grid.state.status).toBe('error');
    expect(grid.state.error).toBe('boom');
    await grid.retry();
    expect(grid.state.status).toBe('ready');
  } finally { scope.stop(); }
});

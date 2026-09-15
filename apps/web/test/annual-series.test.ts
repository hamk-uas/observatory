import { effectScope, nextTick, ref } from 'vue';
import { flushPromises } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import type { NdDataArray, NdDataset } from '@observatory/data/ndarray';
import { createLocalCatalog, localRasters } from '../src/viewer/local-catalog';
import { useAnnualCO2Series } from '../src/viewer/useAnnualCO2Series';
import type { YearDatasets } from '../src/viewer/useCarbonBalanceGrid';

const disposed: string[] = [];

function fakeArray(name: string, values: number[], dims: string[] = ['time']): NdDataArray {
  return {
    name, dims, shape: [values.length], dtype: 'float64', attrs: {}, coords: new Map(),
    values: { shape: [values.length], data: async () => Float64Array.from(values), dataSync: () => Float64Array.from(values), dispose() {} },
    toTypedArray: async () => Float64Array.from(values),
    dispose() { disposed.push(name); },
  };
}

function fakeDataset(name: string, values: number[] = [0], dims?: string[]): NdDataset {
  const array = fakeArray(name, values, dims);
  return { attrs: {}, variables: new Map([[name, array]]), coords: new Map(), dispose() { disposed.push(`dataset:${name}`); } };
}

vi.mock('@observatory/data/ndarray', () => ({
  loadGeoTIFF: vi.fn(async (href: string, options: { name: string }) => fakeDataset(`${options.name}@${href}`)),
  selectDisplayVariable: (dataset: NdDataset) => [...dataset.variables.values()][0],
  co2MassRaster: vi.fn(async (flux: NdDataArray, area: NdDataArray) => fakeArray(`mass:${flux.name}:${area.name}`, [1])),
  sumMasked: vi.fn(async (mass: NdDataArray, mask: NdDataArray) => fakeArray(`sum:${mass.name}:${mask.name}`, [Number(mass.name.match(/flux(\d+)/)![1]) / 1000])),
  createDataArray: vi.fn(async (spec: { name: string; values: Float64Array; dims: string[] }) => fakeArray(spec.name, Array.from(spec.values), spec.dims)),
  createDataset: vi.fn((spec: { variables: NdDataArray[] }) => ({ attrs: {}, variables: new Map(spec.variables.map(array => [array.name, array])), coords: new Map(), dispose() { disposed.push('dataset:series'); } })),
}));

afterEach(() => { disposed.length = 0; vi.restoreAllMocks(); });

async function settled(state: { status: string }) {
  for (let attempt = 0; attempt < 50 && (state.status === 'loading' || state.status === 'idle'); attempt++) await flushPromises();
  return state.status;
}

it('describes the local rasters as out-of-STAC catalog items next to the STAC flux item', async () => {
  const local = createLocalCatalog();
  expect(local.catalog.itemNodes.map(node => node.origin)).toEqual(['stac', 'local', 'local', 'local']);
  expect(local.flux.href).toContain('jsbach-himmeli-co2.json');
  const area = await local.pixelArea.get();
  expect(area.id).toBe('pixel-area');
  const areaHref = new URL('/data/pixel-area.tif', window.location.href).toString();
  expect(area.dataAssets[0]?.href).toBe(areaHref);
  expect(area.dataAssets[0]?.stac.type).toBe('image/tiff; application=geotiff');
  expect(area.stac.bbox).toEqual([14, 58, 32, 73]);
  expect(area.properties.units).toBe('m2');
  const dataset = await local.maskFinland.data();
  expect([...dataset.variables.keys()]).toEqual([`mask_finland@${areaHref.replace('pixel-area', 'mask-finland')}`]);
  expect(localRasters.map(spec => spec.variable)).toEqual(['pixel_area', 'mask_finland', 'mask_maakunta']);
});

it('computes the masked annual CO2 series once active, registers it as synthetic data and logs it', async () => {
  const log = vi.spyOn(console, 'log').mockImplementation(() => {});
  const requested: string[] = [];
  const datasets: YearDatasets = {
    get: vi.fn(async (year: string) => { requested.push(year); return year === '2017' ? undefined : fakeDataset(`flux${year}`, [0, 0], ['time', 'lat', 'lon']); }),
    dispose: vi.fn(),
  };
  const local = createLocalCatalog();
  const active = ref(false);
  const scope = effectScope();
  const series = scope.run(() => useAnnualCO2Series(local, datasets, active, [2015, 2016, 2017]))!;
  await flushPromises();
  expect(series.state.status).toBe('idle');
  expect(requested).toEqual([]);
  expect(local.catalog.itemNodes.at(-1)).toBe(series.node);
  expect(series.node.origin).toBe('synthetic');

  active.value = true;
  await nextTick();
  expect(await settled(series.state)).toBe('ready');
  expect(requested).toEqual(['2015', '2016', '2017']);
  expect(series.state.values).toEqual([2.015, 2.016, Number.NaN]);
  expect(local.maskMaakunta.dataLoaded).toBe(true);
  expect(log).toHaveBeenCalledWith('Annual net CO2 flux over Finland (Mt a-1)', { 2015: 2.015, 2016: 2.016, 2017: Number.NaN });
  // Intermediate mass and sum arrays are freed per year.
  expect(disposed.filter(name => name.startsWith('mass:'))).toHaveLength(2);
  expect(disposed.filter(name => name.startsWith('sum:'))).toHaveLength(2);

  const feature = await series.node.get();
  expect(feature.properties.units).toBe('Mt a-1');
  expect(feature.properties['observatory:inputs']).toEqual([local.flux.href, local.pixelArea.href, local.maskFinland.href]);
  expect(await series.node.data()).toBe(await series.node.data());

  active.value = false;
  active.value = true;
  await nextTick();
  await flushPromises();
  expect(requested).toHaveLength(3);

  scope.stop();
  await flushPromises();
  expect(disposed.filter(name => name.startsWith('dataset:'))).toEqual(expect.arrayContaining([
    expect.stringContaining('dataset:pixel_area@'), expect.stringContaining('dataset:mask_finland@'), expect.stringContaining('dataset:mask_maakunta@'), 'dataset:series',
  ]));
});

it('reports computation errors with the failing stage', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  const reported = vi.spyOn(console, 'error').mockImplementation(() => {});
  const datasets: YearDatasets = { get: vi.fn(async () => { throw new Error('offline'); }), dispose: vi.fn() };
  const scope = effectScope();
  try {
    const series = scope.run(() => useAnnualCO2Series(createLocalCatalog(), datasets, ref(true), [2015]))!;
    expect(await settled(series.state)).toBe('error');
    expect(series.state.error).toBe('Loading the 2015 flux grid failed: offline');
    const [, error, context] = reported.mock.calls[0]!;
    expect((error as Error).cause).toHaveProperty('message', 'offline');
    expect(context).toMatchObject({ userAgent: expect.any(String), float16Array: expect.any(String) });
  } finally { scope.stop(); }
});

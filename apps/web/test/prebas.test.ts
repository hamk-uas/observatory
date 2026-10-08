import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { parseXlsx, readXlsxDocument, type SpreadsheetWorkbook } from '@observatory/data/xlsx';
import { usePrebasSeries } from '../src/viewer/usePrebasSeries';
import { parsePrebas, prebasClimates, prebasHarvests, prebasRegions, prebasStatistics, prebasSeriesKey } from '../src/viewer/prebas';

const featureState = vi.hoisted(() => ({ missingAreas: false }));
vi.mock('@observatory/data/xlsx', async importOriginal => ({ ...await importOriginal<typeof import('@observatory/data/xlsx')>(), readXlsxDocument: vi.fn() }));
// PREBAS is named by its catalog path and resolved through the shared path resolver.
vi.mock('../src/viewer/resolve-feature-path', () => {
  const resolveCatalogFeature = vi.fn(async () => ({
    href: 'https://data.example/prebas-nbe.json',
    metadataRewrites: [{ message: 'Visible metadata repair' }],
    dataAssets: [{ key: 'data', href: 'https://zenodo.org/records/7850309/files/NBEave.xlsx?download=1' },
      ...featureState.missingAreas ? [] : [{ key: 'areas', href: 'https://example.org/from-stac/areas.xlsx' }]],
    effectiveProperties: { description: 'Published description' },
  }));
  return { resolveCatalogFeature };
});

function prebasFixture() {
  const nbe = prebasClimates.map((climate, c) => ({ name: climate, rows: [
    ['regID', 'region', 'climScen', 'harvScen', 'variable', 'unit', '2015', '2016'],
    ...prebasRegions.flatMap(region => prebasHarvests.flatMap((harvest, h) => prebasStatistics.map(statistic => [
      region === 'FI' ? 'Whole Country' : region, region, climate, harvest, statistic, 'kgCO2eqha-1', 1000 + c * 1000 + h * 100, -2000,
    ]))),
  ] }));
  const areas = [{ name: 'Area_1000ha', rows: [
    ['regID', 'region', 'total area [1000 ha]', 'mineral soil area [1000 ha]', 'drainedOrganic soil area [1000 ha]'],
    ...prebasRegions.map(region => [region === 'FI' ? ' ' : region, region === 'FI' ? 'Whole country' : region, region === 'FI' ? 21113 : region === '01' ? 576 : 100]),
  ] }];
  return { nbe, areas };
}

it('parses all RCP/harvest/region/statistic combinations into annual native series with forest-area-scaled Mt totals', () => {
  const { nbe, areas } = prebasFixture();
  const snapshot = structuredClone(nbe);
  const data = parsePrebas(nbe, areas);
  expect(data.years).toEqual([2015, 2016]);
  expect(data.series.size).toBe(1596);
  const country = data.series.get(prebasSeriesKey('RCP4.5', 'BaseHarv', 'FI'))!;
  expect([...country.values]).toEqual([42.226, -42.226]);
  expect(country.width).toBe(1);
  expect(country.attrs).toMatchObject({ units: 'Mt / year', species: 'CO2eq', native_units: 'kgCO2eqha-1', forest_area_ha: 21113000 });
  expect([...country.axis.values]).toEqual([Date.UTC(2015, 0, 1), Date.UTC(2016, 0, 1)]);
  expect([...country.axis.bounds!.end]).toEqual([Date.UTC(2016, 0, 1), Date.UTC(2017, 0, 1)]);
  const region = data.series.get(prebasSeriesKey('RCP8.5', 'MaxHarv', '01'))!;
  expect(region.values[0]).toBeCloseTo(1.8432);
  expect(region.values[1]).toBe(-1.152);
  expect(data.series.has(prebasSeriesKey('RCP2.6', 'NoHarv', '01', 'q_0.975'))).toBe(true);
  expect(nbe).toEqual(snapshot);
});

it('switches native chart sources with scenarios and regions, caches the workbooks, and closes stale sources', async () => {
  const { nbe, areas } = prebasFixture();
  const load = vi.mocked(readXlsxDocument).mockReset().mockImplementation(async href => href.includes('areas.xlsx') ? areas : nbe);
  const active = ref(false), region = ref('FI'), scope = effectScope();
  const client = { computed: vi.fn(), close: vi.fn() };
  const state = scope.run(() => usePrebasSeries(active, region, ref('PREBAS NBE'), client))!;
  try {
    expect(load).not.toHaveBeenCalled();
    active.value = true;
    await vi.waitFor(() => expect(state.charts.value).toHaveLength(1));
    expect(state.climate.value).toBe('RCP4.5');
    expect(state.harvest.value).toBe('BaseHarv');
    expect(state.bounds.value).toEqual([Date.UTC(2015, 0, 1), Date.UTC(2017, 0, 1)]);
    expect(client.computed.mock.calls.at(-1)?.[2].values[0]).toBe(42.226);
    expect(state.warnings.value).toContain('Visible metadata repair');
    expect(state.warnings.value.some(warning => warning.includes('CORS'))).toBe(true);
    expect(load).toHaveBeenCalledWith('https://example.org/from-stac/areas.xlsx', expect.objectContaining({ signal: expect.any(AbortSignal) }));
    state.climate.value = 'RCP8.5'; state.harvest.value = 'MaxHarv'; region.value = '01';
    expect(client.computed.mock.calls.at(-1)?.[0]).toBe('prebas:RCP8.5:MaxHarv:01:mean');
    expect(client.computed.mock.calls.at(-1)?.[2].values[0]).toBeCloseTo(1.8432);
    expect(client.close).toHaveBeenCalledWith('prebas:RCP4.5:BaseHarv:FI:mean');
    expect(load).toHaveBeenCalledTimes(2);
    active.value = false;
    await nextTick();
    expect(state.charts.value).toEqual([]);
    expect(client.close).toHaveBeenCalledWith('prebas:RCP8.5:MaxHarv:01:mean');
    active.value = true;
    await nextTick();
    expect(state.charts.value).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(2);
  } finally { scope.stop(); }
});

it('reports missing STAC forest-area assets without using a hardcoded fallback', async () => {
  featureState.missingAreas = true;
  const load = vi.mocked(readXlsxDocument).mockReset();
  const scope = effectScope();
  const state = scope.run(() => usePrebasSeries(ref(true), ref('FI'), ref('PREBAS'), { computed: vi.fn(), close: vi.fn() }))!;
  try {
    await vi.waitFor(() => expect(state.error.value).toBe('PREBAS NBE has no forest-area asset in its STAC metadata'));
    expect(load).not.toHaveBeenCalled();
    expect(state.charts.value).toEqual([]);
  } finally { scope.stop(); featureState.missingAreas = false; }
});

it('surfaces load failures and permits a clean retry without displaying stale charts', async () => {
  const load = vi.mocked(readXlsxDocument).mockReset().mockRejectedValue(new Error('Workbook unavailable'));
  const active = ref(true), scope = effectScope();
  const state = scope.run(() => usePrebasSeries(active, ref('FI'), ref('PREBAS'), { computed: vi.fn(), close: vi.fn() }))!;
  try {
    await vi.waitFor(() => expect(state.error.value).toBe('Workbook unavailable'));
    expect(state.loading.value).toBe(false);
    expect(state.charts.value).toEqual([]);
    active.value = false; await nextTick();
    const { nbe, areas } = prebasFixture();
    load.mockImplementation(async href => href.includes('areas.xlsx') ? areas : nbe);
    active.value = true;
    await vi.waitFor(() => expect(state.charts.value).toHaveLength(1));
    expect(state.error.value).toBe('');
  } finally { scope.stop(); }
});

it('does not install workbook results after the method is disabled', async () => {
  const pending = Promise.withResolvers<SpreadsheetWorkbook>();
  const load = vi.mocked(readXlsxDocument).mockReset().mockReturnValue(pending.promise);
  const active = ref(true), scope = effectScope();
  const client = { computed: vi.fn(), close: vi.fn() };
  const state = scope.run(() => usePrebasSeries(active, ref('FI'), ref('PREBAS'), client))!;
  try {
    await vi.waitFor(() => expect(load).toHaveBeenCalledTimes(2));
    active.value = false; await nextTick();
    expect(load.mock.calls[0]![1]?.signal?.aborted).toBe(true);
    pending.resolve([]);
    await nextTick(); await nextTick();
    expect(state.charts.value).toEqual([]);
    expect(client.computed).not.toHaveBeenCalled();
    expect(state.error.value).toBe('');
  } finally { pending.resolve([]); scope.stop(); }
});

describe('PREBAS input validation', () => {
  it.each([
    ['duplicate series', (nbe: ReturnType<typeof prebasFixture>['nbe']) => nbe[0]!.rows.push(nbe[0]!.rows[1]!), /Duplicate PREBAS/],
    ['missing series', (nbe: ReturnType<typeof prebasFixture>['nbe']) => nbe[0]!.rows.pop(), /Incomplete PREBAS/],
    ['unknown unit', (nbe: ReturnType<typeof prebasFixture>['nbe']) => { nbe[0]!.rows[1]![5] = 'gC'; }, /units/],
    ['wrong climate', (nbe: ReturnType<typeof prebasFixture>['nbe']) => { nbe[0]!.rows[1]![2] = 'RCP8.5'; }, /scenario/],
    ['unknown region', (nbe: ReturnType<typeof prebasFixture>['nbe']) => { nbe[0]!.rows[1]![0] = '21'; }, /regID/],
    ['missing value', (nbe: ReturnType<typeof prebasFixture>['nbe']) => { nbe[0]!.rows[1]![6] = ''; }, /non-numeric/],
    ['inconsistent year', (nbe: ReturnType<typeof prebasFixture>['nbe']) => { nbe[0]!.rows[0]![6] = '2014'; }, /years/],
  ])('rejects %s rather than silently drawing a different quantity', (_name, mutate, expected) => {
    const { nbe, areas } = prebasFixture();
    mutate(nbe);
    expect(() => parsePrebas(nbe, areas)).toThrow(expected);
  });
  it('requires every climate sheet and regional forest area', () => {
    const { nbe, areas } = prebasFixture();
    expect(() => parsePrebas(nbe.slice(1), areas)).toThrow(/three/);
    areas[0]!.rows.pop();
    expect(() => parsePrebas(nbe, areas)).toThrow(/forest-area coverage/);
  });
});

it.runIf(!!process.env.PREBAS_WORKBOOK_DIR)('decodes the published workbooks end-to-end', async () => {
  const read = async (name: string): Promise<SpreadsheetWorkbook> => {
    const bytes = await readFile(join(process.env.PREBAS_WORKBOOK_DIR!, name));
    const buffer = new ArrayBuffer(bytes.byteLength);
    new Uint8Array(buffer).set(bytes);
    return parseXlsx(buffer);
  };
  const [nbe, areas] = await Promise.all([read('prebas-nbe.xlsx'), read('prebas-areas.xlsx')]);
  const data = parsePrebas(nbe, areas);
  expect(data.years).toEqual(Array.from({ length: 36 }, (_, i) => i + 2015));
  expect(data.series.size).toBe(1596);
  for (const series of data.series.values()) {
    expect(series.values).toHaveLength(36);
    expect([...series.values].every(Number.isFinite)).toBe(true);
  }
  const raw = nbe.find(sheet => sheet.name === 'RCP4.5')!.rows.find(row => row[0] === 'Whole Country' && row[3] === 'BaseHarv' && row[4] === 'mean')!;
  const national = data.series.get(prebasSeriesKey('RCP4.5', 'BaseHarv', 'FI'))!;
  expect(national.values[0]).toBe(Number(raw[6]) * 21113000 / 1e9);
  expect(national.values[35]).toBe(Number(raw[41]) * 21113000 / 1e9);
});

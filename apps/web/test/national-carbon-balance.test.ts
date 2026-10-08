import { effectScope, nextTick, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createTimeAxis } from '@observatory/data/temporal';
import { geographicCellArea } from '@observatory/data';
import { registerBuiltinGeometry } from '@observatory/map-viewer/viewer/geometry';
import { validateLayerGraph } from '@observatory/map-viewer/viewer/layers';
import { SpatialComputation } from '@observatory/map-viewer/viewer/spatial-computation.ts';
import type { NetCDFFrame, NetCDFSource } from '@observatory/map-viewer/viewer/netcdf-source.ts';
import { useLayerViewer } from '@observatory/map-viewer/viewer/useLayerViewer';
import { carbonBalanceFeature, cifFlexpartFeature, nationalCarbonBalanceLayers, rfMipFeature, useNationalCarbonBalance, type NationalMethod } from '../src/viewer/useNationalCarbonBalance';
import { co2MolesToMegatonnes } from '../src/viewer/unit-conversion-presets';
import { resolveCatalogFeature } from '../src/viewer/resolve-feature-path';

const titles = { 'jsbach-himmeli-co2': 'National balance', 'rf-mip-oco2': 'Random forest balance', 'cif-flexpart-co2': 'CIF-FLEXPART: {region}', 'prebas-nbe': 'PREBAS NBE: {region}' };

// National sources are named by catalog path and resolved through the shared path resolver.
vi.mock('../src/viewer/resolve-feature-path', () => ({
  resolveCatalogFeature: vi.fn(async (path: readonly string[]) => ({ id: path.at(-1), href: `https://data.example/${path.join('/')}.json` })),
}));
const hrefOf = (source: { path: readonly string[] }) => `https://data.example/${source.path.join('/')}.json`;
const resolved = (source: { id: string; path: readonly string[] }) => ({ id: source.id, href: hrefOf(source), catalogPath: source.path, feature: expect.objectContaining({ href: hrefOf(source) }) });

vi.mock('../src/viewer/usePrebasSeries', async () => {
  const { ref } = await import('vue');
  return { usePrebasSeries: () => ({ climate: ref('RCP4.5'), harvest: ref('BaseHarv'), bounds: ref([0, 1]),
    charts: ref([]), error: ref(''), loading: ref(false), warnings: ref([]) }) };
});

vi.mock('@observatory/map-viewer/viewer/useLayerViewer', async () => {
  const { ref } = await import('vue');
  return { useLayerViewer: vi.fn(() => ({
    rasterLayers: ref([]), mapTime: ref(), sessions: ref([]), rasterErrors: ref({}), computationErrors: ref({}),
    geometries: ref({}), invalidComputationInputs: ref([]), rasterLoading: ref(false), geometryLoading: ref(false),
    computationLoading: ref([]), colorMaximum: {}, colorMinimum: {}, colorDefaults: {},
    mapRecords: ref([]), charts: ref([]), timeBounds: ref([0, 1]), timeRange: ref([0, 1]),
  })) };
});

it('keeps PREBAS regional geometries but disables unavailable Aland, restoring it for other methods', async () => {
  const method = ref<NationalMethod>('jsbach-himmeli-co2'), scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(method, ref('2024-01-01'), titles))!;
  try {
    viewer.region.value = '21';
    expect(viewer.region.value).toBe('21');
    method.value = 'prebas-nbe';
    await nextTick();
    expect(viewer.region.value).toBe('FI');
    expect(viewer.regionOptions.value.find(option => option.value === '21')?.disabled).toBe(true);
    viewer.selectRegion(['region-21']);
    expect(viewer.region.value).toBe('FI');
    viewer.region.value = '21';
    expect(viewer.region.value).toBe('FI');
    viewer.selectRegion(['region-01']);
    expect(viewer.region.value).toBe('01');
    // PREBAS NBE national totals cover mainland Finland: its Finland layer excludes Åland.
    const prebasLayers = vi.mocked(useLayerViewer).mock.calls.at(-1)![1]();
    expect(prebasLayers.find(layer => layer.id === 'finland')).toEqual({ id: 'finland', geometry: 'builtin(finland_mainland)' });
    expect(prebasLayers.find(layer => layer.id === 'region-21')).toBeDefined();
    viewer.region.value = 'FI';
    expect(viewer.chartTitle.value).toBe('PREBAS NBE: Mainland Finland');
    viewer.region.value = '01';
    const result = vi.mocked(useLayerViewer).mock.results.at(-1)!;
    result.value.mapRecords.value = [{ key: 'region-21', record: {} }];
    expect(viewer.mapRecords.value[0]).toMatchObject({ selectable: false, label: 'Åland' });
    method.value = 'jsbach-himmeli-co2';
    expect(viewer.mapRecords.value[0]).toMatchObject({ selectable: true, label: 'Åland' });
    viewer.region.value = '21';
    expect(viewer.region.value).toBe('21');
  } finally { scope.stop(); }
});

it('gates the graph by the selected method and shares visibility, dates, errors and retry with the library', async () => {
  const method = ref<NationalMethod | undefined>(), date = ref('2024-01-01T00:00:00.000Z');
  const scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(method, date, titles))!;
  const [features, layers, , , hidden] = vi.mocked(useLayerViewer).mock.calls.at(-1)!;
  try {
    expect(features()).toEqual([]);
    expect(layers()).toEqual([{ id: 'finland', geometry: 'builtin(finland_administrative)' }]);
    method.value = 'jsbach-himmeli-co2';
    await flushPromises();
    expect(features()).toEqual([resolved(carbonBalanceFeature)]);
    expect(vi.mocked(resolveCatalogFeature)).toHaveBeenLastCalledWith(['ecosystem-modelling', 'jsbach-himmeli-co2', 'jsbach-himmeli-co2-flux']);
    expect(layers()).toHaveLength(26);
    expect(viewer.regionOptions.value).toHaveLength(20);
    viewer.region.value = '01';
    expect(layers().find(layer => layer.id === 'masked')).toMatchObject({ compute: { geometry: 'region-01' } });
    viewer.selectRegion(['finland']);
    expect(viewer.region.value).toBe('FI');
    expect(hidden!()).toEqual(['masked', 'area', 'weighted', 'total']);
    const asset = (year: number) => ({ key: String(year), href: `https://example.org/${year}.nc`, metadata: {}, start: Date.UTC(year, 0, 1), end: Date.UTC(year + 1, 0, 1) });
    const client = { open: async () => ({ variables: [], coords: [] }), chunk: async () => { throw new Error('Unexpected chunk read'); }, dispose() {} };
    const source: NetCDFSource = {
      groups: [
        { id: 'hourly', label: 'Hourly', variables: [{ name: 'hourly::CO2_flux_net' }], assets: [asset(1999)] },
        { id: 'yearly', label: 'Yearly', variables: [{ name: 'yearly::CO2_flux_net' }], assets: [asset(2015), asset(2024)] },
      ],
      variables: [{ name: 'yearly::CO2_flux_net' }], client, open: client.open, rewrittenAssets: {}, rewrites: [],
      compatibility: false, resolveSelection: value => value, frame: async () => undefined,
    };
    viewer.rasterLayers.value = [{ id: 'flux', featureId: 'jsbach', variable: 'yearly::CO2_flux_net', source, sourceTitle: 'Flux', bbox: undefined }];
    await nextTick();
    expect(viewer.years.value).toEqual([2015, 2024]);
    expect(viewer.mapTime.value).toBe(Date.UTC(2024, 0, 1));
    date.value = '2015-01-01T00:00:00.000Z';
    await nextTick();
    expect(viewer.mapTime.value).toBe(Date.UTC(2015, 0, 1));
    date.value = '2015-11-01T00:00:00.000Z';
    await nextTick();
    expect(date.value).toBe('2015-01-01T00:00:00.000Z');
    date.value = '1990-01-01T00:00:00.000Z';
    await nextTick();
    expect(date.value).toBe('2024-01-01T00:00:00.000Z');
    viewer.computationErrors.value = { mass: 'Conversion failed' };
    viewer.rasterErrors.value = { flux: 'Read failed' };
    expect(viewer.errors.value).toEqual(['Read failed', 'Conversion failed']);
    const retry = viewer.retry();
    expect(features()).toEqual([]);
    expect(layers()).toEqual([]);
    await retry;
    await flushPromises();
    expect(features()).toEqual([resolved(carbonBalanceFeature)]);
    expect(layers()).toHaveLength(26);
    method.value = undefined;
    await nextTick();
    expect(features()).toEqual([]);
    expect(layers()).toHaveLength(1);
  } finally { scope.stop(); }
});

it('snaps continuous CIF-FLEXPART slider timestamps to the nearest available month', async () => {
  const date = ref('2024-01-01T00:00:00.000Z'), scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(ref('cif-flexpart-co2'), date, titles))!;
  const times = Array.from({ length: 12 }, (_, month) => Date.UTC(2024, month, 1));
  const variable = 'monthly::Optimized_CO2_flux';
  const client = { open: async () => ({ variables: [], coords: [] }), chunk: async () => { throw new Error('Unexpected chunk read'); }, dispose() {} };
  const source: NetCDFSource = {
    groups: [{ id: 'monthly', label: 'Monthly', variables: [{ name: variable }], assets: [{
      key: '2024', href: 'https://example.org/2024.nc', metadata: {}, start: times[0]!, end: Date.UTC(2025, 0, 1), times,
    }] }],
    variables: [{ name: variable }], client, open: client.open, rewrittenAssets: {}, rewrites: [],
    compatibility: false, resolveSelection: value => value, frame: async () => undefined,
  };
  try {
    viewer.rasterLayers.value = [{ id: 'flux', featureId: 'cif', variable, source, sourceTitle: 'CIF', bbox: undefined }];
    await nextTick();
    const cases = [
      [Date.UTC(2024, 2, 8, 12, 30, 45, 123), times[2]!],
      [Date.UTC(2024, 2, 28), times[3]!],
      [Date.UTC(2024, 7, 10), times[7]!],
      [Date.UTC(2024, 1, 10), times[1]!],
      [Date.UTC(2024, 1, 25), times[2]!],
      [times[5]!, times[5]!],
      [Date.UTC(2023, 11, 1), times[0]!],
      [Date.UTC(2025, 0, 1), times[11]!],
    ];
    for (const [input, expected] of cases) {
      date.value = new Date(input!).toISOString();
      await nextTick();
      expect(date.value).toBe(new Date(expected!).toISOString());
      expect(viewer.mapTime.value).toBe(expected);
    }
    expect(viewer.mapTimes.value).toEqual(times);
  } finally { scope.stop(); }
});

it('keeps region controls available without model data, with localized titles and country-wide fitting', () => {
  const method = ref<NationalMethod | undefined>(), scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(method, ref('2024-01-01'), { ...titles, 'jsbach-himmeli-co2': 'Balance: {region}' }, ref(true)))!;
  const [features, layers] = vi.mocked(useLayerViewer).mock.calls.at(-1)!;
  try {
    expect(layers()).toHaveLength(20);
    expect(features()).toEqual([]);
    viewer.selectRegion(['region-01']);
    expect(viewer.region.value).toBe('01');
    expect(viewer.chartTitle.value).toBe('Balance: Uusimaa');
    viewer.selectRegion([]);
    expect(viewer.region.value).toBe('01');
    method.value = 'jsbach-himmeli-co2';
    expect(layers().at(-1)).toMatchObject({ name: 'Balance: Uusimaa' });
    expect(layers().find(layer => layer.id === 'masked')).toMatchObject({ compute: { geometry: 'region-01' } });
    expect(() => nationalCarbonBalanceLayers('Invalid', 'XX')).toThrow('Unknown carbon balance region');
  } finally { scope.stop(); }
});

it('labels only the selected region (Finland or an administrative region), hiding other region and model labels', () => {
  const scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(ref('jsbach-himmeli-co2'), ref('2024-01-01'), titles))!;
  try {
    const result = vi.mocked(useLayerViewer).mock.results.at(-1)!;
    if (result.type !== 'return') throw new Error('Expected the layer viewer');
    result.value.mapRecords.value = ['finland', 'region-01', 'flux', 'mass'].map((key, order) => ({
      key, record: {}, order, labelOrder: order, label: 'Source title', raster: false, colorKey: key,
    }));
    // Only the selected region is labelled.
    expect(viewer.mapRecords.value.find(record => record.key === 'finland')!.hideLabel).toBeFalsy();
    expect(viewer.mapRecords.value.find(record => record.key === 'region-01')).toMatchObject({ label: 'Uusimaa', hideLabel: true });
    viewer.region.value = '01';
    expect(viewer.mapRecords.value.find(record => record.key === 'finland')).toMatchObject({ label: 'Finland', hideLabel: true });
    expect(viewer.mapRecords.value.find(record => record.key === 'region-01')!.hideLabel).toBeFalsy();
    viewer.region.value = 'FI';
    expect(viewer.mapRecords.value.find(record => record.key === 'finland')!.hideLabel).toBeFalsy();
    expect(viewer.mapRecords.value.find(record => record.key === 'region-01')).toMatchObject({ label: 'Uusimaa', hideLabel: true });
    expect(viewer.mapRecords.value.find(record => record.key === 'flux')).toMatchObject({ hideLabel: true });
    expect(viewer.mapRecords.value.find(record => record.key === 'mass')).toMatchObject({ hideLabel: true });
    expect(viewer.mapRecords.value.at(-1)!.key).toBe('finland');
  } finally { scope.stop(); }
});

it('uses the Random Forest national series without a raster, locks the region to Finland and corrects only the known-bad unit', async () => {
  const method = ref<NationalMethod | undefined>('jsbach-himmeli-co2'), scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(method, ref('2024-01-01'), titles, ref(true)))!;
  const [features, layers] = vi.mocked(useLayerViewer).mock.calls.at(-1)!;
  const chart = (unit: unknown, key = 'unit') => [{ id: 'layer:rf', title: 'predicted_flux', layers: [{ id: 'rf', featureId: 'rfmip', variable: 'predicted_flux',
    definition: { name: 'predicted_flux', metadata: { [key]: unit, description: 'column' } }, sourceTitle: 'rf-mip-yearly', source: 'feature-1', order: 1 }] }];
  try {
    viewer.region.value = '01';
    expect(viewer.regionOptions.value).toHaveLength(20);
    expect(viewer.nationalOnly.value).toBe(false);

    method.value = 'rf-mip-oco2';
    expect(viewer.region.value).toBe('FI');
    expect(viewer.nationalOnly.value).toBe(true);
    expect(viewer.regionOptions.value.map(option => option.value)).toEqual(['FI']);
    viewer.region.value = '19';
    viewer.selectRegion(['region-19']);
    expect(viewer.region.value).toBe('FI');
    await flushPromises();
    expect(features()).toEqual([resolved(rfMipFeature)]);
    // The Random Forest totals exclude Åland, so Finland is the mainland boundary.
    expect(layers()).toEqual([{ id: 'finland', geometry: 'builtin(finland_mainland)' },
      { id: 'rf', featureId: 'rfmip', variable: 'predicted_flux', hideFootprint: true }]);
    expect(viewer.regionOptions.value[0]).toMatchObject({ value: 'FI', title: 'Mainland Finland', definition: 'builtin(finland_mainland)' });
    expect(viewer.chartTitle.value).toBe('Random forest balance');

    const sessions = vi.mocked(useLayerViewer).mock.results.at(-1)!.value;
    sessions.charts.value = chart('MtCO2  /  day');
    expect(viewer.charts.value[0]!.layers[0]).toMatchObject({ sourceTitle: 'Random forest balance', variable: 'predicted_flux',
      definition: { name: 'Random forest balance', metadata: { unit: 'Mt / year', description: 'column' } } });
    expect(viewer.warnings.value).toHaveLength(1);
    expect(viewer.warnings.value[0]).toContain('Source STAC and data values have NOT been changed');

    sessions.charts.value = chart('Mt / year', 'units');
    expect(viewer.charts.value[0]!.layers[0]!.definition.metadata).toMatchObject({ units: 'Mt / year' });
    expect(viewer.warnings.value).toEqual([]);
    sessions.charts.value = chart('MtCO2 / year');
    expect(viewer.charts.value[0]!.layers[0]!.definition.metadata).toMatchObject({ unit: 'MtCO2 / year' });
    expect(viewer.warnings.value).toEqual([]);

    method.value = 'jsbach-himmeli-co2';
    expect(viewer.region.value).toBe('FI');
    expect(viewer.regionOptions.value).toHaveLength(20);
    viewer.region.value = '19';
    expect(viewer.region.value).toBe('19');
    method.value = 'rf-mip-oco2';
    method.value = 'jsbach-himmeli-co2';
    expect(viewer.region.value).toBe('FI');
    await flushPromises();
    expect(features()).toEqual([resolved(carbonBalanceFeature)]);
  } finally { scope.stop(); }
});

it.each(['rf-mip-oco2', 'cif-flexpart-co2'] as const)('shows %s full period after a switch without using the previous method bounds', async selectedMethod => {
  const method = ref<NationalMethod | undefined>('jsbach-himmeli-co2'), scope = effectScope();
  scope.run(() => useNationalCarbonBalance(method, ref('2024-01-01'), titles))!;
  const viewer = vi.mocked(useLayerViewer).mock.results.at(-1)!.value;
  const jsbach: [number, number] = [Date.UTC(2015, 0, 1), Date.UTC(2027, 0, 1)], rf: [number, number] = [Date.UTC(2019, 0, 1), Date.UTC(2026, 0, 1)];
  const session = (bounds: [number, number]) => ({ href: hrefOf(selectedMethod === 'rf-mip-oco2' ? rfMipFeature : cifFlexpartFeature), state: { timeBounds: bounds } });
  try {
    viewer.sessions.value = [{ href: hrefOf(carbonBalanceFeature), state: { timeBounds: jsbach } }];
    viewer.timeBounds.value = jsbach;
    viewer.timeRange.value = [Date.UTC(2020, 0, 1), Date.UTC(2022, 0, 1)];
    viewer.colorMaximum.flux = 15;
    viewer.colorMinimum.flux = -15;
    viewer.colorDefaults.flux = { maximum: 15 };
    await nextTick();
    expect(viewer.timeRange.value).toEqual([Date.UTC(2020, 0, 1), Date.UTC(2022, 0, 1)]);

    method.value = selectedMethod;
    await flushPromises();
    expect(viewer.colorMaximum).toEqual({});
    expect(viewer.colorMinimum).toEqual({});
    // The next raster method computes its own default scale.
    expect(viewer.colorDefaults).toEqual({});
    expect(viewer.timeRange.value).toEqual([Date.UTC(2020, 0, 1), Date.UTC(2022, 0, 1)]);
    viewer.sessions.value = [session([0, 1])];
    viewer.timeBounds.value = [0, 1];
    await nextTick();
    viewer.sessions.value = [session(rf)];
    viewer.timeBounds.value = rf;
    await nextTick();
    expect(viewer.timeRange.value).toEqual(rf);

    viewer.timeRange.value = [Date.UTC(2021, 0, 1), Date.UTC(2023, 0, 1)];
    method.value = 'jsbach-himmeli-co2';
    await flushPromises();
    expect(viewer.timeRange.value).toEqual([Date.UTC(2021, 0, 1), Date.UTC(2023, 0, 1)]);
    viewer.sessions.value = [];
    viewer.timeBounds.value = [0, 1];
    await nextTick();
    viewer.sessions.value = [{ href: hrefOf(carbonBalanceFeature), state: { timeBounds: jsbach } }];
    viewer.timeBounds.value = jsbach;
    await nextTick();
    expect(viewer.timeRange.value).toEqual(jsbach);

    viewer.timeRange.value = [Date.UTC(2018, 0, 1), Date.UTC(2020, 0, 1)];
    viewer.timeBounds.value = [...jsbach];
    await nextTick();
    expect(viewer.timeRange.value).toEqual([Date.UTC(2018, 0, 1), Date.UTC(2020, 0, 1)]);
  } finally { scope.stop(); }
});

it('uses CIF-FLEXPART regional reductions with monthly integration and preserves source descriptions', async () => {
  const scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(ref('cif-flexpart-co2'), ref('2024-01-01'), titles))!;
  const [features, layers, , , , transforms] = vi.mocked(useLayerViewer).mock.calls.at(-1)!;
  try {
    await flushPromises();
    expect(features()).toEqual([resolved(cifFlexpartFeature)]);
    expect(viewer.nationalOnly.value).toBe(false);
    viewer.region.value = '01';
    expect(viewer.chartTitle.value).toBe('CIF-FLEXPART: Uusimaa');
    validateLayerGraph(layers());
    expect(layers()).toContainEqual({ id: 'flux', featureId: 'cif', variable: 'monthly::Optimized_CO2_flux', hideFootprint: true });
    expect(layers().find(layer => layer.id === 'masked')).toMatchObject({ compute: { geometry: 'region-01' } });
    expect(transforms!().mass).toBeTypeOf('function');
    const source = vi.mocked(useLayerViewer).mock.results.at(-1)!.value;
    source.charts.value = [{ id: 'mass', layers: [{ id: 'mass', descriptions: [{ text: 'Total posterior flux from CIF-FLEXPART inversion' }] }] }];
    expect(viewer.charts.value[0]!.layers[0]!.descriptions).toEqual([{ text: 'Total posterior flux from CIF-FLEXPART inversion' }]);
  } finally { scope.stop(); }
});

it('lazily evaluates the national graph with ellipsoidal areas, the geometry mask, nominal dates and the shared CO2 conversion', async () => {
  const graph = nationalCarbonBalanceLayers('National balance');
  validateLayerGraph(graph);
  expect(graph.at(-1)).toMatchObject({ compute: { kind: 'convert', ...co2MolesToMegatonnes } });
  registerBuiltinGeometry('finland_administrative', { load: () => ({ type: 'Polygon', coordinates: [
    [[23.5, 59.5], [24.5, 59.5], [24.5, 61.5], [23.5, 61.5], [23.5, 59.5]],
  ] }) });
  registerBuiltinGeometry('finland_regions', { selector: { label: 'Region', options: [{ value: '01', title: 'Uusimaa' }] },
    load: () => ({ type: 'Polygon', coordinates: [[[24.5, 59.5], [25.5, 59.5], [25.5, 61.5], [24.5, 61.5], [24.5, 59.5]]] }) });
  const nominalValues = Float64Array.from([Date.UTC(2015, 0, 1), Date.UTC(2016, 0, 1)]);
  const axis = createTimeAxis(nominalValues, { integration: { start: {}, end: { years: 1 } } });
  const variable = { name: 'CO2_flux_net', dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 1, 2], nativeChunks: true, attrs: { units: 'mol m-2 year-1' } };
  const info = { variables: [variable], coords: [
    { name: 'time', dim: 'time', ...axis, nominalValues, attrs: { axis: 'T' } },
    { name: 'lat', dim: 'lat', values: Float64Array.from([60, 61]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: Float64Array.from([24, 25]), attrs: { units: 'degrees_E' } },
  ] };
  const chunks = [[1, 99], [2, 99], [-1, 99], [NaN, 99]];
  const client = {
    open: vi.fn(async () => info), dispose: vi.fn(),
    chunk: vi.fn(async (_href: string, _name: string, indices: number[]) => ({
      values: Float64Array.from(chunks[indices[0]! * 2 + indices[1]!]!), shape: [1, 1, 2], origin: [indices[0]!, indices[1]!, 0],
    })),
  };
  const asset = { key: 'opaque-key', href: 'https://example.org/flux.nc', start: Date.UTC(2015, 0, 1), end: Date.UTC(2017, 0, 1), metadata: {}, timeAxis: axis };
  const frame: NetCDFFrame = { asset, info, variable, axes: { x: 2, y: 1, time: 0 }, times: [...axis.values], timeAxis: { ...axis, nominalValues }, timeIndex: 0, client };
  const variables = [{ name: 'yearly::CO2_flux_net', metadata: { 'viewer:time-dependent': true } }];
  const source: NetCDFSource = { groups: [{ id: 'yearly', label: 'Yearly', variables, assets: [asset] }], variables, client,
    open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: value => value, frame: async () => frame };
  const runtime = new SpatialComputation(graph, new Map([['flux', { source, variable: variables[0]!.name, sourceTitle: 'Flux' }]]));
  try {
    expect(client.chunk).not.toHaveBeenCalled();
    const area = await runtime.frame('area', asset.start);
    expect(area.variable.shape).toEqual([1, 2, 2]);
    expect(client.chunk).not.toHaveBeenCalled();
    const results = [];
    for await (const part of runtime.series('mass', [asset.start, asset.end], new AbortController().signal)) results.push(part);
    const values = results.flatMap(part => [...part.values]);
    const south = geographicCellArea(23.5, 59.5, 24.5, 60.5);
    const north = geographicCellArea(23.5, 60.5, 24.5, 61.5);
    const factor = Number(co2MolesToMegatonnes.toValue);
    expect(values).toHaveLength(2);
    expect(values[0]! / ((south + 2 * north) * factor)).toBeCloseTo(1, 12);
    expect(values[1]! / (-south * factor)).toBeCloseTo(1, 12);
    expect(results.flatMap(part => [...part.axis.nominalValues!])).toEqual([...nominalValues]);
    expect(results.every(part => part.attrs.units === 'Mt year^-1')).toBe(true);
    expect(client.chunk).toHaveBeenCalledTimes(4);
    const regional = new SpatialComputation(nationalCarbonBalanceLayers('Uusimaa', '01'),
      new Map([['flux', { source, variable: variables[0]!.name, sourceTitle: 'Flux' }]]));
    try {
      const regionalValues = [];
      for await (const part of regional.series('mass', [asset.start, asset.end], new AbortController().signal)) regionalValues.push(...part.values);
      expect(regionalValues).toHaveLength(2);
      regionalValues.forEach(value => expect(value / ((south + north) * 99 * factor)).toBeCloseTo(1, 12));
    } finally { regional.dispose(); }
    const controller = new AbortController();
    controller.abort();
    await expect(runtime.series('mass', [asset.start, asset.end], controller.signal).next()).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.chunk).toHaveBeenCalledTimes(8);
  } finally { runtime.dispose(); }
});

it('reports a catalog path that does not resolve and resolves it again on retry', async () => {
  vi.mocked(resolveCatalogFeature).mockRejectedValueOnce(new Error('Unknown catalog ID: inverse-modelling.cif-flexpart-co2'));
  const scope = effectScope();
  const viewer = scope.run(() => useNationalCarbonBalance(ref('cif-flexpart-co2'), ref('2024-01-01'), titles))!;
  const [features] = vi.mocked(useLayerViewer).mock.calls.at(-1)!;
  try {
    await flushPromises();
    expect(features()).toEqual([]);
    expect(viewer.errors.value).toEqual(['Unknown catalog ID: inverse-modelling.cif-flexpart-co2']);
    await viewer.retry();
    await flushPromises();
    expect(viewer.errors.value).toEqual([]);
    expect(features()).toEqual([resolved(cifFlexpartFeature)]);
  } finally { scope.stop(); }
});

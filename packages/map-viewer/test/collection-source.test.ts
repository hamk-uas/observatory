import { afterEach, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { DataCollection, DataFeature, DataItemNode, STACCollection, STACFeature } from '@observatory/data';
import { asViewerFeature, createFeatureSource, hasViewerAssets } from '../src/viewer/feature-source';
import { CollectionRasterFeature, inspectCollectionRasters } from '../src/viewer/collection-source';
import { useLayerViewer } from '../src/viewer/useLayerViewer';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import type { ViewerLayer } from '../src/viewer/layers';

afterEach(() => vi.restoreAllMocks());
const key = 'luke_carbon_stock_at_paituli_tiff';
const selection = `${key}::band_1`;
function fixture() {
  const collection = new DataCollection(new STACCollection({
    id: 'luke_carbon_stock_at_paituli', type: 'Collection', sourceHref: 'https://example.org/collection.json',
    title: 'Tree carbon stock', links: [{ rel: 'items', href: 'https://example.org/items', type: 'application/geo+json' }],
    extent: { spatial: { bbox: [[19, 59, 32, 70]] }, temporal: { interval: [['2017-01-01T00:00:00Z', '2017-12-31T00:00:00Z']] } },
  }));
  const item = (id: string) => new DataFeature(new STACFeature({ type: 'Feature', id, sourceHref: `https://example.org/${id}.json`,
    collection: collection.id, properties: { datetime: '2017-01-01T00:00:00Z', start_datetime: '2017-01-01T00:00:00Z', end_datetime: '2017-12-31T00:00:00Z' },
    assets: { [key]: { href: `https://www.nic.funet.fi/${id}.tif`, type: 'image/tiff; application=geotiff', roles: ['data'] },
      luke_carbon_stock_at_roihu_tiff: { href: '/dataset/private.tif', type: 'image/tiff', roles: ['data'] } } }));
  const node = (id: string) => new DataItemNode({ rel: 'item', href: `https://example.org/${id}.json` }, undefined, {}, { feature: async () => item(id) });
  const pages = vi.spyOn(collection, 'loadItemsPage').mockImplementation(async href => href?.endsWith('page=2')
    ? { nodes: [node('south')] } : { nodes: [node('north')], next: 'https://example.org/items?page=2' });
  const info = (south: boolean): NetCDFInfo => ({
    projection: 'EPSG:3067', coords: [
      { name: 'x', dim: 'x', values: new Float64Array([500008, 500024]), attrs: { axis: 'X', units: 'm' } },
      { name: 'y', dim: 'y', values: new Float64Array(south ? [6999960, 6999944] : [6999992, 6999976]), attrs: { axis: 'Y', units: 'm' } },
    // Like the published Paituli COGs, the bands declare no units of their own.
    ], variables: [{ name: 'band_1', dims: ['y', 'x'], shape: [2, 2], chunks: [2, 2], nativeChunks: true, attrs: {} }],
  });
  const client = { open: vi.fn(async (href: string) => info(href.includes('south'))), dispose: vi.fn(),
    chunk: vi.fn(async (href: string, _variable: string, _indices: number[], _level?: number) => ({ values: new Float64Array(href.includes('south') ? [5, 6, 7, 8] : [1, 2, 3, 4]), shape: [2, 2], origin: [0, 0] })) };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const feature = asViewerFeature(collection)!;
  if (!(feature instanceof CollectionRasterFeature)) throw new Error('Missing collection adapter');
  return { collection, feature, client, pages, info };
}

it('discovers one collection variable, follows pages, preserves STAC, and reads across Item superchunks', async () => {
  const { collection, feature, client, pages } = fixture();
  const before = JSON.stringify(collection.stac.raw);
  expect(hasViewerAssets(feature)).toBe(true);
  const source = await inspectCollectionRasters(feature, href => href.replace('www.nic.funet.fi', 'proxy.example.org'), client, vi.fn(), new AbortController().signal);
  expect(pages).toHaveBeenCalledTimes(2);
  expect(source.variables.map(variable => variable.name)).toEqual([selection]);
  expect(source.variables[0]?.metadata?.title).toBe('Tree carbon stock');
  // Luke's documented units, display range and extra missing value are declared by the session rewrite.
  expect(source.variables[0]?.metadata).toMatchObject({ unit: '10 kg C ha-1', 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 15000] });
  expect(client.open).toHaveBeenCalledWith(expect.any(String), { format: 'geotiff', missing: [32766] });
  expect(source.groups[0]?.assets).toHaveLength(2);
  expect(source.sourceFeatures?.map(feature => [feature.id, feature.href])).toEqual([
    ['north', 'https://example.org/north.json'], ['south', 'https://example.org/south.json'],
  ]);
  expect(source.mosaics?.get(selection)?.shape).toEqual([4, 2]);
  expect(source.mosaics?.get(selection)?.partitions.map(part => part.offset)).toEqual([[0, 0], [2, 0]]);
  expect(source.rewrites[0]?.diff).toContain('"item_assets"');
  expect(source.rewrites[0]?.diff).not.toContain('"assets"');
  expect(JSON.stringify(collection.stac.raw)).toBe(before);
  expect(client.open.mock.calls.every(([href]) => href.startsWith('https://proxy.example.org/'))).toBe(true);
  const frames = await source.frames!(selection, Date.UTC(2017, 0, 1));
  expect(frames.map(frame => frame.asset.key)).toEqual([`north/${key}`, `south/${key}`]);
  expect(await source.readWindow!(selection, Date.UTC(2017, 0, 1), { origin: [1, 0], shape: [2, 2] })).toEqual(new Float64Array([3, 4, 5, 6]));
  expect(client.chunk.mock.calls.every(call => call.length === 3)).toBe(true);
  await expect(source.frame(selection, Date.UTC(2017, 0, 1))).rejects.toThrow('all spatial tiles');
});

it('renders all collection partitions with one layer identity and shared visibility and scale', async () => {
  const { feature, client } = fixture();
  const inspected = await inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal);
  const source = createFeatureSource();
  source.rememberFeature(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(inspected);
  const hidden = ref<string[]>([]);
  const layers = ref<ViewerLayer[]>([{ id: 'b', featureId: 'a', variable: selection }]);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href, feature }], () => layers.value, href => href, source, () => hidden.value))!;
  try {
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(2));
    expect(viewer.rasters.value.map(raster => raster.id)).toEqual(['b', 'b']);
    expect(viewer.charts.value).toEqual([]);
    expect(viewer.rasterErrors.value).toEqual({});
    viewer.colorMaximum.b = 50;
    expect(viewer.rasters.value.every(raster => raster.maximum === 50)).toBe(true);
    hidden.value = ['b'];
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(0));
    hidden.value = [];
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(2));
    layers.value = [];
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(0));
  } finally { scope.stop(); }
});

it.each(['overlap', 'units', 'paging', 'incomplete'])('rejects %s rather than publishing a partial or ambiguous collection raster', async kind => {
  const { feature, client, pages, info } = fixture();
  if (kind === 'overlap') client.open.mockImplementation(async () => info(false));
  if (kind === 'units') client.open.mockImplementation(async href => {
    const result = info(href.includes('south'));
    result.variables = result.variables.map(variable => ({ ...variable, attrs: href.includes('south') ? { units: 'g' } : {} }));
    return result;
  });
  if (kind === 'paging') pages.mockResolvedValue({ nodes: [], next: 'https://example.org/items' });
  if (kind === 'incomplete') pages.mockResolvedValue({ nodes: [], matched: 3 });
  await expect(inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal)).rejects.toThrow(/Overlapping|Incompatible|Conflicting|Repeated|Incomplete/);
});

it('supports explicitly described COG Collections without applying the Paituli rewrite', async () => {
  const { collection, feature, client, pages } = fixture();
  const described = new DataCollection(new STACCollection({
    ...collection.stac.raw, id: 'described-mosaic', sourceHref: 'https://example.org/described.json', item_assets: feature.templates,
  }));
  vi.spyOn(described, 'loadItemsPage').mockImplementation(href => pages(href));
  const adapted = asViewerFeature(described);
  expect(adapted).toBeInstanceOf(CollectionRasterFeature);
  if (!(adapted instanceof CollectionRasterFeature)) throw new Error('Missing collection adapter');
  const source = await inspectCollectionRasters(adapted, href => href, client, vi.fn(), new AbortController().signal);
  expect(source.variables).toHaveLength(1);
  expect(source.rewrites.some(rewrite => rewrite.asset === 'collection:item_assets')).toBe(false);
  expect(source.mosaics?.get(selection)?.partitions).toHaveLength(2);
});

function tropomiFixture(product = 'co', years = [2020, 2021]) {
  const names = [`${product}_value`, `${product}_uncertainty`];
  const collection = new DataCollection(new STACCollection({
    type: 'Collection', id: `tropomi-l3-${product}`, sourceHref: `https://example.org/${product}/collection.json`,
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] } },
    'cube:variables': names.map((name, index) => ({ name, unit: 'published units', description: name, 'viewer:color-range': index ? [0.1, 0.3] : [-2, 10] })),
    links: [{ rel: 'items', href: `https://example.org/${product}/items` }],
  }));
  const nodes = years.map(year => new DataItemNode({ rel: 'item', href: `https://example.org/${product}-${year}.json` }, undefined, {}, {
    feature: async () => new DataFeature(new STACFeature({
      id: `${product}-${year}`, type: 'Feature', sourceHref: `https://example.org/${product}-${year}.json`, collection: collection.id,
      properties: { datetime: `${year}-05-01T00:00:00Z` },
      assets: { data: { href: `https://arctic-tropomi-${product}-l3.lake.fmi.fi/`, type: 'application/vnd+zarr', roles: ['data'],
        alternate: { s3: { href: `s3://arctic-tropomi-${product}-l3/arctic_tropomi_${product}_l3_${year}.zarr` } } } },
    })),
  }));
  vi.spyOn(collection, 'loadItemsPage').mockImplementation(async href => href?.endsWith('page=2')
    ? { nodes: nodes.slice(1) } : { nodes: [nodes[0]!], next: `https://example.org/${product}/items?page=2` });
  const client = { open: vi.fn(async (href: string): Promise<NetCDFInfo> => {
    const year = Number(/_(\d{4})\.zarr/.exec(href)![1]);
    const days = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 86400000;
    return { coords: [
      { name: 'time', dim: 'time', values: Float64Array.from({ length: days }, (_, index) => index), attrs: { units: `days since ${year}-01-01` } },
      { name: 'latitude', dim: 'latitude', values: new Float64Array([60, 61]), attrs: { units: 'degrees_north' } },
      { name: 'longitude', dim: 'longitude', values: new Float64Array([24, 25]), attrs: { units: 'degrees_east' } },
    ], variables: names.map(name => ({ name, dims: ['time', 'latitude', 'longitude'], shape: [days, 2, 2], chunks: [2, 2, 2], nativeChunks: true, attrs: {} })) };
  }), chunk: vi.fn(async (_href: string, name: string, indices: number[]) => ({
    values: new Float64Array(name.endsWith('uncertainty') ? [0.1, 0.2, 0.3, NaN, -999, 999, 999, 999] : [-2, 3, 10, NaN, -999, 999, 999, 999]),
    shape: [2, 2, 2], origin: [indices[0]! * 2, 0, 0],
  })), dispose: vi.fn() };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const feature = asViewerFeature(collection);
  if (!(feature instanceof CollectionRasterFeature)) throw new Error('Missing Collection adapter');
  return { collection, feature, client, names };
}

it.each(['ch4', 'co', 'no2', 'sif'])('reads all %s Collection dates before publishing availability, without measurement reads', async product => {
  const { collection, feature, client, names } = tropomiFixture(product);
  const before = JSON.stringify(collection.stac.raw);
  const report = vi.fn();
  const source = await inspectCollectionRasters(feature, href => href, client, report, new AbortController().signal);
  expect(hasViewerAssets(feature)).toBe(true);
  expect(source.variables.map(variable => variable.name)).toEqual(names.map(name => `data::${name}`));
  expect(source.variables.every(variable => variable.metadata?.['viewer:color-scale'] === 'sequential')).toBe(true);
  expect(source.groups[0]?.assets).toHaveLength(2);
  expect(client.open).toHaveBeenCalledTimes(2);
  expect(client.chunk).not.toHaveBeenCalled();
  expect(source.groups[0]?.assets.map(asset => asset.times?.length)).toEqual([366, 365]);
  expect(source.rewrites[0]?.diff).toContain('"item_assets"');
  expect(source.rewrites[0]?.diff).not.toContain('"assets"');
  const first = await source.frame(`data::${names[0]}`, Date.UTC(2020, 11, 31));
  expect(first?.timeIndex).toBe(365);
  expect(first?.asset.key).toBe(`${product}-2020/data`);
  expect(first?.variable.attrs.units).toBe('published units');
  expect(client.open).toHaveBeenCalledTimes(2);
  expect(client.open.mock.calls[0]?.[0]).toContain(`arctic_tropomi_${product}_l3_2020.zarr`);
  expect((await source.frame(`data::${names[1]}`, Date.UTC(2020, 1, 29)))?.timeIndex).toBe(59);
  expect(client.open).toHaveBeenCalledTimes(2);
  expect((await source.frame(`data::${names[0]}`, Date.UTC(2021, 0, 1)))?.timeIndex).toBe(0);
  expect(client.open).toHaveBeenCalledTimes(2);
  expect(source.groups[0]?.assets[0]?.times).toHaveLength(366);
  expect(await source.frame(`data::${names[0]}`, Date.UTC(2019, 0, 1))).toBeUndefined();
  await expect(source.frame('data::missing', Date.UTC(2020, 0, 1))).rejects.toThrow('Unknown TROPOMI');
  expect(report.mock.calls.some(([rewrite]) => rewrite.message.includes('Datacube v2.2.0'))).toBe(true);
  expect(JSON.stringify(collection.stac.raw)).toBe(before);
});

it('reports a broken TROPOMI year without preventing access to other years and respects disposal', async () => {
  const { feature, client, names } = tropomiFixture();
  client.open.mockRejectedValueOnce(new Error('Invalid TROPOMI Zarr time axis'));
  const controller = new AbortController();
  const source = await inspectCollectionRasters(feature, href => href, client, vi.fn(), controller.signal);
  expect(source.rewrites.some(rewrite => rewrite.message.includes('Zarr availability unavailable: co-2020'))).toBe(true);
  expect(source.groups[0]?.assets[0]?.times).toEqual([]);
  expect(source.groups[0]?.assets[0]?.start).toBeNaN();
  expect(source.groups[0]?.assets[1]?.times).toHaveLength(365);
  await expect(source.frame(`data::${names[0]}`, Date.UTC(2020, 0, 1))).rejects.toThrow('co-2020: Invalid TROPOMI Zarr time axis');
  expect((await source.frame(`data::${names[0]}`, Date.UTC(2021, 0, 1)))?.timeIndex).toBe(0);
  controller.abort();
  await expect(source.frame(`data::${names[0]}`, Date.UTC(2021, 0, 1))).rejects.toThrow();
});

it('inspects at most four TROPOMI years concurrently and publishes availability only after all settle', async () => {
  const { feature, client } = tropomiFixture('co', [2020, 2021, 2022, 2023, 2024]);
  const original = client.open.getMockImplementation()!;
  const releases = new Map<number, () => void>();
  let active = 0;
  let peak = 0;
  client.open.mockImplementation(async href => {
    active++; peak = Math.max(peak, active);
    const year = Number(/_(\d{4})\.zarr/.exec(href)![1]);
    await new Promise<void>(resolve => releases.set(year, resolve));
    active--;
    return original(href);
  });
  let settled = false;
  const pending = inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal)
    .then(source => { settled = true; return source; });
  await vi.waitFor(() => expect(client.open).toHaveBeenCalledTimes(4));
  expect(active).toBe(4);
  expect(settled).toBe(false);
  releases.get(2021)!();
  await vi.waitFor(() => expect(client.open).toHaveBeenCalledTimes(5));
  expect(active).toBe(4);
  releases.forEach(release => release());
  const source = await pending;
  expect(source.groups[0]!.assets.map(asset => asset.times?.length)).toEqual([366, 365, 365, 365, 366]);
  expect(peak).toBe(4);
  expect(client.chunk).not.toHaveBeenCalled();
});

it('uses stored TROPOMI ranges without sampling and preserves manual limits', async () => {
  const { feature, client, names } = tropomiFixture();
  const inspected = await inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal);
  const source = createFeatureSource();
  source.rememberFeature(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(inspected);
  const hidden = ref<string[]>([]);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href, feature }],
    () => names.map((name, index) => ({ id: String(index), featureId: 'a', variable: `data::${name}` })), href => href, source, () => hidden.value))!;
  try {
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(2));
    expect(viewer.rasters.value.map(raster => raster.frame.asset.key)).toEqual(['co-2021/data', 'co-2021/data']);
    expect(viewer.mapTime.value).toBe(Date.UTC(2021, 11, 31));
    expect(viewer.globalFeatures.value).toEqual(['a']);
    expect(viewer.rasters.value.map(({ minimum, maximum }) => [minimum, maximum])).toEqual([[-2, 10], [0.1, 0.3]]);
    expect(viewer.rasterErrors.value).toEqual({});
    viewer.colorMinimum['0'] = -5;
    viewer.colorMaximum['0'] = 20;
    hidden.value = ['0'];
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(1));
    hidden.value = [];
    viewer.mapTime.value = Date.UTC(2020, 0, 1);
    await vi.waitFor(() => expect(viewer.rasters.value[0]?.frame.asset.key).toBe('co-2020/data'));
    expect(viewer.rasters.value[0]).toMatchObject({ minimum: -5, maximum: 20 });
    expect(viewer.rasters.value[1]).toMatchObject({ minimum: 0.1, maximum: 0.3 });
    expect(client.chunk).not.toHaveBeenCalled();
  } finally { scope.stop(); }
});

it.each([7, NaN])('does not inspect constant or missing TROPOMI data (%s) to set color limits', async value => {
  const { feature, client, names } = tropomiFixture();
  client.chunk.mockResolvedValue({ values: new Float64Array(8).fill(value), shape: [2, 2, 2], origin: [0, 0, 0] });
  const inspected = await inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal);
  const source = createFeatureSource();
  source.rememberFeature(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(inspected);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href, feature }],
    () => [{ id: 'b', featureId: 'a', variable: `data::${names[0]}` }], href => href, source))!;
  try {
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(1));
    expect(viewer.rasters.value[0]).toMatchObject({ minimum: -2, maximum: 10 });
    expect(client.chunk).not.toHaveBeenCalled();
    expect(viewer.rasterErrors.value).toEqual({});
  } finally { scope.stop(); }
});

it.each([[1, 1], [2, 1], [0, NaN], ['0', 1]])('reports invalid stored color bounds %j without fetching samples', async (...range) => {
  const { feature, client, names } = tropomiFixture();
  const inspected = await inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal);
  inspected.variables[0]!.metadata = { ...inspected.variables[0]!.metadata, 'viewer:color-range': range };
  const source = createFeatureSource();
  source.rememberFeature(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(inspected);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href, feature }],
    () => [{ id: 'b', featureId: 'a', variable: `data::${names[0]}` }], href => href, source))!;
  try {
    await vi.waitFor(() => expect(viewer.rasterErrors.value.b).toContain('Invalid stored viewer:color-range'));
    expect(client.chunk).not.toHaveBeenCalled();
  } finally { scope.stop(); }
});

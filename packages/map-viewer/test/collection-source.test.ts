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
    ], variables: [{ name: 'band_1', dims: ['y', 'x'], shape: [2, 2], chunks: [2, 2], nativeChunks: true, attrs: { units: 'kg' } }],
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
  expect(source.groups[0]?.assets).toHaveLength(2);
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
    result.variables = result.variables.map(variable => ({ ...variable, attrs: { units: href.includes('south') ? 'g' : 'kg' } }));
    return result;
  });
  if (kind === 'paging') pages.mockResolvedValue({ nodes: [], next: 'https://example.org/items' });
  if (kind === 'incomplete') pages.mockResolvedValue({ nodes: [], matched: 3 });
  await expect(inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal)).rejects.toThrow(/Overlapping|Incompatible|Repeated|Incomplete/);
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

import { afterEach, expect, it, vi } from 'vitest';
import { effectScope, ref } from 'vue';
import { DataCollection, DataFeature, DataItemNode, STACCollection, STACFeature } from '@observatory/data';
import { asViewerFeature, createFeatureSource, hasViewerAssets } from '../src/viewer/feature-source';
import { CollectionRasterFeature, inspectCollectionRasters } from '../src/viewer/collection-source';
import { useLayerViewer } from '../src/viewer/useLayerViewer';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import type { ViewerLayer } from '../src/viewer/layers';
import type { NetCDFSource } from '../src/viewer/netcdf-source';
import { registerRasterSourceAdapter } from '../src/viewer/source-adapters';

afterEach(() => vi.restoreAllMocks());
const key = 'stock_tiff';
const selection = `${key}::band_1`;
const template = {
  type: 'image/tiff; application=geotiff; profile=cloud-optimized', roles: ['data'], title: 'Tree carbon stock',
  'cube:variables': { band_1: { type: 'data', unit: '10 kg C ha-1', missing_value: [32766], 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 15000] } },
};
function fixture(itemAssets: Record<string, unknown> | null = { [key]: template }, id = 'stock-mosaic') {
  const collection = new DataCollection(new STACCollection({
    id, type: 'Collection', sourceHref: 'https://example.org/collection.json',
    title: 'Tree carbon stock', links: [{ rel: 'items', href: 'https://example.org/items', type: 'application/geo+json' }],
    extent: { spatial: { bbox: [[19, 59, 32, 70]] }, temporal: { interval: [['2017-01-01T00:00:00Z', '2017-12-31T00:00:00Z']] } },
    ...(itemAssets ? { item_assets: itemAssets } : {}),
  }));
  const item = (id: string) => new DataFeature(new STACFeature({ type: 'Feature', id, sourceHref: `https://example.org/${id}.json`,
    collection: collection.id, properties: { datetime: '2017-01-01T00:00:00Z', start_datetime: '2017-01-01T00:00:00Z', end_datetime: '2017-12-31T00:00:00Z' },
    assets: { [key]: { href: `https://data.example.org/${id}.tif`, type: 'image/tiff; application=geotiff', roles: ['data'] },
      unlisted_tiff: { href: '/private.tif', type: 'image/tiff', roles: ['data'] } } }));
  const node = (id: string) => new DataItemNode({ rel: 'item', href: `https://example.org/${id}.json` }, undefined, {}, { feature: async () => item(id) });
  const pages = vi.spyOn(collection, 'loadItemsPage').mockImplementation(async href => href?.endsWith('page=2')
    ? { nodes: [node('south')] } : { nodes: [node('north')], next: 'https://example.org/items?page=2' });
  const info = (south: boolean): NetCDFInfo => ({
    projection: 'EPSG:3067', coords: [
      { name: 'x', dim: 'x', values: new Float64Array([500008, 500024]), attrs: { axis: 'X', units: 'm' } },
      { name: 'y', dim: 'y', values: new Float64Array(south ? [6999960, 6999944] : [6999992, 6999976]), attrs: { axis: 'Y', units: 'm' } },
    // The bands declare no units of their own; the declared template unit applies.
    ], variables: [{ name: 'band_1', dims: ['y', 'x'], shape: [2, 2], chunks: [2, 2], nativeChunks: true, attrs: {} }],
  });
  const client = { open: vi.fn(async (href: string) => info(href.includes('south'))), dispose: vi.fn(),
    chunk: vi.fn(async (href: string, _variable: string, _indices: number[], _level?: number) => ({ values: new Float64Array(href.includes('south') ? [5, 6, 7, 8] : [1, 2, 3, 4]), shape: [2, 2], origin: [0, 0] })) };
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const feature = asViewerFeature(collection);
  if (feature && !(feature instanceof CollectionRasterFeature)) throw new Error('Unexpected collection adapter');
  return { collection, feature, client, pages, info };
}

it('discovers one collection variable, follows pages, preserves STAC, and reads across Item superchunks', async () => {
  const { collection, feature, client, pages } = fixture();
  if (!feature) throw new Error('Missing collection feature');
  const before = JSON.stringify(collection.stac.raw);
  expect(hasViewerAssets(feature)).toBe(true);
  const source = await inspectCollectionRasters(feature, href => href.replace('data.example.org', 'proxy.example.org'), client, vi.fn(), new AbortController().signal);
  expect(pages).toHaveBeenCalledTimes(2);
  expect(source.variables.map(variable => variable.name)).toEqual([selection]);
  expect(source.variables[0]?.metadata?.title).toBe('Tree carbon stock');
  // Declared template units, display range and extra missing value apply to every Item.
  expect(source.variables[0]?.metadata).toMatchObject({ unit: '10 kg C ha-1', 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 15000] });
  expect(client.open).toHaveBeenCalledWith(expect.any(String), { format: 'geotiff', missing: [32766] });
  expect(source.groups[0]?.assets).toHaveLength(2);
  expect(source.sourceFeatures?.map(feature => [feature.id, feature.href])).toEqual([
    ['north', 'https://example.org/north.json'], ['south', 'https://example.org/south.json'],
  ]);
  expect(source.mosaics?.get(selection)?.shape).toEqual([4, 2]);
  expect(source.mosaics?.get(selection)?.partitions.map(part => part.offset)).toEqual([[0, 0], [2, 0]]);
  expect(source.rewrites.some(rewrite => rewrite.asset === 'collection:item_assets')).toBe(false);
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
  if (!feature) throw new Error('Missing collection feature');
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
  if (!feature) throw new Error('Missing collection feature');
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

it('selects no Collection rasters without COG data templates', () => {
  expect(fixture(null).feature).toBeUndefined();
});

it('applies adapter-described item_assets with a reported notice, without changing published STAC', async () => {
  const unregister = registerRasterSourceAdapter({ name: 'test:collection-templates', describeCollection: (collection, templates) =>
    collection.id === 'undescribed' && !templates[key] ? { templates: { ...templates, [key]: template }, message: 'Collection item_assets now describe the shared COG.' } : undefined });
  try {
    const { collection, feature, client } = fixture(null, 'undescribed');
    if (!feature) throw new Error('Missing collection feature');
    const before = JSON.stringify(collection.stac.raw);
    expect(feature.assetKeys).toEqual([key]);
    expect(feature.templatesMessage).toBe('Collection item_assets now describe the shared COG.');
    const report = vi.fn();
    const source = await inspectCollectionRasters(feature, href => href, client, report, new AbortController().signal);
    expect(source.variables.map(variable => variable.name)).toEqual([selection]);
    expect(source.variables[0]?.metadata).toMatchObject({ unit: '10 kg C ha-1', 'viewer:color-range': [0, 15000] });
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ asset: 'collection:item_assets', message: 'Collection item_assets now describe the shared COG.' }));
    expect(source.rewrites[0]?.diff).toContain('"item_assets"');
    expect(source.rewrites[0]?.diff).not.toContain('"assets"');
    expect(JSON.stringify(collection.stac.raw)).toBe(before);
    expect(fixture(null, 'other').feature).toBeUndefined();
  } finally { unregister(); }
});

it('delegates a Collection to the first adapter that inspects it', async () => {
  const { feature, client } = fixture();
  if (!feature) throw new Error('Missing collection feature');
  const items = vi.fn();
  const custom = { groups: [], variables: [], client, rewrites: [], rewrittenAssets: {}, compatibility: false,
    resolveSelection: (value: string) => value, open: vi.fn(), frame: vi.fn() } as unknown as NetCDFSource;
  const unregister = [
    registerRasterSourceAdapter({ name: 'test:ignores', inspectCollection: () => undefined }),
    registerRasterSourceAdapter({ name: 'test:inspects', inspectCollection: async (_feature, context) => {
      items(await context.items());
      let active = 0; let peak = 0;
      await context.forEachConcurrent([1, 2, 3, 4, 5, 6], async () => { peak = Math.max(peak, ++active); await Promise.resolve(); active--; });
      expect(peak).toBeLessThanOrEqual(4);
      return custom;
    } }),
    registerRasterSourceAdapter({ name: 'test:later', inspectCollection: () => { throw new Error('not reached'); } }),
  ];
  try {
    expect(await inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal)).toBe(custom);
    expect(items.mock.calls[0]?.[0].map((item: DataFeature) => item.id)).toEqual(['north', 'south']);
    expect(client.open).not.toHaveBeenCalled();
  } finally { unregister.forEach(dispose => dispose()); }
});

it.each([[1, 1], [2, 1], [0, NaN], ['0', 1]])('reports invalid stored color bounds %j without fetching samples', async (...range) => {
  const { feature, client } = fixture();
  if (!feature) throw new Error('Missing collection feature');
  const inspected = await inspectCollectionRasters(feature, href => href, client, vi.fn(), new AbortController().signal);
  inspected.variables[0]!.metadata = { ...inspected.variables[0]!.metadata, 'viewer:color-range': range };
  const source = createFeatureSource();
  source.rememberFeature(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(inspected);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href, feature }],
    () => [{ id: 'b', featureId: 'a', variable: selection }], href => href, source))!;
  try {
    await vi.waitFor(() => expect(viewer.rasterErrors.value.b).toContain('Invalid stored viewer:color-range'));
    expect(client.chunk).not.toHaveBeenCalled();
  } finally { scope.stop(); }
});

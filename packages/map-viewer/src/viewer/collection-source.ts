import { DataCollection, DataFeature, STACFeature, planRasterMosaic, readRasterMosaicWindow, type RasterPartition, type DataItemNode } from '@observatory/data';
import { inspectNetCDFFeature, isCOGAsset, type MetadataRewrite, type NetCDFFrame, type NetCDFSource, type RasterGroup } from './netcdf-source';
import type { NetCDFClient } from './netcdf-client';
import { metadataRewriteNotice, type RasterCollectionContext, type RasterSourceAdapter } from './source-adapters';
import { asRecord as record } from '@observatory/data/utils';

async function forEachConcurrent<T>(values: readonly T[], visit: (value: T) => Promise<void>) {
  let next = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(4, values.length) }, async () => {
    while (!failed && next < values.length) {
      const value = values[next++]!;
      try { await visit(value); }
      catch (error) { failed = true; throw error; }
    }
  }));
}

function describeCollection(collection: DataCollection, adapters: readonly RasterSourceAdapter[]) {
  let templates = record(collection.effectiveProperties.item_assets) ?? {};
  let assetKeys: string[] | undefined;
  let message: string | undefined;
  for (const adapter of adapters) {
    const description = adapter.describeCollection?.(collection, templates);
    if (!description) continue;
    templates = description.templates ?? templates;
    assetKeys = description.assetKeys ?? assetKeys;
    message = description.message ?? message;
  }
  return { templates, assetKeys, message };
}

/** Retains the Collection and its Item membership; it is not a synthetic STAC Item. */
export class CollectionRasterFeature extends DataFeature {
  readonly assetKeys: string[];
  /**
   * @param templates The Collection's (possibly adapter-repaired) `item_assets`.
   * @param assetKeys Template keys forming the raster layers; defaults to the cloud-optimized GeoTIFF data templates.
   * @param templatesMessage Notice reported when `templates` differ from the published `item_assets`.
   */
  constructor(readonly collection: DataCollection, readonly templates: Record<string, unknown>, assetKeys?: string[], readonly templatesMessage?: string) {
    super(new STACFeature({ ...collection.stac.raw, sourceHref: collection.href }, collection.context), {
      ...collection.effectiveProperties, title: collection.stac.raw.title ?? collection.id, item_assets: templates,
    });
    this.assetKeys = assetKeys ?? Object.entries(templates).filter(([, value]) => {
      const definition = record(value);
      return Array.isArray(definition?.roles) && definition.roles.includes('data') && isCOGAsset({ href: '', metadata: definition });
    }).map(([key]) => key);
  }
}

/** The Collection as a raster feature of its Items' COGs, described with `adapters` (a viewer context's `sourceAdapters`). */
export function asCollectionRasterFeature(collection: DataCollection, adapters: readonly RasterSourceAdapter[] = []): CollectionRasterFeature | undefined {
  const { templates, assetKeys, message } = describeCollection(collection, adapters);
  const feature = new CollectionRasterFeature(collection, templates, assetKeys, message);
  return feature.assetKeys.length ? feature : undefined;
}

async function collectionItems(collection: DataCollection, signal: AbortSignal) {
  const nodes: DataItemNode[] = [...collection.itemNodes];
  const apiNodes = new Set<DataItemNode>();
  const apiIds = new Set<string>();
  let matched: number | undefined;
  const pages = new Set<string>();
  let next = collection.itemsHref;
  while (next) {
    signal.throwIfAborted();
    if (pages.has(next)) throw new Error(`Repeated STAC Items page: ${next}`);
    pages.add(next);
    const page = await collection.loadItemsPage(next);
    signal.throwIfAborted();
    if (page.matched !== undefined) {
      if (!Number.isSafeInteger(page.matched) || page.matched < 0 || (matched !== undefined && matched !== page.matched)) throw new Error('Inconsistent STAC Items matched count');
      matched = page.matched;
    }
    page.nodes.forEach(node => apiNodes.add(node));
    nodes.push(...page.nodes);
    next = page.next;
  }
  const items = new Map<string, DataFeature>();
  await forEachConcurrent(nodes, async node => {
    signal.throwIfAborted();
    const item = await node.get();
    signal.throwIfAborted();
    if (apiNodes.has(node)) apiIds.add(item.id);
    const existing = items.get(item.id);
    if (existing && existing.href !== item.href) throw new Error(`Ambiguous collection Item ID: ${item.id}`);
    items.set(item.id, item);
  });
  if (matched !== undefined && apiIds.size !== matched) throw new Error(`Incomplete STAC Items listing: expected ${matched}, received ${apiIds.size}`);
  if (!items.size) throw new Error(`Collection ${collection.id} has no Items to display`);
  return [...items.values()].sort((a, b) => a.id.localeCompare(b.id));
}

export async function inspectCollectionRasters(feature: CollectionRasterFeature, resolveHref: (href: string) => string,
  client: NetCDFClient, report: (rewrite: MetadataRewrite) => void, signal: AbortSignal, adapters: readonly RasterSourceAdapter[] = []): Promise<NetCDFSource> {
  const context: RasterCollectionContext = { resolveHref, client, adapters, report, signal,
    items: () => collectionItems(feature.collection, signal), forEachConcurrent };
  for (const adapter of adapters) {
    const inspected = adapter.inspectCollection?.(feature, context);
    if (inspected) return inspected;
  }
  const rewrites: MetadataRewrite[] = [];
  const emit = (rewrite: MetadataRewrite) => { rewrites.push(rewrite); report(rewrite); };
  const before = feature.collection.stac.raw.item_assets;
  if (feature.templatesMessage && JSON.stringify(before) !== JSON.stringify(feature.templates)) {
    const rewrite = metadataRewriteNotice('collection:item_assets', feature.templatesMessage, 'collection.json (item_assets excerpt)', { item_assets: before }, { item_assets: feature.templates });
    emit(rewrite);
    console.warn(rewrite.message, { source: feature.href, diff: rewrite.diff });
  }
  const groups = new Map<string, RasterGroup>();
  const members = new Map<string, { item: string; source: NetCDFSource }[]>();
  const signatures = new Map<string, string>();
  const partitions = new Map<string, RasterPartition[]>();
  const sourceFeatures: DataFeature[] = [];
  for (const item of await collectionItems(feature.collection, signal)) {
    const assets = record(item.stac.raw.assets) ?? {};
    const selectedAssets = Object.fromEntries(feature.assetKeys.filter(key => assets[key]).map(key => [
      key, { ...record(feature.templates[key]), ...record(assets[key]) },
    ]));
    if (!Object.keys(selectedAssets).length) throw new Error(`Collection Item ${item.id} has none of the declared COG assets`);
    const selected = new DataFeature(new STACFeature({ ...item.stac.raw, sourceHref: item.href, assets: selectedAssets }, item.context),
      { ...item.effectiveProperties, item_assets: feature.templates });
    sourceFeatures.push(selected);
    const source = await inspectNetCDFFeature(selected, resolveHref, client, rewrite => emit({
      ...rewrite, asset: `${item.id}/${rewrite.asset}`, message: `${item.id}: ${rewrite.message}`,
    }), adapters);
    signal.throwIfAborted();
    for (const group of source.groups) {
      const asset = group.assets[0]!;
      if (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start) throw new Error(`Collection Item ${item.id} requires valid temporal coverage`);
      const info = await source.open(asset);
      const x = info.coords.find(coord => coord.attrs.axis === 'X')?.values;
      const y = info.coords.find(coord => coord.attrs.axis === 'Y')?.values;
      if (!info.projection || !x || !y || x.length < 2 || y.length < 2) throw new Error(`Collection Item ${item.id} requires a regular projected or geographic grid`);
      const dx = x[1]! - x[0]!, dy = y[1]! - y[0]!;
      for (const variable of group.variables) {
        const native = info.variables.find(candidate => candidate.name === variable.name.slice(group.id.length + 2))!;
        const parts = partitions.get(variable.name) ?? [];
        parts.push({ id: `${item.id}/${group.id}`, itemHref: item.href, assetKey: group.id, href: asset.href,
          projection: info.projection, origin: [x[0]! - dx / 2, y[0]! - dy / 2], resolution: [dx, dy],
          shape: [native.shape[0]!, native.shape[1]!], chunks: [native.chunks[0]!, native.chunks[1]!], start: asset.start, end: asset.end });
        partitions.set(variable.name, parts);
      }
      const signature = JSON.stringify({ projection: info.projection, variables: info.variables.map(variable => ({
        name: variable.name, dims: variable.dims,
        units: group.variables.find(candidate => candidate.name === `${group.id}::${variable.name}`)?.metadata?.unit ?? variable.attrs.units ?? null,
      })) });
      const previous = signatures.get(group.id);
      if (previous !== undefined && previous !== signature) throw new Error(`Incompatible raster bands, units or projections in collection asset ${group.id}: ${item.id}`);
      signatures.set(group.id, signature);
      let combined = groups.get(group.id);
      if (!combined) {
        const title = String(record(feature.templates[group.id])?.title ?? group.label);
        combined = { id: group.id, label: title, assets: [], variables: group.variables.map(variable => ({
          ...variable, metadata: { ...variable.metadata, title: group.variables.length === 1 ? title : `${title}: ${variable.name.split('::').at(-1)}` },
        })) };
        groups.set(group.id, combined);
      }
      combined.assets.push(...group.assets);
      const sources = members.get(group.id) ?? [];
      sources.push({ item: item.id, source });
      members.set(group.id, sources);
    }
  }
  if (!groups.size) throw new Error(`Collection ${feature.id} has no supported COG layers`);
  for (const group of groups.values()) {
    const temporal = new Set(group.assets.map(asset => `${asset.start}/${asset.end}`)).size > 1;
    group.variables = group.variables.map(variable => ({ ...variable, metadata: { ...variable.metadata, 'viewer:time-dependent': temporal } }));
  }
  const mosaics = new Map([...partitions].map(([name, parts]) => [name, planRasterMosaic(parts)]));
  async function frames(selection: string, instant: number): Promise<NetCDFFrame[]> {
    signal.throwIfAborted();
    const group = [...groups.values()].find(group => group.variables.some(variable => variable.name === selection));
    if (!group) throw new Error(`Unknown collection raster selection: ${selection}`);
    const results: NetCDFFrame[] = [];
    for (const member of members.get(group.id)!) {
      const asset = member.source.groups.find(candidate => candidate.id === group.id)!.assets[0]!;
      if (instant < asset.start || instant >= asset.end) continue;
      const frame = await member.source.frame(selection, instant);
      signal.throwIfAborted();
      if (frame) results.push({ ...frame, asset: { ...frame.asset, key: `${member.item}/${frame.asset.key}` } });
    }
    return results;
  }
  return {
    groups: [...groups.values()], variables: [...groups.values()].flatMap(group => group.variables), mosaics, sourceFeatures,
    rewrites, rewrittenAssets: {}, compatibility: false, client, resolveSelection: selection => selection,
    async open(asset) {
      const source = [...members.values()].flat().find(member => member.source.groups.some(group => group.assets.some(candidate => candidate.href === asset.href)))?.source;
      if (!source) throw new Error(`Unknown collection raster asset: ${asset.href}`);
      return source.open(asset);
    },
    frames,
    async readWindow(selection, instant, window, requestSignal) {
      const plan = mosaics.get(selection);
      if (!plan) throw new Error(`Unknown collection raster selection: ${selection}`);
      const active = requestSignal ? AbortSignal.any([signal, requestSignal]) : signal;
      const variable = selection.slice(selection.indexOf('::') + 2);
      return readRasterMosaicWindow(plan, instant, window, (partition, indices) => client.chunk(partition.href, variable, indices), active);
    },
    async frame(selection, instant) {
      const result = await frames(selection, instant);
      if (result.length > 1) throw new Error('Collection layers require frames() to display all spatial tiles');
      return result[0];
    },
  };
}

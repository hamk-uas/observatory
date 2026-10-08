import { DataCollection, DataFeature, STACFeature, planRasterMosaic, readRasterMosaicWindow, type RasterPartition, type DataItemNode } from '@observatory/data';
import { createPatch } from 'diff';
import { inspectNetCDFFeature, isCOGAsset, isZarrAsset, rasterAssets, tropomiProduct, type MetadataRewrite, type NetCDFFrame, type NetCDFSource, type RasterAsset, type RasterGroup } from './netcdf-source';
import type { NetCDFClient } from './netcdf-client';
import { tropomiDisplayDefaults } from './tropomi-metadata';

const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
const publicCarbonAsset = 'luke_carbon_stock_at_paituli_tiff';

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

function collectionTemplates(collection: DataCollection) {
  const templates = record(collection.effectiveProperties.item_assets) ?? {};
  if (tropomiProduct(collection.id) && !templates.data) return { ...templates, data: { type: 'application/vnd+zarr', roles: ['data'], title: 'Daily observations' } };
  if (collection.id !== 'luke_carbon_stock_at_paituli' || templates[publicCarbonAsset]) return templates;
  return { ...templates, [publicCarbonAsset]: {
    type: 'image/tiff; application=geotiff; profile=cloud-optimized', roles: ['data'], title: 'Tree carbon stock',
    // Luke's dataset description (luke_open_puustonhiilivarasto_2017_eng.docx): values are carbon in 10 kg C ha-1;
    // 32766 is missing data (32767, non-forestry land and background, is the GeoTIFF nodata).
    'cube:variables': { band_1: { type: 'data', unit: '10 kg C ha-1', description: 'Tree carbon stock, above- and below-ground, on forestry land',
      missing_value: [32766], 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 15000] } },
  } };
}

/** Retains the Collection and its Item membership; it is not a synthetic STAC Item. */
export class CollectionRasterFeature extends DataFeature {
  readonly assetKeys: string[];
  constructor(readonly collection: DataCollection, readonly templates: Record<string, unknown>) {
    super(new STACFeature({ ...collection.stac.raw, sourceHref: collection.href }), {
      ...collection.effectiveProperties, title: collection.stac.raw.title ?? collection.id, item_assets: templates,
    });
    this.assetKeys = tropomiProduct(collection.id) ? ['data'] : Object.entries(templates).filter(([, value]) => {
      const definition = record(value);
      return Array.isArray(definition?.roles) && definition.roles.includes('data') && isCOGAsset({ href: '', metadata: definition });
    }).map(([key]) => key);
  }
}

export function asCollectionRasterFeature(collection: DataCollection): CollectionRasterFeature | undefined {
  const feature = new CollectionRasterFeature(collection, collectionTemplates(collection));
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
  client: NetCDFClient, report: (rewrite: MetadataRewrite) => void, signal: AbortSignal): Promise<NetCDFSource> {
  if (tropomiProduct(feature.collection.id)) {
    return inspectTropomiCollection(feature, await collectionItems(feature.collection, signal), resolveHref, client, report, signal);
  }

  async function inspectTropomiCollection(feature: CollectionRasterFeature, items: DataFeature[], resolveHref: (href: string) => string,
    client: NetCDFClient, report: (rewrite: MetadataRewrite) => void, signal: AbortSignal): Promise<NetCDFSource> {
    const collection = feature.collection;
    const product = tropomiProduct(collection.id)!;
    const declared: unknown = collection.effectiveProperties['cube:variables'];
    const definitions: Record<string, Record<string, unknown>> = {};
    const entries: [unknown, unknown][] = Array.isArray(declared) ? declared.map(value => [record(value)?.name, value]) : Object.entries(record(declared) ?? {});
    for (const [name, value] of entries) {
      const definition = record(value);
      if (typeof name !== 'string' || !name || !definition || Object.hasOwn(definitions, name)) throw new Error(`${collection.id}: invalid or duplicate cube:variables declaration`);
      definitions[name] = { ...tropomiDisplayDefaults(name), ...definition };
    }
    if (!Object.keys(definitions).length) throw new Error(`${collection.id}: no declared variables`);
    const members = items.map(item => {
      const match = new RegExp(`^${product}-(\\d{4})$`).exec(item.id);
      if (!match || item.stac.raw.collection !== collection.id) throw new Error(`${collection.id}: unexpected yearly Item ${item.id}`);
      const memberFeature = new DataFeature(item.stac, { ...collection.effectiveProperties, ...item.effectiveProperties, item_assets: feature.templates });
      const assets = rasterAssets(memberFeature);
      if (assets.length !== 1 || assets[0]!.key !== 'data' || !isZarrAsset(assets[0]!)) throw new Error(`${item.id}: expected one data Zarr asset`);
      const year = Number(match[1]);
      const asset: RasterAsset = { ...assets[0]!, key: `${item.id}/data`, href: resolveHref(assets[0]!.href),
        start: Date.UTC(year, 0, 1), end: Date.UTC(year + 1, 0, 1) };
      return { feature: memberFeature, asset, start: asset.start, end: asset.end };
    }).sort((a, b) => a.start - b.start);
    for (let index = 1; index < members.length; index++) {
      if (members[index]!.start < members[index - 1]!.end) throw new Error(`${collection.id}: overlapping yearly Items`);
    }
    const group: RasterGroup = { id: 'data', label: String(collection.stac.raw.title ?? collection.id),
      assets: members.map(member => member.asset),
      variables: Object.entries(definitions).filter(([, value]) => value.type !== 'auxiliary' && value.variable_type !== 'auxiliary').map(([name, definition]) => ({
        name: `data::${name}`, metadata: { ...definition, title: String(definition.description ?? name),
          'viewer:kind': 'raster', 'viewer:time-dependent': true, 'viewer:color-scale': 'sequential' },
      })) };
    const rewrites: MetadataRewrite[] = [];
    const emit = (rewrite: MetadataRewrite) => { rewrites.push(rewrite); report(rewrite); };
    const before = { item_assets: collection.stac.raw.item_assets, 'cube:variables': declared };
    const after = { item_assets: feature.templates, 'cube:variables': definitions };
    const rewrite = { asset: 'collection:item_assets',
      message: 'Emergency STAC metadata fix for this viewer session: TROPOMI Collection item_assets describes the shared Zarr data asset. All yearly Items form one daily variable series, not annual averages. URLs and footprints remain on their Items. Up to four yearly stores are inspected concurrently before publishing native-date timeline availability, replacing the published May 1 datetime. Verified Zarr grid rewrites are reported separately; stored color presets replace runtime range sampling and are not data extrema. Measurement chunks remain lazy. Invalid stores are reported and have no invented availability; other years remain usable. Published STAC is unchanged.',
      diff: createPatch('collection.json (viewer metadata excerpt)', JSON.stringify(before, null, 2) + '\n', JSON.stringify(after, null, 2) + '\n') };
    emit(rewrite);
    console.warn(rewrite.message, { source: collection.href, diff: rewrite.diff });
    const sources = new Map<string, Promise<NetCDFSource>>();
    function inspect(member: typeof members[number]) {
      signal.throwIfAborted();
      let pending = sources.get(member.feature.href);
      if (!pending) {
        pending = inspectNetCDFFeature(member.feature, resolveHref, client, rewrite => emit({
          ...rewrite, asset: `${member.feature.id}/${rewrite.asset}`, message: `${member.feature.id}: ${rewrite.message}`,
        })).then(source => {
          signal.throwIfAborted();
          const names = source.variables.map(variable => variable.name).sort();
          if (JSON.stringify(names) !== JSON.stringify(group.variables.map(variable => variable.name).sort())) throw new Error('Native variables do not match the Collection declaration');
          const native = source.groups[0]!.assets[0]!;
          if (native.start < member.start || native.end > member.end) throw new Error('Native time coverage exceeds the yearly Item partition');
          Object.assign(member.asset, native, { key: `${member.feature.id}/data` });
          return source;
        }).catch(error => { throw new Error(`${member.feature.id}: ${error instanceof Error ? error.message : String(error)}`); });
        sources.set(member.feature.href, pending);
      }
      return pending;
    }
    const failures: string[] = [];
    await forEachConcurrent(members, async member => {
      try { await inspect(member); }
      catch (error) {
        signal.throwIfAborted();
        const message = error instanceof Error ? error.message : String(error);
        failures.push(message);
        member.asset.start = NaN;
        member.asset.end = NaN;
        member.asset.times = [];
        const failure = { asset: `${member.feature.id}/data:availability`,
          message: `Zarr availability unavailable: ${message}. This Item has no verified dates and is excluded from timeline availability, not silently assigned calendar-year dates. Selecting its year reports the source error. Other Items remain usable. Published STAC is unchanged.`,
          diff: createPatch('item.json (viewer availability)', JSON.stringify({ datetime: record(member.feature.stac.raw.properties)?.datetime }, null, 2) + '\n',
            JSON.stringify({ 'viewer:availability-error': message, 'viewer:times': [] }, null, 2) + '\n') };
        emit(failure);
        console.warn(failure.message, { source: member.feature.href, diff: failure.diff });
      }
    });
    if (failures.length === members.length) throw new Error(`No TROPOMI Items have valid Zarr dates:\n${failures.join('\n')}`);
    return { groups: [group], variables: group.variables, client, rewrites, rewrittenAssets: {}, compatibility: false, sourceFeatures: members.map(member => member.feature),
      resolveSelection: selection => selection,
      async open(asset) {
        const member = members.find(member => member.asset === asset || member.asset.key === asset.key);
        if (!member) throw new Error(`Unknown TROPOMI Collection asset: ${asset.key}`);
        const source = await inspect(member);
        return source.open(source.groups[0]!.assets[0]!);
      },
      async frame(selection, instant) {
        signal.throwIfAborted();
        if (!group.variables.some(variable => variable.name === selection)) throw new Error(`Unknown TROPOMI Collection variable: ${selection}`);
        const member = members.find(member => instant >= member.start && instant < member.end);
        if (!member) return undefined;
        const source = await inspect(member);
        const frame = await source.frame(selection, instant);
        signal.throwIfAborted();
        return frame && { ...frame, asset: { ...frame.asset, key: member.asset.key } };
      },
    };
  }
  const rewrites: MetadataRewrite[] = [];
  const emit = (rewrite: MetadataRewrite) => { rewrites.push(rewrite); report(rewrite); };
  const before = feature.collection.stac.raw.item_assets;
  if (JSON.stringify(before) !== JSON.stringify(feature.templates)) {
    const rewrite = { asset: 'collection:item_assets',
      message: 'Emergency STAC metadata fix for this viewer session: Collection item_assets now describes the shared public Paituli carbon-stock COG. Item URLs, footprints and dates remain on their Items; the Roihu duplicate is not selected. All Items are loaded, including paginated results, and their spatial tiles are displayed as one variable layer without averaging or summing. Native band metadata is verified for every tile. From Luke\'s dataset description, band_1 is declared in 10 kg C ha-1 (tree carbon above and below ground on forestry land) with 32766 as missing data in addition to the GeoTIFF nodata 32767, and is shown on a sequential 0–15000 scale (0–150 t C/ha). Published STAC is unchanged.',
      diff: createPatch('collection.json (item_assets excerpt)', JSON.stringify({ item_assets: before }, null, 2) + '\n', JSON.stringify({ item_assets: feature.templates }, null, 2) + '\n') };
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
    const selected = new DataFeature(new STACFeature({ ...item.stac.raw, sourceHref: item.href, assets: selectedAssets }),
      { ...item.effectiveProperties, item_assets: feature.templates });
    sourceFeatures.push(selected);
    const source = await inspectNetCDFFeature(selected, resolveHref, client, rewrite => emit({
      ...rewrite, asset: `${item.id}/${rewrite.asset}`, message: `${item.id}: ${rewrite.message}`,
    }));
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

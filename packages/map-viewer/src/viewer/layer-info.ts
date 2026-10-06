import type { DataFeature } from '@observatory/data';
import { resolveHref } from '../markdown';
import { computeInputs, isComputeLayer, type ViewerLayer } from './layers';
import type { RasterAsset } from './netcdf-source';

export interface RightsField { key: string; text: string; href?: string }
export interface RightsSource { id: string; title: string; href?: string; catalogHref?: string; fields: RightsField[]; loading?: boolean; error?: string }
export type LayerDetails = Readonly<Record<string, readonly RightsSource[]>>;
const fields = ['license', 'sci:citation', 'sci:doi', 'sci:publications', 'providers', 'attribution', 'copyright', 'rights', 'credits', 'terms', 'use_constraints', 'access_constraints', 'other_constraints'];
const record = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const text = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value, null, 2);

/** Preserve published declarations, including unknown/custom rights, without inferring permissions. */
export function rightsFields(metadata: Readonly<Record<string, unknown>>, baseHref?: string): RightsField[] {
  const result = fields.flatMap(key => {
    const value = metadata[key];
    if (value === undefined || value === null || value === '') return [];
    const href = key === 'sci:doi' && typeof value === 'string'
      ? resolveHref(value.startsWith('10.') ? `https://doi.org/${value}` : value, baseHref, false)
      : typeof value === 'string' && /^https?:\/\//.test(value) ? resolveHref(value, baseHref, false) : undefined;
    return [{ key, text: text(value), href }];
  });
  if (Array.isArray(metadata.links)) for (const link of metadata.links) {
    if (!record(link) || !['license', 'cite-as', 'copyright', 'terms-of-service'].includes(String(link.rel)) || typeof link.href !== 'string') continue;
    result.push({ key: String(link.rel), text: typeof link.title === 'string' ? link.title : link.href, href: resolveHref(link.href, baseHref, false) });
  }
  return result;
}

export function featureRights(feature: DataFeature, catalogHref?: string, assets: readonly Pick<RasterAsset, 'key' | 'href' | 'metadata'>[] = []): RightsSource[] {
  const metadata = { ...feature.stac.raw, ...feature.effectiveProperties };
  const own = rightsFields(metadata, feature.href);
  const title = String(metadata.title ?? feature.id);
  const result: RightsSource[] = [{ id: feature.href, title, href: resolveHref(feature.href, undefined, false),
    catalogHref: catalogHref && resolveHref(catalogHref, feature.href, false), fields: own }];
  for (const asset of assets) {
    const assetFields = rightsFields(asset.metadata, feature.href);
    if (!assetFields.length || assetFields.every(field => own.some(original => JSON.stringify(original) === JSON.stringify(field)))) continue;
    result.push({ id: `${feature.href}#${asset.key}`, title: `${title}: ${asset.key}`, href: resolveHref(asset.href, feature.href, false),
      catalogHref: result[0]!.catalogHref, fields: assetFields });
  }
  return result;
}

/** Traverses dependencies in input order, deduplicating shared original sources, not merging their licenses. */
export function layerRights(ids: readonly string[], layers: readonly ViewerLayer[], details: LayerDetails): RightsSource[] {
  const nodes = new Map(layers.map(layer => [layer.id, layer]));
  const visited = new Set<string>(), sources = new Map<string, RightsSource>();
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const layer = nodes.get(id);
    if (layer && isComputeLayer(layer)) computeInputs(layer.compute).forEach(visit);
    else for (const source of details[id] ?? []) sources.set(source.id, source);
  };
  ids.forEach(visit);
  return [...sources.values()];
}

export function layerDependsOn(id: string, target: string, layers: readonly ViewerLayer[], visited = new Set<string>()): boolean {
  if (id === target) return true;
  if (visited.has(id)) return false;
  visited.add(id);
  const layer = layers.find(layer => layer.id === id);
  return !!layer && isComputeLayer(layer) && computeInputs(layer.compute).some(input => layerDependsOn(input, target, layers, visited));
}

export function computationExpression(id: string, layers: readonly ViewerLayer[], titles: ReadonlyMap<string, string>, visited = new Set<string>()): string {
  const layer = layers.find(layer => layer.id === id);
  if (!layer || !isComputeLayer(layer) || visited.has(id)) return titles.get(id) ?? id;
  const next = new Set(visited).add(id);
  const inputs = computeInputs(layer.compute).map(input => computationExpression(input, layers, titles, next));
  if (layer.compute.kind === 'convert') inputs.push(`1 ${layer.compute.fromUnit} = ${layer.compute.toValue} ${layer.compute.toUnit}`);
  return `${layer.compute.kind}(${inputs.join(', ')})`;
}

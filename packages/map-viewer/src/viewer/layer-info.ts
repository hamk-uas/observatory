import type { DataCollection, DataComponent, DataFeature } from '@observatory/data';
import { getSTACDocumentPathSchemaInfo, type STACFieldScope, type STACSchemaInfo, type STACValuePathSegment } from '@observatory/data/metadata';
import { resolveHref } from '../markdown';
import { computeInputs, isComputeLayer, isLinearTrendOperation, isSpatialReductionOperation, type ViewerLayer } from './layers';
import type { RasterAsset } from './netcdf-source';
import { isRecord as record } from '@observatory/data/utils';

export interface RightsProvider { name: string; roles: string[]; href?: string; description?: string; extra: { key: string; label?: string; text: string }[] }
/** `label` and `description` come from the schemas of the document the field is declared in; `key` is the JSON key, or the
 * relation of a rights link (`link`). */
export interface RightsField { key: string; label?: string; description?: string; text: string; href?: string; link?: true; providers?: (RightsProvider | { text: string })[] }
/** Rights declared by the Collection an Item belongs to, beyond those the Item repeats. */
export interface CollectionRights { title: string; href?: string; catalogHref?: string; catalogPath?: readonly string[]; fields: RightsField[] }
export interface RightsSource { id: string; title: string; href?: string; catalogHref?: string; catalogPath?: readonly string[]; fields: RightsField[]; collection?: CollectionRights; loading?: boolean; error?: string }
export type LayerDetails = Readonly<Record<string, readonly RightsSource[]>>;
const fields = ['license', 'sci:citation', 'sci:doi', 'sci:publications', 'providers', 'attribution', 'copyright', 'rights', 'credits', 'terms', 'use_constraints', 'access_constraints', 'other_constraints'];
const text = (value: unknown): string => typeof value === 'string' ? value : JSON.stringify(value, null, 2);

function providerDetails(value: unknown, baseHref?: string): RightsProvider | { text: string } {
  if (!record(value) || typeof value.name !== 'string' || !value.name.trim()
    || (value.roles !== undefined && (!Array.isArray(value.roles) || !value.roles.every(role => typeof role === 'string')))
    || (value.url !== undefined && typeof value.url !== 'string')
    || (value.description !== undefined && typeof value.description !== 'string')) return { text: text(value) };
  const href = typeof value.url === 'string' ? resolveHref(value.url, baseHref, false) : undefined;
  return {
    name: value.name, roles: Array.isArray(value.roles) ? value.roles : [], href,
    description: typeof value.description === 'string' ? value.description : undefined,
    extra: Object.entries(value).filter(([key]) => !['name', 'roles', 'description'].includes(key) && (key !== 'url' || !href))
      .map(([key, value]) => ({ key, text: text(value) })),
  };
}

/** Preserve published declarations, including unknown/custom rights, without inferring permissions. */
export function rightsFields(metadata: Readonly<Record<string, unknown>>, baseHref?: string): RightsField[] {
  const result = fields.flatMap((key): RightsField[] => {
    const value = metadata[key];
    if (value === undefined || value === null || value === '') return [];
    const href = key === 'sci:doi' && typeof value === 'string'
      ? resolveHref(value.startsWith('10.') ? `https://doi.org/${value}` : value, baseHref, false)
      : typeof value === 'string' && /^https?:\/\//.test(value) ? resolveHref(value, baseHref, false) : undefined;
    return [{ key, text: text(value), href, ...(key === 'providers' && Array.isArray(value) && value.length
      ? { providers: value.map(provider => providerDetails(provider, baseHref)) } : {}) }];
  });
  if (Array.isArray(metadata.links)) for (const link of metadata.links) {
    if (!record(link) || !['license', 'cite-as', 'copyright', 'terms-of-service'].includes(String(link.rel)) || typeof link.href !== 'string') continue;
    result.push({ key: String(link.rel), text: typeof link.title === 'string' ? link.title : link.href, href: resolveHref(link.href, baseHref, false), link: true });
  }
  return result;
}

/** Schema help for paths in a document's fields, trying the scopes in order (an Item's rights mix properties and top-level fields). */
export type RightsDescriber = (path: readonly STACValuePathSegment[]) => STACSchemaInfo | undefined;

export function documentDescriber(component: DataComponent, scopes: readonly STACFieldScope[], locale?: string): RightsDescriber {
  const context = { type: component.type, stacVersion: component.stac_version, stacExtensions: component.stac.raw.stac_extensions, schemas: component.context.schemas };
  return path => scopes.reduce<STACSchemaInfo | undefined>((found, scope) => found ?? getSTACDocumentPathSchemaInfo(context, scope, path, locale), undefined);
}

/** Adds schema titles and descriptions; link relations keep their raw names. Applied after deduplication, which compares raw fields. */
export function describeRights(fields: readonly RightsField[], describe: RightsDescriber | undefined): RightsField[] {
  if (!describe) return [...fields];
  return fields.map(field => {
    if (field.link) return field;
    const info = describe([field.key]);
    const providers = field.providers?.map((provider, index) => 'text' in provider ? provider
      : { ...provider, extra: provider.extra.map(extra => ({ ...extra, label: describe(['providers', index, extra.key])?.title })) });
    return { ...field, label: info?.title, description: info?.description, ...providers ? { providers } : {} };
  });
}

export function featureRights(feature: DataFeature, catalogHref?: string, assets: readonly Pick<RasterAsset, 'key' | 'href' | 'metadata'>[] = [],
  collection?: DataCollection, collectionCatalogHref?: string, locale?: string): RightsSource[] {
  const metadata = { ...feature.stac.raw, ...feature.effectiveProperties };
  const own = rightsFields(metadata, feature.href);
  const title = String(metadata.title ?? feature.id);
  const result: RightsSource[] = [{ id: feature.href, title, href: resolveHref(feature.href, undefined, false),
    catalogHref: catalogHref && resolveHref(catalogHref, feature.href, false), fields: describeRights(own, documentDescriber(feature, ['properties', 'component'], locale)),
    ...collectionRights(collection, own, collectionCatalogHref, locale) }];
  for (const asset of assets) {
    const assetFields = rightsFields(asset.metadata, feature.href);
    if (!assetFields.length || assetFields.every(field => own.some(original => JSON.stringify(original) === JSON.stringify(field)))) continue;
    result.push({ id: `${feature.href}#${asset.key}`, title: `${title}: ${asset.key}`, href: resolveHref(asset.href, feature.href, false),
      catalogHref: result[0]!.catalogHref, fields: describeRights(assetFields, documentDescriber(feature, ['asset'], locale)) });
  }
  return result;
}

/** STAC Collection-level rights (license, providers, citation, ...) that apply to the Item but that it does not repeat. */
function collectionRights(collection: DataCollection | undefined, own: readonly RightsField[], catalogHref?: string, locale?: string): { collection?: CollectionRights } {
  if (!collection) return {};
  const metadata = { ...collection.stac.raw, ...collection.effectiveProperties };
  const fields = rightsFields(metadata, collection.href).filter(field => !own.some(original => JSON.stringify(original) === JSON.stringify(field)));
  return fields.length ? { collection: { title: String(metadata.title ?? collection.id), href: resolveHref(collection.href, undefined, false),
    catalogHref: catalogHref && resolveHref(catalogHref, undefined, false), fields: describeRights(fields, documentDescriber(collection, ['component', 'properties'], locale)) } } : {};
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
  else if (isSpatialReductionOperation(layer.compute) && layer.compute.spatialCorrelation) inputs.push(layer.compute.spatialCorrelation);
  else if (isLinearTrendOperation(layer.compute)) {
    if (layer.compute.startDate || layer.compute.endDate) inputs.push(`${layer.compute.startDate ?? ''}..${layer.compute.endDate ?? ''}`);
    if (layer.compute.obsNoise && layer.compute.obsNoise !== 'auto') inputs.push(layer.compute.obsNoise);
  }
  return `${layer.compute.kind}(${inputs.join(', ')})`;
}

import type { DataCollection, DataComponent, DataFeature } from '@observatory/data';
import { getSTACDocumentPathSchemaInfo, type STACFieldScope, type STACSchemaInfo, type STACValuePathSegment } from '@observatory/data/metadata';
import { resolveHref } from '../markdown';
import { computeInputs, isComputeLayer, isDlmTrendOperation, isGeometryLayer, isLinearTrendOperation, isSeriesLayer, isSpatialReduction, isSpatialReductionOperation, isTrendOperation, type ViewerLayer } from './layers';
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
    const op = layer.compute;
    if (op.startDate || op.endDate) inputs.push(`${op.startDate ?? ''}..${op.endDate ?? ''}`);
    if (op.fixedObsStd !== undefined) inputs.push(`fixedObs=${op.fixedObsStd}`);
    else if (op.obsNoise && op.obsNoise !== 'auto') inputs.push(op.obsNoise);
    if (op.forecastDays && op.forecastDays > 0) inputs.push(`forecast=${op.forecastDays}d`);
  } else if (isDlmTrendOperation(layer.compute)) {
    const op = layer.compute;
    if (op.component && op.component !== 'level') inputs.push(`out=${op.component}`);
    if (op.harmonics !== undefined && op.harmonics !== 2) inputs.push(`harmonics=${op.harmonics}`);
    if (op.arOrder !== undefined && op.arOrder !== 1) inputs.push(`ar=${op.arOrder}`);
    if (op.fixedObsStd !== undefined) inputs.push(`fixedObs=${op.fixedObsStd}`);
    else if (op.obsNoise && op.obsNoise !== 'auto') inputs.push(`noise=${op.obsNoise}`);
    if (op.processStdGroups) inputs.push(`groups=${op.processStdGroups.join(':')}`);
    else if (op.seasonalProcessGrouping && op.seasonalProcessGrouping !== 'tied') inputs.push(`groups=${op.seasonalProcessGrouping}`);
    if (op.fixedProcessStd !== undefined) {
      inputs.push(`fixedProcess=${typeof op.fixedProcessStd === 'number' ? op.fixedProcessStd : op.fixedProcessStd.map(v => v ?? '_').join(':')}`);
    }
    if (op.fixedArCoefficients !== undefined) {
      inputs.push(`fixedAr=${typeof op.fixedArCoefficients === 'number' ? op.fixedArCoefficients : op.fixedArCoefficients.map(v => v ?? '_').join(':')}`);
    }
    if (op.periodDays !== undefined) inputs.push(`period=${op.periodDays}d`);
    if (op.forecastDays && op.forecastDays > 0) inputs.push(`forecast=${op.forecastDays}d`);
    if (op.startDate || op.endDate) inputs.push(`${op.startDate ?? ''}..${op.endDate ?? ''}`);
  }
  return `${layer.compute.kind}(${inputs.join(', ')})`;
}

export interface LayerTechnicalMetadata {
  readonly id: string;
  readonly title?: string;
  readonly kind: 'raster' | 'series' | 'geometry' | 'compute-raster' | 'compute-series';
  readonly operation?: string;
  readonly crs?: string;
  readonly sourceCrs?: string;
  readonly dims?: readonly string[];
  readonly shape?: readonly (number | undefined)[];
  readonly dtype?: string;
  readonly storageDtype?: string;
}

export type LayerTechnicalDetails = Readonly<Record<string, LayerTechnicalMetadata>>;

const SPATIAL_DIM_PATTERN = /^(?:x|y|lon|longitude|lat|latitude|easting|northing)$/i;

function isSpatialDimName(dim: string, index: number, dims: readonly string[]): boolean {
  if (SPATIAL_DIM_PATTERN.test(dim)) return true;
  if (dims.some(d => SPATIAL_DIM_PATTERN.test(d))) return false;
  return dims.length >= 2 && index >= dims.length - 2;
}

function runtimeSeriesOverrides(attrs: Readonly<Record<string, unknown>> | undefined) {
  if (!attrs) return {};
  const crs = typeof attrs['viewer:crs'] === 'string' ? attrs['viewer:crs'] : typeof attrs.crs === 'string' ? attrs.crs : undefined;
  const dims = Array.isArray(attrs['viewer:dims']) && attrs['viewer:dims'].every(d => typeof d === 'string')
    ? attrs['viewer:dims'] as string[] : undefined;
  const shape = Array.isArray(attrs['viewer:shape']) && attrs['viewer:shape'].every(n => typeof n === 'number' && Number.isFinite(n))
    ? attrs['viewer:shape'] as number[] : undefined;
  const dtype = typeof attrs['viewer:dtype'] === 'string' ? attrs['viewer:dtype'] : undefined;
  return { crs, dims, shape, dtype };
}

/**
 * Propagates CRS, array dimensions, shape, and runtime `dtype` across every layer and compute node in `layers`,
 * combining source/frame metadata in `base` with runtime series metadata in `computedAttrs`.
 */
export function propagateGraphTechnicalMetadata(
  layers: readonly ViewerLayer[],
  base: LayerTechnicalDetails = {},
  titles?: ReadonlyMap<string, string>,
  computedAttrs: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
): Record<string, LayerTechnicalMetadata> {
  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const resolved = new Map<string, LayerTechnicalMetadata>();
  const visiting = new Set<string>();

  const resolve = (id: string): LayerTechnicalMetadata | undefined => {
    const cached = resolved.get(id);
    if (cached) return cached;
    if (visiting.has(id)) return base[id];
    const layer = byId.get(id);
    if (!layer) return base[id];
    const title = titles?.get(id);
    if (!isComputeLayer(layer)) {
      const own = base[id]
        ? { ...base[id], ...(title && !base[id]!.title ? { title } : {}) }
        : isGeometryLayer(layer)
          ? { id, ...(title ? { title } : {}), kind: 'geometry' as const, crs: 'EPSG:4326' }
          : undefined;
      if (own) resolved.set(id, own);
      return own;
    }

    visiting.add(id);
    const op = layer.compute;
    const live = base[id];
    const runtime = runtimeSeriesOverrides(computedAttrs[id]);
    const nodeTitle = title ?? layer.name ?? `${op.kind}(${computeInputs(op).join(', ')})`;
    let meta: LayerTechnicalMetadata;

    if (op.kind === 'mask') {
      const input = resolve(op.input);
      meta = {
        id,
        title: nodeTitle,
        kind: 'compute-raster',
        operation: 'mask',
        crs: live?.crs ?? input?.crs,
        dims: live?.dims ?? input?.dims,
        shape: live?.shape ?? input?.shape,
        dtype: live?.dtype ?? input?.dtype ?? 'float64',
      };
    } else if (op.kind === 'area') {
      const input = resolve(op.input);
      const dims = live?.dims ?? input?.dims;
      const shape = live?.shape ?? (dims && input?.shape && input.shape.length === dims.length
        ? input.shape.map((size, idx) => isSpatialDimName(dims[idx]!, idx, dims) ? size : 1)
        : undefined);
      meta = {
        id,
        title: nodeTitle,
        kind: 'compute-raster',
        operation: 'area',
        crs: live?.crs ?? input?.crs,
        ...(dims ? { dims } : {}),
        ...(shape ? { shape } : {}),
        dtype: 'float64',
      };
    } else if (op.kind === 'multiply') {
      const left = resolve(op.left);
      const right = resolve(op.right);
      const dims = live?.dims ?? left?.dims ?? right?.dims;
      const shape = live?.shape ?? (left?.shape && right?.shape && left.shape.length === right.shape.length
        ? left.shape.map((l, idx) => {
          const r = right.shape![idx];
          return l !== undefined && r !== undefined ? Math.max(l, r) : (l ?? r);
        })
        : (left?.shape ?? right?.shape));
      meta = {
        id,
        title: nodeTitle,
        kind: 'compute-raster',
        operation: 'multiply',
        crs: live?.crs ?? left?.crs ?? right?.crs,
        ...(dims ? { dims } : {}),
        ...(shape ? { shape } : {}),
        dtype: 'float64',
      };
    } else if (op.kind === 'convert') {
      const input = resolve(op.input);
      const series = isSeriesLayer(layer, layers);
      meta = {
        id,
        title: nodeTitle,
        kind: series ? 'compute-series' : 'compute-raster',
        operation: 'convert',
        crs: runtime.crs ?? live?.crs ?? input?.crs,
        dims: runtime.dims ?? live?.dims ?? input?.dims,
        shape: runtime.shape ?? live?.shape ?? input?.shape,
        dtype: 'float64',
      };
    } else if (isSpatialReduction(op.kind) && 'input' in op) {
      const input = resolve(op.input);
      const inDims = input?.dims;
      const nonSpatialIndices = inDims
        ? inDims.map((_, idx) => idx).filter(idx => !isSpatialDimName(inDims[idx]!, idx, inDims))
        : [];
      const dims = runtime.dims ?? (nonSpatialIndices.length && inDims ? nonSpatialIndices.map(idx => inDims[idx]!) : ['time']);
      const shape = runtime.shape ?? (nonSpatialIndices.length && input?.shape && input.shape.length === inDims?.length
        ? nonSpatialIndices.map(idx => input.shape![idx])
        : undefined);
      meta = {
        id,
        title: nodeTitle,
        kind: 'compute-series',
        operation: op.kind,
        crs: runtime.crs ?? input?.crs,
        dims,
        ...(shape ? { shape } : {}),
        dtype: runtime.dtype ?? 'float64',
      };
    } else if (isTrendOperation(op)) {
      const input = resolve(op.input);
      meta = {
        id,
        title: nodeTitle,
        kind: 'compute-series',
        operation: op.kind,
        crs: runtime.crs ?? input?.crs,
        dims: runtime.dims ?? input?.dims ?? ['time'],
        ...(runtime.shape ?? input?.shape ? { shape: runtime.shape ?? input?.shape } : {}),
        dtype: 'float64',
      };
    } else {
      meta = { id, title: nodeTitle, kind: 'compute-series', dtype: 'float64' };
    }

    visiting.delete(id);
    resolved.set(id, meta);
    return meta;
  };

  for (const layer of layers) resolve(layer.id);
  return Object.fromEntries(resolved);
}

/** Ordered dependency nodes (inputs first, output last, deduplicated) of a computational graph rooted at `ids`. */
export function computationGraphNodes(
  ids: readonly string[],
  layers: readonly ViewerLayer[],
  technical: LayerTechnicalDetails,
): LayerTechnicalMetadata[] {
  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const visited = new Set<string>();
  const ordered: LayerTechnicalMetadata[] = [];
  const visit = (id: string) => {
    if (visited.has(id)) return;
    visited.add(id);
    const layer = byId.get(id);
    if (layer && isComputeLayer(layer)) {
      for (const dep of computeInputs(layer.compute)) visit(dep);
    }
    const meta = technical[id];
    if (meta) ordered.push(meta);
  };
  for (const id of ids) visit(id);
  return ordered;
}

/** Formats dimension names and optional axis lengths, e.g. `time (366), y (1 200), x (800)`. */
export function formatLayerDimensions(
  dims: readonly string[] | undefined,
  shape: readonly (number | undefined)[] | undefined,
  formatCount: (value: number) => string = String,
): string | undefined {
  if (!dims?.length) return undefined;
  return dims.map((dim, idx) => {
    const size = shape?.[idx];
    return typeof size === 'number' && Number.isFinite(size) ? `${dim} (${formatCount(size)})` : dim;
  }).join(', ');
}


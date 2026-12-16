import type { GeometryState, useLayerViewer } from './useLayerViewer';
import { normalizeCRSCode, type DataFeature } from '@observatory/data';
import { computeInputs, isComputeLayer, isDataLayer, isGeometryLayer, sourceCatalogHref, type CatalogLink, type ComputeInputOption, type GeometryLayer, type ViewerFeature, type ViewerLayer } from './layers';
import type { GeometryLibrary } from './geometry';
import { defaultViewerContext } from './context';
import { featureRights, propagateGraphTechnicalMetadata, rightsFields, type LayerDetails, type LayerTechnicalDetails, type LayerTechnicalMetadata } from './layer-info';
import { resolveHref as safeHref } from '../markdown';
import { featureCollection } from './collection-metadata';
import type { RasterDisplay } from './raster-tiles';
import { extractMultiscaleLevels, type RasterMultiscaleLevel } from './netcdf-source';
import { frameProjection } from './spatial-computation';
import { spatialGeometries } from '../catalog/spatial';
import { asRecord as record } from '@observatory/data/utils';

type Sessions = ReturnType<typeof useLayerViewer>['sessions']['value'];

/** Original sources and rights of each data and geometry layer, as shown by the layer (and chart) information panels.
 * Rights of each Item's Collection are included once the Collection has loaded (reactively; loading starts here).
 * STAC Browser links come from each source's catalog path through catalogLink: the source itself, its Collection when that
 * is the parent node of the path (same ID), and the member Items of a Collection source (the path plus the member's ID).
 * Geometry layers name geometries of `library`, the viewer context's `geometries`. */
export function buildLayerDetails(layers: readonly ViewerLayer[], sources: readonly ViewerFeature[], sessions: Sessions,
  geometries: Readonly<Record<string, GeometryState>>, catalogLink?: CatalogLink, locale?: string,
  library: GeometryLibrary = defaultViewerContext.geometries): LayerDetails {
  const absolute = (href: string | undefined) => href ? safeHref(href, window.location.href, false) : undefined;
  const link = (path: readonly string[] | undefined) => absolute(path && catalogLink?.(path));
  /** The feature's Collection rights (unless the Collection is the source itself) with its catalog link when the path places it. */
  const collectionOf = (feature: DataFeature, path: readonly string[] | undefined, source: DataFeature) => {
    const collection = featureCollection(feature);
    if (!collection || collection.href === source.href) return {};
    const catalogPath = path && path.length > 1 && path.at(-2) === collection.id ? path.slice(0, -1) : undefined;
    return { collection, catalogPath, catalogHref: link(catalogPath) };
  };
  // Catalog paths go along with the links, so hosts can open them in their paired catalog tab (see CatalogNodeLink).
  const rights = (feature: DataFeature, catalogHref: string | undefined, assets: Parameters<typeof featureRights>[2], path: readonly string[] | undefined, source: DataFeature) => {
    const { collection, catalogHref: collectionCatalogHref, catalogPath: collectionPath } = collectionOf(feature, path, source);
    const result = featureRights(feature, catalogHref, assets, collection, collectionCatalogHref, locale);
    if (catalogHref && path) result.forEach(entry => { entry.catalogPath = path; });
    if (result[0]?.collection?.catalogHref) result[0].collection.catalogPath = collectionPath;
    return result;
  };
  return Object.fromEntries(layers.flatMap(layer => {
    if (isGeometryLayer(layer)) {
      const source = library.source(layer.geometry);
      return [[layer.id, [{ id: layer.geometry, title: geometryLayerTitle(layer, geometries),
        href: source?.href && safeHref(source.href, window.location.href, false), fields: rightsFields(source?.metadata ?? {}, source?.href) }]]];
    }
    if (!isDataLayer(layer)) return [];
    const entry = sources.find(source => source.id === layer.featureId);
    const state = sessions.find(session => session.href === entry?.href)?.state;
    const feature = state?.feature ?? entry?.feature;
    if (!feature) return [[layer.id, [{ id: entry?.href ?? layer.featureId, title: state?.title ?? layer.featureId,
      fields: [], loading: !state?.error, error: state?.error }]]];
    const catalogHref = absolute(sourceCatalogHref(entry, catalogLink));
    const selection = state?.raster?.resolveSelection(layer.variable) ?? layer.variable;
    const assets = state?.raster ? state.raster.groups.filter(group => group.variables.some(variable => variable.name === selection)).flatMap(group => group.assets)
      : feature.dataAssets.map(asset => ({ key: asset.key, href: asset.href, metadata: { ...asset.effectiveProperties } }));
    const originals = state?.raster?.sourceFeatures ?? [];
    const path = entry?.catalogPath;
    return [[layer.id, [...rights(feature, catalogHref, assets, path, feature), ...originals.flatMap(original => {
      const memberPath = path && original !== feature ? [...path, original.id] : undefined;
      return rights(original, link(memberPath), original.dataAssets.map(asset => ({ key: asset.key, href: asset.href, metadata: { ...asset.effectiveProperties } })),
        memberPath, feature);
    })]]];
  }));
}

export function geometryLayerTitle(layer: GeometryLayer, geometries: Readonly<Record<string, GeometryState>>): string {
  return layer.name ?? geometries[layer.geometry]?.title ?? layer.geometry;
}

/** Layer titles used in computation expressions of the information panels. */
export function layerInfoTitles(layers: readonly ViewerLayer[], geometries: Readonly<Record<string, GeometryState>>): ComputeInputOption[] {
  return layers.map(layer => ({ id: layer.id, title: isGeometryLayer(layer) ? geometryLayerTitle(layer, geometries)
    : isComputeLayer(layer) ? layer.name ?? `${layer.compute.kind}(${computeInputs(layer.compute).join(',')})` : layer.variable }));
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string') ? value as string[] : undefined;
}

function numberList(value: unknown): number[] | undefined {
  return Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'number' && Number.isFinite(item)) ? value as number[] : undefined;
}

/**
 * Builds CRS, dimensions, shape, and `dtype` metadata for every layer and computation node in the viewer.
 */
export function buildLayerTechnicalDetails(
  layers: readonly ViewerLayer[],
  sources: readonly ViewerFeature[],
  sessions: Sessions,
  geometries: Readonly<Record<string, GeometryState>>,
  rasters: readonly RasterDisplay[] = [],
  computedMetadata: Readonly<Record<string, Readonly<Record<string, unknown>>>> = {},
  library: GeometryLibrary = defaultViewerContext.geometries,
): LayerTechnicalDetails {
  const titles = new Map(layerInfoTitles(layers, geometries).map(item => [item.id, item.title]));
  const base: Record<string, LayerTechnicalMetadata> = {};

  for (const layer of layers) {
    const title = titles.get(layer.id);
    if (isGeometryLayer(layer)) {
      const source = library.source(layer.geometry);
      const rawSourceCrs = source?.metadata?.crs;
      const sourceCrs = typeof rawSourceCrs === 'string' ? (normalizeCRSCode(rawSourceCrs) ?? rawSourceCrs) : undefined;
      base[layer.id] = {
        id: layer.id,
        title,
        kind: 'geometry',
        crs: 'EPSG:4326',
        ...(sourceCrs && sourceCrs !== 'EPSG:4326' ? { sourceCrs } : {}),
      };
      continue;
    }

    const display = rasters.find(raster => raster.id === layer.id);
    if (display) {
      const { frame } = display;
      const crs = frameProjection(frame);
      const multiscales = extractMultiscaleLevels(frame.info, frame.variable, record(frame.asset.metadata['cube:dimensions']), crs);
      base[layer.id] = {
        id: layer.id,
        title,
        kind: isComputeLayer(layer) ? 'compute-raster' : 'raster',
        ...(isComputeLayer(layer) ? { operation: layer.compute.kind } : {}),
        crs,
        dims: [...frame.variable.dims],
        shape: [...frame.variable.shape],
        ...(frame.variable.dtype ? { dtype: frame.variable.dtype } : {}),
        ...(!isComputeLayer(layer) && frame.variable.storageDtype ? { storageDtype: frame.variable.storageDtype } : {}),
        ...(multiscales ? { multiscales } : {}),
      };
      continue;
    }

    if (!isDataLayer(layer)) continue;
    const entry = sources.find(source => source.id === layer.featureId);
    const state = sessions.find(session => session.href === entry?.href)?.state;
    const feature = state?.feature ?? entry?.feature;
    if (state?.raster) {
      const selection = state.raster.resolveSelection(layer.variable);
      const variable = state.raster.variables.find(v => v.name === selection);
      const meta = variable?.metadata;
      const crs = typeof meta?.['viewer:crs'] === 'string' ? meta['viewer:crs']
        : feature ? (normalizeCRSCode(feature.effectiveProperties['proj:code'] ?? feature.effectiveProperties['proj:epsg']) ?? 'EPSG:4326')
        : undefined;
      const dims = stringList(meta?.['viewer:dims']) ?? stringList(meta?.dimensions);
      const shape = numberList(meta?.['viewer:shape']);
      const dtype = typeof meta?.['viewer:dtype'] === 'string' ? meta['viewer:dtype'] : undefined;
      const storageDtype = typeof meta?.['viewer:storage-dtype'] === 'string' ? meta['viewer:storage-dtype'] : undefined;
      const rawMultiscales = meta?.['viewer:multiscales'];
      const multiscales = Array.isArray(rawMultiscales) && rawMultiscales.length > 1
        ? rawMultiscales as readonly RasterMultiscaleLevel[]
        : undefined;
      base[layer.id] = {
        id: layer.id,
        title,
        kind: 'raster',
        ...(crs ? { crs } : {}),
        ...(dims ? { dims } : {}),
        ...(shape ? { shape } : {}),
        ...(dtype ? { dtype } : {}),
        ...(storageDtype ? { storageDtype } : {}),
        ...(multiscales ? { multiscales } : {}),
      };
    } else if (state && !['idle', 'preparing'].includes(state.status)) {
      const props = feature?.effectiveProperties;
      const crs = props
        ? (normalizeCRSCode(props['proj:code'] ?? props['proj:epsg'])
          ?? (feature && spatialGeometries(feature.stac.raw).length ? 'EPSG:4326' : undefined))
        : undefined;
      const cubeDims = record(props?.['cube:dimensions']);
      const declaredTimeDim = cubeDims
        ? Object.entries(cubeDims).find(([, dim]) => record(dim)?.type === 'temporal')?.[0]
        : undefined;
      base[layer.id] = {
        id: layer.id,
        title,
        kind: 'series',
        ...(crs ? { crs } : {}),
        dims: [declaredTimeDim ?? 'time'],
        dtype: 'float64',
      };
    }
  }

  return propagateGraphTechnicalMetadata(layers, base, titles, computedMetadata);
}

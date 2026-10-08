import type { GeometryState, useLayerViewer } from './useLayerViewer';
import { computeInputs, isComputeLayer, isDataLayer, isGeometryLayer, type ComputeInputOption, type GeometryLayer, type ViewerFeature, type ViewerLayer } from './layers';
import { geometrySource } from './geometry';
import { featureRights, rightsFields, type LayerDetails } from './layer-info';
import { resolveHref as safeHref } from '../markdown';

type Sessions = ReturnType<typeof useLayerViewer>['sessions']['value'];

/** Original sources and rights of each data and geometry layer, as shown by the layer (and chart) information panels. */
export function buildLayerDetails(layers: readonly ViewerLayer[], sources: readonly ViewerFeature[], sessions: Sessions,
  geometries: Readonly<Record<string, GeometryState>>): LayerDetails {
  return Object.fromEntries(layers.flatMap(layer => {
    if (isGeometryLayer(layer)) {
      const source = geometrySource(layer.geometry);
      return [[layer.id, [{ id: layer.geometry, title: geometryLayerTitle(layer, geometries),
        href: source?.href && safeHref(source.href, window.location.href, false), fields: rightsFields(source?.metadata ?? {}, source?.href) }]]];
    }
    if (!isDataLayer(layer)) return [];
    const entry = sources.find(source => source.id === layer.featureId);
    const state = sessions.find(session => session.href === entry?.href)?.state;
    const feature = state?.feature ?? entry?.feature;
    if (!feature) return [[layer.id, [{ id: entry?.href ?? layer.featureId, title: state?.title ?? layer.featureId,
      fields: [], loading: !state?.error, error: state?.error }]]];
    const catalogHref = entry?.catalogHref && safeHref(entry.catalogHref, window.location.href, false);
    const selection = state?.raster?.resolveSelection(layer.variable) ?? layer.variable;
    const assets = state?.raster ? state.raster.groups.filter(group => group.variables.some(variable => variable.name === selection)).flatMap(group => group.assets)
      : feature.dataAssets.map(asset => ({ key: asset.key, href: asset.href, metadata: { ...asset.effectiveProperties } }));
    const originals = state?.raster?.sourceFeatures ?? [];
    return [[layer.id, [...featureRights(feature, catalogHref, assets), ...originals.flatMap(original => featureRights(original, undefined,
      original.dataAssets.map(asset => ({ key: asset.key, href: asset.href, metadata: { ...asset.effectiveProperties } }))))]]];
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

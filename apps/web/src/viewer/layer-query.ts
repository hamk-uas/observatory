import { isDataLayer, isGeometryLayer, type ViewerLayer } from '@observatory/map-viewer/viewer/layers';
import { parseGeometryDefinition } from '@observatory/map-viewer/viewer/geometry';

export const defaultCatalogHref = 'https://lake.fmi.fi/hiket-stac/catalog.json';

export interface FeatureReference { id: string; path: string[] }
/** A feature variable (`<feature alias>.<variable>`) or a standalone geometry such as `builtin(finland_administrative)`, optionally followed by `.<layer name>`. */
export type LayerReference = ViewerLayer;
export interface ViewerQuery { features: FeatureReference[]; layers: LayerReference[] }

const aliasPattern = /^[a-z]{1,2}$/;
// Catalog IDs escape parentheses, so an unescaped call form is always a geometry definition.
const geometryPattern = /^[A-Za-z_]\w*\(/;
const encodePart = (value: string) => encodeURIComponent(value).replaceAll('.', '%2E').replaceAll('(', '%28').replaceAll(')', '%29');

export function parseLayerQuery(query: Record<string, unknown>): ViewerQuery {
  const entries = Object.entries(query).filter(([key]) => aliasPattern.test(key));
  const aliases = new Set(entries.map(([key]) => key));
  const features: FeatureReference[] = [];
  const layers: LayerReference[] = [];
  for (const [id, value] of entries) {
    if (typeof value !== 'string' || !value) throw new Error(`Invalid viewer entry: ${id}`);
    if (geometryPattern.test(value)) {
      const [, definition = value, name] = /^([^()]*\([^()]*\))\.(.+)$/.exec(value) ?? [];
      if (!parseGeometryDefinition(definition)) throw new Error(`Invalid geometry definition in viewer entry ${id}: ${value}`);
      layers.push(name === undefined ? { id, geometry: definition } : { id, geometry: definition, name: decodeURIComponent(name) });
      continue;
    }
    const parts = value.split('.').map(part => decodeURIComponent(part));
    if (parts.some(part => !part)) throw new Error(`Empty ID in viewer entry: ${id}`);
    if (aliases.has(parts[0]!)) {
      if (parts.length !== 2) throw new Error(`Invalid layer reference: ${id}`);
      layers.push({ id, featureId: parts[0]!, variable: parts[1]! });
    } else {
      features.push({ id, path: parts });
    }
  }
  for (const layer of layers.filter(isDataLayer)) {
    if (!features.some(feature => feature.id === layer.featureId)) throw new Error(`Layer ${layer.id} must reference a feature.`);
  }
  return { features, layers };
}

export function serializeLayerQuery(value: ViewerQuery): Record<string, string> {
  const query: Record<string, string> = {};
  const used = new Set<string>();
  for (const entry of [...value.features, ...value.layers]) {
    if (!aliasPattern.test(entry.id) || used.has(entry.id)) throw new Error(`Invalid or duplicate viewer alias: ${entry.id}`);
    used.add(entry.id);
  }
  for (const feature of value.features) query[feature.id] = feature.path.map(encodePart).join('.');
  for (const layer of value.layers) query[layer.id] = isGeometryLayer(layer) ? layer.geometry + (layer.name ? `.${encodePart(layer.name)}` : '') : `${layer.featureId}.${encodePart(layer.variable)}`;
  parseLayerQuery(query);
  return query;
}

export function nextViewerAlias(ids: Iterable<string>): string {
  const used = new Set(ids);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (const prefix of ['', ...letters]) {
    for (const suffix of letters) {
      const candidate = prefix + suffix;
      if (!used.has(candidate)) return candidate;
    }
  }
  throw new Error('The viewer URL supports at most 702 entries.');
}

export function featureViewerQuery(path: string[], variables: readonly string[]): Record<string, string> {
  const features = [{ id: 'a', path }];
  const layers: LayerReference[] = [];
  for (const variable of new Set(variables)) layers.push({ id: nextViewerAlias(['a', ...layers.map(layer => layer.id)]), featureId: 'a', variable });
  return serializeLayerQuery({ features, layers });
}
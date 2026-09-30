import type { DataFeature } from '@observatory/data';
import type { ChunkVariable } from '@observatory/data/ndarray';

export interface ViewerFeature { id: string; href: string; collectionHref?: string; catalogHref?: string; feature?: DataFeature }
/** A variable of a feature, shown as a chart series or a raster. */
export interface DataLayer { id: string; featureId: string; variable: string }
/** A standalone region-of-interest geometry, for example `builtin(finland_administrative)`. `name` overrides the registered title. */
export interface GeometryLayer { id: string; geometry: string; name?: string }
export type ViewerLayer = DataLayer | GeometryLayer;
export function isGeometryLayer(layer: ViewerLayer): layer is GeometryLayer {
  return typeof (layer as Partial<GeometryLayer>).geometry === 'string';
}
export function isDataLayer(layer: ViewerLayer): layer is DataLayer {
  return !isGeometryLayer(layer);
}
export interface ChartLayer extends DataLayer {
  definition: ChunkVariable;
  sourceTitle: string;
  /** Series engine source holding this feature's data. */
  source: string;
  order: number;
}
export interface LayerChart { id: string; title: string; layers: ChartLayer[] }

export function groupLayerCharts(layers: readonly ChartLayer[]): LayerChart[] {
  const groups = new Map<string, LayerChart>();
  for (const layer of layers) {
    const standardName = layer.definition.metadata?.['cf:standard_name'];
    const definition = typeof standardName === 'string' ? standardName.trim() : '';
    const id = definition ? `cf:${definition}` : `layer:${layer.id}`;
    let group = groups.get(id);
    if (!group) {
      group = { id, title: definition || layer.variable, layers: [] };
      groups.set(id, group);
    }
    group.layers.push(layer);
  }
  return [...groups.values()];
}

/** A Layers row: one raster layer, one geometry layer, or all tabular layers of one feature. Geometry rows have no `featureId`. */
export interface LayerRow { id: string; featureId?: string; raster: boolean; geometry: boolean; layers: ViewerLayer[] }

export function groupLayerRows(layers: readonly ViewerLayer[], rasterIds: ReadonlySet<string> = new Set()): LayerRow[] {
  const rows: LayerRow[] = [];
  for (const layer of layers) {
    if (isGeometryLayer(layer)) { rows.push({ id: layer.id, raster: false, geometry: true, layers: [layer] }); continue; }
    const raster = rasterIds.has(layer.id);
    const row = raster ? undefined : rows.find(candidate => !candidate.raster && !candidate.geometry && candidate.featureId === layer.featureId);
    if (row) row.layers.push(layer);
    else rows.push({ id: layer.id, featureId: layer.featureId, raster, geometry: false, layers: [layer] });
  }
  return rows;
}

/** Moves a row (identified by its first layer) to the position of the target row. */
export function reorderLayerRows(rows: readonly LayerRow[], moving: string, target: string): ViewerLayer[] {
  const from = rows.findIndex(row => row.id === moving);
  const to = rows.findIndex(row => row.id === target);
  const reordered = [...rows];
  if (from >= 0 && to >= 0 && from !== to) reordered.splice(to, 0, ...reordered.splice(from, 1));
  return reordered.flatMap(row => row.layers);
}

export function reorderLayers<Layer extends ViewerLayer>(layers: readonly Layer[], moving: string, target: string): Layer[] {
  const from = layers.findIndex(layer => layer.id === moving);
  const to = layers.findIndex(layer => layer.id === target);
  if (from < 0 || to < 0 || from === to) return [...layers];
  const reordered = [...layers];
  const [layer] = reordered.splice(from, 1);
  reordered.splice(to, 0, layer!);
  return reordered;
}
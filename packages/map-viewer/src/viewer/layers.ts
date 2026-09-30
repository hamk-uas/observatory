import type { DataFeature } from '@observatory/data';
import type { ChunkVariable } from '@observatory/data/ndarray';

export interface ViewerFeature { id: string; href: string; collectionHref?: string; catalogHref?: string; feature?: DataFeature }
export interface ViewerLayer { id: string; featureId: string; variable: string }
export interface ChartLayer extends ViewerLayer {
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

/** A Layers row: one raster layer, or all tabular layers of one feature. */
export interface LayerRow { id: string; featureId: string; raster: boolean; layers: ViewerLayer[] }

export function groupLayerRows(layers: readonly ViewerLayer[], rasterIds: ReadonlySet<string> = new Set()): LayerRow[] {
  const rows: LayerRow[] = [];
  for (const layer of layers) {
    const raster = rasterIds.has(layer.id);
    const row = raster ? undefined : rows.find(candidate => !candidate.raster && candidate.featureId === layer.featureId);
    if (row) row.layers.push(layer);
    else rows.push({ id: layer.id, featureId: layer.featureId, raster, layers: [layer] });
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

export function reorderLayers(layers: readonly ViewerLayer[], moving: string, target: string): ViewerLayer[] {
  const from = layers.findIndex(layer => layer.id === moving);
  const to = layers.findIndex(layer => layer.id === target);
  if (from < 0 || to < 0 || from === to) return [...layers];
  const reordered = [...layers];
  const [layer] = reordered.splice(from, 1);
  reordered.splice(to, 0, layer!);
  return reordered;
}
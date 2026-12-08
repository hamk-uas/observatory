import type { DataFeature } from '@observatory/data';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { validateUnitConversion, type UnitConversion } from './unit-conversion';
import type { MarkdownSource } from '../markdown';

/**
 * A source document of the viewer. href locates it; catalogPath identifies it in the host's STAC catalog (IDs below the
 * root), from which the host's CatalogLink builds STAC Browser links for it, its Collection and its member Items.
 * catalogHref is an explicit catalog link for the document itself and takes precedence.
 */
export interface ViewerFeature { id: string; href: string; collectionHref?: string; catalogHref?: string; catalogPath?: readonly string[]; feature?: DataFeature }
/** Host route of a STAC catalog node, by its catalog path; undefined when the host has no catalog view. */
export type CatalogLink = (path: readonly string[]) => string | undefined;
/** The STAC Browser link of a viewer source: its explicit catalogHref, else its catalog path's link. */
export function sourceCatalogHref(source: ViewerFeature | undefined, catalogLink?: CatalogLink): string | undefined {
  return source?.catalogHref ?? (source?.catalogPath && catalogLink?.(source.catalogPath));
}
/** A variable of a feature, shown as a chart series or a raster. */
/**
 * View state of a layer. `colorMinimum`/`colorMaximum` override the default raster color scale of the layer whose
 * scale they set (see `rasterScaleId`); they are saved only when changed from the default in edit mode.
 */
export interface LayerState { id: string; hidden?: boolean; keepListed?: boolean; hideFootprint?: boolean; hideLabel?: boolean; colorMinimum?: number; colorMaximum?: number }
export interface DataLayer extends LayerState { featureId: string; variable: string }
/** A standalone region-of-interest geometry, for example `builtin(finland_administrative)`. `name` overrides the registered title. */
export interface GeometryLayer extends LayerState { geometry: string; name?: string; geojsonNormalized?: boolean }
export type SpatialReductionKind = 'sum' | 'mean' | 'weighted-sum' | 'weighted-mean';
export function isSpatialReduction(kind: ComputeOperation['kind']): kind is SpatialReductionKind {
  return kind === 'sum' || kind === 'mean' || kind === 'weighted-sum' || kind === 'weighted-mean';
}
export type ComputeOperation = { kind: 'mask'; input: string; geometry: string } | { kind: 'multiply'; left: string; right: string } | { kind: SpatialReductionKind | 'area'; input: string }
  | ({ kind: 'convert'; input: string } & UnitConversion);
export interface ComputeLayer extends LayerState { compute: ComputeOperation; name?: string; unit?: string }
export interface ComputeInputOption { id: string; title: string; kind?: 'raster' | 'geometry' | 'series'; computed?: boolean }
export function validComputeSelection(operation: ComputeOperation, inputs: readonly ComputeInputOption[]): boolean {
  return computeInputs(operation).every((id, index) => inputs.some(input => input.id === id
    && (operation.kind === 'convert' ? input.kind === 'raster' || (input.kind === 'series' && input.computed)
      : input.kind === (operation.kind === 'mask' && index === 1 ? 'geometry' : 'raster'))));
}
export type ViewerLayer = DataLayer | GeometryLayer | ComputeLayer;
export function isComputeLayer(layer: ViewerLayer): layer is ComputeLayer { return 'compute' in layer; }
export function computeInputs(operation: ComputeOperation): string[] {
  return operation.kind === 'multiply' ? [operation.left, operation.right] : operation.kind === 'mask' ? [operation.input, operation.geometry] : [operation.input];
}
export function isSeriesLayer(layer: ViewerLayer, layers: readonly ViewerLayer[], visited = new Set<string>()): boolean {
  if (!isComputeLayer(layer) || visited.has(layer.id)) return false;
  if (isSpatialReduction(layer.compute.kind)) return true;
  if (layer.compute.kind !== 'convert') return false;
  const inputId = layer.compute.input;
  const input = layers.find(candidate => candidate.id === inputId);
  return !!input && isSeriesLayer(input, layers, new Set(visited).add(layer.id));
}
/** Masks and spatial reductions retain the input quantity; products name both quantities. */
export function layerVariableName(layer: ViewerLayer, layers: readonly ViewerLayer[], visited = new Set<string>()): string {
  if (isDataLayer(layer)) return layer.variable;
  if (!isComputeLayer(layer) || visited.has(layer.id)) return '';
  if (layer.compute.kind === 'area') return 'Cell area';
  const next = new Set(visited).add(layer.id);
  const name = (id: string) => {
    const input = layers.find(candidate => candidate.id === id);
    return input ? layerVariableName(input, layers, next) : '';
  };
  return layer.compute.kind === 'multiply' ? [name(layer.compute.left), name(layer.compute.right)].filter(Boolean).join(' * ') : name(layer.compute.input);
}

/** A geometry mask changes coverage, not the quantity or its color scale. */
export function rasterScaleId(id: string, layers: readonly ViewerLayer[]): string {
  const visited = new Set<string>();
  while (!visited.has(id)) {
    visited.add(id);
    const layer = layers.find(candidate => candidate.id === id);
    if (!layer || !isComputeLayer(layer) || layer.compute.kind !== 'mask' || layer.unit !== undefined) break;
    id = layer.compute.input;
  }
  return id;
}
/** Validates the complete DAG, including currently hidden nodes. */
export function validateLayerGraph(layers: readonly ViewerLayer[]): void {
  const nodes = new Map(layers.map(layer => [layer.id, layer]));
  if (nodes.size !== layers.length) throw new Error('Duplicate layer IDs');
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string): 'geometry' | 'raster' | 'series' => {
    const layer = nodes.get(id);
    if (!layer) throw new Error(`Unknown computation input: ${id}`);
    if (visiting.has(id)) throw new Error(`Computation cycle at ${id}`);
    const kind = isGeometryLayer(layer) ? 'geometry' : isSeriesLayer(layer, layers) ? 'series' : 'raster';
    if (visited.has(id)) return kind;
    visiting.add(id);
    if (isComputeLayer(layer)) {
      const operation = layer.compute;
      if (!['mask', 'multiply', 'sum', 'mean', 'weighted-sum', 'weighted-mean', 'area', 'convert'].includes(operation.kind)) throw new Error(`Unknown computation operation: ${id}`);
      const inputs = computeInputs(operation).map(visit);
      if (operation.kind === 'convert') validateUnitConversion(operation);
      if ((inputs[0] !== 'raster' && !(operation.kind === 'convert' && inputs[0] === 'series')) || (operation.kind === 'mask' && inputs[1] !== 'geometry') || (operation.kind === 'multiply' && inputs[1] !== 'raster')) {
        throw new Error(`Invalid inputs for ${operation.kind} layer ${id}`);
      }
    }
    visiting.delete(id); visited.add(id);
    return kind;
  };
  layers.forEach(layer => visit(layer.id));
}
export function isGeometryLayer(layer: ViewerLayer): layer is GeometryLayer {
  return typeof (layer as Partial<GeometryLayer>).geometry === 'string';
}
export function isDataLayer(layer: ViewerLayer): layer is DataLayer {
  return 'featureId' in layer;
}
export interface ChartLayer extends DataLayer {
  descriptions?: readonly MarkdownSource[];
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
    if (isComputeLayer(layer)) { rows.push({ id: layer.id, raster: !isSeriesLayer(layer, layers), geometry: false, layers: [layer] }); continue; }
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
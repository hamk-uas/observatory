import { defaultOverlayLabels, type OverlayLabels } from './viewer/overlay-layout';

export interface AddLayerLabels {
  open: string;
  title: string;
  close: string;
  catalog: string;
  catalogHint: string;
  builtins: string;
  compute: string;
  computeInputs: string;
  computePending: string;
  operation: string;
  mask: string;
  multiply: string;
  sum: string;
  mean: string;
  weightedSum: string;
  weightedMean: string;
  weightedHint: string;
  area: string;
  areaHint: string;
  convert: string;
  fromUnit: string;
  toValue: string;
  toUnit: string;
  conversionPreset: string;
  customConversion: string;
  conversionHint: string;
  rasterInput: string;
  secondInput: string;
  geometryInput: string;
  dependency: string;
  computeName: string;
  name: string;
  add: string;
}

export interface ChartAggregationLabels {
  title: string;
  native: string;
  previous: string;
  next: string;
  mean: string;
  sum?: string;
  method?: string;
  hint: string;
}

export interface LayerInfoLabels {
  providers?: string; providerRoles?: Readonly<Record<string, string>>; collection?: string;
  open: string; title: string; sources: string; metadataHint: string; missing: string; noLicense: string;
  catalog: string; document: string; computation: string; save: string; close: string; loading: string; invalid: string;
  unit: string; automaticUnit: string; unitHint: string; keepListed: string; hideFootprint: string; hideLabel: string;
}
export const defaultLayerInfoLabels: LayerInfoLabels = {
  providers: 'Providers', providerRoles: { producer: 'Producer', licensor: 'Licensor', processor: 'Processor', host: 'Host' }, collection: 'Collection',
  open: 'Layer information', title: 'Layer information', sources: 'Original sources and rights',
  metadataHint: 'Declarations supplied by each source, not a combined license or permission to reuse.',
  missing: 'No rights metadata was supplied.', noLicense: 'No license was supplied.',
  catalog: 'View in STAC catalog', document: 'Source document', computation: 'Computation',
  save: 'Apply changes', close: 'Close', loading: 'Loading source metadata...', invalid: 'Select valid input layers.',
  unit: 'Unit override', automaticUnit: 'Automatic',
  keepListed: 'Keep listed in viewing mode even when hidden',
  hideFootprint: 'Hide bounding box / geometry',
  hideLabel: 'Hide map label',
  unitHint: 'Changes unit metadata only; numerical values are not converted. Leave blank to calculate automatically.',
};

export const defaultChartAggregationLabels: ChartAggregationLabels = {
  title: 'Time aggregation', native: 'Native', previous: 'Previous aggregation level', next: 'Next aggregation level',
  mean: 'Mean', sum: 'Sum', method: 'Aggregation method', hint: 'Mean or sum of loaded observations; partial bins use available data. Hover or download for counts and interval coverage.',
};

export interface ChartDrawingLabels { showColumns: string; showSteppedLine: string }
export const defaultChartDrawingLabels: ChartDrawingLabels = { showColumns: 'Show columns', showSteppedLine: 'Show stepped line' };

export interface ViewerLabels {
  editLayers: string;
  customView: { title: string; info: string; disclaimer: string; close?: string };
  aggregation: ChartAggregationLabels;
  drawing: ChartDrawingLabels;
  time: string;
  source: string;
  variables: string;
  layers: string;
  removeLayer: string;
  addLayer: AddLayerLabels;
  layerInfo: LayerInfoLabels;
  readMore: string;
  readLess: string;
  from: string;
  through: string;
  invalidDate: string;
  retry: string;
  loading: string;
  /** Shown when rasters are skipped because the view would read too much of them; `{layers}` lists them. */
  zoomIn: string;
  hints: string;
  back: string;
  resize: string;
  attribution: string;
  overlay: OverlayLabels;
}

export const defaultViewerLabels: ViewerLabels = {
  editLayers: 'Edit layers',
  customView: { title: 'Custom view with user-defined computation', info: 'About this custom view', close: 'Close', disclaimer: 'The results in this view are not published data products: they result from user-supplied computations. The computations and results are not endorsed or validated by this service. Source licenses and restrictions still apply; this view does not grant permission to publish or redistribute derived data. Check the source data, units, methods and rights before using or sharing results.' },
  layerInfo: defaultLayerInfoLabels,
  aggregation: defaultChartAggregationLabels,
  drawing: defaultChartDrawingLabels,
  time: 'Time', source: 'Data source', variables: 'Variables', readMore: 'Read more', readLess: 'Read less',
  layers: 'Layers', removeLayer: 'Remove layer',
  addLayer: {
    open: 'Add layer', title: 'Add layer', close: 'Close', catalog: 'Open STAC Catalog',
    catalogHint: 'Select data variables in the catalog and add them to this view.', builtins: 'Built-in layers',
    compute: 'Compute from layers', computeInputs: 'Input layers', computePending: 'Native matching grids only. Masks sample polygon cell centres; spatial sums and means remove x/y, skip missing cells and retain time.',
    operation: 'Operation', mask: 'Binary geometry mask', multiply: 'Elementwise multiplication', sum: 'Spatial reduction (sum)',
    mean: 'Spatial reduction (mean)', weightedSum: 'Cell-area-weighted spatial sum', weightedMean: 'Cell-area-weighted spatial mean',
    weightedHint: 'Uses WGS84 ellipsoidal cell areas without terrain correction. Weighted sum adds value × area (units multiplied by m²); weighted mean divides by valid-cell area (units unchanged). Masks and missing cells are excluded.',
    area: 'Raster cell area (m²)', areaHint: 'WGS84 ellipsoidal surface area, without terrain correction. Geometry masks are retained; source missing values are ignored. Non-spatial dimensions have length 1 and broadcast when multiplied by the source.',
    convert: 'Unit conversion', fromUnit: 'From unit (1)', toValue: 'To value', toUnit: 'To unit', conversionPreset: 'Conversion preset', customConversion: 'Custom',
    conversionHint: '1 from-unit = to-value to-unit. Values are multiplied by the positive factor. Input units must match the from-unit; no implicit prefix, time-unit, offset or compound-unit conversion. Supports rasters and spatially reduced series.',
    rasterInput: 'Raster input', secondInput: 'Second raster input', geometryInput: 'Geometry input', dependency: 'Remove dependent compute layers first.',
    computeName: 'Computed layer', name: 'Layer name', add: 'Add',
  },
  from: 'From', through: 'Through', invalidDate: 'Enter a valid date.', retry: 'Try again', loading: 'Loading...', zoomIn: 'Zoom in to load {layers}.',
  hints: 'Hints', back: 'Back to catalog', resize: 'Resize the map', attribution: 'Attribution', overlay: defaultOverlayLabels,
};
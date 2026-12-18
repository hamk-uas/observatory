import { defaultOverlayLabels, type OverlayLabels } from './viewer/overlay-layout';

/** Replaces the `{name}` placeholders of a label (values are inserted literally). */
export function formatLabel(label: string, values: Readonly<Record<string, string | number>>): string {
  return label.replace(/\{(\w+)\}/g, (placeholder, name: string) => Object.hasOwn(values, name) ? String(values[name]) : placeholder);
}

export interface AddLayerLabels {
  open: string;
  title: string;
  close: string;
  catalog: string;
  catalogHint: string;
  builtins: string;
  customGeometry: string;
  rectangle: string;
  rectangleTitle: string;
  rectangleHint: string;
  rectangleName: string;
  polygon: string;
  polygonTitle: string;
  polygonHint: string;
  polygonInfo: string;
  polygonSemantics: string;
  polygonName: string;
  vertex: string;
  addCorner: string;
  addCornerHint: string;
  removeCorner: string;
  addPart: string;
  addHole: string;
  part: string;
  hole: string;
  removePart: string;
  removeHole: string;
  geojson: string;
  geojsonTitle: string;
  geojsonHint: string;
  geojsonName: string;
  geojsonFile: string;
  geojsonUrl: string;
  loadUrl: string;
  loadingGeojson: string;
  invalidGeojson: string;
  geojsonLoaded: string;
  editRectangleTitle: string;
  editPolygonTitle: string;
  editGeojsonTitle: string;
  saveChanges: string;
  longitude: string;
  latitude: string;
  minLongitude: string;
  maxLongitude: string;
  minLatitude: string;
  maxLatitude: string;
  invalidPolygon: string;
  cancel: string;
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
  seriesInput: string;
  secondInput: string;
  geometryInput: string;
  spatialCorrelation: string;
  correlationChoose: string;
  correlationIndependent: string;
  correlationCorrelated: string;
  spatialCorrelationHint: string;
  multiscaleLevel?: string;
  leftMultiscaleLevel?: string;
  rightMultiscaleLevel?: string;
  multiscaleChoose?: string;
  multiscaleLevelHint?: string;
  linearTrend: string;
  dlmTrend: string;
  dlmComponent: string;
  dlmComponentLevel: string;
  dlmComponentSlope: string;
  dlmComponentLevelSeasonal: string;
  dlmComponentSeasonal: string;
  dlmTrendSlopeName: string;
  dlmTrendSeasonalName: string;
  dlmSeasonalName: string;
  dlmHarmonics: string;
  dlmHarmonics3?: string;
  dlmHarmonics2: string;
  dlmHarmonics1: string;
  dlmHarmonics0: string;
  dlmHarmonicsCount?: string;
  dlmArOrder: string;
  dlmAr2?: string;
  dlmAr1: string;
  dlmAr0: string;
  dlmArCount?: string;
  dlmPeriodDays: string;
  dlmPeriodAutoPlaceholder: string;
  dlmForecastDays: string;
  dlmAdvancedParams?: string;
  dlmTransferFrom?: string;
  dlmTransferNone?: string;
  dlmProcessGrouping?: string;
  dlmGroupingTied?: string;
  dlmGroupingPerHarmonic?: string;
  dlmGroupingFree?: string;
  dlmGroupingCustom?: string;
  dlmProcessGroups?: string;
  dlmFixedProcessStd?: string;
  dlmFixedArCoeffs?: string;
  dlmTrendHint: string;
  dlmForecastNotice: string;
  invalidDlmOptions: string;
  trendStartDate: string;
  trendEndDate: string;
  trendObsNoise: string;
  trendObsNoiseAuto: string;
  trendObsNoiseInput: string;
  trendObsNoiseResiduals: string;
  trendObsNoiseFixed?: string;
  trendFixedObsStd?: string;
  linearTrendHint: string;
  invalidTrendRange: string;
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
  temporalCorrelation?: string;
  correlationChoose?: string;
  correlationIndependent?: string;
  correlationCorrelated?: string;
  correlationRequired?: string;
  hint: string;
}

export interface LayerInfoLabels {
  providers?: string; providerRoles?: Readonly<Record<string, string>>; collection?: string;
  open: string; title: string; sources: string; metadataHint: string; missing: string; noLicense: string;
  catalog: string; document: string; computation: string; save: string; close: string; enterFullscreen?: string; exitFullscreen?: string; loading: string; invalid: string;
  unit: string; automaticUnit: string; unitHint: string; keepListed: string; hideFootprint: string; hideLabel: string; skipFit?: string;
  editGeometry?: string; editComputation?: string; editLayer?: string; spatialCorrelationMissing?: string; multiscaleLevelMissing?: string; geojsonEvenOddNotice?: string;
  chartDisplay?: string; chartSettingDefault?: string; drawingStyle?: string;
  technical?: string; crs?: string; crsWithSource?: string; dimensions?: string; multiscales?: string; multiscaleLevel?: string; dtype?: string; dtypeWithStorage?: string; graphMetadata?: string;
  fitDiagnostics?: string; fitObservations?: string; fitCalendarPeriod?: string; fitCalendarDays?: string;
  fitSlopePerYear?: string; fitSlopeValue?: string; fitObsStd?: string; fitFixedObsStd?: string;
  fitTrendProcessStd?: string; fitSeasonalProcessStd?: string; fitProcessStdVector?: string;
  fitArParam?: string; fitArParams?: string; fitDevianceRmse?: string;
}
export const defaultLayerInfoLabels: LayerInfoLabels = {
  providers: 'Providers', providerRoles: { producer: 'Producer', licensor: 'Licensor', processor: 'Processor', host: 'Host' }, collection: 'Collection',
  open: 'Layer information', title: 'Layer information', sources: 'Original sources and rights',
  metadataHint: 'Declarations supplied by each source, not a combined license or permission to reuse.',
  missing: 'No rights metadata was supplied.', noLicense: 'No license was supplied.',
  catalog: 'View in STAC catalog', document: 'Source document', computation: 'Computation',
  save: 'Apply changes', close: 'Close', enterFullscreen: 'Full screen', exitFullscreen: 'Exit full screen', loading: 'Loading source metadata...', invalid: 'Select valid input layers.',
  unit: 'Unit override', automaticUnit: 'Automatic',
  keepListed: 'Keep listed in viewing mode even when hidden',
  hideFootprint: 'Hide bounding box / geometry',
  hideLabel: 'Hide map label',
  skipFit: 'Exclude from map view fitting',
  editGeometry: 'Edit geometry',
  editComputation: 'Edit computation',
  editLayer: 'Edit layer',
  spatialCorrelationMissing: 'Spatial error correlation: not selected',
  multiscaleLevelMissing: 'Multiscale level: not selected',
  geojsonEvenOddNotice: 'This imported GeoJSON contained self-intersecting rings and was converted to a valid RFC 7946 / OGC Simple Features polygon using the GDAL standard even-odd winding rule.',
  chartDisplay: 'Chart display',
  chartSettingDefault: 'Use chart setting ({value})',
  drawingStyle: 'Drawing style',
  technical: 'Data structure and CRS',
  crs: 'CRS',
  crsWithSource: '{crs} (source {sourceCrs})',
  dimensions: 'Dimensions',
  multiscales: 'Multiscale levels',
  multiscaleLevel: 'Multiscale level',
  dtype: 'Data type',
  dtypeWithStorage: '{dtype} (stored {storageDtype})',
  graphMetadata: 'Computational graph metadata',
  fitDiagnostics: 'Fitted trend diagnostics',
  fitObservations: 'Contributing observations',
  fitCalendarPeriod: 'Calendar / period',
  fitCalendarDays: '{calendar} ({days} d)',
  fitSlopePerYear: 'Linear slope',
  fitSlopeValue: '{slope} ± {std} / year',
  fitObsStd: 'Observation noise (MLE σ)',
  fitFixedObsStd: 'Observation noise (fixed σ)',
  fitTrendProcessStd: 'Trend process σ (per step)',
  fitSeasonalProcessStd: 'Seasonal process σ (per step)',
  fitProcessStdVector: 'Process σ vector',
  fitArParam: 'AR(1) (φ, σ)',
  fitArParams: 'AR({order}) (φ, σ)',
  fitDevianceRmse: 'Deviance / RMSE',
  unitHint: 'Changes unit metadata only; numerical values are not converted. Leave blank to calculate automatically.',
};

export const defaultChartAggregationLabels: ChartAggregationLabels = {
  title: 'Time aggregation', native: 'Native', previous: 'Previous aggregation level', next: 'Next aggregation level',
  mean: 'Mean', sum: 'Sum', method: 'Aggregation method',
  temporalCorrelation: 'Temporal error autocorrelation',
  correlationChoose: 'Autocorrelation…',
  correlationIndependent: 'Independent (0% autocorrelation)',
  correlationCorrelated: '100% autocorrelated',
  correlationRequired: 'Select a temporal error autocorrelation assumption (independent or 100% autocorrelated) in series information (i) to aggregate uncertainty.',
  hint: 'Mean or sum of loaded observations; partial bins use available data. Hover or download for counts and interval coverage.',
};

export interface ChartDrawingLabels { showColumns: string; showSteppedLine: string; columns?: string; steppedLine?: string }
export const defaultChartDrawingLabels: ChartDrawingLabels = {
  showColumns: 'Show columns',
  showSteppedLine: 'Show stepped line',
  columns: 'Columns',
  steppedLine: 'Stepped line',
};

/** Texts of a time-series chart. `{heading}`, `{samples}`, `{date}`, `{assumptions}`, and `{variables}` are replaced. */
export interface ChartLabels {
  resetZoom: string; download: string; downloadSvg?: string; enterFullscreen?: string; exitFullscreen?: string;
  summary: string; today: string; mapTime: string; outsideRange: string;
  noUnit: string; unknownUnit: string;
  allSeries?: string;
  dragSeriesHint?: string;
  dropSeriesHere?: string;
  moveToNewChart?: string;
  uncertaintyDisplay?: string;
  uncertaintyAuto?: string;
  uncertaintyBand?: string;
  uncertaintyBars?: string;
  uncertaintyBandExpanded?: string;
  uncertaintyBarsExpanded?: string;
  uncertaintyBandDual?: string;
  uncertaintyBarsDual?: string;
  uncertaintyBandInterval?: string;
  uncertaintyBarsInterval?: string;
  uncertaintyHidden?: string;
  uncertaintyCoverage?: string;
  uncertaintySigma1?: string;
  uncertaintySigma2?: string;
  uncertaintySigmaDual?: string;
  standardUncertaintyLabel?: string;
  expandedUncertaintyLabel?: string;
  uncertaintyIntervalLabel?: string;
  uncertaintyCoverageIntervalLabel?: string;
  uncertaintyAssumptions?: string;
  uncertaintySpaceIndependent?: string;
  uncertaintySpaceCorrelated?: string;
  uncertaintyTimeIndependent?: string;
  uncertaintyTimeCorrelated?: string;
  uncertaintyPartial?: string;
}
export const defaultChartLabels: ChartLabels = {
  resetZoom: 'Reset zoom', download: 'Download loaded samples', downloadSvg: 'Save plot as SVG', enterFullscreen: 'Full screen', exitFullscreen: 'Exit full screen',
  summary: '{heading}, {samples} samples, UTC',
  today: 'Today: {date}', mapTime: 'Map time: {date} UTC', outsideRange: '(outside chart range)',
  noUnit: 'Unit not specified', unknownUnit: 'Unknown unit',
  allSeries: 'All series',
  dragSeriesHint: 'Drag to reorder drawing order, combine with a chart of the same unit, or move to a separate chart',
  dropSeriesHere: 'Drop series here',
  moveToNewChart: 'Move to separate chart',
  uncertaintyDisplay: 'Uncertainty display',
  uncertaintyAuto: 'Auto (band or error bars)',
  uncertaintyBand: 'Shaded area (±1σ)',
  uncertaintyBars: 'Error bars (±1σ)',
  uncertaintyBandExpanded: 'Shaded area (±2σ, k = 2)',
  uncertaintyBarsExpanded: 'Error bars (±2σ, k = 2)',
  uncertaintyBandDual: 'Shaded area (±1σ & ±2σ)',
  uncertaintyBarsDual: 'Error bars (±1σ & ±2σ)',
  uncertaintyBandInterval: 'Shaded interval',
  uncertaintyBarsInterval: 'Error bars',
  uncertaintyHidden: 'Hide uncertainty',
  uncertaintyCoverage: 'Uncertainty coverage',
  uncertaintySigma1: '1σ standard (k = 1)',
  uncertaintySigma2: '2σ expanded (k = 2)',
  uncertaintySigmaDual: '1σ & 2σ dual (k = 1, 2)',
  standardUncertaintyLabel: 'Standard uncertainty (1σ)',
  expandedUncertaintyLabel: 'Expanded uncertainty (2σ, k = 2)',
  uncertaintyIntervalLabel: 'Uncertainty interval',
  uncertaintyCoverageIntervalLabel: '{coverage} interval',
  uncertaintyAssumptions: 'Uncertainty assumption: {assumptions}',
  uncertaintySpaceIndependent: 'spatial independent (0% correlation)',
  uncertaintySpaceCorrelated: 'spatial 100% correlated',
  uncertaintyTimeIndependent: 'temporal independent (0% autocorrelation)',
  uncertaintyTimeCorrelated: 'temporal 100% autocorrelated',
  uncertaintyPartial: 'Partial uncertainty: {variables} lack declared uncertainty.',
};

/** The map-time controls of the timeline. */
export interface MapFrameLabels { previous: string; next: string; time: string }
export const defaultMapFrameLabels: MapFrameLabels = { previous: 'Previous map frame', next: 'Next map frame', time: 'Map time' };

/** The colour-scale controls of a raster legend. */
export interface RasterLegendLabels {
  reset: string; maximum: string; maximumAbsolute: string; minimum: string;
  minimumInvalid: string; maximumInvalid: string; maximumPositive: string;
}
export const defaultRasterLegendLabels: RasterLegendLabels = {
  reset: 'Reset color scale', maximum: 'Maximum value', maximumAbsolute: 'Maximum absolute value', minimum: 'Minimum value',
  minimumInvalid: 'Minimum must be less than maximum.', maximumInvalid: 'Maximum must be greater than minimum.', maximumPositive: 'Maximum must be positive.',
};

/** Emergency metadata fix notices. `{target}` and `{asset}` name a fixed document and location. */
export interface MetadataFixLabels {
  region: string;
  stac: string; zarr: string; stacAndZarr: string; aggregation: string;
  details: string; diff: string; rewrite: string;
  grouping: string; assumptions: string; temporary: string; specific: string;
}
export const defaultMetadataFixLabels: MetadataFixLabels = {
  region: 'Emergency metadata fix warnings',
  stac: 'Emergency STAC metadata fix applied for this viewer session. Published STAC is unchanged.',
  zarr: 'Emergency Zarr metadata fix applied for this viewer session. Published Zarr is unchanged.',
  stacAndZarr: 'Emergency STAC and Zarr metadata fixes applied for this viewer session. Published STAC and Zarr are unchanged.',
  aggregation: 'Emergency aggregation fix applied for this viewer session. Published STAC is unchanged.',
  details: 'View details in STAC Browser', diff: 'Emergency fix details and JSON diff', rewrite: '{target}: {asset}: emergency fix and runtime diff',
  grouping: 'As an emergency fix, this session infers HOUR / YEAR groups from asset keys. These are separate temporal aggregations, not interchangeable files.',
  assumptions: 'Emergency grouping assumptions',
  temporary: 'The grouping is temporary and does not change the source catalog, create Items or establish provenance between hourly and annual files.',
  specific: 'Coordinates, coverage and units remain specific to each asset. YEAR does not establish an aggregation method, and hourly and annual units are not assumed to match.',
};

/** The viewer's summary of data and metadata warnings. */
export interface ViewerNoticeLabels { region: string; close: string; failed: string; unchanged: string; fixed: string; warnings: string }
export const defaultViewerNoticeLabels: ViewerNoticeLabels = {
  region: 'Data and metadata warnings', close: 'Close warnings',
  failed: 'Some data could not be loaded for this viewer session.', unchanged: 'Published STAC is unchanged.',
  fixed: 'Emergency metadata fix applied for this viewer session. Published STAC is unchanged.',
  warnings: 'Data warnings were reported for this viewer session. Published STAC is unchanged.',
};

/** CSV sampling settings and load status of a data source. `{variable}` and `{count}` are replaced. */
export interface SamplingLabels {
  settings: string; aggregation: string; startColumn: string; endColumn: string; irregular: string; format: string;
  year: string; month: string; calendarStep: string; period: string; origin: string; offset: string; offsetPlaceholder: string;
  assetEnd: string; inclusive: string; exclusive: string; quality: string; qualityNone: string;
  uncertainty?: string; uncertaintyNone?: string; uncertaintyMetadata?: string;
  uncertaintySplit?: string; uncertaintyRandom?: string; uncertaintySystematic?: string;
  apply: string;
  failed: string; stop: string; status: Record<'idle' | 'preparing' | 'loading' | 'ready' | 'paused' | 'error', string>;
}
export const defaultSamplingLabels: SamplingLabels = {
  settings: 'Sampling settings', aggregation: 'Temporal aggregation / asset', startColumn: 'Timestamp column', endColumn: 'Interval end column',
  irregular: 'Non-uniform event/sample timestamps', format: 'Timestamp format', year: 'Year (yyyy)', month: 'Month (yyyy-MM)',
  calendarStep: 'Calendar / UTC step', period: 'Sampling period (minutes)', origin: 'Sampling origin (RFC 3339)',
  offset: 'Fixed UTC offset (minutes east; labels and calendar)', offsetPlaceholder: 'UTC (assumed)',
  assetEnd: 'Asset coverage end', inclusive: 'Inclusive', exclusive: 'Exclusive',
  quality: '{variable}: quality column', qualityNone: 'Catalog metadata only',
  uncertainty: 'Uncertainty (standard error, 1σ)', uncertaintyNone: 'None', uncertaintyMetadata: '{variable} (from metadata)',
  uncertaintySplit: 'Separate random and systematic uncertainty',
  uncertaintyRandom: 'Random uncertainty (1σ)', uncertaintySystematic: 'Systematic uncertainty (1σ)',
  apply: 'Apply',
  failed: '{count} failed assets', stop: 'Stop loading',
  status: { idle: 'Idle', preparing: 'Preparing', loading: 'Loading', ready: 'Ready', paused: 'Paused', error: 'Error' },
};

/** Dropdown labels for downloading a univariate 1D time-series layer in the Layers control. */
export interface SeriesDownloadLabels {
  open: string;
  currentRange: string;
  fullRange: string;
  multiscaleGeoTIFF?: string;
  geometryGeoJSON?: string;
  close: string;
}
export const defaultSeriesDownloadLabels: SeriesDownloadLabels = {
  open: 'Download time series (CSV)',
  currentRange: 'Current time range (CSV)',
  fullRange: 'Full data time range (CSV)',
  multiscaleGeoTIFF: 'Choose multiscale level (GeoTIFF)',
  geometryGeoJSON: 'Download geometry as GeoJSON',
  close: 'Close download menu',
};

export interface ViewerLabels {
  editLayers: string;
  customView: { title: string; info: string; disclaimer: string; close?: string };
  aggregation: ChartAggregationLabels;
  drawing: ChartDrawingLabels;
  chart: ChartLabels;
  mapFrames: MapFrameLabels;
  legend: RasterLegendLabels;
  metadataFix: MetadataFixLabels;
  notices: ViewerNoticeLabels;
  sampling: SamplingLabels;
  seriesDownload: SeriesDownloadLabels;
  time: string;
  source: string;
  variables: string;
  layers: string;
  removeLayer: string;
  downloadLayer: string;
  downloadGeometry?: string;
  showLayer: string;
  hideLayer: string;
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
  chart: defaultChartLabels,
  mapFrames: defaultMapFrameLabels,
  legend: defaultRasterLegendLabels,
  metadataFix: defaultMetadataFixLabels,
  notices: defaultViewerNoticeLabels,
  sampling: defaultSamplingLabels,
  seriesDownload: defaultSeriesDownloadLabels,
  time: 'Time', source: 'Data source', variables: 'Variables', readMore: 'Read more', readLess: 'Read less',
  layers: 'Layers', removeLayer: 'Remove layer', downloadLayer: 'Download current time as GeoTIFF', downloadGeometry: 'Download geometry as GeoJSON', showLayer: 'Show', hideLayer: 'Hide',
  addLayer: {
    open: 'Add layer', title: 'Add layer', close: 'Close', catalog: 'Open STAC Catalog',
    catalogHint: 'Select data variables in the catalog and add them to this view.', builtins: 'Built-in layers',
    customGeometry: 'Custom geometry', rectangle: 'Rectangle', rectangleTitle: 'Create custom rectangle',
    rectangleHint: 'Input WGS84 bounds or drag a rectangle on the map.',
    rectangleName: 'Custom rectangle',
    polygon: 'Freeform polygon', polygonTitle: 'Create custom polygon',
    polygonHint: 'Input WGS84 coordinates or click on the map to add corners.',
    polygonInfo: 'About polygon rules',
    polygonSemantics: 'Parts and holes can be drawn freely, including overlaps and self-intersections. Parts are united, holes affect only their parent part, and self-overlapping rings follow the non-zero winding rule. The resulting coverage is converted to a valid RFC 7946 / OGC Simple Features MultiPolygon upon computation or export. The exported geometry may be represented with different parts and holes from those drawn but retains coverage and geometric equivalence. Coordinates use WGS84 (EPSG:4326) with straight edges in longitude/latitude.',
    polygonName: 'Custom polygon', vertex: 'Corner {index}', addCorner: 'Add corner',
    addCornerHint: 'Click to insert above or drag to reposition',
    removeCorner: 'Remove corner {index}', addPart: 'Add part', addHole: 'Add hole',
    part: 'Part {index}', hole: 'Hole {index}', removePart: 'Remove part {index}', removeHole: 'Remove hole {index}',
    geojson: 'GeoJSON file or URL', geojsonTitle: 'Import GeoJSON polygon',
    geojsonHint: 'Upload a GeoJSON file or provide a direct URL containing WGS84 polygon geometries.',
    geojsonName: 'GeoJSON polygon', geojsonFile: 'Upload GeoJSON file', geojsonUrl: 'GeoJSON URL',
    loadUrl: 'Load', loadingGeojson: 'Loading GeoJSON...',
    invalidGeojson: 'The GeoJSON must contain at least one valid WGS84 Polygon or MultiPolygon.',
    geojsonLoaded: '{count} polygon(s) ready.',
    editRectangleTitle: 'Edit custom rectangle', editPolygonTitle: 'Edit custom polygon',
    editGeojsonTitle: 'Edit GeoJSON geometry', saveChanges: 'Save',
    longitude: 'Longitude (°)', latitude: 'Latitude (°)',
    minLongitude: 'Min longitude (°)', maxLongitude: 'Max longitude (°)', minLatitude: 'Min latitude (°)', maxLatitude: 'Max latitude (°)',
    invalidPolygon: 'Enter valid WGS84 coordinates (−180…180° lon, −90…90° lat) with non-zero area.',
    cancel: 'Cancel',
    compute: 'Compute from layers', computeInputs: 'Input layers', computePending: 'Native matching grids only. Masks sample polygon cell centres; spatial sums and means remove x/y, skip missing cells and retain time.',
    operation: 'Operation', mask: 'Binary geometry mask', multiply: 'Elementwise multiplication', sum: 'Spatial reduction (sum)',
    mean: 'Spatial reduction (mean)', weightedSum: 'Cell-area-weighted spatial sum', weightedMean: 'Cell-area-weighted spatial mean',
    weightedHint: 'Uses ellipsoidal cell areas on the grid CRS reference ellipsoid without terrain correction. Weighted sum adds value × area (units multiplied by m²); weighted mean divides by valid-cell area (units unchanged). Masks and missing cells are excluded.',
    area: 'Raster cell area (m²)', areaHint: 'Ellipsoidal surface area on the grid CRS reference ellipsoid, without terrain correction. Geometry masks are retained; source missing values are ignored. Non-spatial dimensions have length 1 and broadcast when multiplied by the source.',
    convert: 'Unit conversion', fromUnit: 'From unit (1)', toValue: 'To value', toUnit: 'To unit', conversionPreset: 'Conversion preset', customConversion: 'Custom',
    conversionHint: '1 from-unit = to-value to-unit. Values are multiplied by the positive factor. Input units must match the from-unit; no implicit prefix, time-unit, offset or compound-unit conversion. Supports rasters and spatially reduced series.',
    rasterInput: 'Raster input', seriesInput: 'Time-series input', secondInput: 'Second raster input', geometryInput: 'Geometry input',
    spatialCorrelation: 'Spatial error correlation', correlationChoose: 'Select correlation assumption…',
    correlationIndependent: 'Independent (0% correlation)', correlationCorrelated: '100% correlated (systematic)',
    spatialCorrelationHint: 'Required to propagate uncertainty across grid cells when spatial error correlation is not declared in metadata.',
    multiscaleLevel: 'Multiscale level',
    leftMultiscaleLevel: 'First input multiscale level',
    rightMultiscaleLevel: 'Second input multiscale level',
    multiscaleChoose: 'Choose multiscale level…',
    multiscaleLevelHint: 'Uses this fixed multiscale resolution level rather than changing with map zoom.',
    linearTrend: 'Linear trend (DLM)',
    dlmTrend: 'Dynamic linear model (DLM)',
    dlmComponent: 'Output series',
    dlmComponentLevel: 'Trend level (μ)',
    dlmComponentSlope: 'Trend slope / growth rate (β, per year)',
    dlmComponentLevelSeasonal: 'Trend + seasonal cycle (μ + s)',
    dlmComponentSeasonal: 'Seasonal cycle (s)',
    dlmTrendSlopeName: 'DLM trend slope',
    dlmTrendSeasonalName: 'DLM trend + seasonal',
    dlmSeasonalName: 'DLM seasonal cycle',
    dlmHarmonics: 'Seasonal harmonics',
    dlmHarmonics3: '3 harmonics (annual + semi-annual + terannual)',
    dlmHarmonics2: '2 harmonics (annual + semi-annual)',
    dlmHarmonics1: '1 harmonic (annual)',
    dlmHarmonics0: 'None (0 harmonics)',
    dlmHarmonicsCount: '{count} harmonics',
    dlmArOrder: 'Autoregressive component',
    dlmAr2: 'AR(2) (2 coefficients)',
    dlmAr1: 'AR(1) (fitted by MLE)',
    dlmAr0: 'None',
    dlmArCount: 'AR({count}) ({count} coefficients)',
    dlmPeriodDays: 'Seasonal period (days, optional)',
    dlmPeriodAutoPlaceholder: 'Auto from CF calendar (e.g. 365.2425)',
    dlmForecastDays: 'Forecast horizon (days, optional)',
    dlmAdvancedParams: 'Parameter constraints & transfer (optional)',
    dlmTransferFrom: 'Transfer fitted parameters from layer',
    dlmTransferNone: 'Estimate by MLE (no transfer)',
    dlmProcessGrouping: 'Process noise grouping',
    dlmGroupingTied: 'Tie all seasonal harmonics (D-3 default)',
    dlmGroupingPerHarmonic: 'Tie each harmonic pair separately',
    dlmGroupingFree: 'Independent per state',
    dlmGroupingCustom: 'Custom group IDs',
    dlmProcessGroups: 'Process σ group IDs ({count} states)',
    dlmFixedProcessStd: 'Fixed process σ (scalar or {count} values, _ = free)',
    dlmFixedArCoeffs: 'Fixed AR coefficients (scalar or {count} values, _ = free)',
    dlmTrendHint: 'Decomposes a 1D time series into a time-varying trend (fixed zero level noise, MLE slope noise), optional trigonometric seasonal harmonics (tied process noise, period from CF calendar unless overridden) and AR residuals (dlm-js), returning the selected component and its ±1σ uncertainty.',
    dlmForecastNotice: 'Forecast values extrapolate the last estimated state dynamics forward without a physical model; uncertainty widens with horizon.',
    invalidDlmOptions: 'Enter valid ISO dates (YYYY-MM-DD), a positive seasonal period, valid fixed/group parameter vectors, and an integer forecast horizon (0–36525 days).',
    trendStartDate: 'Start date (UTC, optional)',
    trendEndDate: 'End date (UTC, inclusive, optional)',
    trendObsNoise: 'Observation uncertainty',
    trendObsNoiseAuto: 'Automatic (input uncertainty if available, else residual MLE)',
    trendObsNoiseInput: 'Declared / selected input uncertainty',
    trendObsNoiseResiduals: 'Estimate from residuals (MLE)',
    trendObsNoiseFixed: 'Fixed scalar value',
    trendFixedObsStd: 'Fixed observation σ',
    linearTrendHint: 'Fits a 1st-order polynomial dynamic linear model with zero process noise (dlm-js) over a 1D time series, returning the smoothed trend level and its ±1σ standard uncertainty. Leave dates blank to fit the full series.',
    invalidTrendRange: 'Enter valid ISO dates (YYYY-MM-DD) with start date not after end date.',
    dependency: 'Remove dependent compute layers first.',
    computeName: 'Computed layer', name: 'Layer name', add: 'Add',
  },
  from: 'From', through: 'Through', invalidDate: 'Enter a valid date.', retry: 'Try again', loading: 'Loading...', zoomIn: 'Zoom in to load {layers}.',
  hints: 'Hints', back: 'Back to catalog', resize: 'Resize the map', attribution: 'Attribution', overlay: defaultOverlayLabels,
};
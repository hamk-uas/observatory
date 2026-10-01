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
  hint: string;
}

export const defaultChartAggregationLabels: ChartAggregationLabels = {
  title: 'Time aggregation', native: 'Native', previous: 'Previous aggregation level', next: 'Next aggregation level',
  mean: 'Mean', hint: 'Mean of loaded observations; partial bins use available data. Hover or download for counts and interval coverage.',
};

export interface ViewerLabels {
  aggregation: ChartAggregationLabels;
  time: string;
  source: string;
  variables: string;
  layers: string;
  removeLayer: string;
  addLayer: AddLayerLabels;
  readMore: string;
  readLess: string;
  from: string;
  through: string;
  invalidDate: string;
  retry: string;
  loading: string;
  hints: string;
  back: string;
  resize: string;
  attribution: string;
  overlay: OverlayLabels;
}

export const defaultViewerLabels: ViewerLabels = {
  aggregation: defaultChartAggregationLabels,
  time: 'Time', source: 'Data source', variables: 'Variables', readMore: 'Read more', readLess: 'Read less',
  layers: 'Layers', removeLayer: 'Remove layer',
  addLayer: {
    open: 'Add layer', title: 'Add layer', close: 'Close', catalog: 'Open STAC Catalog',
    catalogHint: 'Select data variables in the catalog and add them to this view.', builtins: 'Builtin layers',
    compute: 'Compute from layers', computeInputs: 'Input layers', computePending: 'Computations on existing layers are coming soon.',
    computeName: 'Computed layer', name: 'Layer name', add: 'Add',
  },
  from: 'From', through: 'Through', invalidDate: 'Enter a valid date.', retry: 'Try again', loading: 'Loading...',
  hints: 'Hints', back: 'Back to catalog', resize: 'Resize the map', attribution: 'Attribution', overlay: defaultOverlayLabels,
};
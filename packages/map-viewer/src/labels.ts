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

export interface ViewerLabels {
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
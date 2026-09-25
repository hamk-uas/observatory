import { defaultOverlayLabels, type OverlayLabels } from './viewer/overlay-layout';

export interface ViewerLabels {
  time: string;
  source: string;
  variables: string;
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
  from: 'From', through: 'Through', invalidDate: 'Enter a valid date.', retry: 'Try again', loading: 'Loading...',
  hints: 'Hints', back: 'Back to catalog', resize: 'Resize the map', attribution: 'Attribution', overlay: defaultOverlayLabels,
};
import type { CSVCubePlan, CSVDocument, CSVSampling } from '@observatory/data/csv';
import type { TimeRange } from '../time-range';
import type { ComputationProgress, TemporalSeries } from '@observatory/data/computation';
import type { CorrelationAssumption } from '@observatory/data/uncertainty';

/** Everything the series thread needs to build a lazy jax-js cube for one feature. */
export interface SeriesSourceSpec {
  plan: CSVCubePlan;
  sampling: CSVSampling;
  /** Documents already read on the main thread, keyed by chunk id. */
  documents: Record<string, CSVDocument>;
}

export interface ChartLayerSpec { id: string; source: string; variable: string; color: string; scale: string; title: string }
export interface ChartScaleSpec { key: string; label: string }
export interface ColumnColors { positive: string; negative: string; zero: string }
export type ChartDrawingMode = 'stepped-line' | 'columns';
export type ChartUncertaintyMode = 'auto' | 'band' | 'bars' | 'hidden';
export interface ChartUncertaintyMetadata {
  readonly spaceAssumptions?: readonly CorrelationAssumption[];
  readonly timeAssumptions?: readonly CorrelationAssumption[];
  readonly uncharacterised?: readonly string[];
}
export interface ChartSpec {
  width: number; height: number; range: TimeRange; locale: string; layers: ChartLayerSpec[]; scales: ChartScaleSpec[];
  aggregationSteps?: readonly string[];
  aggregationStep?: string;
  aggregationMethod?: 'mean' | 'sum';
  aggregationPartial?: 'allow' | 'reject';
  temporalCorrelation?: CorrelationAssumption;
  columnColors?: ColumnColors;
  drawingMode?: ChartDrawingMode;
  uncertaintyMode?: ChartUncertaintyMode;
  /** Coverage factor for plotted uncertainty bands/bars (`1` for ±1σ, `2` for ±2σ). */
  uncertaintyCoverageFactor?: 1 | 2;
}

export interface PlotArea { left: number; top: number; width: number; height: number }
export interface ChartColumn { layer: string; time: number; value: number; x: number; y: number; width: number; height: number; interval?: readonly [number, number] }
export interface ChartFrame {
  svg: string;
  /** Separate grid path for feedback layered between the grid and data. */
  gridPath: string;
  plot: PlotArea;
  range: TimeRange;
  /** Largest per-layer sample count inside the range. */
  samples: number;
  scales: { key: string; min: number; max: number }[];
  drawingMode?: ChartDrawingMode;
  uncertaintyMode?: 'band' | 'bars' | 'hidden';
  hasUncertainty?: boolean;
  needsTemporalCorrelation?: boolean;
  needsTemporalCorrelationPrompt?: boolean;
  uncertaintyMetadata?: ChartUncertaintyMetadata;
  /** True while any layer's source is still loading, i.e. this is not the final frame. */
  pending?: boolean;
  columns?: ChartColumn[];
  availableAggregationSteps?: string[];
  aggregationStep?: string;
  aggregationMethod?: 'mean' | 'sum';
  aggregationError?: string;
}

export interface ProbeLayer {
  id: string;
  value: number | null;
  uncertainty?: number | null;
  uncertaintyComponents?: Record<string, number | null>;
  quality: Record<string, number | null>;
  y?: number;
}
export interface ProbeResult { time?: number; layers: ProbeLayer[] }

export type SeriesRequest =
  /** `loaded`: time spans whose computed samples are final; aggregated bins of computed sources are shown only inside them. */
  | { type: 'computed'; source: string; variable: string; series?: TemporalSeries; reset?: boolean; pending: boolean; loaded?: readonly TimeRange[] }
  | { type: 'open'; source: string; spec: SeriesSourceSpec }
  | { type: 'close'; source: string }
  | { type: 'load'; source: string; generation: number; variables: string[]; range: TimeRange }
  | { type: 'cancel'; source: string }
  | { type: 'chart'; chart: string; revision: number; spec: ChartSpec }
  | { type: 'drop-chart'; chart: string }
  | { type: 'probe'; id: number; chart: string; time: number }
  | { type: 'export'; id: number; chart: string }
  | { type: 'export-series'; id: number; source: string; variable: string; range: TimeRange }
  | { type: 'read-series'; id: number; source: string; variable: string };

export type SourceEvent =
  | { type: 'loaded'; source: string; generation: number; chunk: string; coverage?: TimeRange }
  | { type: 'failed'; source: string; generation: number; chunk: string; message: string }
  | { type: 'done'; source: string; generation: number }
  | { type: 'error'; source: string; generation: number; message: string }
  | { type: 'warning'; source: string; message: string };

export type SeriesResponse = SourceEvent
  | { type: 'working'; chart: string; revision: number; progress?: ComputationProgress }
  | { type: 'frame'; chart: string; revision: number; frame: ChartFrame }
  | { type: 'probe'; id: number; result: ProbeResult }
  | { type: 'export'; id: number; csv: string }
  | { type: 'export-error'; id: number; message: string }
  | { type: 'series-data'; id: number; series?: TemporalSeries };

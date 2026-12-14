import { aggregateTime, floorSampleIndex, regularTimeAxis, sampleTime, type TimeAxis, type TimeSampling } from '@observatory/data/temporal';

export interface ChartAggregationLevel {
  step: string; label: string;
  method?: 'mean' | 'sum';
  partial?: 'allow' | 'reject';
  unit?: string;
}
export const defaultChartAggregationLevels: readonly ChartAggregationLevel[] = [
  { step: 'P1Y', label: 'Yearly' }, { step: 'P1M', label: 'Monthly' },
  { step: 'P1D', label: 'Daily' }, { step: 'PT6H', label: '6-hourly' },
  { step: 'PT3H', label: '3-hourly' }, { step: 'PT1H', label: 'Hourly' },
];

export interface AggregationSeries { axis: TimeAxis; values: ArrayLike<number> }

/** Combine original observations before reducing, including bins that straddle file boundaries. */
export function mergeAggregationSeries(parts: readonly AggregationSeries[]): AggregationSeries | undefined {
  const nonempty = parts.filter(part => part.axis.values.length);
  if (!nonempty.length) return undefined;
  const first = nonempty[0]!.axis;
  for (const { axis } of nonempty) {
    if (!!axis.bounds !== !!first.bounds || axis.integration !== first.integration
      || (axis.timezoneOffsetMinutes ?? 0) !== (first.timezoneOffsetMinutes ?? 0)) {
      throw new Error('Cannot aggregate chunks with different integration semantics or calendar offsets');
    }
    if (axis.requiresAggregationState) throw new Error('Chart aggregation requires original observations, not previously aggregated values');
  }
  const rows = nonempty.flatMap(part => Array.from(part.axis.values, (time, index) => ({ part, index, time })))
    .sort((left, right) => left.time - right.time);
  const values = Float64Array.from(rows, row => row.part.values[row.index]!);
  const axis: TimeAxis = {
    values: Float64Array.from(rows, row => row.time),
    integration: first.integration, timezoneOffsetMinutes: first.timezoneOffsetMinutes,
    ...(first.calendar ? { calendar: first.calendar } : {}),
    nominalValues: nonempty.every(part => part.axis.nominalValues)
      ? Float64Array.from(rows, row => row.part.axis.nominalValues![row.index]!) : undefined,
    bounds: first.bounds ? {
      start: Float64Array.from(rows, row => row.part.axis.bounds!.start[row.index]!),
      end: Float64Array.from(rows, row => row.part.axis.bounds!.end[row.index]!),
    } : undefined,
  };
  return { axis, values };
}

function samplingFor(axis: TimeAxis, step: string): TimeSampling {
  const timezoneOffsetMinutes = axis.timezoneOffsetMinutes ?? 0;
  return { origin: -timezoneOffsetMinutes * 60000, step, timezoneOffsetMinutes };
}

/** Only offer reductions, never interpolation or subdivision of coarser observations. */
function aggregationExtent(axis: TimeAxis, step: string) {
  const sampling = samplingFor(axis, step);
  sampleTime(sampling, 0); // Validate app configuration even before observations arrive.
  if (axis.values.length < 2) return undefined;
  const coordinates = axis.nominalValues ?? axis.bounds?.start ?? axis.values;
  let combines = false;
  let previousBin: number | undefined;
  let first = Infinity;
  let last = -Infinity;
  for (let index = 0; index < coordinates.length; index++) {
    if (index && axis.values[index]! <= axis.values[index - 1]!) return undefined;
    if (axis.bounds && index && axis.bounds.start[index]! < axis.bounds.end[index - 1]!) return undefined;
    const start = axis.bounds?.start[index] ?? axis.values[index]!;
    const end = axis.bounds ? axis.bounds.end[index]! - 1 : start;
    const bin = floorSampleIndex(sampling, coordinates[index]!);
    if (axis.bounds && axis.bounds.end[index]! - start > sampleTime(sampling, bin + 1) - sampleTime(sampling, bin)) return undefined;
    if (bin === previousBin) combines = true;
    previousBin = bin;
    first = Math.min(first, floorSampleIndex(sampling, start));
    last = Math.max(last, floorSampleIndex(sampling, end));
  }
  return combines ? { sampling, first, count: last - first + 1 } : undefined;
}

/** Availability does not materialize bins; graph consumers request only the visible output region. */
export function chartAggregationSampling(axis: TimeAxis, step: string): TimeSampling | undefined {
  return aggregationExtent(axis, step)?.sampling;
}

export function chartAggregationTarget(axis: TimeAxis, step: string): TimeAxis | undefined {
  const extent = aggregationExtent(axis, step);
  return extent && extent.count <= 100_000 ? regularTimeAxis(extent.sampling, extent.count, extent.first) : undefined;
}

export function aggregateChartSeries(source: AggregationSeries, target: TimeAxis, method: 'mean' | 'sum' = 'mean') {
  return aggregateTime(source.values, source.axis, target, { method, partial: 'allow' });
}

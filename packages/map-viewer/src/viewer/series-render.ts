import type { TimeRange } from '../time-range';
import type { ChartColumn, ChartDrawingMode, ChartFrame, ChartSpec, ChartUncertaintyMode, ChartUncertaintySigma, ColumnColors, PlotArea } from './series-protocol';
import { formatScaleTicks } from '@observatory/data/number-format';
import { sampleTime, validateTimeBounds, type TimeBounds } from '@observatory/data/temporal';
import { columnColor } from './series-data';
import { lowerBound } from '@observatory/data/utils';
import { escapeMarkup } from '../markup';

export interface SeriesIntervalSegment {
  readonly id: string;
  readonly label?: string;
  readonly coverage?: number;
  readonly lower: ArrayLike<number>;
  readonly upper: ArrayLike<number>;
}

/** A regularly or irregularly sampled run; `time` is ascending Unix milliseconds. */
export interface SeriesSegment {
  time: Float64Array;
  nominalValues?: Float64Array;
  values: ArrayLike<number>;
  /** 1-sigma standard uncertainty half-width (`value ± uncertainty`) aligned with `values`. */
  uncertainty?: ArrayLike<number>;
  /** Asymmetric lower/upper uncertainty or quantile intervals aligned with `values`, ordered narrowest-to-widest. */
  uncertaintyIntervals?: readonly SeriesIntervalSegment[];
  bounds?: TimeBounds;
  integration?: 'instantaneous';
  timezoneOffsetMinutes?: number;
}
export interface PreparedRenderLayerMeta {
  readonly cadence: number;
  readonly partition: boolean;
  readonly monotonicBounds: readonly boolean[];
}
export interface RenderLayer {
  id: string;
  color: string;
  scale: string;
  segments: readonly SeriesSegment[];
  annual?: boolean;
  /** Pre-validated, annual-normalized metadata reused across view-only frames. */
  readonly prepared?: PreparedRenderLayerMeta;
}
export interface ScaleDomain { key: string; min: number; max: number; step: number }

const AXIS_WIDTH = 56;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const FIXED_STEPS = [1, 10, 100, 1000, 5000, 15000, 30000, MINUTE, 2 * MINUTE, 5 * MINUTE, 10 * MINUTE, 15 * MINUTE, 30 * MINUTE, HOUR, 2 * HOUR, 3 * HOUR, 6 * HOUR, 12 * HOUR, DAY, 2 * DAY];
const MONTH_STEPS = [1, 2, 3, 6];
const YEAR_STEPS = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000];
const TICK_FORMATS = {
  year: { year: 'numeric' },
  month: { year: 'numeric', month: 'short' },
  day: { month: 'short', day: 'numeric' },
  time: { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' },
  second: { hour: '2-digit', minute: '2-digit', second: '2-digit' },
  millisecond: { hour: '2-digit', minute: '2-digit', second: '2-digit', fractionalSecondDigits: 3 },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;
type TickUnit = keyof typeof TICK_FORMATS;

const dateFormatters = new Map<string, Intl.DateTimeFormat>();
function dateFormat(locale: string, unit: TickUnit) {
  const key = `date:${locale}:${unit}`;
  let format = dateFormatters.get(key);
  if (!format) dateFormatters.set(key, format = new Intl.DateTimeFormat(locale, { ...TICK_FORMATS[unit], timeZone: 'UTC' }));
  return format;
}

const safeColor = (value: string) => /^#[0-9a-f]{3,8}$/i.test(value) ? value : 'currentColor';

export function plotArea(spec: Pick<ChartSpec, 'width' | 'height' | 'scales'>): PlotArea {
  const count = Math.max(1, spec.scales.length);
  const left = Math.ceil(count / 2) * AXIS_WIDTH;
  const right = count > 1 ? Math.floor(count / 2) * AXIS_WIDTH : 12;
  const top = 12;
  const bottom = 28;
  return { left, top, width: Math.max(1, spec.width - left - right), height: Math.max(1, spec.height - top - bottom) };
}

/** First index whose time is not before `value`. */

export function niceStep(span: number, count: number): number {
  const raw = span / Math.max(1, count);
  const power = 10 ** Math.floor(Math.log10(raw));
  const unit = raw / power;
  return (unit >= Math.SQRT1_2 * 10 ? 10 : unit >= Math.sqrt(10) ? 5 : unit >= Math.SQRT2 ? 2 : 1) * power;
}

export function scaleDomain(key: string, minimum: number, maximum: number, height: number): ScaleDomain {
  if (!(minimum <= maximum)) return { key, min: 0, max: 1, step: 0.25 };
  if (minimum === maximum) {
    const pad = Math.abs(minimum) * 0.1 || 1;
    minimum -= pad; maximum += pad;
  }
  const step = niceStep(maximum - minimum, Math.max(2, Math.floor(height / 40)));
  return { key, min: Math.floor(minimum / step) * step, max: Math.ceil(maximum / step) * step, step };
}

/** Calendar-aligned UTC ticks, at most one per `spacing` pixels. */
export function timeTicks(range: TimeRange, width: number, spacing = 100): { ticks: number[]; unit: TickUnit } {
  const [start, end] = range;
  const limit = Math.max(1, Math.floor(width / spacing));
  const span = end - start;
  for (const step of FIXED_STEPS) {
    if (span / step > limit) continue;
    const ticks: number[] = [];
    for (let tick = Math.ceil(start / step) * step; tick < end; tick += step) ticks.push(tick);
    return { ticks, unit: step >= DAY ? 'day' : step >= MINUTE ? 'time' : step >= 1000 ? 'second' : 'millisecond' };
  }
  const first = new Date(start);
  const monthStart = (index: number) => Date.UTC(Math.floor(index / 12), index % 12);
  for (const months of MONTH_STEPS) {
    if (span / (months * 30.44 * DAY) > limit) continue;
    const ticks: number[] = [];
    const current = first.getUTCFullYear() * 12 + first.getUTCMonth();
    for (let month = Math.ceil((current + (monthStart(current) < start ? 1 : 0)) / months) * months; monthStart(month) < end; month += months) ticks.push(monthStart(month));
    return { ticks, unit: 'month' };
  }
  const years = YEAR_STEPS.find(step => span / (step * 365.25 * DAY) <= limit) ?? YEAR_STEPS.at(-1)!;
  const ticks: number[] = [];
  let year = Math.ceil((first.getUTCFullYear() + (Date.UTC(first.getUTCFullYear(), 0) < start ? 1 : 0)) / years) * years;
  for (let tick = Date.UTC(year, 0); tick < end; year += years, tick = Date.UTC(year, 0)) ticks.push(tick);
  return { ticks, unit: 'year' };
}

function boundedSlice(bounds: TimeBounds, range: TimeRange, monotonic: boolean): [number, number] {
  const length = bounds.start.length;
  if (!monotonic) return [0, length];
  let from = lowerBound(bounds.end, range[0]);
  while (from < length && bounds.end[from]! <= range[0]) from++;
  const to = lowerBound(bounds.start, range[1]);
  return [from, Math.max(from, to)];
}

/** Validates bounds, applies legacy annual bounds, and precomputes cadence/partition metadata once per data revision. */
export function prepareRenderLayer(layer: RenderLayer): RenderLayer {
  if (layer.prepared) return layer;
  for (const segment of layer.segments) {
    if (segment.integration === 'instantaneous' && segment.bounds) throw new Error('Instantaneous samples cannot have integration bounds');
    if (segment.bounds) validateTimeBounds(segment.bounds, segment.time.length);
  }
  const normalizeAnnual = Boolean(layer.annual && !layer.segments.some(segment => segment.integration === 'instantaneous'));
  const segments = normalizeAnnual ? layer.segments.map(segment => segment.bounds ? segment : {
    ...segment, bounds: { start: segment.time.slice(), end: segment.time.map(origin => sampleTime({ origin, step: 'P1Y', timezoneOffsetMinutes: segment.timezoneOffsetMinutes }, 1)) },
  }) : layer.segments;
  let cadence = Infinity, before = NaN;
  let partition = true, previousEnd = -Infinity;
  const monotonicBounds: boolean[] = new Array(segments.length);
  for (let s = 0; s < segments.length; s++) {
    const segment = segments[s]!;
    const { time, bounds } = segment;
    for (let i = 0; i < time.length; i++) {
      const instant = time[i]!;
      const spacing = instant - before;
      if (spacing > 0 && spacing < cadence) cadence = spacing;
      before = instant;
    }
    if (!bounds) {
      partition = false;
      monotonicBounds[s] = true;
      continue;
    }
    let monotonic = true;
    for (let i = 0; i < bounds.start.length; i++) {
      const start = bounds.start[i]!, end = bounds.end[i]!;
      if (i > 0 && (start < bounds.start[i - 1]! || end < bounds.end[i - 1]!)) monotonic = false;
      if (partition) {
        if (start < previousEnd) partition = false;
        else previousEnd = end;
      }
    }
    monotonicBounds[s] = monotonic;
  }
  return { ...layer, segments, prepared: { cadence, partition, monotonicBounds } };
}

function layerCadence(layer: RenderLayer): number {
  if (layer.prepared) return layer.prepared.cadence;
  let cadence = Infinity, before = NaN;
  for (const { time } of layer.segments) for (const instant of time) {
    const spacing = instant - before;
    if (spacing > 0 && spacing < cadence) cadence = spacing;
    before = instant;
  }
  return cadence;
}

/** Display support is not integration support: point observations are never extended beyond the next sample. */
function* stepPoints(layer: RenderLayer, range: TimeRange) {
  const cadence = layerCadence(layer);
  let previous = NaN, previousValue = NaN, previousEnd = NaN;
  for (let s = 0; s < layer.segments.length; s++) {
    const { time, values, bounds } = layer.segments[s]!;
    if (bounds) {
      previous = NaN;
      const [from, to] = boundedSlice(bounds, range, layer.prepared?.monotonicBounds[s] ?? false);
      for (let index = from; index < to; index++) {
        const start = Math.max(range[0], bounds.start[index]!);
        const end = Math.min(range[1], bounds.end[index]!);
        if (end <= start) continue;
        const value = values[index]!;
        yield { time: start, value, breakBefore: start !== previousEnd };
        yield { time: end, value, breakBefore: false };
        previousEnd = Number.isFinite(value) ? end : NaN;
      }
      continue;
    }
    previousEnd = NaN;
    const gap = 1.5 * (time.length > 1 ? time[1]! - time[0]! : cadence);
    const from = Math.max(0, lowerBound(time, range[0]) - 1);
    const to = Math.min(time.length, lowerBound(time, range[1]) + 1);
    for (let index = from; index < to; index++) {
      const instant = time[index]!, value = values[index]!;
      const connected = Number.isFinite(previous) && instant > previous && instant - previous <= gap;
      if (connected && previous < range[1] && instant > range[0]) {
        // Centre point steps on observations, matching the existing nearest-sample cursor.
        const middle = (previous + instant) / 2;
        if (middle > range[0]) {
          yield { time: Math.max(previous, range[0]), value: previousValue, breakBefore: previous < range[0] };
          yield { time: Math.min(middle, range[1]), value: previousValue, breakBefore: false };
        }
        if (middle < range[1]) {
          yield { time: Math.max(middle, range[0]), value, breakBefore: middle <= range[0] };
          yield { time: Math.min(instant, range[1]), value, breakBefore: false };
        }
      }
      if (instant >= range[0] && instant < range[1]) yield { time: instant, value, breakBefore: !connected };
      previous = instant; previousValue = value;
    }
  }
}

function visibleExtent(layer: RenderLayer, range: TimeRange, stepped = false, includeUncertainty = false, coverageFactor = 1): [number, number, number] {
  let minimum = Infinity;
  let maximum = -Infinity;
  let count = 0;
  for (let s = 0; s < layer.segments.length; s++) {
    const { time, values, uncertainty, uncertaintyIntervals, bounds } = layer.segments[s]!;
    const [from, to] = bounds
      ? boundedSlice(bounds, range, layer.prepared?.monotonicBounds[s] ?? false)
      : [lowerBound(time, range[0]), lowerBound(time, range[1])];
    for (let index = from; index < to; index++) {
      if (bounds && (bounds.start[index]! >= range[1] || bounds.end[index]! <= range[0])) continue;
      count++;
      const value = values[index]!;
      if (!Number.isFinite(value)) continue;
      const u = includeUncertainty && uncertainty ? uncertainty[index]! : 0;
      const delta = Number.isFinite(u) && u > 0 ? u * coverageFactor : 0;
      let low = value - delta;
      let high = value + delta;
      if (includeUncertainty && uncertaintyIntervals?.length) {
        for (const interval of uncertaintyIntervals) {
          const ilo = interval.lower[index]!;
          const ihi = interval.upper[index]!;
          if (Number.isFinite(ilo)) low = Math.min(low, ilo);
          if (Number.isFinite(ihi)) high = Math.max(high, ihi);
          if (Number.isFinite(ilo)) high = Math.max(high, ilo);
          if (Number.isFinite(ihi)) low = Math.min(low, ihi);
        }
      }
      if (low < minimum) minimum = low;
      if (high > maximum) maximum = high;
    }
  }
  if (stepped) for (const { value } of stepPoints(layer, range)) {
    if (!Number.isFinite(value)) continue;
    minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
  }
  return [minimum, maximum, count];
}

/** Step-interval runs of `(start, end, low, high)` inside `range` for shaded uncertainty bands and error bars. */
function collectUncertaintySpans(layer: RenderLayer, range: TimeRange, coverageFactor = 1) {
  const cadence = layerCadence(layer);
  const spans: { start: number; end: number; mid: number; low: number; high: number; connected: boolean }[] = [];
  let prevEnd = NaN;
  for (let s = 0; s < layer.segments.length; s++) {
    const { time, values, uncertainty, bounds } = layer.segments[s]!;
    if (!uncertainty) continue;
    if (bounds) {
      const [from, to] = boundedSlice(bounds, range, layer.prepared?.monotonicBounds[s] ?? false);
      for (let i = from; i < to; i++) {
        const start = Math.max(range[0], bounds.start[i]!);
        const end = Math.min(range[1], bounds.end[i]!);
        if (end <= start) continue;
        const v = values[i]!, u = uncertainty[i]!;
        if (!Number.isFinite(v) || !Number.isFinite(u) || u < 0) { prevEnd = NaN; continue; }
        const delta = u * coverageFactor;
        const mid = Math.max(range[0], Math.min(range[1], (bounds.start[i]! + bounds.end[i]!) / 2));
        spans.push({ start, end, mid, low: v - delta, high: v + delta, connected: start === prevEnd });
        prevEnd = end;
      }
      continue;
    }
    const step = time.length > 1 ? time[1]! - time[0]! : Number.isFinite(cadence) ? cadence : 0;
    const gap = 1.5 * (step || Infinity);
    const from = Math.max(0, lowerBound(time, range[0]) - 1);
    const to = Math.min(time.length, lowerBound(time, range[1]) + 1);
    for (let i = from; i < to; i++) {
      const t = time[i]!, v = values[i]!, u = uncertainty[i]!;
      if (!Number.isFinite(v) || !Number.isFinite(u) || u < 0) { prevEnd = NaN; continue; }
      const delta = u * coverageFactor;
      const left = i > 0 && time[i]! - time[i - 1]! <= gap ? (time[i - 1]! + t) / 2 : t - step * 0.5;
      const right = i + 1 < time.length && time[i + 1]! - t <= gap ? (t + time[i + 1]!) / 2 : t + step * 0.5;
      const start = Math.max(range[0], left);
      const end = Math.min(range[1], Math.max(start, right));
      if (end < range[0] || start > range[1]) continue;
      if (end === start && (t < range[0] || t >= range[1])) continue;
      spans.push({ start, end, mid: t, low: v - delta, high: v + delta, connected: Math.abs(start - prevEnd) <= 1e-6 });
      prevEnd = end;
    }
  }
  return spans;
}

interface UncertaintySpan {
  start: number;
  end: number;
  mid: number;
  low: number;
  high: number;
  connected: boolean;
}

function collectIntervalSpans(layer: RenderLayer, range: TimeRange, intervalIndex: number): UncertaintySpan[] {
  const cadence = layerCadence(layer);
  const spans: UncertaintySpan[] = [];
  let prevEnd = NaN;
  for (let s = 0; s < layer.segments.length; s++) {
    const { time, values, uncertaintyIntervals, bounds } = layer.segments[s]!;
    const interval = uncertaintyIntervals?.[intervalIndex];
    if (!interval) continue;
    if (bounds) {
      const [from, to] = boundedSlice(bounds, range, layer.prepared?.monotonicBounds[s] ?? false);
      for (let i = from; i < to; i++) {
        const start = Math.max(range[0], bounds.start[i]!);
        const end = Math.min(range[1], bounds.end[i]!);
        if (end <= start) continue;
        const v = values[i]!, lo = interval.lower[i]!, hi = interval.upper[i]!;
        if (!Number.isFinite(v) || !Number.isFinite(lo) || !Number.isFinite(hi)) { prevEnd = NaN; continue; }
        const mid = Math.max(range[0], Math.min(range[1], (bounds.start[i]! + bounds.end[i]!) / 2));
        spans.push({ start, end, mid, low: Math.min(lo, hi), high: Math.max(lo, hi), connected: start === prevEnd });
        prevEnd = end;
      }
      continue;
    }
    const step = time.length > 1 ? time[1]! - time[0]! : Number.isFinite(cadence) ? cadence : 0;
    const gap = 1.5 * (step || Infinity);
    const from = Math.max(0, lowerBound(time, range[0]) - 1);
    const to = Math.min(time.length, lowerBound(time, range[1]) + 1);
    for (let i = from; i < to; i++) {
      const t = time[i]!, v = values[i]!, lo = interval.lower[i]!, hi = interval.upper[i]!;
      if (!Number.isFinite(v) || !Number.isFinite(lo) || !Number.isFinite(hi)) { prevEnd = NaN; continue; }
      const left = i > 0 && time[i]! - time[i - 1]! <= gap ? (time[i - 1]! + t) / 2 : t - step * 0.5;
      const right = i + 1 < time.length && time[i + 1]! - t <= gap ? (t + time[i + 1]!) / 2 : t + step * 0.5;
      const start = Math.max(range[0], left);
      const end = Math.min(range[1], Math.max(start, right));
      if (end < range[0] || start > range[1]) continue;
      if (end === start && (t < range[0] || t >= range[1])) continue;
      spans.push({ start, end, mid: t, low: Math.min(lo, hi), high: Math.max(lo, hi), connected: Math.abs(start - prevEnd) <= 1e-6 });
      prevEnd = end;
    }
  }
  return spans;
}

function spansToBandPath(spans: readonly UncertaintySpan[], range: TimeRange, area: PlotArea, scale: Pick<ScaleDomain, 'min' | 'max'>): string {
  if (!spans.length) return '';
  const kx = area.width / (range[1] - range[0]);
  const ky = area.height / (scale.max - scale.min);
  const bottom = area.top + area.height;
  const yAt = (val: number) => (bottom - (val - scale.min) * ky).toFixed(1);
  const xAt = (t: number) => (area.left + (t - range[0]) * kx).toFixed(1);

  // Dense envelope path bounded by plot pixel width.
  if (spans.length > area.width) {
    const w = Math.max(1, Math.ceil(area.width));
    const colLow = new Float64Array(w).fill(Infinity);
    const colHigh = new Float64Array(w).fill(-Infinity);
    for (const span of spans) {
      const c0 = Math.max(0, Math.min(w - 1, Math.floor((span.start - range[0]) * kx)));
      const c1 = Math.max(c0, Math.min(w - 1, Math.floor((span.end - range[0]) * kx)));
      for (let c = c0; c <= c1; c++) {
        if (span.low < colLow[c]!) colLow[c] = span.low;
        if (span.high > colHigh[c]!) colHigh[c] = span.high;
      }
    }
    const parts: string[] = [];
    let c = 0;
    while (c < w) {
      while (c < w && !Number.isFinite(colLow[c]!)) c++;
      if (c >= w) break;
      const runStart = c;
      while (c < w && Number.isFinite(colLow[c]!)) c++;
      const runEnd = c - 1;
      const x0 = (area.left + runStart).toFixed(1);
      parts.push(`M${x0} ${yAt(colHigh[runStart]!)}`);
      for (let k = runStart; k <= runEnd; k++) {
        const xr = (area.left + Math.min(area.width, k + 1)).toFixed(1);
        if (k > runStart) parts.push(`V${yAt(colHigh[k]!)}`);
        parts.push(`H${xr}`);
      }
      for (let k = runEnd; k >= runStart; k--) {
        const xl = (area.left + k).toFixed(1);
        parts.push(`V${yAt(colLow[k]!)}H${xl}`);
      }
      parts.push('Z');
    }
    return parts.join('');
  }

  // Exact stepped band polygons per contiguous run.
  const parts: string[] = [];
  let idx = 0;
  while (idx < spans.length) {
    const run = [spans[idx]!];
    idx++;
    while (idx < spans.length && spans[idx]!.connected) {
      run.push(spans[idx]!);
      idx++;
    }
    const first = run[0]!;
    const minWidth = first.end > first.start ? xAt(first.end) : (Number(xAt(first.start)) + 1).toFixed(1);
    parts.push(`M${xAt(first.start)} ${yAt(first.high)}`);
    for (let k = 0; k < run.length; k++) {
      const s = run[k]!;
      if (k > 0) parts.push(`V${yAt(s.high)}`);
      parts.push(`H${k === 0 && s.end <= s.start ? minWidth : xAt(s.end)}`);
    }
    for (let k = run.length - 1; k >= 0; k--) {
      const s = run[k]!;
      parts.push(`V${yAt(s.low)}H${xAt(s.start)}`);
    }
    parts.push('Z');
  }
  return parts.join('');
}

function spansToErrorBarsPath(
  allSpans: readonly UncertaintySpan[],
  range: TimeRange,
  area: PlotArea,
  scale: Pick<ScaleDomain, 'min' | 'max'>,
  withCaps = true,
): string {
  const spans = allSpans.filter(s => s.mid >= range[0] && s.mid <= range[1]);
  if (!spans.length) return '';
  const kx = area.width / (range[1] - range[0]);
  const ky = area.height / (scale.max - scale.min);
  const bottom = area.top + area.height;
  const yAt = (val: number) => (bottom - (val - scale.min) * ky).toFixed(1);
  const maxBars = Math.max(1, Math.floor(area.width / 4));
  const stride = Math.max(1, Math.ceil(spans.length / maxBars));
  const spacingPx = spans.length > 1 ? area.width / (spans.length / stride) : area.width;
  const cap = withCaps && spacingPx >= 6 ? Math.min(3.5, Math.max(1.5, spacingPx * 0.22)) : 0;
  const parts: string[] = [];
  for (let i = 0; i < spans.length; i += stride) {
    const s = spans[i]!;
    const cx = area.left + (s.mid - range[0]) * kx;
    if (cx < area.left || cx > area.left + area.width) continue;
    const xText = cx.toFixed(1);
    const yh = yAt(s.high), yl = yAt(s.low);
    parts.push(`M${xText} ${yh}V${yl}`);
    if (cap > 0) {
      const xl = (cx - cap).toFixed(1), xr = (cx + cap).toFixed(1);
      parts.push(`M${xl} ${yh}H${xr}M${xl} ${yl}H${xr}`);
    }
  }
  return parts.join('');
}

export function uncertaintyBandPath(layer: RenderLayer, range: TimeRange, area: PlotArea, scale: Pick<ScaleDomain, 'min' | 'max'>, coverageFactor = 1): string {
  return spansToBandPath(collectUncertaintySpans(layer, range, coverageFactor), range, area, scale);
}

export function uncertaintyErrorBarsPath(
  layer: RenderLayer,
  range: TimeRange,
  area: PlotArea,
  scale: Pick<ScaleDomain, 'min' | 'max'>,
  coverageFactor = 1,
  withCaps = true,
): string {
  return spansToErrorBarsPath(collectUncertaintySpans(layer, range, coverageFactor), range, area, scale, withCaps);
}

/** Min/max per pixel column (first, extremes in order, last), so dense data keeps its envelope. */
export function linePath(layer: RenderLayer, range: TimeRange, area: PlotArea, scale: Pick<ScaleDomain, 'min' | 'max'>, stepped = false): string {
  const kx = area.width / (range[1] - range[0]);
  const ky = area.height / (scale.max - scale.min);
  const bottom = area.top + area.height;
  const parts: string[] = [];
  let points = 0;
  let column = -1;
  let filled = false;
  let breakBefore = false, firstBreak = false, columnBreak = false;
  let first = 0, last = 0, low = 0, high = 0, lowAt = 0, highAt = 0, counter = 0;
  let previous = NaN;
  const resetPath = () => {
    if (points === 1) parts.push('h0');
    points = 0;
  };
  const emit = (x: number, value: number, disconnected = false) => {
    if (disconnected) resetPath();
    const y = (bottom - (value - scale.min) * ky).toFixed(1);
    parts.push(points ? stepped ? `H${x}V${y}` : `L${x} ${y}` : `M${x} ${y}`); points++;
  };
  const flush = () => {
    if (!filled) return;
    const x = area.left + Math.min(area.width - 0.5, column + 0.5);
    const [earlier, later] = lowAt <= highAt ? [low, high] : [high, low];
    emit(x, first, firstBreak);
    if (earlier !== first) emit(x, earlier, columnBreak);
    if (later !== earlier) emit(x, later, columnBreak);
    if (last !== later || columnBreak) emit(x, last, columnBreak);
    filled = false;
  };
  const lift = () => {
    // Subpixel gaps become disconnected envelope dots rather than unbounded per-observation paths.
    if (stepped) { breakBefore = true; return; }
    flush();
    resetPath();
  };
  const add = (instant: number, value: number) => {
    const next = Math.min(Math.ceil(area.width) - 1, Math.max(0, Math.floor((instant - range[0]) * kx)));
    if (next !== column || !filled) {
      flush();
      column = next; first = last = low = high = value; lowAt = highAt = counter; filled = true;
      firstBreak = breakBefore; columnBreak = false;
    } else {
      if (breakBefore) columnBreak = true;
      last = value;
      if (value < low) { low = value; lowAt = counter; }
      if (value > high) { high = value; highAt = counter; }
    }
    breakBefore = false;
    counter++;
  };
  if (stepped) {
    for (const point of stepPoints(layer, range)) {
      if (point.breakBefore || !Number.isFinite(point.value)) lift();
      if (Number.isFinite(point.value)) add(point.time, point.value);
    }
    flush(); resetPath();
    return parts.join('');
  }
  // One-step chunks use the finest spacing, so sparse preview samples stay unconnected.
  const cadence = layerCadence(layer);
  for (const { time, values } of layer.segments) {
    const gap = 1.5 * (time.length > 1 ? time[1]! - time[0]! : cadence);
    const to = lowerBound(time, range[1]);
    for (let index = lowerBound(time, range[0]); index < to; index++) {
      const instant = time[index]!;
      const value = values[index]!;
      if (instant - previous > gap) lift();
      previous = instant;
      if (!Number.isFinite(value)) { lift(); continue; }
      add(instant, value);
    }
  }
  lift();
  return parts.join('');
}

/** Dense columns retain extrema per pixel; unbounded observations use one-pixel timestamp columns. */
function denseColumns(layer: RenderLayer, spec: ChartSpec, area: PlotArea, scale: ScaleDomain, opacity: number): string {
  const low = new Float64Array(Math.ceil(area.width)).fill(Infinity);
  const high = new Float64Array(low.length).fill(-Infinity);
  const kx = area.width / (spec.range[1] - spec.range[0]);
  for (let s = 0; s < layer.segments.length; s++) {
    const { time, values, bounds } = layer.segments[s]!;
    const [from, to] = bounds
      ? boundedSlice(bounds, spec.range, layer.prepared?.monotonicBounds[s] ?? false)
      : [lowerBound(time, spec.range[0]), lowerBound(time, spec.range[1])];
    for (let index = from; index < to; index++) {
      const start = bounds?.start[index] ?? time[index]!, end = bounds?.end[index] ?? start;
      if (bounds ? start >= spec.range[1] || end <= spec.range[0] : start < spec.range[0] || start >= spec.range[1]) continue;
      const value = values[index]!;
      if (!Number.isFinite(value)) continue;
      const first = Math.max(0, Math.floor((start - spec.range[0]) * kx));
      const last = Math.min(low.length, Math.max(first + 1, Math.ceil((end - spec.range[0]) * kx)));
      for (let pixel = first; pixel < last; pixel++) {
        low[pixel] = Math.min(low[pixel]!, value); high[pixel] = Math.max(high[pixel]!, value);
      }
    }
  }
  const ky = area.height / (scale.max - scale.min), zero = area.top + area.height + scale.min * ky;
  const bars: string[] = [];
  for (let pixel = 0; pixel < low.length; pixel++) {
    if (!Number.isFinite(low[pixel])) continue;
    const extrema = low[pixel]! < 0 && high[pixel]! > 0 ? [low[pixel]!, high[pixel]!] : [Math.abs(low[pixel]!) > Math.abs(high[pixel]!) ? low[pixel]! : high[pixel]!];
    for (const value of extrema) {
      const y = zero - value * ky;
      bars.push(`<rect class="series-column" x="${area.left + pixel}" y="${Math.min(zero, y)}" width="${Math.min(1, area.width - pixel)}" height="${Math.max(1, Math.abs(y - zero))}" fill="${safeColor(columnColor(value, layer.color, spec.columnColors))}" fill-opacity="${opacity}"/>`);
    }
  }
  return bars.join('');
}

function resolveEffectiveUncertaintyMode(mode: ChartUncertaintyMode | undefined, drawingMode: ChartDrawingMode): 'band' | 'bars' | 'hidden' {
  if (mode === 'hidden') return 'hidden';
  if (mode === 'band') return 'band';
  if (mode === 'bars') return 'bars';
  return drawingMode === 'columns' ? 'bars' : 'band';
}

function resolveEffectiveSigma(specSigma: ChartUncertaintySigma | undefined, legacyFactor?: 1 | 2): ChartUncertaintySigma {
  if (specSigma) return specSigma;
  return legacyFactor === 2 ? '2' : '1';
}

/** Renders a complete chart as SVG markup; all text is escaped and numbers are formatted here. */
export function renderChart(spec: ChartSpec, layers: readonly RenderLayer[]): ChartFrame {
  // The legacy annual flag supplies whole-year support; newer callers provide bounds.
  layers = layers.map(prepareRenderLayer);
  const area = plotArea(spec);
  const chartDrawingMode: ChartDrawingMode = spec.drawingMode ?? 'stepped-line';
  const chartUncertaintyMode = resolveEffectiveUncertaintyMode(spec.uncertaintyMode, chartDrawingMode);
  const chartSigma = resolveEffectiveSigma(spec.uncertaintySigma, spec.uncertaintyCoverageFactor);
  const specLayerMap = new Map(spec.layers.map(l => [l.id, l]));
  const layerConfigs = layers.map(layer => {
    const specLayer = specLayerMap.get(layer.id);
    const drawingMode: ChartDrawingMode = specLayer?.drawingMode ?? chartDrawingMode;
    const rawUncMode: ChartUncertaintyMode | undefined = specLayer?.uncertaintyMode ?? spec.uncertaintyMode;
    const uncertaintyMode = resolveEffectiveUncertaintyMode(rawUncMode, drawingMode);
    const sigma: ChartUncertaintySigma = specLayer?.uncertaintySigma ?? chartSigma;
    const maxCoverageFactor: 1 | 2 = sigma === '1' ? 1 : 2;
    return { drawingMode, uncertaintyMode, sigma, maxCoverageFactor };
  });
  const annualLayers = layers.filter(layer => layer.annual);
  const annualOnly = layers.length > 0 && annualLayers.length === layers.length && layers.every(layer => layer.segments.every(segment => !segment.timezoneOffsetMinutes));
  const range: TimeRange = spec.range;
  const bottom = area.top + area.height;
  const right = area.left + area.width;
  const extents = new Map(spec.scales.map(scale => [scale.key, [Infinity, -Infinity]]));
  let samples = 0;
  const visibleCounts: number[] = new Array(layers.length);
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i]!;
    const cfg = layerConfigs[i]!;
    const [minimum, maximum, count] = visibleExtent(
      layer,
      spec.range,
      cfg.drawingMode === 'stepped-line',
      cfg.uncertaintyMode !== 'hidden',
      cfg.maxCoverageFactor,
    );
    visibleCounts[i] = count;
    const extent = extents.get(layer.scale);
    const limit = Math.max(Math.abs(minimum), Math.abs(maximum));
    const bars = cfg.drawingMode === 'columns' && Number.isFinite(minimum);
    if (extent) { extent[0] = Math.min(extent[0]!, bars && layer.annual ? -limit : bars ? Math.min(0, minimum) : minimum); extent[1] = Math.max(extent[1]!, bars && layer.annual ? limit : bars ? Math.max(0, maximum) : maximum); }
    samples = Math.max(samples, count);
  }
  const scales = spec.scales.map(scale => scaleDomain(scale.key, extents.get(scale.key)![0]!, extents.get(scale.key)![1]!, area.height));
  const tickInfo = timeTicks(range, area.width);
  const annualTimes = annualOnly ? [...new Set(annualLayers.flatMap(layer => layer.segments.flatMap(({ time }) => Array.from(time.subarray(lowerBound(time, spec.range[0]), lowerBound(time, spec.range[1]))))))].sort((left, right) => left - right) : [];
  const tickStep = Math.max(1, Math.ceil(annualTimes.length / Math.max(1, Math.floor(area.width / 60))));
  const annualTicks = annualTimes.filter((_, index) => index === 0 || index === annualTimes.length - 1 || (index % tickStep === 0 && index < annualTimes.length - Math.ceil(tickStep / 2)));
  const { ticks, unit } = annualOnly ? { ticks: annualTicks, unit: 'year' as const } : tickInfo;
  const dates = dateFormat(spec.locale, unit);
  const kx = area.width / (range[1] - range[0]);
  const grid: string[] = [];
  const text: string[] = [];
  for (const tick of ticks) {
    const x = (area.left + (tick - range[0]) * kx).toFixed(1);
    grid.push(`M${x} ${area.top}V${bottom}`);
    text.push(`<text class="tick" x="${x}" y="${bottom + 18}" text-anchor="middle">${escapeMarkup(dates.format(tick))}</text>`);
  }
  scales.forEach((scale, index) => {
    const ky = area.height / (scale.max - scale.min);
    const offset = Math.floor(index / 2) * AXIS_WIDTH;
    const onLeft = index % 2 === 0;
    const x = onLeft ? area.left - offset - 6 : right + offset + 6;
    const tickValues: number[] = [];
    for (let step = 0, value = scale.min; value <= scale.max + scale.step / 2; value = scale.min + ++step * scale.step) {
      tickValues.push(value);
    }
    const tickLabels = formatScaleTicks(tickValues, scale.step, spec.locale);
    for (let i = 0; i < tickValues.length; i++) {
      const value = tickValues[i]!;
      const y = (bottom - (value - scale.min) * ky).toFixed(1);
      if (index === 0) grid.push(`M${area.left} ${y}H${right}`);
      text.push(`<text class="tick" x="${x}" y="${y}" text-anchor="${onLeft ? 'end' : 'start'}" dominant-baseline="middle">${escapeMarkup(tickLabels[i]!)}</text>`);
    }
    if (scales.length > 1) {
      const labelX = onLeft ? area.left - offset - AXIS_WIDTH + 10 : right + offset + AXIS_WIDTH - 10;
      text.push(`<text class="axis-label" transform="translate(${labelX} ${area.top + area.height / 2}) rotate(-90)" text-anchor="middle">${escapeMarkup(spec.scales[index]!.label)}</text>`);
    }
  });
  const columns: ChartColumn[] = [];
  const columnLayerCount = Math.max(1, layerConfigs.filter(cfg => cfg.drawingMode === 'columns').length);
  const itemGroups = layers.map((layer, layerIndex) => {
    const cfg = layerConfigs[layerIndex]!;
    const scale = scales.find(candidate => candidate.key === layer.scale);
    const escapedId = escapeMarkup(layer.id);
    let uncertaintyBefore = '';
    let uncertaintyAfter = '';
    const maxIntervalCount = layer.segments.reduce((m, seg) => Math.max(m, seg.uncertaintyIntervals?.length ?? 0), 0);
    if (scale && cfg.uncertaintyMode !== 'hidden') {
      const bandOverBars = cfg.drawingMode === 'columns';
      const bandFill = bandOverBars ? 'currentColor' : safeColor(layer.color);
      const outerBandOpacity = bandOverBars ? '0.12' : '0.14';
      const innerBandOpacity = bandOverBars ? '0.18' : '0.24';
      const singleBandOpacity = bandOverBars ? '0.18' : '0.22';
      if (maxIntervalCount > 0) {
        if (cfg.uncertaintyMode === 'band') {
          let bandMarkup = '';
          if (maxIntervalCount >= 2) {
            const outerBand = spansToBandPath(collectIntervalSpans(layer, range, maxIntervalCount - 1), range, area, scale);
            const innerBand = spansToBandPath(collectIntervalSpans(layer, range, 0), range, area, scale);
            const parts: string[] = [];
            if (outerBand) parts.push(`<path class="series-uncertainty-band series-uncertainty-band-2sigma" fill="${bandFill}" fill-opacity="${outerBandOpacity}" d="${outerBand}"/>`);
            if (innerBand) parts.push(`<path class="series-uncertainty-band series-uncertainty-band-1sigma" fill="${bandFill}" fill-opacity="${innerBandOpacity}" d="${innerBand}"/>`);
            bandMarkup = parts.join('');
          } else {
            const band = spansToBandPath(collectIntervalSpans(layer, range, 0), range, area, scale);
            if (band) bandMarkup = `<path class="series-uncertainty-band" fill="${bandFill}" fill-opacity="${singleBandOpacity}" d="${band}"/>`;
          }
          if (bandOverBars) uncertaintyAfter = bandMarkup;
          else uncertaintyBefore = bandMarkup;
        } else {
          const stroke = cfg.drawingMode === 'columns' ? 'currentColor' : safeColor(layer.color);
          if (maxIntervalCount >= 2) {
            const outerBars = spansToErrorBarsPath(collectIntervalSpans(layer, range, maxIntervalCount - 1), range, area, scale, true);
            const innerBars = spansToErrorBarsPath(collectIntervalSpans(layer, range, 0), range, area, scale, false);
            const parts: string[] = [];
            if (outerBars) parts.push(`<path class="series-error-bars series-error-bars-2sigma" fill="none" stroke="${stroke}" stroke-opacity="0.34" stroke-width="1.05" d="${outerBars}"/>`);
            if (innerBars) parts.push(`<path class="series-error-bars series-error-bars-1sigma" fill="none" stroke="${stroke}" stroke-opacity="0.42" stroke-width="2" d="${innerBars}"/>`);
            uncertaintyAfter = parts.join('');
          } else {
            const bars = spansToErrorBarsPath(collectIntervalSpans(layer, range, 0), range, area, scale, true);
            if (bars) uncertaintyAfter = `<path class="series-error-bars" fill="none" stroke="${stroke}" stroke-opacity="0.48" stroke-width="1.15" d="${bars}"/>`;
          }
        }
      } else if (cfg.uncertaintyMode === 'band') {
        let bandMarkup = '';
        if (cfg.sigma === '1+2') {
          const band2 = uncertaintyBandPath(layer, range, area, scale, 2);
          const band1 = uncertaintyBandPath(layer, range, area, scale, 1);
          const parts: string[] = [];
          if (band2) parts.push(`<path class="series-uncertainty-band series-uncertainty-band-2sigma" fill="${bandFill}" fill-opacity="${outerBandOpacity}" d="${band2}"/>`);
          if (band1) parts.push(`<path class="series-uncertainty-band series-uncertainty-band-1sigma" fill="${bandFill}" fill-opacity="${innerBandOpacity}" d="${band1}"/>`);
          bandMarkup = parts.join('');
        } else {
          const band = uncertaintyBandPath(layer, range, area, scale, cfg.sigma === '2' ? 2 : 1);
          if (band) bandMarkup = `<path class="series-uncertainty-band" fill="${bandFill}" fill-opacity="${singleBandOpacity}" d="${band}"/>`;
        }
        if (bandOverBars) uncertaintyAfter = bandMarkup;
        else uncertaintyBefore = bandMarkup;
      } else {
        const stroke = cfg.drawingMode === 'columns' ? 'currentColor' : safeColor(layer.color);
        if (cfg.sigma === '1+2') {
          const bars2 = uncertaintyErrorBarsPath(layer, range, area, scale, 2, true);
          const bars1 = uncertaintyErrorBarsPath(layer, range, area, scale, 1, false);
          const parts: string[] = [];
          if (bars2) parts.push(`<path class="series-error-bars series-error-bars-2sigma" fill="none" stroke="${stroke}" stroke-opacity="0.34" stroke-width="1.05" d="${bars2}"/>`);
          if (bars1) parts.push(`<path class="series-error-bars series-error-bars-1sigma" fill="none" stroke="${stroke}" stroke-opacity="0.42" stroke-width="2" d="${bars1}"/>`);
          uncertaintyAfter = parts.join('');
        } else {
          const bars = uncertaintyErrorBarsPath(layer, range, area, scale, cfg.sigma === '2' ? 2 : 1, true);
          if (bars) uncertaintyAfter = `<path class="series-error-bars" fill="none" stroke="${stroke}" stroke-opacity="0.48" stroke-width="1.15" d="${bars}"/>`;
        }
      }
    }
    const partition = layer.prepared!.partition;
    const opacity = 1 / (cfg.drawingMode === 'columns' ? columnLayerCount : Math.max(1, layers.length));
    let body = '';
    if (scale && partition && visibleCounts[layerIndex]! <= area.width) {
      const ky = area.height / (scale.max - scale.min);
      const zero = bottom + scale.min * ky;
      body = layer.segments.map((segment, segmentIndex) => {
        const { time, values, bounds } = segment;
        if (!bounds) throw new Error('A bar series must provide integration bounds for every segment');
        const [from, to] = boundedSlice(bounds, range, layer.prepared!.monotonicBounds[segmentIndex]!);
        const bars: string[] = [];
        for (let index = from; index < to; index++) {
          if (bounds.start[index]! >= range[1] || bounds.end[index]! <= range[0]) continue;
          const value = values[index]!;
          if (!Number.isFinite(value)) continue;
          const x = Math.max(area.left, area.left + (bounds.start[index]! - range[0]) * kx);
          const edge = Math.min(right, area.left + (bounds.end[index]! - range[0]) * kx);
          const y = bottom - (value - scale.min) * ky;
          const column: ChartColumn = {
            layer: layer.id,
            time: segment.nominalValues?.[index] ?? time[index]!,
            value,
            x,
            y: cfg.drawingMode === 'columns' ? Math.min(zero, y) : y,
            width: edge - x,
            height: cfg.drawingMode === 'columns' ? Math.max(1, Math.abs(y - zero)) : 1,
            interval: [bounds.start[index]!, bounds.end[index]!] as const,
            drawingMode: cfg.drawingMode,
          };
          columns.push(column);
          if (cfg.drawingMode === 'columns') bars.push(`<rect class="series-column" x="${x}" y="${column.y}" width="${column.width}" height="${column.height}" fill="${safeColor(columnColor(value, layer.color, spec.columnColors))}" fill-opacity="${opacity}"/>`);
        }
        return bars.join('');
      }).join('') || (cfg.drawingMode === 'stepped-line' ? pathMarkup(layer, linePath(layer, range, area, scale, true)) : '');
    } else if (scale) {
      body = cfg.drawingMode === 'columns' ? denseColumns(layer, spec, area, scale, opacity) : pathMarkup(layer, linePath(layer, range, area, scale, true));
    }
    const content = `${uncertaintyBefore}${body}${uncertaintyAfter}`;
    return content ? `<g data-series-layer="${escapedId}">${content}</g>` : '';
  });
  const gridPath = grid.join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.width}" height="${spec.height}" viewBox="0 0 ${spec.width} ${spec.height}" aria-hidden="true" focusable="false">`
    + `<path class="grid" fill="none" d="${gridPath}"/>${text.join('')}${itemGroups.reverse().join('')}</svg>`;
  return {
    svg,
    gridPath,
    plot: area,
    range,
    samples,
    scales: scales.map(({ key, min, max }) => ({ key, min, max })),
    columns,
    drawingMode: chartDrawingMode,
    uncertaintyMode: chartUncertaintyMode,
    uncertaintySigma: chartSigma,
  };
}

function pathMarkup(layer: RenderLayer, d: string): string {
  return d ? `<path class="series" fill="none" stroke="${safeColor(layer.color)}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" d="${d}"/>` : '';
}

export interface ExportChartSvgLegendItem {
  readonly label: string;
  readonly color: string;
  readonly columnColors?: ColumnColors;
}

export interface ExportChartSvgTheme {
  readonly background: string;
  readonly heading: string;
  readonly text: string;
  readonly textMuted: string;
  readonly border: string;
  readonly fontFamily: string;
}

export interface ExportChartSvgOptions {
  readonly frame: ChartFrame;
  readonly width: number;
  readonly height: number;
  readonly title: string;
  readonly unit: string;
  readonly legend: readonly ExportChartSvgLegendItem[];
  readonly dark?: boolean;
  readonly theme?: Partial<ExportChartSvgTheme>;
}

function cleanExportToken(value: string | undefined, fallback: string): string {
  const trimmed = value?.trim();
  if (!trimmed || trimmed.includes('var(') || /[<>"';]/.test(trimmed)) return fallback;
  return trimmed;
}

function wrapSvgText(text: string, maxChars: number): string[] {
  const normalized = text.trim();
  if (!normalized) return [];
  const limit = Math.max(12, maxChars);
  if (normalized.length <= limit) return [normalized];
  const tokens = normalized.split(/(\s+|(?<=[_/-]))/).filter(Boolean);
  const lines: string[] = [];
  let current = '';
  for (const token of tokens) {
    if (!current) {
      if (token.length <= limit) {
        current = token;
      } else {
        for (let i = 0; i < token.length; i += limit) lines.push(token.slice(i, i + limit));
      }
      continue;
    }
    if ((current + token).length <= limit) {
      current += token;
    } else {
      lines.push(current.trimEnd());
      const next = token.trimStart();
      if (next.length <= limit) {
        current = next;
      } else {
        for (let i = 0; i < next.length; i += limit) {
          const slice = next.slice(i, i + limit);
          if (i + limit < next.length) lines.push(slice);
          else current = slice;
        }
      }
    }
  }
  if (current.trim()) lines.push(current.trimEnd());
  return lines.length ? lines : [normalized];
}

/**
 * Composes a standalone, self-contained SVG document containing the chart's title, unit,
 * axes, grid, ticks, rendered series/uncertainties, and wrapped legend.
 */
export function exportChartSvg(options: ExportChartSvgOptions): string {
  const dark = Boolean(options.dark);
  const theme: ExportChartSvgTheme = {
    background: cleanExportToken(options.theme?.background, dark ? '#202823' : '#ffffff'),
    heading: cleanExportToken(options.theme?.heading, dark ? '#f0f5f1' : '#20372e'),
    text: cleanExportToken(options.theme?.text, dark ? '#e3ece6' : '#243028'),
    textMuted: cleanExportToken(options.theme?.textMuted, dark ? '#b7c4bc' : '#59645e'),
    border: cleanExportToken(options.theme?.border, dark ? '#4b5850' : '#cbd5cf'),
    fontFamily: cleanExportToken(options.theme?.fontFamily, "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif"),
  };

  const padX = 20;
  const padTop = 16;
  const padBottom = 16;
  const contentWidth = Math.max(240, Math.round(options.width));
  const plotHeight = Math.max(120, Math.round(options.height));
  const svgWidth = contentWidth + padX * 2;

  const titleLines = wrapSvgText(options.title, Math.floor(contentWidth / 8.5));
  const unitLines = wrapSvgText(options.unit, Math.floor(contentWidth / 6.8));

  const headerParts: string[] = [];
  let cursorY = padTop;
  for (const line of titleLines) {
    cursorY += 16;
    headerParts.push(`<text class="export-title" x="${padX}" y="${cursorY}" fill="${escapeMarkup(theme.heading)}" font-size="16" font-weight="700">${escapeMarkup(line)}</text>`);
    cursorY += 6;
  }
  if (unitLines.length) {
    cursorY += 2;
    for (const line of unitLines) {
      cursorY += 12;
      headerParts.push(`<text class="export-unit" x="${padX}" y="${cursorY}" fill="${escapeMarkup(theme.textMuted)}" font-size="12">${escapeMarkup(line)}</text>`);
      cursorY += 4;
    }
  }

  const plotTop = cursorY + 8;
  const innerPlot = options.frame.svg
    .replace(/^<svg\b[^>]*>/i, '')
    .replace(/<\/svg>\s*$/i, '')
    .replace(/<path class="grid" fill="none"/g, `<path class="grid" fill="none" stroke="${escapeMarkup(theme.border)}" stroke-width="1"`)
    .replace(/<text class="(tick|axis-label)"/g, `<text class="$1" fill="${escapeMarkup(theme.textMuted)}" font-size="12"`)
    .replace(/\bdominant-baseline="middle"/g, 'dy="0.35em"')
    .replace(/\bcurrentColor\b/g, escapeMarkup(theme.text));

  const { plot } = options.frame;
  const plotBottom = plot.top + plot.height;
  const plotRight = plot.left + plot.width;
  const axisPath = `M${plot.left} ${plot.top}V${plotBottom}H${plotRight}${options.frame.scales.length > 1 ? `M${plotRight} ${plot.top}V${plotBottom}` : ''}`;

  const legendTop = plotTop + plotHeight + 10;
  const legendParts: string[] = [];
  let legendX = 0;
  let legendY = 0;
  let legendHeight = 0;
  const charWidth = 6.7;
  const itemGap = 16;
  const rowStep = 20;

  for (const item of options.legend) {
    const signed = item.columnColors;
    const prefixWidth = signed ? 86 : 18;
    const maxLabelChars = Math.max(12, Math.floor((contentWidth - prefixWidth) / charWidth));
    const labelLines = wrapSvgText(item.label, maxLabelChars);
    const firstLine = labelLines[0] ?? '';
    const itemWidth = Math.min(contentWidth, prefixWidth + Math.ceil(firstLine.length * charWidth));
    if (legendX > 0 && legendX + itemWidth > contentWidth) {
      legendX = 0;
      legendY += rowStep;
    }
    const baseY = legendY + 12;
    if (signed) {
      const posColor = cleanExportToken(signed.positive, theme.text);
      const negColor = cleanExportToken(signed.negative, theme.text);
      legendParts.push(
        `<rect x="${legendX}" y="${baseY - 5.5}" width="12" height="3.2" rx="1" fill="${escapeMarkup(posColor)}"/>`,
        `<text x="${legendX + 16}" y="${baseY}" fill="${escapeMarkup(theme.text)}" font-size="12">&gt; 0</text>`,
        `<rect x="${legendX + 42}" y="${baseY - 5.5}" width="12" height="3.2" rx="1" fill="${escapeMarkup(negColor)}"/>`,
        `<text x="${legendX + 58}" y="${baseY}" fill="${escapeMarkup(theme.text)}" font-size="12">&lt; 0</text>`,
      );
    } else {
      const swatchColor = cleanExportToken(item.color, theme.text);
      legendParts.push(`<rect x="${legendX}" y="${baseY - 5.5}" width="12" height="3.2" rx="1" fill="${escapeMarkup(swatchColor)}"/>`);
    }
    for (let i = 0; i < labelLines.length; i++) {
      const lineY = baseY + i * 16;
      legendParts.push(`<text class="export-legend-label" x="${legendX + prefixWidth}" y="${lineY}" fill="${escapeMarkup(theme.text)}" font-size="12">${escapeMarkup(labelLines[i]!)}</text>`);
    }
    const blockHeight = Math.max(rowStep, 16 + (labelLines.length - 1) * 16);
    legendHeight = Math.max(legendHeight, legendY + blockHeight);
    if (labelLines.length > 1) {
      legendX = 0;
      legendY += blockHeight;
    } else {
      legendX += itemWidth + itemGap;
    }
  }

  const svgHeight = (legendParts.length ? legendTop + legendHeight : plotTop + plotHeight) + padBottom;
  const styleMarkup = `<style>text{font-family:${escapeMarkup(theme.fontFamily)};font-variant-numeric:tabular-nums}.grid{stroke:${escapeMarkup(theme.border)};stroke-width:1}.tick,.axis-label{fill:${escapeMarkup(theme.textMuted)};font-size:12px}</style>`;

  return `<?xml version="1.0" encoding="UTF-8"?>`
    + `<svg xmlns="http://www.w3.org/2000/svg" width="${svgWidth}" height="${svgHeight}" viewBox="0 0 ${svgWidth} ${svgHeight}" font-family="${escapeMarkup(theme.fontFamily)}" color="${escapeMarkup(theme.text)}">`
    + `<title>${escapeMarkup(options.title)}</title>`
    + styleMarkup
    + `<rect width="${svgWidth}" height="${svgHeight}" rx="8" fill="${escapeMarkup(theme.background)}"/>`
    + `<g class="export-header">${headerParts.join('')}</g>`
    + `<g class="export-plot" transform="translate(${padX} ${plotTop})">${innerPlot}<path class="axes" fill="none" stroke="${escapeMarkup(theme.textMuted)}" stroke-opacity="0.55" stroke-width="1" d="${axisPath}"/></g>`
    + (legendParts.length ? `<g class="export-legend" transform="translate(${padX} ${legendTop})">${legendParts.join('')}</g>` : '')
    + `</svg>`;
}


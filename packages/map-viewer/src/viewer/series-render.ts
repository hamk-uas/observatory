import type { TimeRange } from '../time-range';
import type { ChartColumn, ChartFrame, ChartSpec, PlotArea } from './series-protocol';
import { createNumberFormatter } from '../number-format';
import { sampleTime, validateTimeBounds, type TimeBounds } from '@observatory/data/temporal';
import { columnColor } from './series-data';
import { lowerBound } from '@observatory/data/utils';
import { escapeMarkup } from '../markup';

/** A regularly or irregularly sampled run; `time` is ascending Unix milliseconds. */
export interface SeriesSegment { time: Float64Array; nominalValues?: Float64Array; values: ArrayLike<number>; bounds?: TimeBounds; integration?: 'instantaneous'; timezoneOffsetMinutes?: number }
export interface RenderLayer { id: string; color: string; scale: string; segments: readonly SeriesSegment[]; annual?: boolean }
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

const formatters = new Map<string, Intl.DateTimeFormat | ReturnType<typeof createNumberFormatter>>();
function dateFormat(locale: string, unit: TickUnit) {
  const key = `date:${locale}:${unit}`;
  let format = formatters.get(key) as Intl.DateTimeFormat | undefined;
  if (!format) formatters.set(key, format = new Intl.DateTimeFormat(locale, { ...TICK_FORMATS[unit], timeZone: 'UTC' }));
  return format;
}
function numberFormat(locale: string) {
  const key = `number:${locale}`;
  let format = formatters.get(key) as ReturnType<typeof createNumberFormatter> | undefined;
  if (!format) formatters.set(key, format = createNumberFormatter(locale, { maximumSignificantDigits: 6 }));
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

function layerCadence(layer: RenderLayer): number {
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
  for (const { time, values, bounds } of layer.segments) {
    if (bounds) {
      previous = NaN;
      for (let index = 0; index < time.length; index++) {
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

function visibleExtent(layer: RenderLayer, range: TimeRange, stepped = false): [number, number, number] {
  let minimum = Infinity;
  let maximum = -Infinity;
  let count = 0;
  for (const { time, values, bounds } of layer.segments) {
    const to = bounds ? time.length : lowerBound(time, range[1]);
    const from = bounds ? 0 : lowerBound(time, range[0]);
    for (let index = from; index < to; index++) {
      if (bounds && (bounds.start[index]! >= range[1] || bounds.end[index]! <= range[0])) continue;
      count++;
      const value = values[index]!;
      if (!Number.isFinite(value)) continue;
      if (value < minimum) minimum = value;
      if (value > maximum) maximum = value;
    }
  }
  if (stepped) for (const { value } of stepPoints(layer, range)) {
    if (!Number.isFinite(value)) continue;
    minimum = Math.min(minimum, value); maximum = Math.max(maximum, value);
  }
  return [minimum, maximum, count];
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
  for (const { time, values, bounds } of layer.segments) for (let index = 0; index < time.length; index++) {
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

/** Renders a complete chart as SVG markup; all text is escaped and numbers are formatted here. */
export function renderChart(spec: ChartSpec, layers: readonly RenderLayer[]): ChartFrame {
  // The legacy annual flag supplies whole-year support; newer callers provide bounds.
  for (const layer of layers) for (const segment of layer.segments) {
    if (segment.integration === 'instantaneous' && segment.bounds) throw new Error('Instantaneous samples cannot have integration bounds');
    if (segment.bounds) validateTimeBounds(segment.bounds, segment.time.length);
  }
  layers = layers.map(layer => layer.annual && !layer.segments.some(segment => segment.integration === 'instantaneous') ? { ...layer, segments: layer.segments.map(segment => segment.bounds ? segment : {
    ...segment, bounds: { start: segment.time.slice(), end: segment.time.map(origin => sampleTime({ origin, step: 'P1Y', timezoneOffsetMinutes: segment.timezoneOffsetMinutes }, 1)) },
  }) } : layer);
  const area = plotArea(spec);
  const drawingMode = spec.drawingMode ?? 'stepped-line';
  const annualLayers = layers.filter(layer => layer.annual);
  const annualOnly = layers.length > 0 && annualLayers.length === layers.length && layers.every(layer => layer.segments.every(segment => !segment.timezoneOffsetMinutes));
  const range: TimeRange = spec.range;
  const bottom = area.top + area.height;
  const right = area.left + area.width;
  const extents = new Map(spec.scales.map(scale => [scale.key, [Infinity, -Infinity]]));
  let samples = 0;
  for (const layer of layers) {
    const [minimum, maximum, count] = visibleExtent(layer, spec.range, drawingMode === 'stepped-line');
    const extent = extents.get(layer.scale);
    const limit = Math.max(Math.abs(minimum), Math.abs(maximum));
    const bars = drawingMode === 'columns' && Number.isFinite(minimum);
    if (extent) { extent[0] = Math.min(extent[0]!, bars && layer.annual ? -limit : bars ? Math.min(0, minimum) : minimum); extent[1] = Math.max(extent[1]!, bars && layer.annual ? limit : bars ? Math.max(0, maximum) : maximum); }
    samples = Math.max(samples, count);
  }
  const scales = spec.scales.map(scale => scaleDomain(scale.key, extents.get(scale.key)![0]!, extents.get(scale.key)![1]!, area.height));
  const numbers = numberFormat(spec.locale);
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
    for (let step = 0, value = scale.min; value <= scale.max + scale.step / 2; value = scale.min + ++step * scale.step) {
      const y = (bottom - (value - scale.min) * ky).toFixed(1);
      if (index === 0) grid.push(`M${area.left} ${y}H${right}`);
      text.push(`<text class="tick" x="${x}" y="${y}" text-anchor="${onLeft ? 'end' : 'start'}" dominant-baseline="middle">${escapeMarkup(numbers.format(value))}</text>`);
    }
    if (scales.length > 1) {
      const labelX = onLeft ? area.left - offset - AXIS_WIDTH + 10 : right + offset + AXIS_WIDTH - 10;
      text.push(`<text class="axis-label" transform="translate(${labelX} ${area.top + area.height / 2}) rotate(-90)" text-anchor="middle">${escapeMarkup(spec.scales[index]!.label)}</text>`);
    }
  });
  const columns: ChartColumn[] = [];
  const lines = layers.map(layer => {
    const scale = scales.find(candidate => candidate.key === layer.scale);
    let previousEnd = -Infinity;
    const partition = layer.segments.every(segment => {
      if (!segment.bounds) return false;
      validateTimeBounds(segment.bounds, segment.time.length);
      return segment.bounds.start.every((start, index) => {
        const valid = start >= previousEnd;
        previousEnd = segment.bounds!.end[index]!;
        return valid;
      });
    });
      const opacity = 1 / Math.max(1, layers.length);
    if (scale && partition && visibleExtent(layer, range)[2] <= area.width) {
      const ky = area.height / (scale.max - scale.min);
      const zero = bottom + scale.min * ky;
      return layer.segments.map(segment => {
        const { time, values, bounds } = segment;
        if (!bounds) throw new Error('A bar series must provide integration bounds for every segment');
        validateTimeBounds(bounds, time.length);
        const bars: string[] = [];
        for (let index = 0; index < time.length; index++) {
          if (bounds.start[index]! >= range[1] || bounds.end[index]! <= range[0]) continue;
          const value = values[index]!;
          if (!Number.isFinite(value)) continue;
          const x = Math.max(area.left, area.left + (bounds.start[index]! - range[0]) * kx);
          const edge = Math.min(right, area.left + (bounds.end[index]! - range[0]) * kx);
          const y = bottom - (value - scale.min) * ky;
          const column = { layer: layer.id, time: segment.nominalValues?.[index] ?? time[index]!, value, x, y: drawingMode === 'columns' ? Math.min(zero, y) : y, width: edge - x, height: drawingMode === 'columns' ? Math.max(1, Math.abs(y - zero)) : 1,
            interval: [bounds.start[index]!, bounds.end[index]!] as const };
          columns.push(column);
          if (drawingMode === 'columns') bars.push(`<rect class="series-column" x="${x}" y="${column.y}" width="${column.width}" height="${column.height}" fill="${safeColor(columnColor(value, layer.color, spec.columnColors))}" fill-opacity="${opacity}"/>`);
        }
        return bars.join('');
      }).join('') || (drawingMode === 'stepped-line' ? pathMarkup(layer, linePath(layer, range, area, scale, true)) : '');
    }
    if (!scale) return '';
    return drawingMode === 'columns' ? denseColumns(layer, spec, area, scale, opacity) : pathMarkup(layer, linePath(layer, range, area, scale, true));
  });
  const gridPath = grid.join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${spec.width}" height="${spec.height}" viewBox="0 0 ${spec.width} ${spec.height}" aria-hidden="true" focusable="false">`
    + `<path class="grid" fill="none" d="${gridPath}"/>${text.join('')}${lines.reverse().join('')}</svg>`;
  return { svg, gridPath, plot: area, range, samples, scales: scales.map(({ key, min, max }) => ({ key, min, max })), columns, drawingMode };
}

function pathMarkup(layer: RenderLayer, d: string): string {
  return d ? `<path class="series" fill="none" stroke="${safeColor(layer.color)}" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" d="${d}"/>` : '';
}

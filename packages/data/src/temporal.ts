import { isRecord as record } from './utils.js';
import { propagateTemporalAggregation, type CorrelationAssumption, type UncertaintyState } from './uncertainty.js';
/** Gregorian calendar arithmetic with fixed UTC offsets, on the Unix-millisecond axis. */
export type TimeUnit = 'millisecond' | 'second' | 'minute' | 'hour' | 'day' | 'month' | 'year';
export interface TimeStep { readonly unit: TimeUnit; readonly count: number }
export interface TimeSampling {
    readonly origin: number;
    readonly step: string;
    /** Calendar's fixed offset in minutes east of UTC. Defaults to zero; never applies DST. */
    readonly timezoneOffsetMinutes?: number;
    /** Explicit maximum deviation from a nominal grid point, in milliseconds. */
    readonly toleranceMilliseconds?: number;
}
export interface TimeOffset {
    readonly years?: number;
    readonly months?: number;
    readonly days?: number;
    readonly hours?: number;
    readonly minutes?: number;
    readonly seconds?: number;
    readonly milliseconds?: number;
}
export interface TimeIntegrationOffsets {
    readonly start: TimeOffset;
    readonly end: TimeOffset;
    readonly reference?: 'sample' | 'nominal';
}
/** An explicit point observation, or offsets describing an integration interval. Omission means unknown. */
export type TimeIntegration = 'instantaneous' | TimeIntegrationOffsets;
/** Standard CF Conventions (§4.4.1) calendar identifiers. */
export type CFCalendar =
    | 'standard'
    | 'gregorian'
    | 'proleptic_gregorian'
    | 'julian'
    | 'noleap'
    | '365_day'
    | 'all_leap'
    | '366_day'
    | '360_day'
    | 'none';
/** Mean Gregorian calendar year in days (`365 + 97 / 400`). */
export const GREGORIAN_YEAR_DAYS = 365.2425;
/** Julian calendar year in days (`365.25`). */
export const JULIAN_YEAR_DAYS = 365.25;

const CF_CALENDARS = new Set<CFCalendar>([
    'standard', 'gregorian', 'proleptic_gregorian', 'julian',
    'noleap', '365_day', 'all_leap', '366_day', '360_day', 'none',
]);

/** Normalizes a CF `calendar` attribute value (case-insensitive per CF §4.4.1). */
export function normalizeCFCalendar(value: unknown): CFCalendar | undefined {
    if (value === undefined || value === null || value === '') return undefined;
    if (typeof value !== 'string') throw new Error(`Invalid CF calendar: ${String(value)}`);
    const normalized = value.trim().toLowerCase() as CFCalendar;
    if (!CF_CALENDARS.has(normalized)) throw new Error(`Unsupported CF calendar: ${value}`);
    return normalized;
}

/**
 * Mean solar/calendar year length in days for a CF `calendar` (`365.2425` for Gregorian calendars, `365.25` for
 * `julian`, `365` for `noleap`/`365_day`, `366` for `all_leap`/`366_day`, `360` for `360_day`, or `undefined` for `none`).
 */
export function cfCalendarYearDays(calendar?: string): number | undefined {
    const normalized = normalizeCFCalendar(calendar) ?? 'standard';
    switch (normalized) {
        case 'standard':
        case 'gregorian':
        case 'proleptic_gregorian':
            return GREGORIAN_YEAR_DAYS;
        case 'julian':
            return JULIAN_YEAR_DAYS;
        case 'noleap':
        case '365_day':
            return 365;
        case 'all_leap':
        case '366_day':
            return 366;
        case '360_day':
            return 360;
        case 'none':
            return undefined;
    }
}

export interface TimeBounds { readonly start: Float64Array; readonly end: Float64Array }
export interface TimeAxis {
    /** Exact sample timestamps; nominal coordinates never replace observations. */
    readonly values: Float64Array;
    readonly nominalValues?: Float64Array;
    readonly bounds?: TimeBounds;
    /** Native coordinate cells; not evidence that a variable integrates over those cells. */
    readonly cellBounds?: TimeBounds;
    /** Positive declaration of no temporal integration; absence alone does not establish this. */
    readonly integration?: 'instantaneous';
    /** Declared CF `calendar` of the source time coordinate when present. */
    readonly calendar?: CFCalendar;
    /** Calendar context only; values and bounds remain UTC-normalized Unix milliseconds. */
    readonly timezoneOffsetMinutes?: number;
    /** Derived values must be accompanied by their sufficient statistics when reaggregated. */
    readonly requiresAggregationState?: true;
}

const milliseconds = { millisecond: 1, second: 1000, minute: 60000, hour: 3600000, day: 86400000 };
const offsetKeys = ['years', 'months', 'days', 'hours', 'minutes', 'seconds', 'milliseconds'] as const;

export function assertInstant(value: number): void {
    if (!Number.isSafeInteger(value) || Math.abs(value) > 8.64e15) throw new Error('Time must be a representable integer Unix millisecond');
}

export function validateTimezoneOffset(timezoneOffsetMinutes: number): void {
    if (!Number.isInteger(timezoneOffsetMinutes) || Math.abs(timezoneOffsetMinutes) > 14 * 60) throw new Error('Invalid timezoneOffsetMinutes: use integer minutes east of UTC between -840 and 840');
}

function calendarDate(instant: number, timezoneOffsetMinutes: number): Date {
    assertInstant(instant);
    validateTimezoneOffset(timezoneOffsetMinutes);
    const local = instant + timezoneOffsetMinutes * milliseconds.minute;
    assertInstant(local);
    return new Date(local);
}

/** Strict RFC 3339 input, normalized to UTC. No rollover, local timezone or precision loss. */
export function parseUTC(value: string): number {
    const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|[+-]\d{2}:\d{2})$/.exec(value);
    if (!match) throw new Error(`Invalid timestamp (RFC 3339, millisecond precision required): ${value}`);
    if (match[6] === '60') throw new Error('Leap-second timestamps require a leap-aware time scale; Unix milliseconds cannot represent :60');
    const day = `${match[1]}-${match[2]}-${match[3]}`;
    const midnight = Date.parse(`${day}T00:00:00Z`);
    const zone = match[8]!;
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== day
        || Number(match[4]) > 23 || Number(match[5]) > 59 || Number(match[6]) > 59
        || (zone !== 'Z' && (Number(zone.slice(1, 3)) > 23 || Number(zone.slice(4)) > 59))
        || zone === '-00:00') throw new Error(`Invalid timestamp or unknown UTC offset: ${value}`);
    const instant = Date.parse(value);
    assertInstant(instant);
    return instant;
}

/** One positive integer multiple of a calendar unit; fractional seconds may express whole milliseconds. */
export function parseTimeStep(value: string): TimeStep {
    const match = /^(?:P([1-9]\d*)([YMD])|PT([1-9]\d*)([HM])|PT(\d+(?:\.\d{1,3})?)S)$/.exec(value);
    if (!match) {
        // Older CSV metadata accepted mixed/fractional clock durations; normalize those without calendar ambiguity.
        const clock = /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(value);
        if (clock) {
            const duration = Number(clock[1] ?? 0) * milliseconds.hour + Number(clock[2] ?? 0) * milliseconds.minute + Number(clock[3] ?? 0) * milliseconds.second;
            const count = Math.round(duration);
            if (Number.isSafeInteger(count) && count > 0 && Math.abs(count - duration) <= 2 * Number.EPSILON * Math.max(1, duration)) return { unit: 'millisecond', count };
        }
        throw new Error(`Unsupported time step: ${value}; use seconds through years, not weeks or mixed calendar durations`);
    }
    let unit: TimeUnit;
    let count: number;
    if (match[1]) {
        unit = match[2] === 'Y' ? 'year' : match[2] === 'M' ? 'month' : 'day';
        count = Number(match[1]);
    } else if (match[3]) {
        unit = match[4] === 'H' ? 'hour' : 'minute';
        count = Number(match[3]);
    } else {
        count = Number(match[5]);
        unit = Number.isInteger(count) ? 'second' : 'millisecond';
        if (unit === 'millisecond') count = Math.round(count * 1000);
    }
    if (!Number.isSafeInteger(count) || count < 1) throw new Error(`Invalid time step: ${value}`);
    return { unit, count };
}

export function validateTimeSampling(sampling: TimeSampling): TimeStep {
    assertInstant(sampling.origin);
    const step = parseTimeStep(sampling.step);
    const date = calendarDate(sampling.origin, sampling.timezoneOffsetMinutes ?? 0);
    if (step.unit === 'month' && date.getUTCDate() > 28) throw new Error('Monthly sampling origins must use days 1 through 28');
    if (step.unit === 'year' && date.getUTCMonth() === 1 && date.getUTCDate() === 29) throw new Error('Yearly sampling origins cannot be February 29');
    const tolerance = sampling.toleranceMilliseconds ?? 0;
    if (!Number.isSafeInteger(tolerance) || tolerance < 0) throw new Error('Invalid sampling alignment tolerance');
    const shortest = step.unit === 'month' ? 28 * milliseconds.day : step.unit === 'year' ? 365 * milliseconds.day : milliseconds[step.unit];
    if (2 * tolerance >= shortest * step.count) throw new Error('Sampling alignment tolerance must be less than half a step');
    return step;
}

function assertTimeOffset(value: unknown): asserts value is TimeOffset {
    if (!record(value) || Object.keys(value).some(key => !offsetKeys.includes(key as typeof offsetKeys[number]))
        || Object.values(value).some(amount => !Number.isSafeInteger(amount))) throw new Error('Invalid time offset');
}

/** Apply calendar years/months in the fixed-offset calendar, then elapsed days/time; never clamp dates. */
export function offsetTime(instant: number, offset: TimeOffset, timezoneOffsetMinutes = 0): number {
    assertInstant(instant);
    assertTimeOffset(offset);
    const date = calendarDate(instant, timezoneOffsetMinutes);
    const originalMonth = date.getUTCMonth();
    const months = (offset.years ?? 0) * 12 + (offset.months ?? 0);
    if (months) {
        const day = date.getUTCDate();
        date.setUTCDate(1);
        date.setUTCMonth(date.getUTCMonth() + months);
        date.setUTCDate(day);
        if (date.getUTCDate() !== day || date.getUTCMonth() !== ((originalMonth + months) % 12 + 12) % 12) throw new Error('Time offset produces an impossible calendar date');
    }
    const result = date.getTime() - timezoneOffsetMinutes * milliseconds.minute + (offset.days ?? 0) * milliseconds.day + (offset.hours ?? 0) * milliseconds.hour
        + (offset.minutes ?? 0) * milliseconds.minute + (offset.seconds ?? 0) * milliseconds.second + (offset.milliseconds ?? 0);
    assertInstant(result);
    return result;
}

export function sampleTime(sampling: TimeSampling, index: number): number {
    const step = validateTimeSampling(sampling);
    if (!Number.isSafeInteger(index)) throw new Error('Sample index must be a safe integer');
    const amount = index * step.count;
    if (!Number.isSafeInteger(amount)) throw new Error('Sample index overflows the time step');
    return offsetTime(sampling.origin, step.unit === 'year' ? { years: amount } : step.unit === 'month' ? { months: amount } : { milliseconds: amount * milliseconds[step.unit] }, sampling.timezoneOffsetMinutes);
}

/** Index of the grid point at or immediately before an instant, including before the origin. */
export function floorSampleIndex(sampling: TimeSampling, instant: number): number {
    assertInstant(instant);
    const step = validateTimeSampling(sampling);
    if (step.unit !== 'month' && step.unit !== 'year') return Math.floor((instant - sampling.origin) / (step.count * milliseconds[step.unit]));
    const date = calendarDate(instant, sampling.timezoneOffsetMinutes ?? 0), origin = calendarDate(sampling.origin, sampling.timezoneOffsetMinutes ?? 0);
    const months = (date.getUTCFullYear() - origin.getUTCFullYear()) * 12 + date.getUTCMonth() - origin.getUTCMonth();
    let index = Math.floor(months / (step.count * (step.unit === 'year' ? 12 : 1)));
    if (sampleTime(sampling, index) > instant) index--;
    return index;
}

/** Returns NaN when not on the grid or outside the explicitly declared tolerance. */
export function sampleIndex(sampling: TimeSampling, instant: number): number {
    const before = floorSampleIndex(sampling, instant);
    const left = sampleTime(sampling, before);
    if (instant === left) return before;
    const right = sampleTime(sampling, before + 1);
    const index = instant - left < right - instant ? before : before + 1;
    return Math.abs(sampleTime(sampling, index) - instant) <= (sampling.toleranceMilliseconds ?? 0) ? index : NaN;
}

export function validateTimeBounds(bounds: TimeBounds, count: number, contiguous = false): void {
    if (bounds.start.length !== count || bounds.end.length !== count) throw new Error('Integration bounds must match sample count');
    for (let index = 0; index < count; index++) {
        const start = bounds.start[index]!, end = bounds.end[index]!;
        assertInstant(start); assertInstant(end);
        if (end <= start) throw new Error('Integration intervals must have positive length');
        if (index && contiguous && start !== bounds.end[index - 1]!) throw new Error('Integration intervals must be contiguous without gaps or overlaps');
    }
}

export function validateTimePartition(bounds: TimeBounds, count: number): void {
    validateTimeBounds(bounds, count);
    for (let index = 1; index < count; index++) if (bounds.start[index]! < bounds.end[index - 1]!) throw new Error('This operation requires ordered, non-overlapping integration intervals');
}

export interface TimeAxisOptions {
    sampling?: TimeSampling;
    integration?: TimeIntegration;
    bounds?: TimeBounds;
    cellBounds?: TimeBounds;
    cellMethod?: string;
    calendar?: string;
    timezoneOffsetMinutes?: number;
}

export function timeAxisCoverage(axis: TimeAxis): readonly [number, number] | undefined {
    if (!axis.values.length) return undefined;
    let start = axis.values[0]!, end = axis.values.at(-1)! + 1;
    for (let index = 0; axis.bounds && index < axis.values.length; index++) {
        start = Math.min(start, axis.bounds.start[index]!);
        end = Math.max(end, axis.bounds.end[index]!);
    }
    return [start, end];
}

export function createTimeAxis(values: ArrayLike<number>, options: TimeAxisOptions = {}): TimeAxis {
    const calendar = normalizeCFCalendar(options.calendar);
    const integration = options.integration ?? (options.cellMethod === 'point' ? 'instantaneous' : undefined);
    if (options.cellMethod === 'point' && integration !== 'instantaneous') throw new Error('CF point measurements conflict with declared integration intervals');
    if (integration === 'instantaneous' && options.cellMethod && options.cellMethod !== 'point') throw new Error('Instantaneous measurements conflict with a temporal aggregation method');
    if (integration === 'instantaneous' && options.bounds) throw new Error('Instantaneous samples cannot have integration bounds');
    if (options.integration !== undefined && options.integration !== 'instantaneous' && !record(options.integration)) throw new Error('Invalid integration metadata');
    const timezoneOffsetMinutes = options.timezoneOffsetMinutes ?? options.sampling?.timezoneOffsetMinutes;
    validateTimezoneOffset(timezoneOffsetMinutes ?? 0);
    if (options.sampling && options.timezoneOffsetMinutes !== undefined && options.timezoneOffsetMinutes !== (options.sampling.timezoneOffsetMinutes ?? 0)) throw new Error('Time axis offset conflicts with sampling calendar offset');
    const exact = Float64Array.from(values);
    if (options.cellBounds) {
        if (options.cellBounds.start.length !== exact.length || options.cellBounds.end.length !== exact.length) throw new Error('Coordinate cell bounds must match sample count');
        for (let index = 0; index < exact.length; index++) {
            assertInstant(options.cellBounds.start[index]!); assertInstant(options.cellBounds.end[index]!);
            if (options.cellBounds.end[index]! < options.cellBounds.start[index]!) throw new Error('Coordinate cell end precedes its start');
        }
    }
    let nominal: Float64Array | undefined;
    if (options.sampling) { validateTimeSampling(options.sampling); nominal = new Float64Array(exact.length); }
    let previousIndex = -Infinity;
    for (let index = 0; index < exact.length; index++) {
        const value = exact[index]!;
        assertInstant(value);
        if (index && value <= exact[index - 1]!) throw new Error('Time coordinates must be strictly increasing');
        if (options.sampling && nominal) {
            const slot = sampleIndex(options.sampling, value);
            if (!Number.isFinite(slot) || slot <= previousIndex) throw new Error('Timestamp outside nominal sampling tolerance or duplicate nominal slot');
            nominal[index] = sampleTime(options.sampling, slot);
            previousIndex = slot;
        }
    }
    let bounds = options.bounds ?? (options.cellMethod && options.cellMethod !== 'point' ? options.cellBounds : undefined);
    if (integration !== undefined && integration !== 'instantaneous') {
        const { start, end, reference } = integration;
        if (reference !== undefined && reference !== 'sample' && reference !== 'nominal') throw new Error('Invalid integration reference');
        if (reference === 'nominal' && !nominal) throw new Error('Nominal integration requires a sampling grid');
        const anchors = reference === 'nominal' ? nominal! : exact;
        const calculated = { start: anchors.map(value => offsetTime(value, start, timezoneOffsetMinutes)), end: anchors.map(value => offsetTime(value, end, timezoneOffsetMinutes)) };
        if (bounds && (bounds.start.length !== calculated.start.length || bounds.end.length !== calculated.end.length
            || calculated.start.some((value, index) => value !== bounds!.start[index]) || calculated.end.some((value, index) => value !== bounds!.end[index]))) throw new Error('Integration metadata conflicts with native bounds');
        bounds = calculated;
    }
    if (bounds) validateTimeBounds(bounds, exact.length);
    return { values: exact, ...(nominal ? { nominalValues: nominal } : {}), ...(bounds ? { bounds } : {}),
        ...(options.cellBounds ? { cellBounds: options.cellBounds } : {}),
        ...(calendar !== undefined ? { calendar } : {}),
        ...(timezoneOffsetMinutes !== undefined ? { timezoneOffsetMinutes } : {}),
        ...(integration === 'instantaneous' ? { integration: 'instantaneous' as const } : {}) };
}

/** Constructs contiguous bins, without assuming equal elapsed lengths for months or years. */
export function regularTimeAxis(sampling: TimeSampling, count: number, firstIndex = 0): TimeAxis {
    if (!Number.isSafeInteger(count) || count < 0 || count > 1_000_000) throw new Error('Invalid temporal sample count');
    const values = Float64Array.from({ length: count }, (_, index) => sampleTime(sampling, firstIndex + index));
    return createTimeAxis(values, { sampling, bounds: { start: values.slice(), end: Float64Array.from({ length: count }, (_, index) => sampleTime(sampling, firstIndex + index + 1)) } });
}

/** Exact nominal matching or exact integration-cell matching; never aligns by array position. */
export function alignTimeAxes(left: TimeAxis, right: TimeAxis, by: 'nominal' | 'interval'): Int32Array {
    if (by !== 'nominal' && by !== 'interval') throw new Error('Invalid temporal alignment mode');
    createTimeAxis(left.values, { bounds: left.bounds, integration: left.integration, timezoneOffsetMinutes: left.timezoneOffsetMinutes });
    createTimeAxis(right.values, { bounds: right.bounds, integration: right.integration, timezoneOffsetMinutes: right.timezoneOffsetMinutes });
    for (const axis of [left, right]) if (axis.nominalValues) {
        if (axis.nominalValues.length !== axis.values.length) throw new Error('Nominal coordinates must match sample count');
        createTimeAxis(axis.nominalValues);
    }
    if (by === 'interval' && (!left.bounds || !right.bounds)) throw new Error('Interval alignment requires integration bounds on both series');
    const key = (axis: TimeAxis, index: number) => by === 'interval'
        ? `${axis.bounds!.start[index]}/${axis.bounds!.end[index]}`
        : String((axis.nominalValues ?? axis.values)[index]);
    const lookup = new Map(Array.from(right.values, (_, index) => [key(right, index), index]));
    return Int32Array.from(left.values, (_, index) => lookup.get(key(left, index)) ?? -1);
}

export interface TemporalAggregationOptions {
    readonly method: 'mean' | 'sum' | 'integral';
    /** Number of spatial cells/variables per time sample in the flat time-major buffer. */
    readonly width?: number;
    /** Incomplete coverage yields NaN unless explicitly allowed. Coverage is always returned. */
    readonly partial?: 'allow' | 'reject';
    /** Splitting interval totals requires an explicit uniform-within-cell assumption. */
    readonly splitTotals?: 'proportional';
    readonly sourceAggregation?: TemporalAggregationState;
    /** Optional input uncertainty state; propagating undeclared temporal correlation requires `temporalCorrelation` (no default). */
    readonly uncertainty?: UncertaintyState;
    /** Explicit temporal error-correlation assumption (`'independent'` | `'correlated'`); no default at library level. */
    readonly temporalCorrelation?: CorrelationAssumption;
}

/** Sufficient statistics, in time-major order, not a replacement for the sample coordinates. */
export interface TemporalAggregationState {
    readonly method: 'mean' | 'sum' | 'integral';
    readonly weighting: 'sample' | 'duration';
    readonly width: number;
    readonly sums: Float64Array;
    readonly weights: Float64Array;
    readonly counts: Uint32Array;
}

/**
 * Aggregates tables or time-major raster buffers into explicit half-open target bins.
 * Bounds: mean is duration weighted, sum apportions totals, integral integrates rates in seconds.
 * Points: mean/sum use samples, never inferred durations. No missing sample is treated as zero.
 */
export function aggregateTime(values: ArrayLike<number>, source: TimeAxis, target: TimeAxis, options: TemporalAggregationOptions) {
    const width = options.width ?? 1;
    if (!Number.isSafeInteger(width) || width < 1 || values.length !== source.values.length * width) throw new Error('Aggregation buffer does not match time axis and width');
    if (!['mean', 'sum', 'integral'].includes(options.method)) throw new Error('Invalid aggregation method');
    if (options.partial !== undefined && options.partial !== 'allow' && options.partial !== 'reject') throw new Error('Invalid partial-coverage policy');
    if (options.splitTotals !== undefined && options.splitTotals !== 'proportional') throw new Error('Invalid total-splitting policy');
    createTimeAxis(source.values, { bounds: source.bounds, integration: source.integration, timezoneOffsetMinutes: source.timezoneOffsetMinutes });
    createTimeAxis(target.values, { bounds: target.bounds, integration: target.integration, timezoneOffsetMinutes: target.timezoneOffsetMinutes });
    if (!target.bounds) throw new Error('Aggregation requires explicit target integration intervals');
    validateTimePartition(target.bounds, target.values.length);
    if (source.bounds) validateTimePartition(source.bounds, source.values.length);
    const state = options.sourceAggregation;
    if (source.requiresAggregationState && !state) throw new Error('Reaggregating derived values requires sourceAggregation sufficient statistics');
    if (state && (state.method !== options.method || state.width !== width)) throw new Error('Incompatible aggregation method or cell width for reaggregation');
    if (state && (!source.bounds || !['sample', 'duration'].includes(state.weighting) || state.sums.length !== values.length || state.weights.length !== values.length || state.counts.length !== values.length)) throw new Error('Invalid source aggregation statistics');
    if (state) for (let index = 0; index < values.length; index++) {
        const weight = state.weights[index]!, count = state.counts[index]!;
        const bin = Math.floor(index / width);
        if (!Number.isFinite(state.sums[index]) || !Number.isFinite(weight) || weight < 0 || !Number.isSafeInteger(count) || count < 0
            || (count === 0 ? weight !== 0 || state.sums[index] !== 0 : weight <= 0)
            || (state.weighting === 'sample' ? weight !== count : weight > source.bounds!.end[bin]! - source.bounds!.start[bin]!)) throw new Error('Invalid source aggregation weights or sums');
    }
    const weighting = state?.weighting ?? (source.bounds ? 'duration' : 'sample');
    if (weighting === 'sample' && options.method === 'integral') throw new Error('Point samples cannot be integrated without integration intervals');
    const output = new Float64Array(target.values.length * width).fill(NaN);
    const coverage = new Float64Array(output.length);
    const counts = new Uint32Array(output.length);
    const weights = new Float64Array(output.length);
    const accumulated = new Float64Array(output.length);
    let first = 0;
    for (let bin = 0; bin < target.values.length; bin++) {
        const start = target.bounds.start[bin]!, end = target.bounds.end[bin]!;
        while (first < source.values.length && (source.bounds ? source.bounds.end[first]! <= start : source.values[first]! < start)) first++;
        const sums = new Float64Array(width);
        for (let sample = first; sample < source.values.length; sample++) {
            const left = source.bounds?.start[sample] ?? source.values[sample]!;
            if (left >= end) break;
            const right = source.bounds?.end[sample];
            const overlap = right === undefined ? 1 : Math.max(0, Math.min(end, right) - Math.max(start, left));
            if (!overlap) continue;
            if (state && right !== undefined && overlap !== right - left) throw new Error('Derived aggregation bins cannot be split without the original observations');
            if (right !== undefined && options.method === 'sum' && overlap !== right - left && options.splitTotals !== 'proportional') throw new Error('Splitting interval totals requires splitTotals: proportional');
            for (let cell = 0; cell < width; cell++) {
                const input = sample * width + cell;
                const out = bin * width + cell;
                if (state) {
                    sums[cell]! += state.sums[input]!;
                    weights[out]! += state.weights[input]!;
                    counts[out]! += state.counts[input]!;
                    continue;
                }
                const value = values[sample * width + cell]!;
                if (Number.isNaN(value)) continue;
                if (!Number.isFinite(value)) throw new Error('Aggregation values must be finite or NaN');
                const weight = right === undefined ? 1 : options.method === 'sum' ? overlap / (right - left) : options.method === 'integral' ? overlap / 1000 : overlap;
                sums[cell]! += value * weight;
                weights[out]! += overlap;
                counts[out]!++;
            }
        }
        for (let cell = 0; cell < width; cell++) {
            const out = bin * width + cell, covered = weights[out]!;
            accumulated[out] = sums[cell]!;
            if (!Number.isFinite(sums[cell])) throw new Error('Temporal aggregation overflow');
            coverage[out] = weighting === 'duration' ? covered / (end - start) : NaN;
            if (counts[out] && (weighting === 'sample' || covered === end - start || options.partial === 'allow')) {
                output[out] = options.method === 'mean' ? sums[cell]! / covered : sums[cell]!;
            }
        }
    }
    const aggregation: TemporalAggregationState = { method: options.method, weighting, width, sums: accumulated, weights, counts };
    const uncertainty = propagateTemporalAggregation(values, source, target, options, options.uncertainty, options.temporalCorrelation);
    return {
        axis: { ...target, requiresAggregationState: true as const },
        values: output,
        coverage,
        counts,
        aggregation,
        ...(uncertainty !== undefined ? { uncertainty } : {}),
    };
}

/** CF Gregorian coordinates share the same parser and arithmetic as table timestamps. */
export function decodeCFTime(values: ArrayLike<number>, units: string, calendar = 'standard'): Float64Array {
    if (!['standard', 'gregorian', 'proleptic_gregorian'].includes(calendar)) throw new Error(`Unsupported CF calendar: ${calendar}; no Gregorian dates have been invented`);
    const match = /^(milliseconds?|seconds?|minutes?|hours?|days?) since (\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d{1,3})?))?)?\s*(Z|UTC|GMT|[+-]\d{2}:?\d{2})?$/i.exec(units);
    if (!match) throw new Error(`Unsupported CF time units: ${units}`);
    const rawZone = match[8] ?? 'Z';
    const zone = /^(?:z|utc|gmt)$/i.test(rawZone) ? 'Z' : rawZone.replace(/^([+-]\d{2})(\d{2})$/, '$1:$2');
    const epoch = parseUTC(`${match[2]}-${match[3]!.padStart(2, '0')}-${match[4]!.padStart(2, '0')}T${(match[5] ?? '00').padStart(2, '0')}:${match[6] ?? '00'}:${match[7] ?? '00'}${zone}`);
    const unit = match[1]!.toLowerCase().replace(/s$/, '') as keyof typeof milliseconds;
    const times = Float64Array.from(values, value => {
        const elapsed = value * milliseconds[unit];
        const whole = Math.round(elapsed);
        if (Math.abs(whole - elapsed) > 2 * Number.EPSILON * Math.max(1, Math.abs(elapsed))) throw new Error('Sub-millisecond CF coordinates are not supported');
        const rounded = epoch + whole;
        assertInstant(rounded);
        if (calendar !== 'proleptic_gregorian' && Math.min(epoch, rounded) < -12219292800000) throw new Error('Unsupported CF time epoch: mixed Julian/Gregorian calendar before 1582-10-15');
        return rounded;
    });
    return times;
}

export interface TemporalVariableMetadata {
    readonly integration?: TimeIntegration;
    readonly boundsColumns?: readonly [string, string];
    readonly cellMethod?: string;
}

function integrationMetadata(value: unknown): TemporalVariableMetadata {
    if (value === undefined) return {};
    if (value === 'instantaneous') return { integration: value };
    if (!record(value)) throw new Error('Invalid integration metadata');
    if ('start_column' in value || 'end_column' in value) {
        if (typeof value.start_column !== 'string' || !value.start_column || typeof value.end_column !== 'string' || !value.end_column
            || Object.keys(value).some(key => key !== 'start_column' && key !== 'end_column')) throw new Error('Integration requires two nonempty bounds column names');
        return { boundsColumns: [value.start_column, value.end_column] };
    }
    assertTimeOffset(value.start); assertTimeOffset(value.end);
    if (Object.keys(value).some(key => !['start', 'end', 'reference'].includes(key))) throw new Error('Invalid integration metadata field');
    const reference = value.reference;
    if (reference !== undefined && reference !== 'sample' && reference !== 'nominal') throw new Error('Invalid integration reference');
    return { integration: { start: value.start, end: value.end, reference } };
}

function cfClauses(value: string) {
    const matches = [...value.matchAll(/((?:[A-Za-z_][\w/]*:\s*)+)([a-z_]+)/g)].filter(match => {
        const prefix = value.slice(0, match.index);
        return (prefix.match(/\(/g)?.length ?? 0) === (prefix.match(/\)/g)?.length ?? 0);
    });
    return matches.map((match, index) => ({ axes: match[1]!.match(/[A-Za-z_][\w/]*(?=:)/g)!, method: match[2]!,
        start: match.index, end: matches[index + 1]?.index ?? value.length }));
}

export function cfTimeCellMethod(value: unknown, dimension = 'time'): string | undefined {
    if (typeof value !== 'string') return undefined;
    const clauses = cfClauses(value).filter(clause => clause.axes.includes(dimension));
    if (clauses.length > 1) throw new Error('Multiple temporal cell methods require an explicit climatological aggregation model');
    return clauses[0]?.method;
}

/** Replace only the temporal method; combined-axis/climatological methods need a dedicated reducer. */
export function updateCFTimeCellMethod(value: unknown, dimension: string, method: string): string {
    const text = typeof value === 'string' ? value.trim() : '';
    const clauses = cfClauses(text).filter(clause => clause.axes.includes(dimension));
    if (clauses.length > 1 || clauses.some(clause => clause.axes.length !== 1)
        || /\b(?:within|over)\b/.test(clauses.map(clause => text.slice(clause.start, clause.end)).join(' '))) throw new Error('Combined-axis or climatological cell methods require a dedicated aggregation model');
    const clause = clauses[0];
    return clause ? `${text.slice(0, clause.start)}${dimension}: ${method} ${text.slice(clause.end)}`.trim() : `${text} ${dimension}: ${method}`.trim();
}

/** Variable semantics override dimension defaults. CF point does not turn shared coordinate cells into integration. */
export function readVariableTemporalMetadata(metadata: Readonly<Record<string, unknown>>, dimension = 'time', defaults: TemporalVariableMetadata = {}): TemporalVariableMetadata {
    let cellMethod = cfTimeCellMethod(metadata.cell_methods, dimension);
    const methods = metadata['cf:cell_methods'];
    if (Array.isArray(methods)) {
        const index = Array.isArray(metadata.dimensions) ? metadata.dimensions.indexOf(dimension) : methods.length === 1 ? 0 : -1;
        const method = methods[index];
        if (typeof method === 'string') cellMethod = method.includes(':') ? cfTimeCellMethod(method, dimension) : method;
    }
    const own = metadata['obs:integration'];
    const resolved = own !== undefined ? integrationMetadata(own) : cellMethod === 'point' ? { integration: 'instantaneous' as const }
        : cellMethod && defaults.integration === 'instantaneous' ? {} : defaults;
    if (cellMethod === 'point' && (resolved.boundsColumns || (resolved.integration !== undefined && resolved.integration !== 'instantaneous'))) throw new Error('CF point method conflicts with variable integration intervals');
    if (cellMethod && cellMethod !== 'point' && resolved.integration === 'instantaneous') throw new Error('Temporal cell method conflicts with instantaneous measurements');
    return { integration: resolved.integration, boundsColumns: resolved.boundsColumns, cellMethod };
}

export interface TemporalMetadata extends TemporalVariableMetadata {
    readonly step?: string;
    readonly origin?: number;
    readonly timezoneOffsetMinutes?: number;
    readonly irregular: boolean;
    readonly toleranceMilliseconds?: number;
    readonly column?: string;
    readonly timestampFormat?: 'iso8601' | 'yyyyMMddHHmm' | 'yyyy' | 'yyyy-MM';
}

/** Datacube owns actual cadence/values; Observatory adds only missing alignment and bounds semantics. */
export function readTemporalMetadata(metadata: Readonly<Record<string, unknown>>, dimensionName?: string): TemporalMetadata | undefined {
    const dimensions = metadata['cube:dimensions'];
    if (!record(dimensions)) return undefined;
    const candidates = Object.entries(dimensions).filter(([name, value]) => record(value) && value.type === 'temporal' && (!dimensionName || name === dimensionName));
    if (!candidates.length) return undefined;
    if (candidates.length !== 1) throw new Error('Choose a temporal dimension explicitly');
    const dimension = candidates[0]![1];
    if (!record(dimension)) throw new Error('Invalid temporal dimension');
    const nominal = dimension['obs:nominal_step'];
    if (nominal !== undefined && dimension.step !== null) throw new Error('Nominal cadence requires cube dimension step: null; exact timestamps remain irregular');
    const step = nominal ?? dimension.step;
    if (step !== undefined && step !== null && typeof step !== 'string') throw new Error('Invalid temporal step');
    if (typeof step === 'string') parseTimeStep(step);
    const originValue = dimension['obs:origin'];
    if (originValue !== undefined && typeof originValue !== 'string') throw new Error('Invalid temporal origin');
    const origin = typeof originValue === 'string' ? parseUTC(originValue) : undefined;
    const timezoneOffsetMinutes = dimension['obs:timezone_offset'];
    if (timezoneOffsetMinutes !== undefined) {
        if (typeof timezoneOffsetMinutes !== 'number') throw new Error('Invalid obs:timezone_offset: use integer minutes east of UTC');
        validateTimezoneOffset(timezoneOffsetMinutes);
    }
    const tolerance = dimension['obs:alignment_tolerance'];
    if (nominal !== undefined && tolerance === undefined) throw new Error('Nominal cadence requires an explicit alignment tolerance in milliseconds');
    if (tolerance !== undefined && (!Number.isSafeInteger(tolerance) || Number(tolerance) < 0 || !step)) throw new Error('Invalid temporal alignment tolerance');
    if (Number(tolerance) > 0 && nominal === undefined) throw new Error('Positive alignment tolerance requires obs:nominal_step and step: null');
    if (nominal !== undefined && origin === undefined) throw new Error('Nominal cadence requires an explicit origin');
    const integration = integrationMetadata(dimension['obs:integration']);
    const column = dimension['obs:timestamp_column'];
    if (column !== undefined && (typeof column !== 'string' || !column)) throw new Error('Invalid timestamp column');
    const format = dimension['obs:timestamp_format'];
    if (format !== undefined && !['iso8601', 'yyyyMMddHHmm', 'yyyy', 'yyyy-MM'].includes(String(format))) throw new Error('Invalid timestamp format');
    if (step && origin !== undefined) validateTimeSampling({ step, origin, timezoneOffsetMinutes, toleranceMilliseconds: tolerance as number | undefined });
    return { step: step ?? undefined, origin, timezoneOffsetMinutes, irregular: dimension.step === null && !nominal,
        toleranceMilliseconds: tolerance as number | undefined, column: column as string | undefined,
        timestampFormat: format as TemporalMetadata['timestampFormat'], ...integration };
}

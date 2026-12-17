/**
 * Univariate 1D time-series trend analysis powered by `dlm-js` on the shared `jax-js-nonconsuming` WASM backend.
 *
 * Kept in a dedicated `@observatory/data/dlm` subpath so applications that do not register DLM trend operations
 * never load or bundle `dlm-js`.
 *
 * @module
 */
import './dispose-polyfill.js';
import {
    dlmFit, dlmForecast, dlmGenSys, dlmMLE, stuffIntegerTimestamps,
    type DlmFitResult, type DlmMleOptions, type DlmModelSpec,
} from 'dlm-js';
import type { ComputationRange, TemporalSeries } from './computation.js';
import { ensureArrayBackend } from './ndarray/backend.js';
import {
    cfCalendarYearDays, createTimeAxis, GREGORIAN_YEAR_DAYS, JULIAN_YEAR_DAYS,
    normalizeCFCalendar, sampleIndex, sampleTime,
    type CFCalendar, type TimeAxis, type TimeSampling,
} from './temporal.js';
import {
    pickUncertaintyState,
    type CorrelationAssumption,
    type UncertaintyCharacterisation,
    type UncertaintySlot,
    type UncertaintyState,
} from './uncertainty.js';
import { divideUnits, parseUnit, serializeUnit } from './units.js';

const DAY_MS = 86_400_000;
const MISSING_OBS_STD = 1.0;
const BASE_AR_COEFFICIENT = 0.5;

/** Milliseconds in a mean Gregorian calendar year (365.2425 days, CF `standard` / `gregorian` / `proleptic_gregorian`). */
export const MS_PER_GREGORIAN_YEAR = GREGORIAN_YEAR_DAYS * DAY_MS;

/** Milliseconds in a Julian year (365.25 days, CF `julian`). */
export const MS_PER_JULIAN_YEAR = JULIAN_YEAR_DAYS * DAY_MS;

/** Upper bound on total timeline length after inserting `NaN` smoother query points across omitted intervals/gaps. */
const MAX_TREND_POINTS = 50_000;

/**
 * How observation noise (`obsStd`) is supplied to DLM trend fitting:
 * - `'auto'`: uses `fixedObsStd` when provided, else declared/selected input uncertainties when
 *   `characterisation === 'characterised'`, else estimates scalar observation noise from residuals via `dlmMLE`.
 * - `'input'`: uses the input series's declared/selected uncertainty slots (failing explicitly when absent).
 * - `'residuals'`: estimates scalar observation noise from residuals via maximum likelihood regardless of input slots.
 * - `'fixed'`: fixes observation noise to scalar `fixedObsStd` (mirroring `--mle-fixed-obs-std`).
 */
export type DlmObsNoiseMode = 'auto' | 'input' | 'residuals' | 'fixed';

export function isDlmObsNoiseMode(value: unknown): value is DlmObsNoiseMode {
    return value === 'auto' || value === 'input' || value === 'residuals' || value === 'fixed';
}

/**
 * Built-in seasonal process-noise grouping presets for `dlmMLE`:
 * - `'tied'` (default, matching CARDS D-3 Figures 4–8): ties all seasonal harmonic state slots into one group.
 * - `'per-harmonic'`: ties each `(cos, sin)` harmonic pair separately (`0,1,2,2,3,3,...`).
 * - `'free'` (matching CARDS D-3 Figure 9 top): leaves every process-noise state slot independent.
 */
export type DlmSeasonalProcessGrouping = 'tied' | 'per-harmonic' | 'free';

export function isDlmSeasonalProcessGrouping(value: unknown): value is DlmSeasonalProcessGrouping {
    return value === 'tied' || value === 'per-harmonic' || value === 'free';
}

/** State trajectory to extract from a fitted DLM model. */
export type DlmTrendComponent = 'level' | 'slope' | 'level+seasonal' | 'seasonal';

export function isDlmTrendComponent(value: unknown): value is DlmTrendComponent {
    return value === 'level' || value === 'slope' || value === 'level+seasonal' || value === 'seasonal';
}

/** Returns the state-vector / `processStd` slot count `m` for the given structural DLM specification. */
export function processStdStateCount(model: {
    readonly order?: number;
    readonly harmonics?: number;
    readonly seasonLength?: number;
    readonly arOrder?: number;
}): number {
    const trendStates = (model.order ?? 1) + 1;
    const harmonics = model.harmonics ?? 0;
    const seasonLength = model.seasonLength ?? 12;
    const arStates = model.arOrder ?? 0;
    let seasonalStates = 0;
    if (harmonics > 0) {
        seasonalStates = Math.min(Math.floor(seasonLength) === seasonLength ? seasonLength - 1 : harmonics * 2, harmonics * 2);
        if (harmonics === seasonLength / 2) seasonalStates -= 1;
    }
    return trendStates + seasonalStates + arStates;
}

export interface LinearTrendOptions {
    /** Optional half-open fit window `[startMs, endMs)` in UTC milliseconds; omitted fits the full series. */
    readonly range?: ComputationRange;
    /** Observation noise source (`'auto'` by default). */
    readonly obsNoise?: DlmObsNoiseMode;
    /** Scalar fixed observation standard deviation (`>= 0`, used when `obsNoise === 'fixed'` or when explicitly set). */
    readonly fixedObsStd?: number;
    /** Optional forecast horizon in days beyond the last fitted observation (`0` by default). */
    readonly forecastDays?: number;
    readonly signal?: AbortSignal;
}

export interface LinearTrendFitSummary {
    readonly kind?: 'linear-trend';
    /** Number of finite observations contributing to the fit. */
    readonly nobs: number;
    /** Resolved CF calendar used for annual rate scaling. */
    readonly calendar: CFCalendar;
    /** Calendar year length in days used for `slopePerYear`. */
    readonly yearDays: number;
    /** Resolved observation-noise mode actually used. */
    readonly obsNoiseMode: 'input' | 'residuals' | 'fixed';
    /** Maximum-likelihood observation standard deviation when `obsNoiseMode === 'residuals'`, else `NaN`. */
    readonly estimatedObsStd: number;
    /** Fixed scalar observation standard deviation when `obsNoiseMode === 'fixed'`. */
    readonly fixedObsStd?: number;
    /** Fitted linear slope in `<series unit> / year`. */
    readonly slopePerYear: number;
    /** 1-sigma standard uncertainty of `slopePerYear` in `<series unit> / year`. */
    readonly slopePerYearStd: number;
    /** Kalman `-2 * log L` deviance reported by `dlm-js`. */
    readonly deviance: number;
    /** Root-mean-square residual around the fitted trend line over observed points. */
    readonly rmse: number;
    /** Number of appended forecast steps (`0` when `forecastDays === 0`). */
    readonly forecastSteps: number;
    /** Inclusive `[firstObsMs, lastObsMs]` timestamps of the first and last finite observations used. */
    readonly fittedSpan: readonly [number, number];
}

export interface LinearTrendResult {
    /** Smoothed trend level series (`order: 1`, `processStd: [0, 0]`) with 1-sigma `uncertainty` attached. */
    readonly series: TemporalSeries;
    readonly summary: LinearTrendFitSummary;
}

/** Structural and noise options that define a DLM state-space model fit (independent of which state component is extracted). */
export interface DlmModelOptions {
    /** Optional half-open fit window `[startMs, endMs)` in UTC milliseconds; omitted fits the full series. */
    readonly range?: ComputationRange;
    /** Number of trigonometric seasonal harmonics (`>= 0` integer; default `2`, reduced automatically when Nyquist-limited). */
    readonly harmonics?: number;
    /** Number of autoregressive terms (`>= 0` integer; default `1` matching CARDS D-3 `--ar-coeff-count`). */
    readonly arOrder?: number;
    /** Observation noise source (`'auto'` by default). */
    readonly obsNoise?: DlmObsNoiseMode;
    /** Scalar fixed observation standard deviation (`>= 0`, mirroring `--mle-fixed-obs-std`). */
    readonly fixedObsStd?: number;
    /** Optional override for the fundamental seasonal period in days (auto-derived from the CF calendar when omitted). */
    readonly periodDays?: number;
    /** Seasonal process-noise grouping preset (`'tied'` by default; ignored when `processStdGroups` is provided). */
    readonly seasonalProcessGrouping?: DlmSeasonalProcessGrouping;
    /** Explicit per-slot integer group IDs of length `m` for `dlmMLE` (`params.processStd.groups`, mirroring `--mle-process-groups`). */
    readonly processStdGroups?: readonly number[];
    /** Scalar or per-slot fixed process standard deviations (`null` keeps a slot free; `[0, null, ...]` when omitted, mirroring `--mle-fixed-process-std`). */
    readonly fixedProcessStd?: number | readonly (number | null)[];
    /** Scalar or per-slot fixed AR coefficients (`null` keeps a slot free; mirroring `--mle-fixed-ar-coeffs`). */
    readonly fixedArCoefficients?: number | readonly (number | null)[];
    readonly signal?: AbortSignal;
}

export interface DlmExtractOptions {
    /** State signal to extract (`'level'` by default). */
    readonly component?: DlmTrendComponent;
    /** Optional forecast horizon in days beyond the last fitted observation (`0` by default). */
    readonly forecastDays?: number;
    readonly signal?: AbortSignal;
}

export interface DlmTrendOptions extends DlmModelOptions, DlmExtractOptions {}

export interface DlmTrendFitSummary {
    readonly kind: 'dlm-trend';
    /** Extracted output component (`'level' | 'slope' | 'level+seasonal' | 'seasonal'`). */
    readonly component: DlmTrendComponent;
    /** Number of finite observations contributing to the fit. */
    readonly nobs: number;
    /** State vector dimension `m`. */
    readonly stateDim: number;
    /** Effective number of trigonometric seasonal harmonics (`>= 0` integer). */
    readonly harmonics: number;
    /** Effective autoregressive coefficient count (`>= 0` integer). */
    readonly arOrder: number;
    /** Resolved CF calendar of the input time coordinate. */
    readonly calendar: CFCalendar;
    /** Fundamental seasonal cycle length in days (`NaN` when `harmonics === 0` and `calendar === 'none'`). */
    readonly periodDays: number;
    /** Seasonal cycle length in model time steps (`NaN` when `harmonics === 0`). */
    readonly seasonLength: number;
    /** Resolved observation-noise mode (`'input'`, `'residuals'`, or `'fixed'`). */
    readonly obsNoiseMode: 'input' | 'residuals' | 'fixed';
    /** Estimated scalar observation standard deviation when `obsNoiseMode === 'residuals'` (or fallback), else `NaN`. */
    readonly estimatedObsStd: number;
    /** Fixed scalar observation standard deviation when `obsNoiseMode === 'fixed'`. */
    readonly fixedObsStd?: number;
    /** Seasonal process-noise grouping mode used during fitting. */
    readonly seasonalProcessGrouping: DlmSeasonalProcessGrouping | 'custom';
    /** Fitted slope random-walk standard deviation (`w[1]`, per model step). */
    readonly trendProcessStd: number;
    /** Fitted first seasonal harmonic process standard deviation (`w[2]`, per model step, or `0` when `harmonics === 0`). */
    readonly seasonalProcessStd: number;
    /** Fitted first AR innovation standard deviation (per model step, or `0` when `arOrder === 0`). */
    readonly arProcessStd: number;
    /** Full length-`m` process standard deviation vector (`processStd`) used in `dlmFit`. */
    readonly processStd: readonly number[];
    /** Fitted first AR coefficient (`NaN` when `arOrder === 0`). */
    readonly arCoefficient: number;
    /** Full length-`arOrder` AR coefficient vector (`arCoefficients`) used in `dlmFit`. */
    readonly arCoefficients: readonly number[];
    /** Number of MLE optimizer iterations. */
    readonly iterations: number;
    /** Kalman `-2 * log L` deviance at the optimum. */
    readonly deviance: number;
    /** Root-mean-square residual (`y - yhat_smooth`) over finite observations. */
    readonly rmse: number;
    /** Number of appended forecast steps (`0` when `forecastDays === 0`). */
    readonly forecastSteps: number;
    /** Inclusive `[firstObsMs, lastObsMs]` timestamps of the first and last finite observations used. */
    readonly fittedSpan: readonly [number, number];
}

export interface DlmTrendResult {
    readonly series: TemporalSeries;
    readonly summary: DlmTrendFitSummary;
}

function copySemanticVariableAttrs(source: Readonly<Record<string, unknown>>, target: Record<string, unknown>): void {
    const cfStandardName = source['cf:standard_name'];
    if (typeof cfStandardName === 'string' && cfStandardName.trim()) {
        target['cf:standard_name'] = cfStandardName.trim();
    }
    const standardName = source.standard_name;
    if (typeof standardName === 'string' && standardName.trim()) {
        target.standard_name = standardName.trim();
    }
    if (Array.isArray(source['sem:concepts']) && source['sem:concepts'].length > 0) {
        target['sem:concepts'] = source['sem:concepts'];
    }
}

function sliceAxis(axis: TimeAxis, indices: readonly number[]): TimeAxis {
    const pick = (arr: Float64Array) => Float64Array.from(indices, index => arr[index]!);
    const sliced: TimeAxis = {
        ...axis,
        values: pick(axis.values),
        nominalValues: axis.nominalValues && pick(axis.nominalValues),
        bounds: axis.bounds && { start: pick(axis.bounds.start), end: pick(axis.bounds.end) },
        cellBounds: axis.cellBounds && { start: pick(axis.cellBounds.start), end: pick(axis.cellBounds.end) },
    };
    createTimeAxis(sliced.values, sliced);
    return sliced;
}

function medianPositiveStep(times: Float64Array): number {
    const diffs: number[] = [];
    for (let i = 1; i < times.length; i++) {
        const dt = times[i]! - times[i - 1]!;
        if (!(dt > 0)) throw new Error('DLM trend analysis requires strictly increasing timestamps.');
        diffs.push(dt);
    }
    diffs.sort((a, b) => a - b);
    const mid = diffs.length >> 1;
    return diffs.length % 2 === 1 ? diffs[mid]! : 0.5 * (diffs[mid - 1]! + diffs[mid]!);
}

/**
 * Inserts `NaN` observation query slots across omitted intervals or multi-step sampling gaps so the Kalman smoother
 * evaluates a continuous trend trajectory and 1-sigma uncertainty band across missing frames (for example an omitted
 * daily composite such as 2021-08-04) without altering `nobs`, likelihood, or parameter estimates.
 */
function fillTrendQueryGaps(
    axis: TimeAxis,
    values: Float64Array,
    uncertainty: UncertaintyState | undefined,
    baseStepMs: number,
): { axis: TimeAxis; values: Float64Array; uncertainty?: UncertaintyState } {
    const n0 = axis.values.length;
    if (n0 < 2 || !(baseStepMs > 0)) {
        return { axis, values, ...(uncertainty ? { uncertainty } : {}) };
    }
    const budget = Math.max(0, MAX_TREND_POINTS - n0);
    if (budget === 0) {
        return { axis, values, ...(uncertainty ? { uncertainty } : {}) };
    }

    type Entry = {
        sourceIndex: number;
        valueTime: number;
        nominalTime?: number;
        boundStart?: number;
        boundEnd?: number;
        cellStart?: number;
        cellEnd?: number;
    };

    const entries: Entry[] = [];

    if (axis.bounds) {
        const { start: bStart, end: bEnd } = axis.bounds;
        let nonOverlapping = true;
        let totalGapMs = 0;
        for (let i = 1; i < n0; i++) {
            const gap = bStart[i]! - bEnd[i - 1]!;
            if (gap < 0) { nonOverlapping = false; break; }
            totalGapMs += gap;
        }
        if (!nonOverlapping || totalGapMs === 0) {
            return { axis, values, ...(uncertainty ? { uncertainty } : {}) };
        }
        const gapStepMs = Math.max(baseStepMs, Math.ceil(totalGapMs / budget));
        for (let i = 0; i < n0; i++) {
            if (i > 0 && bStart[i]! > bEnd[i - 1]!) {
                const prevEnd = bEnd[i - 1]!;
                const nextStart = bStart[i]!;
                const gapMs = nextStart - prevEnd;
                const lastVal = entries[entries.length - 1]!.valueTime;
                const maxInsertable = Math.min(gapMs, axis.values[i]! - lastVal - 1);
                if (maxInsertable > 0) {
                    const k = Math.min(maxInsertable, Math.max(1, Math.round(gapMs / gapStepMs)));
                    const prevSpan = bEnd[i - 1]! - bStart[i - 1]!;
                    const alpha = prevSpan > 0
                        ? Math.min(1, Math.max(0, (axis.values[i - 1]! - bStart[i - 1]!) / prevSpan))
                        : 0;
                    const prevNominal = axis.nominalValues?.[i - 1];
                    const nextNominal = axis.nominalValues?.[i];
                    const nominalMatchesStart = prevNominal === bStart[i - 1] && nextNominal === bStart[i];
                    let cursorVal = lastVal;
                    for (let m = 0; m < k; m++) {
                        const cStart = prevEnd + Math.floor((m * gapMs) / k);
                        const cEnd = m + 1 === k ? nextStart : prevEnd + Math.floor(((m + 1) * gapMs) / k);
                        const rawVal = Math.round(cStart + alpha * (cEnd - cStart));
                        const vTime = Math.max(cursorVal + 1, Math.min(axis.values[i]! - (k - m), rawVal));
                        cursorVal = vTime;
                        const nomTime = axis.nominalValues
                            ? (nominalMatchesStart
                                ? cStart
                                : Math.round(prevNominal! + ((m + 1) / (k + 1)) * (nextNominal! - prevNominal!)))
                            : undefined;
                        entries.push({
                            sourceIndex: -1,
                            valueTime: vTime,
                            ...(nomTime !== undefined ? { nominalTime: nomTime } : {}),
                            boundStart: cStart,
                            boundEnd: cEnd,
                            ...(axis.cellBounds ? { cellStart: cStart, cellEnd: cEnd } : {}),
                        });
                    }
                }
            }
            entries.push({
                sourceIndex: i,
                valueTime: axis.values[i]!,
                ...(axis.nominalValues ? { nominalTime: axis.nominalValues[i]! } : {}),
                boundStart: bStart[i]!,
                boundEnd: bEnd[i]!,
                ...(axis.cellBounds ? { cellStart: axis.cellBounds.start[i]!, cellEnd: axis.cellBounds.end[i]! } : {}),
            });
        }
    } else {
        const firstDiff = axis.values[1]! - axis.values[0]!;
        const totalSpan = axis.values[n0 - 1]! - axis.values[0]!;
        const stepMs = Math.max(
            Math.min(baseStepMs, firstDiff),
            Math.ceil(totalSpan / Math.max(1, MAX_TREND_POINTS - 1)),
        );
        let hasGap = false;
        for (let i = 1; i < n0; i++) {
            if (axis.values[i]! - axis.values[i - 1]! > 1.25 * stepMs) { hasGap = true; break; }
        }
        if (!hasGap) {
            return { axis, values, ...(uncertainty ? { uncertainty } : {}) };
        }
        for (let i = 0; i < n0; i++) {
            if (i > 0) {
                const prevT = axis.values[i - 1]!;
                const nextT = axis.values[i]!;
                const dt = nextT - prevT;
                if (dt > 1.25 * stepMs && dt >= 2) {
                    const segments = Math.min(dt, Math.max(2, Math.round(dt / stepMs)));
                    const prevNom = axis.nominalValues?.[i - 1];
                    const nextNom = axis.nominalValues?.[i];
                    for (let m = 1; m < segments; m++) {
                        const vTime = prevT + Math.round((m * dt) / segments);
                        if (vTime <= entries[entries.length - 1]!.valueTime || vTime >= nextT) continue;
                        const nomTime = axis.nominalValues
                            ? Math.round(prevNom! + (m / segments) * (nextNom! - prevNom!))
                            : undefined;
                        entries.push({
                            sourceIndex: -1,
                            valueTime: vTime,
                            ...(nomTime !== undefined ? { nominalTime: nomTime } : {}),
                        });
                    }
                }
            }
            entries.push({
                sourceIndex: i,
                valueTime: axis.values[i]!,
                ...(axis.nominalValues ? { nominalTime: axis.nominalValues[i]! } : {}),
            });
        }
    }

    if (entries.length === n0) {
        return { axis, values, ...(uncertainty ? { uncertainty } : {}) };
    }

    const outLen = entries.length;
    const outValues = Float64Array.from(entries, e => (e.sourceIndex >= 0 ? values[e.sourceIndex]! : NaN));
    const expandedAxis: TimeAxis = {
        ...axis,
        values: Float64Array.from(entries, e => e.valueTime),
        nominalValues: axis.nominalValues && Float64Array.from(entries, e => e.nominalTime!),
        bounds: axis.bounds && {
            start: Float64Array.from(entries, e => e.boundStart!),
            end: Float64Array.from(entries, e => e.boundEnd!),
        },
        cellBounds: axis.cellBounds && {
            start: Float64Array.from(entries, e => e.cellStart!),
            end: Float64Array.from(entries, e => e.cellEnd!),
        },
    };
    createTimeAxis(expandedAxis.values, expandedAxis);

    const outUncertainty: UncertaintyState | undefined = uncertainty ? {
        ...uncertainty,
        slots: uncertainty.slots.map(slot => ({
            ...slot,
            values: Float64Array.from(entries, e => (e.sourceIndex >= 0 ? slot.values[e.sourceIndex]! : NaN)),
            signedValues: slot.signedValues && Float64Array.from(entries, e => (e.sourceIndex >= 0 ? slot.signedValues![e.sourceIndex]! : NaN)),
        })),
        omittedProductTerm: uncertainty.omittedProductTerm && Float64Array.from(entries, e =>
            e.sourceIndex >= 0 ? uncertainty.omittedProductTerm![e.sourceIndex]! : NaN),
    } : undefined;

    return {
        axis: expandedAxis,
        values: outValues,
        ...(outUncertainty ? { uncertainty: outUncertainty } : {}),
    };
}

/** Ordinary least-squares fit on finite `(tau, y)` pairs, returning intercept at `tau = 0`, slope, and REML std `sqrt(RSS / (nobs - 2))`. */
function olsEstimate(tau: readonly number[], y: Float64Array): { intercept: number; slope: number; rss: number; remlStd: number; nobs: number } {
    let nobs = 0;
    let sumT = 0;
    let sumY = 0;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i]!;
        if (!Number.isFinite(yi)) continue;
        nobs++;
        sumT += tau[i]!;
        sumY += yi;
    }
    const meanT = sumT / nobs;
    const meanY = sumY / nobs;
    let stt = 0;
    let sty = 0;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i]!;
        if (!Number.isFinite(yi)) continue;
        const dt = tau[i]! - meanT;
        stt += dt * dt;
        sty += dt * (yi - meanY);
    }
    if (!(stt > 0)) throw new Error('Linear trend requires observations at two or more distinct timestamps.');
    const slope = sty / stt;
    const intercept = meanY - slope * meanT;
    let rss = 0;
    for (let i = 0; i < y.length; i++) {
        const yi = y[i]!;
        if (!Number.isFinite(yi)) continue;
        const resid = yi - (intercept + slope * tau[i]!);
        rss += resid * resid;
    }
    const remlStd = nobs > 2 ? Math.sqrt(Math.max(0, rss / (nobs - 2))) : 0;
    return { intercept, slope, rss, remlStd, nobs };
}

/**
 * Propagates a 100%-correlated-in-time (`systematic`) uncertainty slot analytically through weighted linear regression
 * `y_k = mu_0 + beta * tau_k`, preserving sign inversions and exact constant-offset invariance (`sum_j d(mu_t)/d(y_j) = 1`).
 */
function propagateSystematicSlotLinear(
    slot: UncertaintySlot,
    tau: readonly number[],
    yFit: Float64Array,
    obsStd: Float64Array,
    evalTau: readonly number[] = tau,
): { slot: UncertaintySlot; slopeTauSignedStd: number } {
    let sumW = 0;
    let sumWTau = 0;
    for (let i = 0; i < yFit.length; i++) {
        if (!Number.isFinite(yFit[i]!)) continue;
        const s = obsStd[i]!;
        const w = 1 / (s * s);
        sumW += w;
        sumWTau += w * tau[i]!;
    }
    const meanTau = sumWTau / sumW;
    let stt = 0;
    for (let i = 0; i < yFit.length; i++) {
        if (!Number.isFinite(yFit[i]!)) continue;
        const s = obsStd[i]!;
        const w = 1 / (s * s);
        const dt = tau[i]! - meanTau;
        stt += w * dt * dt;
    }
    const srcSigned = slot.signedValues ?? slot.values;
    let deltaMean = 0;
    let deltaSlope = 0;
    for (let i = 0; i < yFit.length; i++) {
        if (!Number.isFinite(yFit[i]!)) continue;
        const uSigned = srcSigned[i]!;
        if (!Number.isFinite(uSigned)) continue;
        const s = obsStd[i]!;
        const w = 1 / (s * s);
        deltaMean += (w * uSigned) / sumW;
        if (stt > 0) deltaSlope += (w * (tau[i]! - meanTau) * uSigned) / stt;
    }
    const outLen = evalTau.length;
    const values = new Float64Array(outLen);
    const signedValues = new Float64Array(outLen);
    for (let t = 0; t < outLen; t++) {
        const signed = deltaMean + (evalTau[t]! - meanTau) * deltaSlope;
        signedValues[t] = signed;
        values[t] = Math.abs(signed);
    }
    return {
        slot: {
            effectId: slot.effectId,
            name: slot.name,
            role: 'systematic',
            values,
            signedValues,
            correlation: { time: 'correlated' },
            provenance: slot.provenance,
            ...(slot.assumptions ? { assumptions: { ...slot.assumptions } } : {}),
        },
        slopeTauSignedStd: deltaSlope,
    };
}

function tryIntegerStepOffsets(tau: readonly number[]): number[] | undefined {
    if (tau.length === 0) return [];
    const out = new Array<number>(tau.length);
    out[0] = 0;
    for (let i = 1; i < tau.length; i++) {
        const raw = tau[i]! - tau[0]!;
        const rounded = Math.round(raw);
        if (Math.abs(raw - rounded) > 1e-6 * Math.max(1, Math.abs(raw)) || rounded <= out[i - 1]!) {
            return undefined;
        }
        out[i] = rounded;
    }
    return out;
}

/**
 * Fits a univariate linear trend (`order: 1`, `processStd: [0, 0]`) to `series` using `dlm-js` (`dlmFit` / `dlmMLE` /
 * `dlmForecast`), returning the smoothed trend level (plus optional forecast) and its 1-sigma uncertainty together on a
 * `TemporalSeries`.
 */
export async function fitLinearTrend(series: TemporalSeries, options: LinearTrendOptions = {}): Promise<LinearTrendResult> {
    options.signal?.throwIfAborted();
    if (series.width !== 1) {
        throw new Error(`DLM linear trend requires a univariate 1D time series (got width ${series.width}).`);
    }
    if (series.values.length !== series.axis.values.length) {
        throw new Error('Time series values length does not match its time axis.');
    }

    const requestedMode = options.obsNoise ?? 'auto';
    if (!isDlmObsNoiseMode(requestedMode)) {
        throw new Error(`Invalid DLM observation noise mode: ${String(requestedMode)}`);
    }
    if (options.fixedObsStd !== undefined && (!Number.isFinite(options.fixedObsStd) || options.fixedObsStd < 0)) {
        throw new Error('DLM fixedObsStd must be a non-negative finite number.');
    }
    if (requestedMode === 'fixed' && options.fixedObsStd === undefined) {
        throw new Error('DLM obsNoise="fixed" requires a finite fixedObsStd value.');
    }
    const forecastDays = options.forecastDays ?? 0;
    if (!Number.isFinite(forecastDays) || forecastDays < 0 || !Number.isInteger(forecastDays)) {
        throw new Error('DLM forecastDays must be a non-negative integer.');
    }

    if (options.range !== undefined) {
        const [start, end] = options.range;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
            throw new Error('Fit time range must have finite ordered bounds (start < end).');
        }
    }

    const { values: timeValues, bounds } = series.axis;
    const inRange: number[] = [];
    for (let i = 0; i < timeValues.length; i++) {
        if (options.range) {
            const [start, end] = options.range;
            const intersects = bounds ? bounds.start[i]! < end && bounds.end[i]! > start : timeValues[i]! >= start && timeValues[i]! < end;
            if (!intersects) continue;
        }
        inRange.push(i);
    }

    // Trim leading/trailing missing samples so the trend spans the actual observed interval, while keeping interior NaNs
    // so the Kalman smoother interpolates smoothly across interior gaps.
    let firstPos = 0;
    while (firstPos < inRange.length && !Number.isFinite(series.values[inRange[firstPos]!]!)) firstPos++;
    let lastPos = inRange.length - 1;
    while (lastPos >= firstPos && !Number.isFinite(series.values[inRange[lastPos]!]!)) lastPos--;

    const trimmedIndices = firstPos <= lastPos ? inRange.slice(firstPos, lastPos + 1) : [];
    const slicedUnc = pickUncertaintyState(series.uncertainty, trimmedIndices, 1);
    const resolvedMode: 'input' | 'residuals' | 'fixed' = options.fixedObsStd !== undefined && (requestedMode === 'auto' || requestedMode === 'fixed')
        ? 'fixed'
        : requestedMode === 'auto'
            ? (slicedUnc?.characterisation === 'characterised' && slicedUnc.slots.length > 0 ? 'input' : 'residuals')
            : requestedMode;

    if (resolvedMode === 'input' && (!slicedUnc || slicedUnc.slots.length === 0)) {
        throw new Error('Input series has no declared or selected uncertainty; choose residual MLE or attach an uncertainty variable.');
    }

    const minObs = resolvedMode === 'residuals' ? 3 : 2;
    let rawFiniteCount = 0;
    for (const idx of trimmedIndices) if (Number.isFinite(series.values[idx]!)) rawFiniteCount++;
    if (rawFiniteCount < minObs) {
        throw new Error(
            resolvedMode === 'residuals'
                ? `Linear trend requires at least 3 finite observations to estimate residual uncertainty (got ${rawFiniteCount}).`
                : `Linear trend requires at least 2 finite observations (got ${rawFiniteCount}).`,
        );
    }

    const rawAxis = sliceAxis(series.axis, trimmedIndices);
    const rawY = Float64Array.from(trimmedIndices, idx => series.values[idx]!);
    const rawBaseStepMs = medianPositiveStep(rawAxis.values);
    const expanded = fillTrendQueryGaps(rawAxis, rawY, slicedUnc, rawBaseStepMs);

    const axis = expanded.axis;
    const ySlice = expanded.values;
    const effectiveUnc = expanded.uncertainty;
    const n = axis.values.length;
    const baseStepMs = medianPositiveStep(axis.values);
    const t0 = axis.values[0]!;
    const tau = Array.from(axis.values, t => (t - t0) / baseStepMs);
    const integerSteps = tryIntegerStepOffsets(tau);
    const isUniform = n <= 2 || tau.every((v, i) => i === 0 || Math.abs((v - tau[i - 1]!) - 1) <= 1e-7);
    const calendar = normalizeCFCalendar(series.axis.calendar ?? series.attrs['cf:calendar'] ?? series.attrs.calendar) ?? 'standard';
    const yearDays = cfCalendarYearDays(calendar) ?? GREGORIAN_YEAR_DAYS;
    const yearScale = (yearDays * DAY_MS) / baseStepMs;

    await ensureArrayBackend();
    options.signal?.throwIfAborted();

    let fit: DlmFitResult;
    let deviance = NaN;
    let estimatedObsStd = NaN;
    let fixedObsStdUsed: number | undefined;
    let slopePerYear: number;
    let slopePerYearStd: number;
    let nobsUsed: number;
    let firstObsMs = axis.values[0]!;
    let lastObsMs = axis.values[n - 1]!;
    let baseUncertaintyCharacterisation: UncertaintyCharacterisation = 'characterised';
    let neglected: readonly string[] | undefined;
    let uncharacterised: readonly string[] | undefined;
    let stateSlotMeta: {
        effectId: string;
        name: string;
        provenance: 'declared' | 'selected';
        assumptions?: Record<string, CorrelationAssumption>;
        zeroed?: boolean;
    } | undefined;
    let systematicLinearInputs: {
        slots: readonly UncertaintySlot[];
        yForFit: Float64Array;
        obsStdForFit: Float64Array;
    } | undefined;

    let maxAbsY = 1;
    for (let i = 0; i < n; i++) if (Number.isFinite(ySlice[i]!)) maxAbsY = Math.max(maxAbsY, Math.abs(ySlice[i]!));
    const noiselessFloor = 1e-12 * maxAbsY;

    if (resolvedMode === 'fixed') {
        const cliFixed = options.fixedObsStd!;
        fixedObsStdUsed = cliFixed;
        if (cliFixed <= noiselessFloor) {
            fit = await dlmFit(ySlice, {
                order: 1,
                processStd: [0, 0],
                obsStd: noiselessFloor,
                ...(isUniform ? {} : { timestamps: tau }),
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            deviance = fit.deviance;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = 0;
            nobsUsed = fit.nobs;
            stateSlotMeta = { effectId: 'dlm:linear-trend:state', name: 'trend_std', provenance: 'selected', zeroed: true };
        } else {
            fit = await dlmFit(ySlice, {
                order: 1,
                processStd: [0, 0],
                obsStd: cliFixed,
                ...(isUniform ? {} : { timestamps: tau }),
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            deviance = fit.deviance;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = fit.smoothedStd.get(0, 1) * yearScale;
            nobsUsed = fit.nobs;
            stateSlotMeta = { effectId: 'dlm:linear-trend:state', name: 'trend_std', provenance: 'selected' };
        }
    } else if (resolvedMode === 'residuals') {
        const ols = olsEstimate(tau, ySlice);

        if (ols.remlStd <= noiselessFloor) {
            fit = await dlmFit(ySlice, {
                order: 1,
                processStd: [0, 0],
                obsStd: noiselessFloor,
                ...(isUniform ? {} : { timestamps: tau }),
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            deviance = fit.deviance;
            estimatedObsStd = 0;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = 0;
            nobsUsed = ols.nobs;
            stateSlotMeta = { effectId: 'dlm:linear-trend:state', name: 'trend_std', provenance: 'declared', zeroed: true };
        } else if (integerSteps && integerSteps[integerSteps.length - 1]! + 1 <= MAX_TREND_POINTS) {
            const validIndices: number[] = [];
            for (let i = 0; i < n; i++) if (Number.isFinite(ySlice[i]!)) validIndices.push(i);
            const mleInput = stuffIntegerTimestamps(
                validIndices.map(i => ySlice[i]!),
                validIndices.map(i => integerSteps[i]!),
                undefined,
                undefined,
            );
            const mle = await dlmMLE(mleInput.y, {
                order: 1,
                dtype: 'f64',
                params: {
                    processStd: { fixed: [0, 0] },
                },
            });
            options.signal?.throwIfAborted();
            estimatedObsStd = mle.obsStd;
            if (isUniform && mleInput.y.length === ySlice.length) {
                fit = mle.fit;
            } else {
                fit = await dlmFit(ySlice, {
                    order: 1,
                    processStd: [0, 0],
                    obsStd: estimatedObsStd,
                    timestamps: tau,
                    dtype: 'f64',
                });
                options.signal?.throwIfAborted();
            }
            deviance = Number.isFinite(fit.deviance) ? fit.deviance : mle.deviance;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = fit.smoothedStd.get(0, 1) * yearScale;
            nobsUsed = fit.nobs;
            stateSlotMeta = { effectId: 'dlm:linear-trend:state', name: 'trend_std', provenance: 'declared' };
        } else {
            estimatedObsStd = ols.remlStd;
            fit = await dlmFit(ySlice, {
                order: 1,
                processStd: [0, 0],
                obsStd: estimatedObsStd,
                timestamps: tau,
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            deviance = fit.deviance;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = fit.smoothedStd.get(0, 1) * yearScale;
            nobsUsed = fit.nobs;
            stateSlotMeta = { effectId: 'dlm:linear-trend:state', name: 'trend_std', provenance: 'declared' };
        }
    } else {
        // Declared / selected input uncertainty mode.
        const unc = effectiveUnc!;
        const systematicTimeSlots = unc.slots.filter(slot => slot.correlation.time === 'correlated');
        const obsNoiseSlots = unc.slots.filter(slot => slot.correlation.time !== 'correlated');

        const yForFit = Float64Array.from(ySlice);
        const stdFloor = noiselessFloor;

        const rawObsStd = new Float64Array(n).fill(NaN);
        let allZeroObsNoise = obsNoiseSlots.length === 0;

        if (obsNoiseSlots.length > 0) {
            let anyPositive = false;
            for (let i = 0; i < n; i++) {
                if (!Number.isFinite(yForFit[i]!)) continue;
                let sumSq = 0;
                let missingUnc = false;
                for (const slot of obsNoiseSlots) {
                    const u = slot.values[i]!;
                    if (!Number.isFinite(u) || u < 0) { missingUnc = true; break; }
                    sumSq += u * u;
                }
                if (missingUnc) {
                    yForFit[i] = NaN;
                    continue;
                }
                const combined = Math.sqrt(sumSq);
                if (combined > 0) anyPositive = true;
                rawObsStd[i] = combined;
            }
            if (!anyPositive) allZeroObsNoise = true;
        } else {
            for (let i = 0; i < n; i++) {
                if (!Number.isFinite(yForFit[i]!)) continue;
                if (systematicTimeSlots.some(slot => !Number.isFinite(slot.values[i]!))) {
                    yForFit[i] = NaN;
                    continue;
                }
                rawObsStd[i] = MISSING_OBS_STD;
            }
        }

        // Verify distinct timestamps among observations with valid uncertainty.
        let validObsCount = 0;
        let firstValidTau = NaN;
        let lastValidTau = NaN;
        for (let i = 0; i < n; i++) {
            if (!Number.isFinite(yForFit[i]!)) continue;
            validObsCount++;
            if (Number.isNaN(firstValidTau)) { firstValidTau = tau[i]!; firstObsMs = axis.values[i]!; }
            lastValidTau = tau[i]!;
            lastObsMs = axis.values[i]!;
        }
        if (validObsCount < 2 || !(lastValidTau > firstValidTau)) {
            throw new Error(`Linear trend with input uncertainty requires at least 2 observations with finite uncertainty at distinct timestamps (got ${validObsCount}).`);
        }

        const obsStdForFit = Float64Array.from({ length: n }, (_, i) =>
            Number.isFinite(yForFit[i]!) ? Math.max(rawObsStd[i]!, stdFloor) : MISSING_OBS_STD,
        );

        fit = await dlmFit(yForFit, {
            order: 1,
            processStd: [0, 0],
            obsStd: obsStdForFit,
            ...(isUniform ? {} : { timestamps: tau }),
            dtype: 'f64',
        });
        options.signal?.throwIfAborted();
        deviance = fit.deviance;
        nobsUsed = fit.nobs;
        slopePerYear = fit.smoothed.get(0, 1) * yearScale;

        let slopeVarTau = 0;
        if (!allZeroObsNoise && obsNoiseSlots.length > 0) {
            const fitSlopeStd = fit.smoothedStd.get(0, 1);
            slopeVarTau += fitSlopeStd * fitSlopeStd;

            const mergedAssumptions: Record<string, CorrelationAssumption> = {};
            let assumedTimeIndependent = false;
            for (const slot of obsNoiseSlots) {
                Object.assign(mergedAssumptions, slot.assumptions);
                if (slot.correlation.time === undefined) assumedTimeIndependent = true;
            }
            if (assumedTimeIndependent) mergedAssumptions.time = 'independent';

            stateSlotMeta = {
                effectId: `dlm:linear-trend:obs(${obsNoiseSlots.map(s => s.effectId).sort().join('+')})`,
                name: 'trend_obs_std',
                provenance: obsNoiseSlots.some(s => s.provenance === 'selected') ? 'selected' : 'declared',
                ...(Object.keys(mergedAssumptions).length ? { assumptions: mergedAssumptions } : {}),
            };
        }

        if (systematicTimeSlots.length > 0) {
            systematicLinearInputs = { slots: systematicTimeSlots, yForFit, obsStdForFit };
            for (const sysSlot of systematicTimeSlots) {
                const { slopeTauSignedStd } = propagateSystematicSlotLinear(sysSlot, tau, yForFit, obsStdForFit, [0]);
                slopeVarTau += slopeTauSignedStd * slopeTauSignedStd;
            }
        }

        slopePerYearStd = Math.sqrt(slopeVarTau) * yearScale;
        baseUncertaintyCharacterisation = unc.characterisation === 'partially_characterised'
            ? 'partially_characterised'
            : 'characterised';
        neglected = unc.neglected;
        uncharacterised = unc.uncharacterised;
    }

    let forecastSteps = 0;
    let forecastTimestampsTau: number[] | undefined;
    let outAxis = axis;
    let fullTau: readonly number[] = tau;

    if (forecastDays > 0) {
        const calendarProbe = tryExpandCalendarGrid(axis, ySlice, undefined, baseStepMs);
        if (calendarProbe && calendarProbe.axis.values.length === n) {
            const rawH = calendarProbe.cadence.stepUnit === 'month'
                ? Math.round(12 * (forecastDays / yearDays))
                : Math.round(forecastDays / yearDays);
            forecastSteps = Math.min(Math.max(1, rawH), Math.max(0, MAX_TREND_POINTS - n));
            if (forecastSteps > 0) {
                const total = n + forecastSteps;
                const values = new Float64Array(total);
                values.set(axis.values, 0);
                const nom = axis.nominalValues ? new Float64Array(total) : undefined;
                if (nom && axis.nominalValues) nom.set(axis.nominalValues, 0);
                const bStart = axis.bounds ? new Float64Array(total) : undefined;
                const bEnd = axis.bounds ? new Float64Array(total) : undefined;
                if (bStart && bEnd && axis.bounds) {
                    bStart.set(axis.bounds.start, 0);
                    bEnd.set(axis.bounds.end, 0);
                }
                const tauExtended = tau.slice();
                for (let k = 0; k < forecastSteps; k++) {
                    const slot = calendarProbe.cadence.lastSlot + 1 + k;
                    const tStart = sampleTime(calendarProbe.cadence.sampling, slot);
                    const tEnd = sampleTime(calendarProbe.cadence.sampling, slot + 1);
                    values[n + k] = tStart;
                    if (nom) nom[n + k] = tStart;
                    if (bStart && bEnd) {
                        bStart[n + k] = tStart;
                        bEnd[n + k] = tEnd;
                    }
                    tauExtended.push((tStart - t0) / baseStepMs);
                }
                fullTau = tauExtended;
                if (!isUniform) forecastTimestampsTau = tauExtended.slice(n);
                outAxis = {
                    ...axis,
                    values,
                    nominalValues: nom,
                    bounds: bStart && bEnd ? { start: bStart, end: bEnd } : undefined,
                    cellBounds: axis.cellBounds && bStart && bEnd ? { start: bStart.slice(), end: bEnd.slice() } : undefined,
                };
                createTimeAxis(outAxis.values, outAxis);
            }
        } else {
            const rawH = Math.round((forecastDays * DAY_MS) / baseStepMs);
            forecastSteps = Math.min(Math.max(1, rawH), Math.max(0, MAX_TREND_POINTS - n));
            if (forecastSteps > 0) {
                const lastTau = tau[n - 1]!;
                const fcTau = Array.from({ length: forecastSteps }, (_, k) => lastTau + k + 1);
                fullTau = [...tau, ...fcTau];
                if (!isUniform) forecastTimestampsTau = fcTau;
                const total = n + forecastSteps;
                const values = new Float64Array(total);
                values.set(axis.values, 0);
                const nom = axis.nominalValues ? new Float64Array(total) : undefined;
                if (nom && axis.nominalValues) nom.set(axis.nominalValues, 0);
                const bStart = axis.bounds ? new Float64Array(total) : undefined;
                const bEnd = axis.bounds ? new Float64Array(total) : undefined;
                if (bStart && bEnd && axis.bounds) {
                    bStart.set(axis.bounds.start, 0);
                    bEnd.set(axis.bounds.end, 0);
                }
                const lastVal = axis.values[n - 1]!;
                const lastNom = axis.nominalValues?.[n - 1] ?? lastVal;
                const lastEnd = axis.bounds?.end[n - 1] ?? lastVal;
                for (let k = 0; k < forecastSteps; k++) {
                    values[n + k] = Math.round(lastVal + (k + 1) * baseStepMs);
                    if (nom) nom[n + k] = Math.round(lastNom + (k + 1) * baseStepMs);
                    if (bStart && bEnd) {
                        bStart[n + k] = Math.round(lastEnd + k * baseStepMs);
                        bEnd[n + k] = Math.round(lastEnd + (k + 1) * baseStepMs);
                    }
                }
                outAxis = {
                    ...axis,
                    values,
                    nominalValues: nom,
                    bounds: bStart && bEnd ? { start: bStart, end: bEnd } : undefined,
                    cellBounds: axis.cellBounds && bStart && bEnd ? { start: bStart.slice(), end: bEnd.slice() } : undefined,
                };
                createTimeAxis(outAxis.values, outAxis);
            }
        }
    }

    const forecast = forecastSteps > 0
        ? await dlmForecast(fit, forecastSteps, {
            dtype: 'f64',
            ...(forecastTimestampsTau ? { timestamps: forecastTimestampsTau } : {}),
        })
        : undefined;
    options.signal?.throwIfAborted();

    const totalLen = n + forecastSteps;
    const levelValues = new Float64Array(totalLen);
    levelValues.set(fit.smoothed.series(0), 0);
    if (forecast) levelValues.set(forecast.predicted.series(0), n);

    const outSlots: UncertaintySlot[] = [];
    if (stateSlotMeta) {
        const levelStd = new Float64Array(totalLen);
        if (!stateSlotMeta.zeroed) {
            levelStd.set(fit.smoothedStd.series(0), 0);
            if (forecast) levelStd.set(forecast.predictedStd.series(0), n);
        }
        outSlots.push({
            effectId: stateSlotMeta.effectId,
            name: stateSlotMeta.name,
            role: 'standard_error',
            values: levelStd,
            signedValues: levelStd,
            correlation: {},
            provenance: stateSlotMeta.provenance,
            ...(stateSlotMeta.assumptions ? { assumptions: stateSlotMeta.assumptions } : {}),
        });
    }
    if (systematicLinearInputs) {
        for (const sysSlot of systematicLinearInputs.slots) {
            const propagated = propagateSystematicSlotLinear(
                sysSlot,
                tau,
                systematicLinearInputs.yForFit,
                systematicLinearInputs.obsStdForFit,
                fullTau,
            );
            outSlots.push(propagated.slot);
        }
    }
    if (outSlots.length === 0) {
        const zero = new Float64Array(totalLen);
        outSlots.push({
            effectId: 'dlm:linear-trend:exact',
            name: 'trend_std',
            role: 'standard_error',
            values: zero,
            signedValues: zero,
            correlation: {},
            provenance: 'declared',
        });
    }

    const outUncertainty: UncertaintyState = {
        characterisation: baseUncertaintyCharacterisation,
        slots: outSlots,
        ...(neglected?.length ? { neglected: [...neglected] } : {}),
        ...(uncharacterised?.length ? { uncharacterised: [...uncharacterised] } : {}),
    };

    let rss = 0;
    let finiteObs = 0;
    let minObsMs = Infinity;
    let maxObsMs = -Infinity;
    for (let i = 0; i < n; i++) {
        const yi = ySlice[i]!;
        if (!Number.isFinite(yi)) continue;
        finiteObs++;
        const t = axis.values[i]!;
        if (t < minObsMs) minObsMs = t;
        if (t > maxObsMs) maxObsMs = t;
        const diff = yi - levelValues[i]!;
        rss += diff * diff;
    }
    if (resolvedMode !== 'input') {
        firstObsMs = minObsMs;
        lastObsMs = maxObsMs;
    }
    const rmse = finiteObs > 0 ? Math.sqrt(rss / finiteObs) : NaN;

    const summary: LinearTrendFitSummary = {
        kind: 'linear-trend',
        nobs: nobsUsed,
        calendar,
        yearDays,
        obsNoiseMode: resolvedMode,
        estimatedObsStd,
        ...(fixedObsStdUsed !== undefined ? { fixedObsStd: fixedObsStdUsed } : {}),
        slopePerYear,
        slopePerYearStd,
        deviance,
        rmse,
        forecastSteps,
        fittedSpan: [firstObsMs, lastObsMs],
    };

    // Preserve physical units, semantic variable identity, and spatial footprint (when derived from an ROI spatial reduction).
    const attrs: Record<string, unknown> = {};
    const rawUnit = series.attrs.units ?? series.attrs.unit;
    if (typeof rawUnit === 'string' && rawUnit.trim()) {
        attrs.units = rawUnit.trim();
        attrs.unit = rawUnit.trim();
    }
    copySemanticVariableAttrs(series.attrs, attrs);
    if (Array.isArray(series.attrs.bbox) && series.attrs.bbox.length === 4) {
        attrs.bbox = series.attrs.bbox;
    }
    if (series.attrs['viewer:annual'] === true) {
        attrs['viewer:annual'] = true;
    }
    attrs['cf:calendar'] = calendar;
    attrs['dlm:summary'] = summary;
    if (forecastSteps > 0) attrs['dlm:forecastSteps'] = forecastSteps;

    return {
        series: {
            axis: outAxis,
            values: levelValues,
            width: 1,
            attrs,
            uncertainty: outUncertainty,
        },
        summary,
    };
}

// ─── Full Dynamic Linear Model (DLM) trend analysis ─────────────────────────

/** Normalized cadence metadata for a fitted {@link DlmModelFit} (used when appending forecast steps). */
export type DlmCadence =
    | { readonly kind: 'calendar'; readonly sampling: TimeSampling; readonly stepUnit: 'month' | 'year'; readonly lastSlot: number }
    | { readonly kind: 'duration'; readonly baseStepMs: number; readonly tau: readonly number[]; readonly isUniform: boolean };

/** Smoothed state-vector sensitivities `[n, m]` for a 100%-correlated-in-time (`systematic`) uncertainty slot. */
export interface PropagatedSystematicDlmSlot {
    readonly template: UncertaintySlot;
    /** Row-major `[n, m]` signed state sensitivities over the fitted timeline. */
    readonly stateSigned: Float64Array;
}

/**
 * Reusable fitted DLM state-space model over a `TemporalSeries`.
 *
 * Separating model estimation ({@link fitDlmModel}) from component/forecast extraction ({@link extractDlmComponent})
 * lets workers cache a single `dlmMLE` optimization across Trend level, Trend slope, Trend + seasonal, and forecast
 * layers that share the same input series and structural model parameters.
 */
export interface DlmModelFit {
    readonly fit: DlmFitResult;
    readonly axis: TimeAxis;
    readonly cadence: DlmCadence;
    readonly stepsPerYear: number;
    readonly calendar: CFCalendar;
    readonly periodDays: number;
    readonly seasonLength: number;
    readonly harmonics: number;
    readonly arOrder: number;
    readonly nSeasonal: number;
    readonly obsVector: readonly number[];
    readonly obsNoiseMode: 'input' | 'residuals' | 'fixed';
    readonly estimatedObsStd: number;
    readonly fixedObsStd?: number;
    readonly seasonalProcessGrouping: DlmSeasonalProcessGrouping | 'custom';
    readonly trendProcessStd: number;
    readonly seasonalProcessStd: number;
    readonly arProcessStd: number;
    readonly processStd: readonly number[];
    readonly arCoefficient: number;
    readonly arCoefficients: readonly number[];
    readonly iterations: number;
    readonly deviance: number;
    readonly rmse: number;
    readonly fittedSpan: readonly [number, number];
    readonly baseAttrs: Readonly<Record<string, unknown>>;
    readonly hasStateUncertainty: boolean;
    readonly stateUncertaintyProvenance: 'declared' | 'selected';
    readonly stateAssumptions?: Readonly<Record<string, CorrelationAssumption>>;
    readonly systematicSlots: readonly PropagatedSystematicDlmSlot[];
    readonly characterisation: UncertaintyCharacterisation;
    readonly neglected?: readonly string[];
    readonly uncharacterised?: readonly string[];
}

function deriveSlopeUnit(rawUnit: unknown): string | undefined {
    if (typeof rawUnit !== 'string' || !rawUnit.trim()) return undefined;
    const trimmed = rawUnit.trim();
    try {
        return serializeUnit(divideUnits(parseUnit(trimmed), parseUnit('year')));
    } catch {
        return `(${trimmed}) / year`;
    }
}

/**
 * Detects whether `rawAxis` lies on an exact calendar-month (`P1M`) or calendar-year (`P1Y`) grid, and if so expands
 * any omitted months/years with `NaN` query slots so `dlmMLE` operates on a uniform unit-step calendar grid.
 */
function tryExpandCalendarGrid(
    rawAxis: TimeAxis,
    rawValues: Float64Array,
    rawUnc: UncertaintyState | undefined,
    rawBaseStepMs: number,
): { axis: TimeAxis; values: Float64Array; uncertainty?: UncertaintyState; cadence: Extract<DlmCadence, { kind: 'calendar' }> } | undefined {
    const n0 = rawAxis.values.length;
    if (n0 < 2) return undefined;
    const stepUnit: 'month' | 'year' | undefined = rawBaseStepMs >= 27 * DAY_MS && rawBaseStepMs <= 32 * DAY_MS
        ? 'month'
        : rawBaseStepMs >= 359 * DAY_MS && rawBaseStepMs <= 367 * DAY_MS
            ? 'year'
            : undefined;
    if (!stepUnit) return undefined;

    const sampling: TimeSampling = {
        origin: rawAxis.values[0]!,
        step: stepUnit === 'month' ? 'P1M' : 'P1Y',
        timezoneOffsetMinutes: rawAxis.timezoneOffsetMinutes ?? 0,
    };

    const slots: number[] = [];
    try {
        for (let i = 0; i < n0; i++) {
            const slot = sampleIndex(sampling, rawAxis.values[i]!);
            if (!Number.isSafeInteger(slot) || (i > 0 && slot <= slots[i - 1]!)) return undefined;
            slots.push(slot);
        }
    } catch {
        return undefined;
    }

    const totalLen = slots[n0 - 1]! - slots[0]! + 1;
    if (totalLen > MAX_TREND_POINTS) return undefined;

    // Verify bounds compatibility when bounds are present.
    let calendarAlignedBounds = false;
    if (rawAxis.bounds) {
        calendarAlignedBounds = slots.every((slot, i) =>
            rawAxis.bounds!.start[i] === sampleTime(sampling, slot)
            && rawAxis.bounds!.end[i] === sampleTime(sampling, slot + 1));
        if (!calendarAlignedBounds && totalLen !== n0) return undefined;
    }

    if (totalLen === n0) {
        return {
            axis: rawAxis,
            values: rawValues,
            ...(rawUnc ? { uncertainty: rawUnc } : {}),
            cadence: { kind: 'calendar', sampling, stepUnit, lastSlot: slots[n0 - 1]! },
        };
    }

    const slotToSrc = new Map<number, number>();
    slots.forEach((slot, idx) => slotToSrc.set(slot, idx));

    const outValues = new Float64Array(totalLen).fill(NaN);
    const outTimes = new Float64Array(totalLen);
    const outNom = rawAxis.nominalValues ? new Float64Array(totalLen) : undefined;
    const bStart = rawAxis.bounds ? new Float64Array(totalLen) : undefined;
    const bEnd = rawAxis.bounds ? new Float64Array(totalLen) : undefined;

    for (let k = 0; k < totalLen; k++) {
        const slot = slots[0]! + k;
        const tStart = sampleTime(sampling, slot);
        const tEnd = sampleTime(sampling, slot + 1);
        const srcIdx = slotToSrc.get(slot);
        outTimes[k] = srcIdx !== undefined ? rawAxis.values[srcIdx]! : tStart;
        if (outNom) outNom[k] = srcIdx !== undefined ? rawAxis.nominalValues![srcIdx]! : tStart;
        if (bStart && bEnd) {
            bStart[k] = tStart;
            bEnd[k] = tEnd;
        }
        if (srcIdx !== undefined) outValues[k] = rawValues[srcIdx]!;
    }

    const expandedAxis: TimeAxis = {
        ...rawAxis,
        values: outTimes,
        nominalValues: outNom,
        bounds: bStart && bEnd ? { start: bStart, end: bEnd } : undefined,
        cellBounds: rawAxis.cellBounds && bStart && bEnd ? { start: bStart.slice(), end: bEnd.slice() } : undefined,
    };
    createTimeAxis(expandedAxis.values, expandedAxis);

    const outUnc: UncertaintyState | undefined = rawUnc ? {
        ...rawUnc,
        slots: rawUnc.slots.map(s => ({
            ...s,
            values: Float64Array.from({ length: totalLen }, (_, k) => {
                const srcIdx = slotToSrc.get(slots[0]! + k);
                return srcIdx !== undefined ? s.values[srcIdx]! : NaN;
            }),
            signedValues: s.signedValues && Float64Array.from({ length: totalLen }, (_, k) => {
                const srcIdx = slotToSrc.get(slots[0]! + k);
                return srcIdx !== undefined ? s.signedValues![srcIdx]! : NaN;
            }),
        })),
        omittedProductTerm: rawUnc.omittedProductTerm && Float64Array.from({ length: totalLen }, (_, k) => {
            const srcIdx = slotToSrc.get(slots[0]! + k);
            return srcIdx !== undefined ? rawUnc.omittedProductTerm![srcIdx]! : NaN;
        }),
    } : undefined;

    return {
        axis: expandedAxis,
        values: outValues,
        ...(outUnc ? { uncertainty: outUnc } : {}),
        cadence: { kind: 'calendar', sampling, stepUnit, lastSlot: slots[n0 - 1]! },
    };
}

/**
 * Exact two-pass scalar-observation Bryson-Frazier RTS smoother for propagating a 100%-correlated-in-time (`systematic`)
 * signed error trajectory `uSigned` through the linear DLM smoother map defined by `fit`.
 *
 * Preserves exact constant-offset invariance (`u_t = c` gives `[c, 0, ..., 0]` at every timestep: `c` on level, `0` on
 * slope and seasonal harmonics) while accurately propagating time-varying systematic drifts into all state components.
 */
function propagateSystematicSlotDlm(
    fit: DlmFitResult,
    yForFit: Float64Array,
    slot: UncertaintySlot,
    initWindowSteps: number,
): Float64Array {
    const { n, m } = fit;
    const F = fit.F as number[];
    const srcSigned = slot.signedValues ?? slot.values;
    const uObs = Float64Array.from({ length: n }, (_, t) =>
        Number.isFinite(yForFit[t]!) && Number.isFinite(srcSigned[t]!) ? srcSigned[t]! : NaN,
    );

    const runSmootherPass = (x0Init: readonly number[], C0Init: readonly (readonly number[])[]): { xSmooth: Float64Array; C0Smooth: number[][] } => {
        const xPred = new Float64Array(n * m);
        const CPred = new Float64Array(n * m * m);
        const vStore = new Float64Array(n);
        const CpStore = new Float64Array(n);
        const KPredStore = new Float64Array(n * m);
        const obsMask = new Uint8Array(n);

        let x: Float64Array = Float64Array.from(x0Init);
        let C: Float64Array[] = C0Init.map(row => Float64Array.from(row));

        for (let t = 0; t < n; t++) {
            xPred.set(x, t * m);
            for (let i = 0; i < m; i++) CPred.set(C[i]!, t * m * m + i * m);

            const Gt = fit.transitionMatrices?.[t] ?? fit.G;
            const Wt = fit.transitionCovariances?.[t] ?? fit.W;
            const yt = uObs[t]!;

            let xFilt: Float64Array;
            let CFilt: Float64Array[];

            if (Number.isFinite(yt)) {
                obsMask[t] = 1;
                let fx = 0;
                const CFt = new Float64Array(m);
                for (let i = 0; i < m; i++) {
                    fx += F[i]! * x[i]!;
                    let sum = 0;
                    for (let j = 0; j < m; j++) sum += C[i]![j]! * F[j]!;
                    CFt[i] = sum;
                }
                const vt = yt - fx;
                const vtStd = fit.obsNoise[t]!;
                let fCFt = 0;
                for (let i = 0; i < m; i++) fCFt += F[i]! * CFt[i]!;
                const Cp = fCFt + vtStd * vtStd;
                vStore[t] = vt;
                CpStore[t] = Cp;

                const Kf = new Float64Array(m);
                xFilt = new Float64Array(m);
                for (let i = 0; i < m; i++) {
                    Kf[i] = CFt[i]! / Cp;
                    xFilt[i] = x[i]! + Kf[i]! * vt;
                }
                for (let i = 0; i < m; i++) {
                    let gk = 0;
                    for (let j = 0; j < m; j++) gk += Gt[i]![j]! * Kf[j]!;
                    KPredStore[t * m + i] = gk;
                }
                // Joseph-form covariance update
                const IminusKF: Float64Array[] = Array.from({ length: m }, (_, i) =>
                    Float64Array.from({ length: m }, (_, j) => (i === j ? 1 : 0) - Kf[i]! * F[j]!),
                );
                const temp: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
                for (let i = 0; i < m; i++) {
                    for (let j = 0; j < m; j++) {
                        let sum = 0;
                        for (let l = 0; l < m; l++) sum += IminusKF[i]![l]! * C[l]![j]!;
                        temp[i]![j] = sum;
                    }
                }
                CFilt = Array.from({ length: m }, (_, i) => {
                    const row = new Float64Array(m);
                    for (let j = 0; j < m; j++) {
                        let sum = 0;
                        for (let l = 0; l < m; l++) sum += temp[i]![l]! * IminusKF[j]![l]!;
                        row[j] = sum + Kf[i]! * (vtStd * vtStd) * Kf[j]!;
                    }
                    return row;
                });
            } else {
                xFilt = x;
                CFilt = C;
            }

            // Predict next step
            const xNext = new Float64Array(m);
            for (let i = 0; i < m; i++) {
                let sum = 0;
                for (let j = 0; j < m; j++) sum += Gt[i]![j]! * xFilt[j]!;
                xNext[i] = sum;
            }
            const GC: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
            for (let i = 0; i < m; i++) {
                for (let j = 0; j < m; j++) {
                    let sum = 0;
                    for (let l = 0; l < m; l++) sum += Gt[i]![l]! * CFilt[l]![j]!;
                    GC[i]![j] = sum;
                }
            }
            const CNext: Float64Array[] = Array.from({ length: m }, (_, i) => {
                const row = new Float64Array(m);
                for (let j = 0; j < m; j++) {
                    let sum = 0;
                    for (let l = 0; l < m; l++) sum += GC[i]![l]! * Gt[j]![l]!;
                    row[j] = sum + Wt[i]![j]!;
                }
                return row;
            });
            for (let i = 0; i < m; i++) {
                for (let j = i + 1; j < m; j++) {
                    const avg = 0.5 * (CNext[i]![j]! + CNext[j]![i]!);
                    CNext[i]![j] = avg;
                    CNext[j]![i] = avg;
                }
            }
            x = xNext;
            C = CNext;
        }

        // Backward Bryson-Frazier recursion
        const xSmooth = new Float64Array(n * m);
        let r: Float64Array = new Float64Array(m);
        let N: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
        let C0Smooth: number[][] = Array.from({ length: m }, () => new Array<number>(m).fill(0));

        for (let t = n - 1; t >= 0; t--) {
            const Gt = fit.transitionMatrices?.[t] ?? fit.G;
            // L_t = G_t - K_pred,t * F
            const Lt: Float64Array[] = Array.from({ length: m }, (_, i) =>
                Float64Array.from({ length: m }, (_, j) =>
                    Gt[i]![j]! - (obsMask[t] ? KPredStore[t * m + i]! * F[j]! : 0),
                ),
            );
            const rPrev = new Float64Array(m);
            for (let i = 0; i < m; i++) {
                let ltR = 0;
                for (let j = 0; j < m; j++) ltR += Lt[j]![i]! * r[j]!;
                rPrev[i] = (obsMask[t] ? (F[i]! * vStore[t]!) / CpStore[t]! : 0) + ltR;
            }
            for (let i = 0; i < m; i++) {
                let cr = 0;
                for (let j = 0; j < m; j++) cr += CPred[t * m * m + i * m + j]! * rPrev[j]!;
                xSmooth[t * m + i] = xPred[t * m + i]! + cr;
            }
            if (t === 0) {
                const LtN: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
                for (let i = 0; i < m; i++) {
                    for (let j = 0; j < m; j++) {
                        let sum = 0;
                        for (let l = 0; l < m; l++) sum += Lt[l]![i]! * N[l]![j]!;
                        LtN[i]![j] = sum;
                    }
                }
                const NPrev: Float64Array[] = Array.from({ length: m }, (_, i) => {
                    const row = new Float64Array(m);
                    for (let j = 0; j < m; j++) {
                        let sum = 0;
                        for (let l = 0; l < m; l++) sum += LtN[i]![l]! * Lt[l]![j]!;
                        row[j] = (obsMask[t] ? (F[i]! * F[j]!) / CpStore[t]! : 0) + sum;
                    }
                    return row;
                });
                N = NPrev;
                // Compute C0Smooth = C0 - C0 * N0 * C0
                const C0N: Float64Array[] = Array.from({ length: m }, () => new Float64Array(m));
                for (let i = 0; i < m; i++) {
                    for (let j = 0; j < m; j++) {
                        let sum = 0;
                        for (let l = 0; l < m; l++) sum += CPred[i * m + l]! * N[l]![j]!;
                        C0N[i]![j] = sum;
                    }
                }
                C0Smooth = Array.from({ length: m }, (_, i) =>
                    Array.from({ length: m }, (_, j) => {
                        let sum = 0;
                        for (let l = 0; l < m; l++) sum += C0N[i]![l]! * CPred[l * m + j]!;
                        return CPred[i * m + j]! - sum;
                    }),
                );
            }
            r = rPrev;
        }
        return { xSmooth, C0Smooth };
    };

    // Pass 1 diffuse initialization matching dlmFit
    let initSum = 0;
    let initCount = 0;
    const countInit = Math.min(Math.max(1, Math.round(initWindowSteps)), n);
    for (let i = 0; i < countInit; i++) {
        if (Number.isFinite(uObs[i]!)) { initSum += uObs[i]!; initCount++; }
    }
    const meanU = initCount > 0 ? initSum / initCount : 0;
    // Reuse the primary fit's Pass-1 diffuse variance scale from fit.y so Pass 1 has identical gain weights.
    let initYSum = 0;
    let initYCount = 0;
    for (let i = 0; i < countInit; i++) {
        const yv = fit.y[i]!;
        if (Number.isFinite(yv)) { initYSum += yv; initYCount++; }
    }
    const meanY = initYCount > 0 ? initYSum / initYCount : 0;
    const c0Val = (Math.abs(meanY) * 0.5) ** 2;
    const c0 = c0Val === 0 ? 1e7 : c0Val;
    const x0Pass1 = Array.from({ length: m }, (_, i) => (i === 0 ? meanU : 0));
    const C0Pass1 = Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => (i === j ? c0 : 0)));

    const pass1 = runSmootherPass(x0Pass1, C0Pass1);
    const x0Pass2 = Array.from({ length: m }, (_, i) => pass1.xSmooth[i]!);
    const pass2 = runSmootherPass(x0Pass2, fit.initialCov);
    return pass2.xSmooth;
}

function normalizeFixedSlotVector(
    raw: number | readonly (number | null)[] | undefined,
    expectedLength: number,
    optionName: string,
    allowNegative: boolean,
): Array<number | null> | undefined {
    if (raw === undefined) return undefined;
    if (typeof raw === 'number') {
        if (!Number.isFinite(raw) || (!allowNegative && raw < 0)) {
            throw new Error(`DLM ${optionName} must be a ${allowNegative ? 'finite' : 'non-negative finite'} number.`);
        }
        return new Array<number | null>(expectedLength).fill(raw);
    }
    if (!Array.isArray(raw) || raw.length !== expectedLength) {
        throw new Error(`DLM ${optionName} list length ${Array.isArray(raw) ? raw.length : 'invalid'} does not match expected count ${expectedLength}.`);
    }
    return raw.map((entry, idx) => {
        if (entry === null) return null;
        if (typeof entry !== 'number' || !Number.isFinite(entry) || (!allowNegative && entry < 0)) {
            throw new Error(`DLM ${optionName}[${idx}] must be null or a ${allowNegative ? 'finite' : 'non-negative finite'} number.`);
        }
        return entry;
    });
}

function buildProcessStdGroups(
    m: number,
    nSeasonal: number,
    arOrder: number,
    preset: DlmSeasonalProcessGrouping,
    explicitGroups: readonly number[] | undefined,
): { groups: number[] | undefined; mode: DlmSeasonalProcessGrouping | 'custom' } {
    if (explicitGroups !== undefined) {
        if (!Array.isArray(explicitGroups) || explicitGroups.length !== m) {
            throw new Error(`DLM processStdGroups length ${Array.isArray(explicitGroups) ? explicitGroups.length : 'invalid'} does not match state dimension ${m}.`);
        }
        const groups = explicitGroups.map((g, idx) => {
            if (!Number.isInteger(g) || g < 0) {
                throw new Error(`DLM processStdGroups[${idx}] must be a non-negative integer.`);
            }
            return g;
        });
        return { groups, mode: 'custom' };
    }
    if (preset === 'free' || nSeasonal <= 1) {
        return { groups: preset === 'free' ? undefined : undefined, mode: preset };
    }
    const groups: number[] = [0, 1];
    let nextGroup = 2;
    if (preset === 'tied') {
        for (let i = 0; i < nSeasonal; i++) groups.push(nextGroup);
        nextGroup++;
    } else {
        // 'per-harmonic': tie each (cos, sin) pair (and any Nyquist singleton) into its own group.
        for (let i = 0; i < nSeasonal; i += 2) {
            groups.push(nextGroup);
            if (i + 1 < nSeasonal) groups.push(nextGroup);
            nextGroup++;
        }
    }
    for (let k = 0; k < arOrder; k++) groups.push(nextGroup++);
    return { groups, mode: preset };
}

/**
 * Fits the state-space Dynamic Linear Model (`order: 1`, configurable trigonometric seasonal harmonics, AR order,
 * process-noise grouping, and optional fixed/transferred parameters) to `series` via official `dlm-js` (`dlmMLE` / `dlmFit`).
 */
export async function fitDlmModel(series: TemporalSeries, options: DlmModelOptions = {}): Promise<DlmModelFit> {
    options.signal?.throwIfAborted();
    if (series.width !== 1) {
        throw new Error(`DLM trend analysis requires a univariate 1D time series (got width ${series.width}).`);
    }
    if (series.values.length !== series.axis.values.length) {
        throw new Error('Time series values length does not match its time axis.');
    }

    const requestedMode = options.obsNoise ?? 'auto';
    if (!isDlmObsNoiseMode(requestedMode)) {
        throw new Error(`Invalid DLM observation noise mode: ${String(requestedMode)}`);
    }
    if (options.fixedObsStd !== undefined && (!Number.isFinite(options.fixedObsStd) || options.fixedObsStd < 0)) {
        throw new Error('DLM fixedObsStd must be a non-negative finite number.');
    }
    if (requestedMode === 'fixed' && options.fixedObsStd === undefined) {
        throw new Error('DLM obsNoise="fixed" requires a finite fixedObsStd value.');
    }
    if (options.harmonics !== undefined && (!Number.isInteger(options.harmonics) || options.harmonics < 0)) {
        throw new Error(`Invalid DLM harmonics count: ${String(options.harmonics)} (expected a non-negative integer).`);
    }
    const arOrder: number = options.arOrder ?? 1;
    if (!Number.isInteger(arOrder) || arOrder < 0) {
        throw new Error(`Invalid DLM AR order: ${String(arOrder)} (expected a non-negative integer).`);
    }
    const groupingPreset: DlmSeasonalProcessGrouping = options.seasonalProcessGrouping ?? 'tied';
    if (!isDlmSeasonalProcessGrouping(groupingPreset)) {
        throw new Error(`Invalid DLM seasonalProcessGrouping: ${String(groupingPreset)}.`);
    }
    if (options.periodDays !== undefined && (!Number.isFinite(options.periodDays) || options.periodDays <= 0)) {
        throw new Error('DLM seasonal period (periodDays) must be a positive finite number.');
    }
    if (options.range !== undefined) {
        const [start, end] = options.range;
        if (!Number.isFinite(start) || !Number.isFinite(end) || start >= end) {
            throw new Error('Fit time range must have finite ordered bounds (start < end).');
        }
    }

    const calendar = normalizeCFCalendar(series.axis.calendar ?? series.attrs['cf:calendar'] ?? series.attrs.calendar) ?? 'standard';
    const calendarYearDays = cfCalendarYearDays(calendar);

    const { values: timeValues, bounds } = series.axis;
    const inRange: number[] = [];
    for (let i = 0; i < timeValues.length; i++) {
        if (options.range) {
            const [start, end] = options.range;
            const intersects = bounds ? bounds.start[i]! < end && bounds.end[i]! > start : timeValues[i]! >= start && timeValues[i]! < end;
            if (!intersects) continue;
        }
        inRange.push(i);
    }

    let firstPos = 0;
    while (firstPos < inRange.length && !Number.isFinite(series.values[inRange[firstPos]!]!)) firstPos++;
    let lastPos = inRange.length - 1;
    while (lastPos >= firstPos && !Number.isFinite(series.values[inRange[lastPos]!]!)) lastPos--;

    const trimmedIndices = firstPos <= lastPos ? inRange.slice(firstPos, lastPos + 1) : [];
    const slicedUnc = pickUncertaintyState(series.uncertainty, trimmedIndices, 1);
    const resolvedMode: 'input' | 'residuals' | 'fixed' = options.fixedObsStd !== undefined && (requestedMode === 'auto' || requestedMode === 'fixed')
        ? 'fixed'
        : requestedMode === 'auto'
            ? (slicedUnc?.characterisation === 'characterised' && slicedUnc.slots.length > 0 ? 'input' : 'residuals')
            : requestedMode;

    if (resolvedMode === 'input' && (!slicedUnc || slicedUnc.slots.length === 0)) {
        throw new Error('Input series has no declared or selected uncertainty; choose residual MLE or attach an uncertainty variable.');
    }

    let rawFiniteCount = 0;
    for (const idx of trimmedIndices) if (Number.isFinite(series.values[idx]!)) rawFiniteCount++;
    if (rawFiniteCount < 4) {
        throw new Error(`DLM trend analysis requires at least 4 finite observations (got ${rawFiniteCount}).`);
    }

    const rawAxis = sliceAxis(series.axis, trimmedIndices);
    const rawY = Float64Array.from(trimmedIndices, idx => series.values[idx]!);
    const rawBaseStepMs = medianPositiveStep(rawAxis.values);

    // Prefer exact calendar-month / calendar-year grids when aligned, otherwise expand fixed-duration query gaps.
    const calendarGrid = tryExpandCalendarGrid(rawAxis, rawY, slicedUnc, rawBaseStepMs);
    let axis: TimeAxis;
    let ySlice: Float64Array;
    let effectiveUnc: UncertaintyState | undefined;
    let cadence: DlmCadence;
    let stepsPerYear: number;
    let effectivePeriodDays: number;
    let candidateSeasonLength: number | undefined;
    let integerSteps: number[] | undefined;

    if (calendarGrid) {
        axis = calendarGrid.axis;
        ySlice = calendarGrid.values;
        effectiveUnc = calendarGrid.uncertainty;
        cadence = calendarGrid.cadence;
        integerSteps = Array.from({ length: axis.values.length }, (_, k) => k);
        const refYearDays = calendarYearDays ?? GREGORIAN_YEAR_DAYS;
        if (calendarGrid.cadence.stepUnit === 'month') {
            stepsPerYear = 12;
            effectivePeriodDays = options.periodDays ?? refYearDays;
            candidateSeasonLength = options.periodDays !== undefined ? 12 * (options.periodDays / refYearDays) : 12;
        } else {
            stepsPerYear = 1;
            effectivePeriodDays = options.periodDays ?? refYearDays;
            candidateSeasonLength = options.periodDays !== undefined ? options.periodDays / refYearDays : 1;
        }
    } else {
        const expanded = fillTrendQueryGaps(rawAxis, rawY, slicedUnc, rawBaseStepMs);
        axis = expanded.axis;
        ySlice = expanded.values;
        effectiveUnc = expanded.uncertainty;
        const baseStepMs = medianPositiveStep(axis.values);
        const t0 = axis.values[0]!;
        const tau = Array.from(axis.values, t => (t - t0) / baseStepMs);
        integerSteps = tryIntegerStepOffsets(tau);
        const isUniform = axis.values.length <= 2 || tau.every((v, i) => i === 0 || Math.abs((v - tau[i - 1]!) - 1) <= 1e-6);
        cadence = { kind: 'duration', baseStepMs, tau, isUniform };
        const rateYearDays = calendarYearDays ?? options.periodDays;
        stepsPerYear = rateYearDays !== undefined ? (rateYearDays * DAY_MS) / baseStepMs : NaN;
        const pDays = options.periodDays ?? calendarYearDays;
        effectivePeriodDays = pDays ?? NaN;
        candidateSeasonLength = pDays !== undefined ? (pDays * DAY_MS) / baseStepMs : undefined;
    }

    if (cadence.kind === 'duration' && !integerSteps && arOrder > 0) {
        throw new Error('DLM autoregressive component requires regular or integer-spaced timestamps; set AR order to 0 or aggregate to a regular step first.');
    }

    let resolvedHarmonics: number;
    if (options.harmonics === undefined) {
        if (candidateSeasonLength === undefined || candidateSeasonLength <= 2) resolvedHarmonics = 0;
        else if (candidateSeasonLength <= 4) resolvedHarmonics = 1;
        else resolvedHarmonics = 2;
    } else {
        resolvedHarmonics = options.harmonics;
        if (resolvedHarmonics > 0) {
            if (candidateSeasonLength === undefined || !Number.isFinite(candidateSeasonLength)) {
                throw new Error('Seasonal harmonics require a CF calendar with a defined year length or an explicit periodDays.');
            }
            if (resolvedHarmonics > candidateSeasonLength / 2) {
                throw new Error(
                    `Seasonal harmonics (${resolvedHarmonics}) exceed the Nyquist limit for this sampling cadence (${candidateSeasonLength.toFixed(2)} steps/cycle); reduce harmonics to 0.`,
                );
            }
        }
    }

    const seasonLength = resolvedHarmonics > 0 ? candidateSeasonLength! : NaN;
    const baseArCoefficients = Array.from({ length: arOrder }, () => BASE_AR_COEFFICIENT);
    const modelSpec: DlmModelSpec = {
        order: 1,
        ...(resolvedHarmonics > 0 ? { harmonics: resolvedHarmonics, seasonLength } : {}),
        ...(arOrder > 0 ? { arCoefficients: baseArCoefficients } : {}),
    };
    const sys = dlmGenSys(modelSpec);
    const m = sys.m;
    const nSeasonal = m - 2 - arOrder;

    const fixedProcessSlots = normalizeFixedSlotVector(options.fixedProcessStd, m, 'fixedProcessStd', false)
        ?? Array.from({ length: m }, (_, i) => (i === 0 ? 0 : null));
    const fixedArSlots = arOrder > 0
        ? normalizeFixedSlotVector(options.fixedArCoefficients, arOrder, 'fixedArCoefficients', true)
        : (options.fixedArCoefficients !== undefined
            ? (() => { throw new Error('DLM fixedArCoefficients cannot be set when arOrder is 0.'); })()
            : undefined);
    const { groups: resolvedGroups, mode: resolvedGroupingMode } = buildProcessStdGroups(
        m,
        nSeasonal,
        arOrder,
        groupingPreset,
        options.processStdGroups,
    );

    const minRequiredObs = Math.max(4, m + 1);
    if (rawFiniteCount < minRequiredObs) {
        throw new Error(`DLM model (state dimension ${m}) requires at least ${minRequiredObs} finite observations (got ${rawFiniteCount}).`);
    }

    const n = ySlice.length;
    let sumY = 0;
    let countY = 0;
    let maxAbsY = 1;
    for (let i = 0; i < n; i++) {
        const v = ySlice[i]!;
        if (!Number.isFinite(v)) continue;
        sumY += v;
        countY++;
        maxAbsY = Math.max(maxAbsY, Math.abs(v));
    }
    const meanY = sumY / Math.max(1, countY);
    let varSum = 0;
    for (let i = 0; i < n; i++) {
        const v = ySlice[i]!;
        if (!Number.isFinite(v)) continue;
        const d = v - meanY;
        varSum += d * d;
    }
    const sData = Math.sqrt(varSum / Math.max(1, countY - 1)) || Math.max(1e-6 * maxAbsY, 1e-6);
    const stdFloor = 1e-12 * maxAbsY;

    type ArMleParamSpec = NonNullable<NonNullable<DlmMleOptions['params']>['arCoefficients']>;
    const arMleSpec: ArMleParamSpec | undefined = arOrder === 0
        ? undefined
        : fixedArSlots === undefined
            ? { fit: true }
            : fixedArSlots.every(v => v !== null)
                ? { fixed: fixedArSlots as number[] }
                : { fit: true, fixed: fixedArSlots };

    await ensureArrayBackend();
    options.signal?.throwIfAborted();

    let fit: DlmFitResult;
    let deviance = NaN;
    let yUsedForFit = ySlice;
    let estimatedObsStd = NaN;
    let fixedObsStdUsed: number | undefined;
    let effectiveArCoefficients: number[] = baseArCoefficients;
    let iterations = 0;
    let hasStateUncertainty = true;
    let stateUncertaintyProvenance: 'declared' | 'selected' = 'declared';
    let stateAssumptions: Record<string, CorrelationAssumption> | undefined;
    let systematicSlots: PropagatedSystematicDlmSlot[] = [];
    let characterisation: UncertaintyCharacterisation = 'characterised';
    let neglected: readonly string[] | undefined;
    let uncharacterised: readonly string[] | undefined;

    const isUniform = cadence.kind === 'calendar' || cadence.isUniform;
    const canUseIntegerMle = integerSteps !== undefined && integerSteps[integerSteps.length - 1]! + 1 <= MAX_TREND_POINTS;

    const runOfficialDlmMleAndFit = async (
        yTarget: Float64Array,
        obsStdSpec: { readonly kind: 'estimate' } | { readonly kind: 'scalar'; readonly value: number } | { readonly kind: 'vector'; readonly values: Float64Array },
    ): Promise<void> => {
        const allProcessZero = fixedProcessSlots.every(v => v === 0);
        if (obsStdSpec.kind === 'scalar' && obsStdSpec.value <= stdFloor && allProcessZero) {
            const fixedAr = fixedArSlots?.map((v, i) => v ?? baseArCoefficients[i]!) ?? baseArCoefficients;
            effectiveArCoefficients = fixedAr;
            fit = await dlmFit(yTarget, {
                ...modelSpec,
                ...(arOrder > 0 ? { arCoefficients: fixedAr } : {}),
                obsStd: stdFloor,
                processStd: new Array<number>(m).fill(0),
                ...(isUniform ? {} : { timestamps: integerSteps ?? [...(cadence as Extract<DlmCadence, { kind: 'duration' }>).tau] }),
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            deviance = fit.deviance;
            hasStateUncertainty = false;
            return;
        }

        if (canUseIntegerMle) {
            const validIndices: number[] = [];
            for (let i = 0; i < yTarget.length; i++) if (Number.isFinite(yTarget[i]!)) validIndices.push(i);
            const mleInput = stuffIntegerTimestamps(
                validIndices.map(i => yTarget[i]!),
                validIndices.map(i => integerSteps![i]!),
                undefined,
                obsStdSpec.kind === 'vector' ? validIndices.map(i => obsStdSpec.values[i]!) : undefined,
            );
            const mleOptions: DlmMleOptions = {
                ...modelSpec,
                dtype: 'f64',
                params: {
                    ...(arMleSpec ? { arCoefficients: arMleSpec } : {}),
                    processStd: {
                        ...(resolvedGroups ? { groups: resolvedGroups } : {}),
                        fixed: fixedProcessSlots,
                    },
                    ...(obsStdSpec.kind === 'scalar'
                        ? { obsStd: { fixed: obsStdSpec.value } }
                        : obsStdSpec.kind === 'vector'
                            ? { obsStd: { fixed: mleInput.obsStdFixed! } }
                            : {}),
                },
            };
            const mle = await dlmMLE(mleInput.y, mleOptions);
            options.signal?.throwIfAborted();
            iterations = mle.iterations;
            if (obsStdSpec.kind === 'estimate') estimatedObsStd = mle.obsStd;
            effectiveArCoefficients = arOrder === 0
                ? []
                : fixedArSlots && fixedArSlots.every(v => v !== null)
                    ? (fixedArSlots as number[])
                    : (mle.arCoefficients?.length ?? 0) > 0
                        ? [...mle.arCoefficients!]
                        : fixedArSlots
                            ? fixedArSlots.map((v, i) => v ?? baseArCoefficients[i]!)
                            : baseArCoefficients;

            if (isUniform && mleInput.y.length === yTarget.length) {
                fit = mle.fit;
            } else {
                const fitObsStd: number | Float64Array = obsStdSpec.kind === 'scalar'
                    ? obsStdSpec.value
                    : obsStdSpec.kind === 'vector'
                        ? obsStdSpec.values
                        : mle.obsStd;
                fit = await dlmFit(yTarget, {
                    ...modelSpec,
                    ...(arOrder > 0 ? { arCoefficients: effectiveArCoefficients } : {}),
                    obsStd: fitObsStd,
                    processStd: mle.processStd,
                    ...(isUniform ? {} : { timestamps: integerSteps! }),
                    dtype: 'f64',
                });
                options.signal?.throwIfAborted();
            }
            deviance = Number.isFinite(fit.deviance) ? fit.deviance : mle.deviance;
            return;
        }

        // Non-integer irregular timestamps (only reachable when arOrder === 0).
        const durationCadence = cadence as Extract<DlmCadence, { kind: 'duration' }>;
        if (fixedProcessSlots.every(v => v !== null) && obsStdSpec.kind !== 'estimate') {
            const fitObsStd: number | Float64Array = obsStdSpec.kind === 'scalar' ? obsStdSpec.value : obsStdSpec.values;
            effectiveArCoefficients = [];
            fit = await dlmFit(yTarget, {
                ...modelSpec,
                obsStd: fitObsStd,
                processStd: fixedProcessSlots as number[],
                timestamps: [...durationCadence.tau],
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            deviance = fit.deviance;
            return;
        }

        const maxTau = durationCadence.tau[durationCadence.tau.length - 1]!;
        const nGrid = Math.min(MAX_TREND_POINTS, Math.max(4, Math.round(maxTau) + 1));
        const scale = (nGrid - 1) / maxTau;
        const sums = new Float64Array(nGrid);
        const counts = new Uint32Array(nGrid);
        const stdSqSums = obsStdSpec.kind === 'vector' ? new Float64Array(nGrid) : undefined;
        for (let i = 0; i < yTarget.length; i++) {
            const v = yTarget[i]!;
            if (!Number.isFinite(v)) continue;
            const idx = Math.min(nGrid - 1, Math.max(0, Math.round(durationCadence.tau[i]! * scale)));
            sums[idx]! += v;
            counts[idx]!++;
            if (stdSqSums && obsStdSpec.kind === 'vector') stdSqSums[idx]! += obsStdSpec.values[i]! * obsStdSpec.values[i]!;
        }
        const yGrid = Float64Array.from({ length: nGrid }, (_, k) => (counts[k]! > 0 ? sums[k]! / counts[k]! : NaN));
        const stdGrid = stdSqSums
            ? Float64Array.from({ length: nGrid }, (_, k) =>
                counts[k]! > 0 ? Math.max(Math.sqrt(stdSqSums[k]!) / counts[k]!, stdFloor) : MISSING_OBS_STD)
            : undefined;
        const gridSpec: DlmModelSpec = {
            order: 1,
            ...(resolvedHarmonics > 0 ? { harmonics: resolvedHarmonics, seasonLength: seasonLength * scale } : {}),
        };
        const scaledFixedProcess = fixedProcessSlots.map(v => (v === null ? null : v * Math.sqrt(scale)));
        const mle = await dlmMLE(yGrid, {
            ...gridSpec,
            dtype: 'f64',
            params: {
                processStd: {
                    ...(resolvedGroups ? { groups: resolvedGroups } : {}),
                    fixed: scaledFixedProcess,
                },
                ...(obsStdSpec.kind === 'scalar'
                    ? { obsStd: { fixed: obsStdSpec.value } }
                    : stdGrid
                        ? { obsStd: { fixed: stdGrid } }
                        : {}),
            },
        });
        options.signal?.throwIfAborted();
        iterations = mle.iterations;
        if (obsStdSpec.kind === 'estimate') estimatedObsStd = mle.obsStd;
        effectiveArCoefficients = [];
        const wUnscaled = mle.processStd.map((w, idx) => (fixedProcessSlots[idx] !== null ? fixedProcessSlots[idx]! : w / Math.sqrt(scale)));
        const fitObsStd: number | Float64Array = obsStdSpec.kind === 'scalar'
            ? obsStdSpec.value
            : obsStdSpec.kind === 'vector'
                ? obsStdSpec.values
                : Math.max(estimatedObsStd, stdFloor);
        fit = await dlmFit(yTarget, {
            ...modelSpec,
            obsStd: fitObsStd,
            processStd: wUnscaled,
            timestamps: [...durationCadence.tau],
            dtype: 'f64',
        });
        options.signal?.throwIfAborted();
        deviance = Number.isFinite(fit.deviance) ? fit.deviance : mle.deviance;
    };

    if (resolvedMode === 'fixed') {
        fixedObsStdUsed = options.fixedObsStd!;
        stateUncertaintyProvenance = 'selected';
        await runOfficialDlmMleAndFit(ySlice, { kind: 'scalar', value: fixedObsStdUsed });
    } else if (resolvedMode === 'residuals') {
        await runOfficialDlmMleAndFit(ySlice, { kind: 'estimate' });
    } else {
        const unc = effectiveUnc!;
        const systematicTimeSlots = unc.slots.filter(slot => slot.correlation.time === 'correlated');
        const obsNoiseSlots = unc.slots.filter(slot => slot.correlation.time !== 'correlated');

        const yForFit = Float64Array.from(ySlice);
        const rawObsStd = new Float64Array(n).fill(NaN);
        let hasPositiveObsSlot = false;

        if (obsNoiseSlots.length > 0) {
            for (let i = 0; i < n; i++) {
                if (!Number.isFinite(yForFit[i]!)) continue;
                let sumSq = 0;
                let missingUnc = false;
                for (const slot of obsNoiseSlots) {
                    const u = slot.values[i]!;
                    if (!Number.isFinite(u) || u < 0) { missingUnc = true; break; }
                    sumSq += u * u;
                }
                if (missingUnc || systematicTimeSlots.some(slot => !Number.isFinite(slot.values[i]!))) {
                    yForFit[i] = NaN;
                    continue;
                }
                const combined = Math.sqrt(sumSq);
                if (combined > 0) hasPositiveObsSlot = true;
                rawObsStd[i] = combined;
            }
        } else {
            for (let i = 0; i < n; i++) {
                if (!Number.isFinite(yForFit[i]!)) continue;
                if (systematicTimeSlots.some(slot => !Number.isFinite(slot.values[i]!))) {
                    yForFit[i] = NaN;
                    continue;
                }
            }
        }

        let validObsCount = 0;
        for (let i = 0; i < n; i++) if (Number.isFinite(yForFit[i]!)) validObsCount++;
        if (validObsCount < minRequiredObs) {
            throw new Error(`DLM trend with input uncertainty requires at least ${minRequiredObs} observations with finite uncertainty (got ${validObsCount}).`);
        }
        yUsedForFit = yForFit;

        if (hasPositiveObsSlot) {
            const obsStdForFit = Float64Array.from({ length: n }, (_, i) =>
                Number.isFinite(yForFit[i]!) ? Math.max(rawObsStd[i]!, stdFloor) : MISSING_OBS_STD,
            );
            await runOfficialDlmMleAndFit(yForFit, { kind: 'vector', values: obsStdForFit });

            const mergedAssumptions: Record<string, CorrelationAssumption> = {};
            let assumedTimeIndependent = false;
            for (const slot of obsNoiseSlots) {
                Object.assign(mergedAssumptions, slot.assumptions);
                if (slot.correlation.time === undefined) assumedTimeIndependent = true;
            }
            if (assumedTimeIndependent) mergedAssumptions.time = 'independent';
            if (Object.keys(mergedAssumptions).length) stateAssumptions = mergedAssumptions;
            stateUncertaintyProvenance = obsNoiseSlots.some(s => s.provenance === 'selected') ? 'selected' : 'declared';
        } else {
            // Only systematic-in-time uncertainty was declared; estimate residual scatter for Kalman filter weights.
            await runOfficialDlmMleAndFit(yForFit, { kind: 'estimate' });
        }

        const initWindowSteps = Number.isFinite(seasonLength) ? seasonLength : 12;
        systematicSlots = systematicTimeSlots.map(slot => ({
            template: slot,
            stateSigned: propagateSystematicSlotDlm(fit!, yForFit, slot, initWindowSteps),
        }));
        characterisation = unc.characterisation === 'partially_characterised' ? 'partially_characterised' : 'characterised';
        neglected = unc.neglected;
        uncharacterised = unc.uncharacterised;
    }

    const fitResult = fit!;
    const F = fitResult.F as number[];
    let rss = 0;
    let finiteObs = 0;
    let firstObsMs = Infinity;
    let lastObsMs = -Infinity;
    for (let t = 0; t < n; t++) {
        const yt = yUsedForFit[t]!;
        if (!Number.isFinite(yt)) continue;
        finiteObs++;
        const timeMs = axis.values[t]!;
        if (timeMs < firstObsMs) firstObsMs = timeMs;
        if (timeMs > lastObsMs) lastObsMs = timeMs;
        let yhatSmooth = 0;
        for (let j = 0; j < m; j++) yhatSmooth += F[j]! * fitResult.smoothed.get(t, j);
        const resid = yt - yhatSmooth;
        rss += resid * resid;
    }
    const rmse = finiteObs > 0 ? Math.sqrt(rss / finiteObs) : NaN;

    const baseAttrs: Record<string, unknown> = {};
    const rawUnit = series.attrs.units ?? series.attrs.unit;
    if (typeof rawUnit === 'string' && rawUnit.trim()) {
        baseAttrs.units = rawUnit.trim();
        baseAttrs.unit = rawUnit.trim();
    }
    copySemanticVariableAttrs(series.attrs, baseAttrs);
    if (Array.isArray(series.attrs.bbox) && series.attrs.bbox.length === 4) {
        baseAttrs.bbox = series.attrs.bbox;
    }
    if (series.attrs['viewer:annual'] === true) {
        baseAttrs['viewer:annual'] = true;
    }
    baseAttrs['cf:calendar'] = calendar;

    const fullProcessStd = Array.from(fitResult.processStd, Number);
    const arCoefficient = arOrder > 0 ? (effectiveArCoefficients[0] ?? NaN) : NaN;

    return {
        fit: fitResult,
        axis,
        cadence,
        stepsPerYear,
        calendar,
        periodDays: effectivePeriodDays,
        seasonLength,
        harmonics: resolvedHarmonics,
        arOrder,
        nSeasonal,
        obsVector: F,
        obsNoiseMode: resolvedMode,
        estimatedObsStd,
        ...(fixedObsStdUsed !== undefined ? { fixedObsStd: fixedObsStdUsed } : {}),
        seasonalProcessGrouping: resolvedGroupingMode,
        trendProcessStd: fullProcessStd[1] ?? 0,
        seasonalProcessStd: resolvedHarmonics > 0 ? (fullProcessStd[2] ?? 0) : 0,
        arProcessStd: arOrder > 0 ? (fullProcessStd[2 + nSeasonal] ?? 0) : 0,
        processStd: fullProcessStd,
        arCoefficient,
        arCoefficients: effectiveArCoefficients,
        iterations,
        deviance,
        rmse,
        fittedSpan: [firstObsMs, lastObsMs],
        baseAttrs,
        hasStateUncertainty,
        stateUncertaintyProvenance,
        ...(stateAssumptions ? { stateAssumptions } : {}),
        systematicSlots,
        characterisation,
        ...(neglected?.length ? { neglected } : {}),
        ...(uncharacterised?.length ? { uncharacterised } : {}),
    };
}

/**
 * Extracts a 1D `TemporalSeries` (`'level'`, `'slope'`, `'level+seasonal'`, or `'seasonal'`) and optional `dlmForecast`
 * continuation from an already-fitted {@link DlmModelFit}.
 */
export async function extractDlmComponent(modelFit: DlmModelFit, options: DlmExtractOptions = {}): Promise<DlmTrendResult> {
    options.signal?.throwIfAborted();
    const component: DlmTrendComponent = options.component ?? 'level';
    if (!isDlmTrendComponent(component)) {
        throw new Error(`Invalid DLM output component: ${String(component)}`);
    }
    if (component === 'seasonal' && modelFit.harmonics === 0) {
        throw new Error('DLM seasonal component requires at least 1 seasonal harmonic.');
    }
    if (component === 'slope' && !Number.isFinite(modelFit.stepsPerYear)) {
        throw new Error('DLM annual slope requires a CF calendar with a defined year length or an explicit periodDays.');
    }

    const forecastDays = options.forecastDays ?? 0;
    if (!Number.isFinite(forecastDays) || forecastDays < 0 || !Number.isInteger(forecastDays)) {
        throw new Error('DLM forecastDays must be a non-negative integer.');
    }

    const { fit, axis: fitAxis, cadence, nSeasonal, obsVector } = modelFit;
    const { n, m } = fit;

    const weights = new Float64Array(m);
    if (component === 'level') {
        weights[0] = 1;
    } else if (component === 'slope') {
        weights[1] = modelFit.stepsPerYear;
    } else if (component === 'level+seasonal') {
        weights[0] = 1;
        for (let i = 2; i < 2 + nSeasonal; i++) weights[i] = obsVector[i]!;
    } else {
        for (let i = 2; i < 2 + nSeasonal; i++) weights[i] = obsVector[i]!;
    }

    let forecastSteps = 0;
    let forecastTimestampsTau: number[] | undefined;
    let outAxis = fitAxis;

    if (forecastDays > 0) {
        const refYearDays = Number.isFinite(modelFit.periodDays) ? modelFit.periodDays : GREGORIAN_YEAR_DAYS;
        if (cadence.kind === 'calendar') {
            const rawH = cadence.stepUnit === 'month'
                ? Math.round(12 * (forecastDays / refYearDays))
                : Math.round(forecastDays / refYearDays);
            forecastSteps = Math.min(Math.max(1, rawH), Math.max(0, MAX_TREND_POINTS - n));
            if (forecastSteps > 0) {
                const total = n + forecastSteps;
                const values = new Float64Array(total);
                values.set(fitAxis.values, 0);
                const nom = fitAxis.nominalValues ? new Float64Array(total) : undefined;
                if (nom && fitAxis.nominalValues) nom.set(fitAxis.nominalValues, 0);
                const bStart = fitAxis.bounds ? new Float64Array(total) : undefined;
                const bEnd = fitAxis.bounds ? new Float64Array(total) : undefined;
                if (bStart && bEnd && fitAxis.bounds) {
                    bStart.set(fitAxis.bounds.start, 0);
                    bEnd.set(fitAxis.bounds.end, 0);
                }
                for (let k = 0; k < forecastSteps; k++) {
                    const slot = cadence.lastSlot + 1 + k;
                    const tStart = sampleTime(cadence.sampling, slot);
                    const tEnd = sampleTime(cadence.sampling, slot + 1);
                    values[n + k] = tStart;
                    if (nom) nom[n + k] = tStart;
                    if (bStart && bEnd) {
                        bStart[n + k] = tStart;
                        bEnd[n + k] = tEnd;
                    }
                }
                outAxis = {
                    ...fitAxis,
                    values,
                    nominalValues: nom,
                    bounds: bStart && bEnd ? { start: bStart, end: bEnd } : undefined,
                    cellBounds: fitAxis.cellBounds && bStart && bEnd ? { start: bStart.slice(), end: bEnd.slice() } : undefined,
                };
                createTimeAxis(outAxis.values, outAxis);
            }
        } else {
            const rawH = Math.round((forecastDays * DAY_MS) / cadence.baseStepMs);
            forecastSteps = Math.min(Math.max(1, rawH), Math.max(0, MAX_TREND_POINTS - n));
            if (forecastSteps > 0) {
                if (!cadence.isUniform) {
                    const lastTau = cadence.tau[cadence.tau.length - 1]!;
                    forecastTimestampsTau = Array.from({ length: forecastSteps }, (_, k) => lastTau + k + 1);
                }
                const total = n + forecastSteps;
                const values = new Float64Array(total);
                values.set(fitAxis.values, 0);
                const nom = fitAxis.nominalValues ? new Float64Array(total) : undefined;
                if (nom && fitAxis.nominalValues) nom.set(fitAxis.nominalValues, 0);
                const bStart = fitAxis.bounds ? new Float64Array(total) : undefined;
                const bEnd = fitAxis.bounds ? new Float64Array(total) : undefined;
                if (bStart && bEnd && fitAxis.bounds) {
                    bStart.set(fitAxis.bounds.start, 0);
                    bEnd.set(fitAxis.bounds.end, 0);
                }
                const lastVal = fitAxis.values[n - 1]!;
                const lastNom = fitAxis.nominalValues?.[n - 1] ?? lastVal;
                const lastEnd = fitAxis.bounds?.end[n - 1] ?? lastVal;
                for (let k = 0; k < forecastSteps; k++) {
                    values[n + k] = Math.round(lastVal + (k + 1) * cadence.baseStepMs);
                    if (nom) nom[n + k] = Math.round(lastNom + (k + 1) * cadence.baseStepMs);
                    if (bStart && bEnd) {
                        bStart[n + k] = Math.round(lastEnd + k * cadence.baseStepMs);
                        bEnd[n + k] = Math.round(lastEnd + (k + 1) * cadence.baseStepMs);
                    }
                }
                outAxis = {
                    ...fitAxis,
                    values,
                    nominalValues: nom,
                    bounds: bStart && bEnd ? { start: bStart, end: bEnd } : undefined,
                    cellBounds: fitAxis.cellBounds && bStart && bEnd ? { start: bStart.slice(), end: bEnd.slice() } : undefined,
                };
                createTimeAxis(outAxis.values, outAxis);
            }
        }
    }

    await ensureArrayBackend();
    options.signal?.throwIfAborted();
    const forecast = forecastSteps > 0
        ? await dlmForecast(fit, forecastSteps, {
            dtype: 'f64',
            ...(forecastTimestampsTau ? { timestamps: forecastTimestampsTau } : {}),
        })
        : undefined;
    options.signal?.throwIfAborted();

    const totalLen = n + forecastSteps;
    const outValues = new Float64Array(totalLen);
    const stateStd = new Float64Array(totalLen);

    for (let t = 0; t < n; t++) {
        let mean = 0;
        let variance = 0;
        for (let i = 0; i < m; i++) {
            const wi = weights[i]!;
            if (wi === 0) continue;
            mean += wi * fit.smoothed.get(t, i);
            for (let j = 0; j < m; j++) {
                const wj = weights[j]!;
                if (wj === 0) continue;
                variance += wi * wj * fit.smoothedCov.get(t, i, j);
            }
        }
        outValues[t] = mean;
        stateStd[t] = Math.sqrt(Math.max(0, variance));
    }

    if (forecast) {
        for (let k = 0; k < forecastSteps; k++) {
            let mean = 0;
            let variance = 0;
            for (let i = 0; i < m; i++) {
                const wi = weights[i]!;
                if (wi === 0) continue;
                mean += wi * forecast.predicted.get(k, i);
                for (let j = 0; j < m; j++) {
                    const wj = weights[j]!;
                    if (wj === 0) continue;
                    variance += wi * wj * forecast.predictedCov.get(k, i, j);
                }
            }
            outValues[n + k] = mean;
            stateStd[n + k] = Math.sqrt(Math.max(0, variance));
        }
    }

    const outSlots: UncertaintySlot[] = [];
    if (modelFit.hasStateUncertainty) {
        outSlots.push({
            effectId: `dlm:trend:${component}:state`,
            name: `dlm_${component}_std`,
            role: 'standard_error',
            values: stateStd,
            signedValues: stateStd,
            correlation: {},
            provenance: modelFit.stateUncertaintyProvenance,
            ...(modelFit.stateAssumptions ? { assumptions: { ...modelFit.stateAssumptions } } : {}),
        });
    }

    for (const sys of modelFit.systematicSlots) {
        const signedValues = new Float64Array(totalLen);
        const absValues = new Float64Array(totalLen);
        for (let t = 0; t < n; t++) {
            let sVal = 0;
            for (let i = 0; i < m; i++) sVal += weights[i]! * sys.stateSigned[t * m + i]!;
            signedValues[t] = sVal;
            absValues[t] = Math.abs(sVal);
        }
        if (forecastSteps > 0) {
            let xPred = Float64Array.from({ length: m }, (_, i) => sys.stateSigned[(n - 1) * m + i]!);
            for (let k = 0; k < forecastSteps; k++) {
                const xNext = new Float64Array(m);
                for (let i = 0; i < m; i++) {
                    let sum = 0;
                    for (let j = 0; j < m; j++) sum += fit.G[i]![j]! * xPred[j]!;
                    xNext[i] = sum;
                }
                xPred = xNext;
                let sVal = 0;
                for (let i = 0; i < m; i++) sVal += weights[i]! * xPred[i]!;
                signedValues[n + k] = sVal;
                absValues[n + k] = Math.abs(sVal);
            }
        }
        outSlots.push({
            effectId: sys.template.effectId,
            name: sys.template.name,
            role: 'systematic',
            values: absValues,
            signedValues,
            correlation: { time: 'correlated' },
            provenance: sys.template.provenance,
            ...(sys.template.assumptions ? { assumptions: { ...sys.template.assumptions } } : {}),
        });
    }
    if (outSlots.length === 0) {
        const zero = new Float64Array(totalLen);
        outSlots.push({
            effectId: `dlm:trend:${component}:exact`,
            name: `dlm_${component}_std`,
            role: 'standard_error',
            values: zero,
            signedValues: zero,
            correlation: {},
            provenance: 'declared',
        });
    }

    const attrs: Record<string, unknown> = { ...modelFit.baseAttrs };
    if (component === 'slope' || component === 'seasonal') {
        delete attrs['cf:standard_name'];
        delete attrs.standard_name;
        delete attrs['sem:concepts'];
    }
    if (component === 'slope') {
        const slopeUnit = deriveSlopeUnit(attrs.units ?? attrs.unit);
        if (slopeUnit) {
            attrs.units = slopeUnit;
            attrs.unit = slopeUnit;
        } else {
            delete attrs.units;
            delete attrs.unit;
        }
    }

    const summary: DlmTrendFitSummary = {
        kind: 'dlm-trend',
        component,
        nobs: modelFit.fit.nobs,
        stateDim: m,
        harmonics: modelFit.harmonics,
        arOrder: modelFit.arOrder,
        calendar: modelFit.calendar,
        periodDays: modelFit.periodDays,
        seasonLength: modelFit.seasonLength,
        obsNoiseMode: modelFit.obsNoiseMode,
        estimatedObsStd: modelFit.estimatedObsStd,
        ...(modelFit.fixedObsStd !== undefined ? { fixedObsStd: modelFit.fixedObsStd } : {}),
        seasonalProcessGrouping: modelFit.seasonalProcessGrouping,
        trendProcessStd: modelFit.trendProcessStd,
        seasonalProcessStd: modelFit.seasonalProcessStd,
        arProcessStd: modelFit.arProcessStd,
        processStd: modelFit.processStd,
        arCoefficient: modelFit.arCoefficient,
        arCoefficients: modelFit.arCoefficients,
        iterations: modelFit.iterations,
        deviance: modelFit.deviance,
        rmse: modelFit.rmse,
        forecastSteps,
        fittedSpan: modelFit.fittedSpan,
    };
    attrs['dlm:summary'] = summary;
    if (forecastSteps > 0) attrs['dlm:forecastSteps'] = forecastSteps;

    return {
        series: {
            axis: outAxis,
            values: outValues,
            width: 1,
            attrs,
            uncertainty: {
                characterisation: modelFit.characterisation,
                slots: outSlots,
                ...(modelFit.neglected?.length ? { neglected: [...modelFit.neglected] } : {}),
                ...(modelFit.uncharacterised?.length ? { uncharacterised: [...modelFit.uncharacterised] } : {}),
            },
        },
        summary,
    };
}

/**
 * Fits a univariate Dynamic Linear Model (`dlm-js`) to `series` and returns the requested smoothed state component
 * (`'level'`, `'slope'`, `'level+seasonal'`, or `'seasonal'`) together with its 1-sigma uncertainty and optional forecast.
 */
export async function fitDlmTrend(series: TemporalSeries, options: DlmTrendOptions = {}): Promise<DlmTrendResult> {
    const modelFit = await fitDlmModel(series, options);
    return extractDlmComponent(modelFit, options);
}

/**
 * Initializes the shared `jax-js-nonconsuming` WASM backend ahead of time (for example inside a Web Worker while
 * upstream Zarr/NetCDF slices are still downloading) without altering `dlm-js`'s algorithms.
 */
export async function warmupDlmKernels(_options?: {
    readonly operation?: 'linear-trend' | 'dlm-trend';
    readonly harmonics?: number;
    readonly arOrder?: number;
    readonly obsNoise?: DlmObsNoiseMode;
}): Promise<void> {
    await ensureArrayBackend();
}


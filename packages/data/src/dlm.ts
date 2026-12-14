/**
 * Univariate 1D time-series trend analysis powered by `dlm-js` on the shared `jax-js-nonconsuming` WASM backend.
 *
 * Kept in a dedicated `@observatory/data/dlm` subpath so applications that do not register DLM trend operations
 * never load or bundle `dlm-js`.
 *
 * @module
 */
import {
    DType, jit, lax, numpy as np, tree,
} from '@hamk-uas/jax-js-nonconsuming';
import {
    dlmFit, dlmForecast, dlmGenSys, dlmGenSysTV, dlmMLE,
    type DlmFitResult, type DlmModelSpec,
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

/** Milliseconds in a mean Gregorian calendar year (365.2425 days, CF `standard` / `gregorian` / `proleptic_gregorian`). */
export const MS_PER_GREGORIAN_YEAR = GREGORIAN_YEAR_DAYS * DAY_MS;

/** Milliseconds in a Julian year (365.25 days, CF `julian`). */
export const MS_PER_JULIAN_YEAR = JULIAN_YEAR_DAYS * DAY_MS;

/** Upper bound on total timeline length after inserting `NaN` smoother query points across omitted intervals/gaps. */
const MAX_TREND_POINTS = 50_000;

/**
 * How observation noise (`obsStd`) is supplied to DLM trend fitting:
 * - `'auto'`: uses declared/selected input uncertainties when `characterisation === 'characterised'`, else estimates
 *   constant observation noise from residuals via maximum likelihood (`dlmMLE`).
 * - `'input'`: uses the input series's declared/selected uncertainty slots (failing explicitly when absent).
 * - `'residuals'`: estimates scalar observation noise from residuals via maximum likelihood regardless of input slots.
 */
export type DlmObsNoiseMode = 'auto' | 'input' | 'residuals';

export function isDlmObsNoiseMode(value: unknown): value is DlmObsNoiseMode {
    return value === 'auto' || value === 'input' || value === 'residuals';
}

/** State trajectory to extract from a fitted DLM model. */
export type DlmTrendComponent = 'level' | 'slope' | 'level+seasonal' | 'seasonal';

export function isDlmTrendComponent(value: unknown): value is DlmTrendComponent {
    return value === 'level' || value === 'slope' || value === 'level+seasonal' || value === 'seasonal';
}

export interface LinearTrendOptions {
    /** Optional half-open fit window `[startMs, endMs)` in UTC milliseconds; omitted fits the full series. */
    readonly range?: ComputationRange;
    /** Observation noise source (`'auto'` by default). */
    readonly obsNoise?: DlmObsNoiseMode;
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
    readonly obsNoiseMode: 'input' | 'residuals';
    /** Maximum-likelihood observation standard deviation when `obsNoiseMode === 'residuals'`, else `NaN`. */
    readonly estimatedObsStd: number;
    /** Fitted linear slope in `<series unit> / year`. */
    readonly slopePerYear: number;
    /** 1-sigma standard uncertainty of `slopePerYear` in `<series unit> / year`. */
    readonly slopePerYearStd: number;
    /** Kalman `-2 * log L` deviance reported by `dlm-js`. */
    readonly deviance: number;
    /** Root-mean-square residual around the fitted trend line over observed points. */
    readonly rmse: number;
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
    /** Number of trigonometric seasonal harmonics (`0`, `1`, or `2`; default `2`, reduced automatically when Nyquist-limited). */
    readonly harmonics?: 0 | 1 | 2;
    /** Autoregressive order (`0` or `1`; default `1` matching CARDS D-3). */
    readonly arOrder?: 0 | 1;
    /** Observation noise source (`'auto'` by default). */
    readonly obsNoise?: DlmObsNoiseMode;
    /** Optional override for the fundamental seasonal period in days (auto-derived from the CF calendar when omitted). */
    readonly periodDays?: number;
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
    /** Effective number of trigonometric seasonal harmonics (`0`, `1`, or `2`). */
    readonly harmonics: 0 | 1 | 2;
    /** Effective autoregressive order (`0` or `1`). */
    readonly arOrder: 0 | 1;
    /** Resolved CF calendar of the input time coordinate. */
    readonly calendar: CFCalendar;
    /** Fundamental seasonal cycle length in days (`NaN` when `harmonics === 0` and `calendar === 'none'`). */
    readonly periodDays: number;
    /** Seasonal cycle length in model time steps (`NaN` when `harmonics === 0`). */
    readonly seasonLength: number;
    /** Resolved observation-noise mode (`'input'` or `'residuals'`). */
    readonly obsNoiseMode: 'input' | 'residuals';
    /** Estimated scalar observation standard deviation when `obsNoiseMode === 'residuals'` (or fallback), else `NaN`. */
    readonly estimatedObsStd: number;
    /** Fitted slope random-walk standard deviation (`w[1]`, per model step). */
    readonly trendProcessStd: number;
    /** Fitted tied seasonal harmonic process standard deviation (`w[2]`, per model step, or `0` when `harmonics === 0`). */
    readonly seasonalProcessStd: number;
    /** Fitted AR innovation standard deviation (per model step, or `0` when `arOrder === 0`). */
    readonly arProcessStd: number;
    /** Fitted AR(1) coefficient (`NaN` when `arOrder === 0`). */
    readonly arCoefficient: number;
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

/**
 * Full 53-bit IEEE-754 `float64` elementwise division inside WASM `jit`.
 *
 * `jax-js` lowers `np.divide(a, b)` on WASM using a float32-precision initial reciprocal (`~3e-8` relative error);
 * one Newton-Raphson step `r1 = r0 * (2 - b * r0)` squares that relative error to `~1e-15`, restoring full `float64`
 * precision using only exact `multiply` and `subtract` primitives.
 */
function exactDivF64(num: np.Array, den: np.Array, two: np.Array): np.Array {
    const r0 = np.reciprocal(den);
    const br0 = np.multiply(den, r0);
    const corr = np.subtract(two, br0);
    br0.dispose();
    const r1 = np.multiply(r0, corr);
    r0.dispose();
    corr.dispose();
    const out = np.multiply(num, r1);
    r1.dispose();
    return out;
}

type OlsKernelResult = {
    intercept: np.Array;
    slope: np.Array;
    rss: np.Array;
    stt: np.Array;
    nobs: np.Array;
};

let _olsPolyKernel: ReturnType<typeof jit<(
    tau: np.Array,
    y: np.Array,
    zero: np.Array,
    one: np.Array,
    two: np.Array,
) => OlsKernelResult>> | undefined;

function getOlsPolyKernel() {
    _olsPolyKernel ??= jit((tau: np.Array, y: np.Array, zero: np.Array, one: np.Array, two: np.Array): OlsKernelResult => {
        const isNan = np.isnan(y);
        const mask = np.where(isNan, zero, one);
        const ySafe = np.where(isNan, zero, y);
        isNan.dispose();

        const nobs = np.sum(mask);
        const tauMasked = np.multiply(mask, tau);
        const sumT = np.sum(tauMasked);
        tauMasked.dispose();
        const sumY = np.sum(ySafe);
        const meanT = exactDivF64(sumT, nobs, two);
        const meanY = exactDivF64(sumY, nobs, two);
        sumT.dispose();
        sumY.dispose();

        const dtRaw = np.subtract(tau, meanT);
        const dt = np.multiply(mask, dtRaw);
        dtRaw.dispose();
        const dyRaw = np.subtract(ySafe, meanY);
        const dy = np.multiply(mask, dyRaw);
        dyRaw.dispose();

        const dt2 = np.multiply(dt, dt);
        const stt = np.sum(dt2);
        dt2.dispose();
        const dtdy = np.multiply(dt, dy);
        dt.dispose();
        dy.dispose();
        const sty = np.sum(dtdy);
        dtdy.dispose();

        const slope = exactDivF64(sty, stt, two);
        sty.dispose();
        const slopeMeanT = np.multiply(slope, meanT);
        meanT.dispose();
        const intercept = np.subtract(meanY, slopeMeanT);
        meanY.dispose();
        slopeMeanT.dispose();

        const slopeTau = np.multiply(slope, tau);
        const yhat = np.add(intercept, slopeTau);
        slopeTau.dispose();
        const residRaw = np.subtract(ySafe, yhat);
        ySafe.dispose();
        yhat.dispose();
        const resid = np.multiply(mask, residRaw);
        mask.dispose();
        residRaw.dispose();
        const resid2 = np.multiply(resid, resid);
        resid.dispose();
        const rss = np.sum(resid2);
        resid2.dispose();

        return { intercept, slope, rss, stt, nobs };
    }, { dynamic_axes: { 0: 'T' } });
    return _olsPolyKernel;
}

/** Ordinary least-squares fit on finite `(tau, y)` pairs on the WASM backend (`float64`), returning intercept at `tau = 0`, slope, and REML std `sqrt(RSS / (nobs - 2))`. */
async function olsEstimate(tau: readonly number[], y: Float64Array): Promise<{ intercept: number; slope: number; rss: number; remlStd: number; nobs: number }> {
    const tauArr = np.array(Float64Array.from(tau), { dtype: DType.Float64 });
    const yArr = np.array(Float64Array.from(y), { dtype: DType.Float64 });
    const zero = np.array(0, { dtype: DType.Float64 });
    const one = np.array(1, { dtype: DType.Float64 });
    const two = np.array(2, { dtype: DType.Float64 });
    let res: OlsKernelResult | undefined;
    try {
        const out = getOlsPolyKernel()(tauArr, yArr, zero, one, two);
        res = out;
        const [interceptData, slopeData, rssData, sttData, nobsData] = await Promise.all([
            out.intercept.data(),
            out.slope.data(),
            out.rss.data(),
            out.stt.data(),
            out.nobs.data(),
        ]);
        const stt = sttData[0]!;
        if (!(stt > 0)) throw new Error('Linear trend requires observations at two or more distinct timestamps.');
        const intercept = interceptData[0]!;
        const slope = slopeData[0]!;
        const rss = rssData[0]!;
        const nobs = Math.round(nobsData[0]!);
        const remlStd = nobs > 2 ? Math.sqrt(Math.max(0, rss / (nobs - 2))) : 0;
        return { intercept, slope, rss, remlStd, nobs };
    } finally {
        if (res) tree.dispose(res);
        tauArr.dispose();
        yArr.dispose();
        zero.dispose();
        one.dispose();
        two.dispose();
    }
}

type WlsSysKernelResult = {
    values: np.Array;
    signedValues: np.Array;
    deltaSlope: np.Array;
};

let _wlsSysPolyKernel: ReturnType<typeof jit<(
    tau: np.Array,
    yFit: np.Array,
    obsStd: np.Array,
    uSigned: np.Array,
    zero: np.Array,
    one: np.Array,
    two: np.Array,
) => WlsSysKernelResult>> | undefined;

function getWlsSysPolyKernel() {
    _wlsSysPolyKernel ??= jit((
        tau: np.Array,
        yFit: np.Array,
        obsStd: np.Array,
        uSigned: np.Array,
        zero: np.Array,
        one: np.Array,
        two: np.Array,
    ): WlsSysKernelResult => {
        const yNan = np.isnan(yFit);
        const wMask = np.where(yNan, zero, one);
        yNan.dispose();

        const obsNan = np.isnan(obsStd);
        const sSafe = np.where(obsNan, one, obsStd);
        obsNan.dispose();
        const s2 = np.multiply(sSafe, sSafe);
        sSafe.dispose();
        const invS2 = exactDivF64(one, s2, two);
        s2.dispose();
        const w = np.multiply(wMask, invS2);
        wMask.dispose();
        invS2.dispose();

        const sumW = np.sum(w);
        const wTau = np.multiply(w, tau);
        const sumWTau = np.sum(wTau);
        wTau.dispose();
        const meanTau = exactDivF64(sumWTau, sumW, two);
        sumWTau.dispose();

        const dt = np.subtract(tau, meanTau);
        const dt2 = np.multiply(dt, dt);
        const wDt2 = np.multiply(w, dt2);
        dt2.dispose();
        const stt = np.sum(wDt2);
        wDt2.dispose();

        const uNan = np.isnan(uSigned);
        const uSafe = np.where(uNan, zero, uSigned);
        uNan.dispose();
        const wU = np.multiply(w, uSafe);
        w.dispose();
        uSafe.dispose();
        const sumWU = np.sum(wU);
        const deltaMean = exactDivF64(sumWU, sumW, two);
        sumWU.dispose();
        sumW.dispose();

        const wDtU = np.multiply(wU, dt);
        wU.dispose();
        const sumWDtU = np.sum(wDtU);
        wDtU.dispose();
        const hasStt = np.greater(stt, zero);
        const sttSafe = np.where(hasStt, stt, one);
        stt.dispose();
        const rawDeltaSlope = exactDivF64(sumWDtU, sttSafe, two);
        sumWDtU.dispose();
        sttSafe.dispose();
        const deltaSlope = np.where(hasStt, rawDeltaSlope, zero);
        hasStt.dispose();
        rawDeltaSlope.dispose();

        const slopeTerm = np.multiply(dt, deltaSlope);
        dt.dispose();
        meanTau.dispose();
        const signedValues = np.add(deltaMean, slopeTerm);
        deltaMean.dispose();
        slopeTerm.dispose();
        const values = np.abs(signedValues);

        return { values, signedValues, deltaSlope };
    }, { dynamic_axes: { 0: 'T' } });
    return _wlsSysPolyKernel;
}

/**
 * Propagates a 100%-correlated-in-time (`systematic`) uncertainty slot analytically through weighted linear regression
 * `y_k = mu_0 + beta * tau_k` on the WASM backend (`float64`), preserving sign inversions and exact constant-offset
 * invariance (`sum_j d(mu_t)/d(y_j) = 1`).
 */
async function propagateSystematicSlotLinear(
    slot: UncertaintySlot,
    tau: readonly number[],
    yFit: Float64Array,
    obsStd: Float64Array,
): Promise<{ slot: UncertaintySlot; slopeTauSignedStd: number }> {
    const srcSigned = slot.signedValues ?? slot.values;
    const tauArr = np.array(Float64Array.from(tau), { dtype: DType.Float64 });
    const yFitArr = np.array(Float64Array.from(yFit), { dtype: DType.Float64 });
    const obsStdArr = np.array(Float64Array.from(obsStd), { dtype: DType.Float64 });
    const uArr = np.array(Float64Array.from(srcSigned), { dtype: DType.Float64 });
    const zero = np.array(0, { dtype: DType.Float64 });
    const one = np.array(1, { dtype: DType.Float64 });
    const two = np.array(2, { dtype: DType.Float64 });
    let res: WlsSysKernelResult | undefined;
    try {
        const out = getWlsSysPolyKernel()(tauArr, yFitArr, obsStdArr, uArr, zero, one, two);
        res = out;
        const [valBuf, signedBuf, slopeBuf] = await Promise.all([
            out.values.data(),
            out.signedValues.data(),
            out.deltaSlope.data(),
        ]);
        const values = Float64Array.from(valBuf);
        const signedValues = Float64Array.from(signedBuf);
        const deltaSlope = slopeBuf[0]!;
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
    } finally {
        if (res) tree.dispose(res);
        tauArr.dispose();
        yFitArr.dispose();
        obsStdArr.dispose();
        uArr.dispose();
        zero.dispose();
        one.dispose();
        two.dispose();
    }
}

/**
 * Fits a univariate linear trend (`order: 1`, `processStd: [0, 0]`) to `series` using `dlm-js` (`dlmFit` / `dlmMLE`),
 * returning the smoothed trend level and its 1-sigma uncertainty together on a `TemporalSeries`.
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
    const resolvedMode: 'input' | 'residuals' = requestedMode === 'auto'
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
    const isUniform = n <= 2 || tau.every((v, i) => i === 0 || Math.abs((v - tau[i - 1]!) - 1) <= 1e-7);
    const calendar = normalizeCFCalendar(series.axis.calendar ?? series.attrs['cf:calendar'] ?? series.attrs.calendar) ?? 'standard';
    const yearDays = cfCalendarYearDays(calendar) ?? GREGORIAN_YEAR_DAYS;
    const yearScale = (yearDays * DAY_MS) / baseStepMs;

    await ensureArrayBackend();
    options.signal?.throwIfAborted();

    let fit: DlmFitResult;
    let estimatedObsStd = NaN;
    let outUncertainty: UncertaintyState;
    let slopePerYear: number;
    let slopePerYearStd: number;
    let nobsUsed: number;
    let firstObsMs = axis.values[0]!;
    let lastObsMs = axis.values[n - 1]!;

    if (resolvedMode === 'residuals') {
        const ols = await olsEstimate(tau, ySlice);
        options.signal?.throwIfAborted();
        let maxAbsY = 1;
        for (let i = 0; i < n; i++) if (Number.isFinite(ySlice[i]!)) maxAbsY = Math.max(maxAbsY, Math.abs(ySlice[i]!));
        const noiselessFloor = 1e-12 * maxAbsY;

        if (ols.remlStd <= noiselessFloor) {
            fit = await dlmFit(ySlice, {
                order: 1,
                processStd: [0, 0],
                obsStd: noiselessFloor,
                ...(isUniform ? {} : { timestamps: tau }),
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            estimatedObsStd = 0;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = 0;
            nobsUsed = ols.nobs;
            const zeroStd = new Float64Array(n);
            outUncertainty = {
                characterisation: 'characterised',
                slots: [{
                    effectId: 'dlm:linear-trend:state',
                    name: 'trend_std',
                    role: 'standard_error',
                    values: zeroStd,
                    signedValues: zeroStd,
                    correlation: {},
                    provenance: 'declared',
                }],
            };
        } else if (isUniform) {
            const mle = await dlmMLE(ySlice, {
                order: 1,
                params: {
                    obsStd: { init: ols.remlStd },
                    processStd: { fixed: [0, 0] },
                },
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            fit = mle.fit;
            estimatedObsStd = mle.obsStd;
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = fit.smoothedStd.get(0, 1) * yearScale;
            nobsUsed = fit.nobs;
            const levelStd = Float64Array.from(fit.smoothedStd.series(0));
            outUncertainty = {
                characterisation: 'characterised',
                slots: [{
                    effectId: 'dlm:linear-trend:state',
                    name: 'trend_std',
                    role: 'standard_error',
                    values: levelStd,
                    signedValues: levelStd,
                    correlation: {},
                    provenance: 'declared',
                }],
            };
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
            slopePerYear = fit.smoothed.get(0, 1) * yearScale;
            slopePerYearStd = fit.smoothedStd.get(0, 1) * yearScale;
            nobsUsed = fit.nobs;
            const levelStd = Float64Array.from(fit.smoothedStd.series(0));
            outUncertainty = {
                characterisation: 'characterised',
                slots: [{
                    effectId: 'dlm:linear-trend:state',
                    name: 'trend_std',
                    role: 'standard_error',
                    values: levelStd,
                    signedValues: levelStd,
                    correlation: {},
                    provenance: 'declared',
                }],
            };
        }
    } else {
        // Declared / selected input uncertainty mode.
        const unc = effectiveUnc!;
        const systematicTimeSlots = unc.slots.filter(slot => slot.correlation.time === 'correlated');
        const obsNoiseSlots = unc.slots.filter(slot => slot.correlation.time !== 'correlated');

        const yForFit = Float64Array.from(ySlice);
        let maxAbsY = 1;
        for (let i = 0; i < n; i++) if (Number.isFinite(yForFit[i]!)) maxAbsY = Math.max(maxAbsY, Math.abs(yForFit[i]!));
        const stdFloor = 1e-12 * maxAbsY;

        const rawObsStd = new Float64Array(n).fill(NaN);
        const validStds: number[] = [];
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
                validStds.push(Math.max(combined, stdFloor));
            }
            if (!anyPositive) allZeroObsNoise = true;
        } else {
            for (let i = 0; i < n; i++) {
                if (!Number.isFinite(yForFit[i]!)) continue;
                if (systematicTimeSlots.some(slot => !Number.isFinite(slot.values[i]!))) {
                    yForFit[i] = NaN;
                    continue;
                }
                rawObsStd[i] = 1;
                validStds.push(1);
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

        validStds.sort((a, b) => a - b);
        const fillStd = validStds[validStds.length >> 1] ?? 1;
        const obsStdForFit = Float64Array.from({ length: n }, (_, i) =>
            Number.isFinite(yForFit[i]!) ? Math.max(rawObsStd[i]!, stdFloor) : fillStd,
        );

        fit = await dlmFit(yForFit, {
            order: 1,
            processStd: [0, 0],
            obsStd: obsStdForFit,
            ...(isUniform ? {} : { timestamps: tau }),
            dtype: 'f64',
        });
        options.signal?.throwIfAborted();
        nobsUsed = fit.nobs;
        slopePerYear = fit.smoothed.get(0, 1) * yearScale;

        const outSlots: UncertaintySlot[] = [];
        let slopeVarTau = 0;

        if (!allZeroObsNoise && obsNoiseSlots.length > 0) {
            const levelStd = Float64Array.from(fit.smoothedStd.series(0));
            const fitSlopeStd = fit.smoothedStd.get(0, 1);
            slopeVarTau += fitSlopeStd * fitSlopeStd;

            const mergedAssumptions: Record<string, CorrelationAssumption> = {};
            let assumedTimeIndependent = false;
            for (const slot of obsNoiseSlots) {
                Object.assign(mergedAssumptions, slot.assumptions);
                if (slot.correlation.time === undefined) assumedTimeIndependent = true;
            }
            if (assumedTimeIndependent) mergedAssumptions.time = 'independent';

            outSlots.push({
                effectId: `dlm:linear-trend:obs(${obsNoiseSlots.map(s => s.effectId).sort().join('+')})`,
                name: 'trend_obs_std',
                role: 'standard_error',
                values: levelStd,
                signedValues: levelStd,
                correlation: {},
                provenance: obsNoiseSlots.some(s => s.provenance === 'selected') ? 'selected' : 'declared',
                ...(Object.keys(mergedAssumptions).length ? { assumptions: mergedAssumptions } : {}),
            });
        }

        for (const sysSlot of systematicTimeSlots) {
            const propagated = await propagateSystematicSlotLinear(sysSlot, tau, yForFit, obsStdForFit);
            options.signal?.throwIfAborted();
            outSlots.push(propagated.slot);
            slopeVarTau += propagated.slopeTauSignedStd * propagated.slopeTauSignedStd;
        }

        if (outSlots.length === 0) {
            const zero = new Float64Array(n);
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

        slopePerYearStd = Math.sqrt(slopeVarTau) * yearScale;
        const characterisation: UncertaintyCharacterisation = unc.characterisation === 'partially_characterised'
            ? 'partially_characterised'
            : 'characterised';
        outUncertainty = {
            characterisation,
            slots: outSlots,
            ...(unc.neglected?.length ? { neglected: [...unc.neglected] } : {}),
            ...(unc.uncharacterised?.length ? { uncharacterised: [...unc.uncharacterised] } : {}),
        };
    }

    const levelValues = Float64Array.from(fit.smoothed.series(0));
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
    if (resolvedMode === 'residuals') {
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
        slopePerYear,
        slopePerYearStd,
        deviance: fit.deviance,
        rmse,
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

    return {
        series: {
            axis,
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
    readonly harmonics: 0 | 1 | 2;
    readonly arOrder: 0 | 1;
    readonly nSeasonal: number;
    readonly obsVector: readonly number[];
    readonly obsNoiseMode: 'input' | 'residuals';
    readonly estimatedObsStd: number;
    readonly trendProcessStd: number;
    readonly seasonalProcessStd: number;
    readonly arProcessStd: number;
    readonly arCoefficient: number;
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

function scalarsFrom1D(vals: ArrayLike<number>): np.Array[] {
    return Array.from({ length: vals.length }, (_, i) => np.array(Number(vals[i]), { dtype: DType.Float64 }));
}

function scalarsFrom2D(mat: readonly (readonly number[])[]): np.Array[] {
    const out: np.Array[] = [];
    for (const row of mat) {
        for (const v of row) out.push(np.array(Number(v), { dtype: DType.Float64 }));
    }
    return out;
}

function disposeScalars(arrs: readonly np.Array[]): void {
    for (const a of arrs) a.dispose();
}

function stackToShape(scalars: readonly np.Array[], shape: number[]): np.Array {
    const flat = np.stack(scalars as np.Array[]);
    const out = np.reshape(flat, shape);
    flat.dispose();
    return out;
}

type DlmSysScalarArgs = {
    F_sc: np.Array[];
    x0Pass1_sc: np.Array[];
    C0Pass1_sc: np.Array[];
    C0Pass2_sc: np.Array[];
    zero: np.Array;
    one: np.Array;
    two: np.Array;
    half: np.Array;
    eye_sc: np.Array[];
    zerosM_sc: np.Array[];
};

type DlmSysTwoPassFn = ReturnType<typeof jit<(
    u_arr: np.Array,
    V2_arr: np.Array,
    G_scan: np.Array,
    W_scan: np.Array,
    sc: DlmSysScalarArgs,
) => np.Array>>;

const _dlmSysTwoPassCache = new Map<number, DlmSysTwoPassFn>();

function getDlmSysTwoPassKernel(m: number): DlmSysTwoPassFn {
    let fn = _dlmSysTwoPassCache.get(m);
    if (!fn) {
        type FwdCarry = { x: np.Array; C: np.Array };
        type FwdOut1 = { K: np.Array; v: np.Array; Cp: np.Array; Gt: np.Array; mask: np.Array };
        type FwdOut2 = { x_pred: np.Array; C_pred: np.Array; K: np.Array; v: np.Array; Cp: np.Array; Gt: np.Array; mask: np.Array };

        fn = jit((
            u_arr: np.Array,
            V2_arr: np.Array,
            G_scan: np.Array,
            W_scan: np.Array,
            sc: DlmSysScalarArgs,
        ): np.Array => {
            const F_row = stackToShape(sc.F_sc, [1, m]);
            const F_col = np.transpose(F_row);
            const x0Pass1 = stackToShape(sc.x0Pass1_sc, [m, 1]);
            const C0Pass1 = stackToShape(sc.C0Pass1_sc, [m, m]);
            const C0Pass2 = stackToShape(sc.C0Pass2_sc, [m, m]);
            const r0 = stackToShape(sc.zerosM_sc, [m, 1]);
            const I_eye = stackToShape(sc.eye_sc, [m, m]);
            const zero_11 = np.reshape(sc.zero, [1, 1]);
            const one_11 = np.reshape(sc.one, [1, 1]);
            const two_11 = np.reshape(sc.two, [1, 1]);
            const half = sc.half;

            const stepForward = (
                carry: FwdCarry,
                inp: { y: np.Array; V2: np.Array; Gt: np.Array; Wt: np.Array },
            ): { next: FwdCarry; K: np.Array; v: np.Array; Cp: np.Array } => {
                const { x: xi, C: Ci } = carry;
                const { y: yi, V2: V2i, Gt, Wt } = inp;
                const isNan = np.isnan(yi);
                const mask_t = np.where(isNan, zero_11, one_11);
                const ySafe = np.where(isNan, zero_11, yi);
                isNan.dispose();

                const Fx = np.matmul(F_row, xi);
                const vRaw = np.subtract(ySafe, Fx);
                ySafe.dispose();
                Fx.dispose();
                const v = np.multiply(mask_t, vRaw);
                vRaw.dispose();

                const CFt = np.matmul(Ci, F_col);
                const FCFt = np.matmul(F_row, CFt);
                const Cp = np.add(FCFt, V2i);
                FCFt.dispose();

                const KfRaw = exactDivF64(CFt, Cp, two_11);
                CFt.dispose();
                const Kf = np.multiply(mask_t, KfRaw);
                KfRaw.dispose();
                mask_t.dispose();

                const KfV = np.matmul(Kf, v);
                const xFilt = np.add(xi, KfV);
                KfV.dispose();

                const K = np.matmul(Gt, Kf);
                const KfF = np.matmul(Kf, F_row);
                const IminusKF = np.subtract(I_eye, KfF);
                KfF.dispose();
                const IminusKFC = np.einsum('ij,jk,lk->il', IminusKF, Ci, IminusKF);
                IminusKF.dispose();
                const KfT = np.transpose(Kf);
                const KfKfT = np.matmul(Kf, KfT);
                Kf.dispose();
                KfT.dispose();
                const KV2Kt = np.multiply(V2i, KfKfT);
                KfKfT.dispose();
                const CFilt = np.add(IminusKFC, KV2Kt);
                IminusKFC.dispose();
                KV2Kt.dispose();

                const xNext = np.matmul(Gt, xFilt);
                xFilt.dispose();
                const GCFiltGt = np.einsum('ij,jk,lk->il', Gt, CFilt, Gt);
                CFilt.dispose();
                const CNextRaw = np.add(GCFiltGt, Wt);
                GCFiltGt.dispose();
                const CNextT = np.transpose(CNextRaw);
                const CNextSum = np.add(CNextRaw, CNextT);
                CNextRaw.dispose();
                CNextT.dispose();
                const CNext = np.multiply(half, CNextSum);
                CNextSum.dispose();

                return { next: { x: xNext, C: CNext }, K, v, Cp };
            };

            // ── Pass 1: diffuse prior -> smoothed initial state x0Pass2 ──
            const [fwdCarry1, fwd1] = lax.scan(
                (carry: FwdCarry, inp: { y: np.Array; V2: np.Array; Gt: np.Array; Wt: np.Array }): [FwdCarry, FwdOut1] => {
                    const s = stepForward(carry, inp);
                    const isNan = np.isnan(inp.y);
                    const mask_t = np.where(isNan, zero_11, one_11);
                    isNan.dispose();
                    return [s.next, { K: s.K, v: s.v, Cp: s.Cp, Gt: inp.Gt, mask: mask_t }];
                },
                { x: x0Pass1, C: C0Pass1 },
                { y: u_arr, V2: V2_arr, Gt: G_scan, Wt: W_scan },
            );
            tree.dispose(fwdCarry1);

            const [rCarry1] = lax.scan(
                (r: np.Array, inp: FwdOut1): [np.Array, null] => {
                    const KF = np.matmul(inp.K, F_row);
                    const L = np.subtract(inp.Gt, KF);
                    KF.dispose();
                    const Lt = np.transpose(L);
                    L.dispose();
                    const LtR = np.matmul(Lt, r);
                    Lt.dispose();
                    const FtCpInv = exactDivF64(F_col, inp.Cp, two_11);
                    const FtCpInvV = np.matmul(FtCpInv, inp.v);
                    FtCpInv.dispose();
                    const maskedTerm = np.multiply(inp.mask, FtCpInvV);
                    FtCpInvV.dispose();
                    const rPrev = np.add(maskedTerm, LtR);
                    maskedTerm.dispose();
                    LtR.dispose();
                    return [rPrev, null];
                },
                r0,
                fwd1,
                { reverse: true },
            );
            tree.dispose(fwd1);

            const c0r0 = np.matmul(C0Pass1, rCarry1);
            rCarry1.dispose();
            const x0Pass2 = np.add(x0Pass1, c0r0);
            c0r0.dispose();
            x0Pass1.dispose();
            C0Pass1.dispose();

            // ── Pass 2: refined initial state + primary fit.initialCov -> full smoothed trajectory ──
            const [fwdCarry2, fwd2] = lax.scan(
                (carry: FwdCarry, inp: { y: np.Array; V2: np.Array; Gt: np.Array; Wt: np.Array }): [FwdCarry, FwdOut2] => {
                    const s = stepForward(carry, inp);
                    const isNan = np.isnan(inp.y);
                    const mask_t = np.where(isNan, zero_11, one_11);
                    isNan.dispose();
                    return [
                        s.next,
                        { x_pred: carry.x, C_pred: carry.C, K: s.K, v: s.v, Cp: s.Cp, Gt: inp.Gt, mask: mask_t },
                    ];
                },
                { x: x0Pass2, C: C0Pass2 },
                { y: u_arr, V2: V2_arr, Gt: G_scan, Wt: W_scan },
            );
            x0Pass2.dispose();
            C0Pass2.dispose();
            tree.dispose(fwdCarry2);

            const [rCarry2, xSmooth] = lax.scan(
                (r: np.Array, inp: FwdOut2): [np.Array, np.Array] => {
                    const KF = np.matmul(inp.K, F_row);
                    const L = np.subtract(inp.Gt, KF);
                    KF.dispose();
                    const Lt = np.transpose(L);
                    L.dispose();
                    const LtR = np.matmul(Lt, r);
                    Lt.dispose();
                    const FtCpInv = exactDivF64(F_col, inp.Cp, two_11);
                    const FtCpInvV = np.matmul(FtCpInv, inp.v);
                    FtCpInv.dispose();
                    const maskedTerm = np.multiply(inp.mask, FtCpInvV);
                    FtCpInvV.dispose();
                    const rPrev = np.add(maskedTerm, LtR);
                    maskedTerm.dispose();
                    LtR.dispose();
                    const Cr = np.matmul(inp.C_pred, rPrev);
                    const xSmoothStep = np.add(inp.x_pred, Cr);
                    Cr.dispose();
                    return [rPrev, xSmoothStep];
                },
                r0,
                fwd2,
                { reverse: true },
            );
            rCarry2.dispose();
            tree.dispose(fwd2);
            r0.dispose();
            I_eye.dispose();
            F_row.dispose();
            F_col.dispose();
            zero_11.dispose();
            one_11.dispose();
            two_11.dispose();

            return xSmooth as np.Array;
        }, { dynamic_axes: { 0: 'T' } });
        _dlmSysTwoPassCache.set(m, fn);
    }
    return fn;
}

/**
 * Exact two-pass scalar-observation Bryson-Frazier RTS smoother on the WASM backend (`float64`, polymorphic in `T`)
 * for propagating a 100%-correlated-in-time (`systematic`) signed error trajectory `uSigned` through the linear DLM
 * smoother map defined by `fit`.
 *
 * Preserves exact constant-offset invariance (`u_t = c` gives `[c, 0, ..., 0]` at every timestep: `c` on level, `0` on
 * slope and seasonal harmonics) while accurately propagating time-varying systematic drifts into all state components.
 */
async function propagateSystematicSlotDlm(
    fit: DlmFitResult,
    yForFit: Float64Array,
    slot: UncertaintySlot,
    initWindowSteps: number,
): Promise<Float64Array> {
    const { n, m } = fit;
    const F = fit.F as number[];
    const srcSigned = slot.signedValues ?? slot.values;
    const uObs = Float64Array.from({ length: n }, (_, t) =>
        Number.isFinite(yForFit[t]!) && Number.isFinite(srcSigned[t]!) ? srcSigned[t]! : NaN,
    );
    const v2Data = Float64Array.from({ length: n }, (_, t) => {
        const s = fit.obsNoise[t]!;
        return s * s;
    });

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

    const uFlat = np.array(uObs, { dtype: DType.Float64 });
    const u3d = np.reshape(uFlat, [n, 1, 1]);
    uFlat.dispose();

    const v2Flat = np.array(v2Data, { dtype: DType.Float64 });
    const v23d = np.reshape(v2Flat, [n, 1, 1]);
    v2Flat.dispose();

    let G3d: np.Array;
    if (fit.transitionMatrices) {
        G3d = np.array(fit.transitionMatrices, { dtype: DType.Float64 });
    } else {
        const GMat = np.array(fit.G, { dtype: DType.Float64 });
        const G1 = np.reshape(GMat, [1, m, m]);
        GMat.dispose();
        G3d = np.tile(G1, [n, 1, 1]);
        G1.dispose();
    }

    let W3d: np.Array;
    if (fit.transitionCovariances) {
        W3d = np.array(fit.transitionCovariances, { dtype: DType.Float64 });
    } else {
        const WMat = np.array(fit.W, { dtype: DType.Float64 });
        const W1 = np.reshape(WMat, [1, m, m]);
        WMat.dispose();
        W3d = np.tile(W1, [n, 1, 1]);
        W1.dispose();
    }

    const F_sc = scalarsFrom1D(F);
    const x0Pass1_sc = Array.from({ length: m }, (_, i) => np.array(i === 0 ? meanU : 0, { dtype: DType.Float64 }));
    const C0Pass1_sc = scalarsFrom2D(Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => (i === j ? c0 : 0))));
    const C0Pass2_sc = scalarsFrom2D(fit.initialCov);
    const eye_sc = scalarsFrom2D(Array.from({ length: m }, (_, i) => Array.from({ length: m }, (_, j) => (i === j ? 1 : 0))));
    const zerosM_sc = Array.from({ length: m }, () => np.array(0, { dtype: DType.Float64 }));
    const zero = np.array(0, { dtype: DType.Float64 });
    const one = np.array(1, { dtype: DType.Float64 });
    const two = np.array(2, { dtype: DType.Float64 });
    const half = np.array(0.5, { dtype: DType.Float64 });

    let xSmoothArr: np.Array | undefined;
    try {
        xSmoothArr = getDlmSysTwoPassKernel(m)(
            u3d, v23d, G3d, W3d,
            { F_sc, x0Pass1_sc, C0Pass1_sc, C0Pass2_sc, zero, one, two, half, eye_sc, zerosM_sc },
        );
        const buf = await xSmoothArr.data();
        return Float64Array.from(buf);
    } finally {
        xSmoothArr?.dispose();
        u3d.dispose();
        v23d.dispose();
        G3d.dispose();
        W3d.dispose();
        disposeScalars(F_sc);
        disposeScalars(x0Pass1_sc);
        disposeScalars(C0Pass1_sc);
        disposeScalars(C0Pass2_sc);
        disposeScalars(eye_sc);
        disposeScalars(zerosM_sc);
        zero.dispose();
        one.dispose();
        two.dispose();
        half.dispose();
    }
}

/**
 * Fits the state-space Dynamic Linear Model (`order: 1`, fixed zero level process noise, optional tied trigonometric
 * seasonal harmonics, and optional `AR(1)`) to `series` via `dlmMLE` / `dlmFit`.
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
    if (options.harmonics !== undefined && options.harmonics !== 0 && options.harmonics !== 1 && options.harmonics !== 2) {
        throw new Error(`Invalid DLM harmonics count: ${String(options.harmonics)} (expected 0, 1, or 2).`);
    }
    const arOrder: 0 | 1 = options.arOrder ?? 1;
    if (arOrder !== 0 && arOrder !== 1) {
        throw new Error(`Invalid DLM AR order: ${String(arOrder)} (expected 0 or 1).`);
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
    const resolvedMode: 'input' | 'residuals' = requestedMode === 'auto'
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

    if (calendarGrid) {
        axis = calendarGrid.axis;
        ySlice = calendarGrid.values;
        effectiveUnc = calendarGrid.uncertainty;
        cadence = calendarGrid.cadence;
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
        const isUniform = axis.values.length <= 2 || tau.every((v, i) => i === 0 || Math.abs((v - tau[i - 1]!) - 1) <= 1e-6);
        cadence = { kind: 'duration', baseStepMs, tau, isUniform };
        const rateYearDays = calendarYearDays ?? options.periodDays;
        stepsPerYear = rateYearDays !== undefined ? (rateYearDays * DAY_MS) / baseStepMs : NaN;
        const pDays = options.periodDays ?? calendarYearDays;
        effectivePeriodDays = pDays ?? NaN;
        candidateSeasonLength = pDays !== undefined ? (pDays * DAY_MS) / baseStepMs : undefined;
    }

    if (cadence.kind === 'duration' && !cadence.isUniform && arOrder > 0) {
        throw new Error('DLM autoregressive component (AR(1)) requires regular or integer-spaced timestamps; set AR order to 0 or aggregate to a regular step first.');
    }

    let resolvedHarmonics: 0 | 1 | 2;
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
    const modelSpec: DlmModelSpec = {
        order: 1,
        ...(resolvedHarmonics > 0 ? { harmonics: resolvedHarmonics, seasonLength } : {}),
        ...(arOrder === 1 ? { arCoefficients: [0.2] } : {}),
    };
    const sys = dlmGenSys(modelSpec);
    const m = sys.m;
    const nSeasonal = m - 2 - arOrder;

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

    const wSlopeInit = Math.max(sData / Math.max(12, n), 1e-6 * sData);
    const wSeasonalInit = Math.max(sData * 0.05, 1e-6 * sData);
    const wArInit = Math.max(sData * 0.25, 1e-6 * sData);
    const processInit: number[] = [
        0,
        wSlopeInit,
        ...Array.from({ length: nSeasonal }, () => wSeasonalInit),
        ...(arOrder === 1 ? [wArInit] : []),
    ];
    const groups: string[] = [
        'level',
        'slope',
        ...Array.from({ length: nSeasonal }, () => 'seasonal'),
        ...(arOrder === 1 ? ['ar0'] : []),
    ];

    await ensureArrayBackend();
    options.signal?.throwIfAborted();

    let fit: DlmFitResult;
    let yUsedForFit = ySlice;
    let estimatedObsStd = NaN;
    let arCoefficient = arOrder === 1 ? 0.2 : NaN;
    let iterations = 0;
    let hasStateUncertainty = true;
    let stateUncertaintyProvenance: 'declared' | 'selected' = 'declared';
    let stateAssumptions: Record<string, CorrelationAssumption> | undefined;
    let systematicSlots: PropagatedSystematicDlmSlot[] = [];
    let characterisation: UncertaintyCharacterisation = 'characterised';
    let neglected: readonly string[] | undefined;
    let uncharacterised: readonly string[] | undefined;

    const isUniform = cadence.kind === 'calendar' || cadence.isUniform;

    const binIrregularForMle = (vals: Float64Array, stds?: Float64Array) => {
        if (cadence.kind !== 'duration') throw new Error('Expected duration cadence');
        const maxTau = cadence.tau[cadence.tau.length - 1]!;
        const nGrid = Math.min(MAX_TREND_POINTS, Math.max(4, Math.round(maxTau) + 1));
        const scale = (nGrid - 1) / maxTau;
        const sums = new Float64Array(nGrid);
        const counts = new Uint32Array(nGrid);
        const stdSqSums = stds ? new Float64Array(nGrid) : undefined;
        for (let i = 0; i < vals.length; i++) {
            const v = vals[i]!;
            if (!Number.isFinite(v)) continue;
            const idx = Math.min(nGrid - 1, Math.max(0, Math.round(cadence.tau[i]! * scale)));
            sums[idx]! += v;
            counts[idx]!++;
            if (stdSqSums && stds) stdSqSums[idx]! += stds[i]! * stds[i]!;
        }
        const yGrid = Float64Array.from({ length: nGrid }, (_, k) => (counts[k]! > 0 ? sums[k]! / counts[k]! : NaN));
        let fallbackStd = sData * 0.5;
        if (stds) {
            const finite = Array.from(stds).filter(Number.isFinite);
            if (finite.length) fallbackStd = finite[finite.length >> 1]!;
        }
        const stdGrid = stdSqSums
            ? Float64Array.from({ length: nGrid }, (_, k) =>
                counts[k]! > 0 ? Math.max(Math.sqrt(stdSqSums[k]!) / counts[k]!, stdFloor) : fallbackStd)
            : undefined;
        return { yGrid, stdGrid, scale };
    };

    if (resolvedMode === 'residuals') {
        const obsInit = Math.max(sData * 0.5, stdFloor);
        if (isUniform) {
            const mle = await dlmMLE(ySlice, {
                ...modelSpec,
                params: {
                    obsStd: { init: obsInit },
                    processStd: { init: processInit, groups, fixed: { 0: 0 } },
                    ...(arOrder === 1 ? { arCoefficients: { fit: true, init: [0.2] } } : {}),
                },
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            fit = mle.fit;
            estimatedObsStd = mle.obsStd;
            iterations = mle.iterations;
            if (arOrder === 1) arCoefficient = mle.arCoefficients?.[0] ?? 0.2;
        } else {
            const { yGrid, scale } = binIrregularForMle(ySlice);
            const gridSpec: DlmModelSpec = {
                order: 1,
                ...(resolvedHarmonics > 0 ? { harmonics: resolvedHarmonics, seasonLength: seasonLength * scale } : {}),
            };
            const mle = await dlmMLE(yGrid, {
                ...gridSpec,
                params: {
                    obsStd: { init: obsInit },
                    processStd: { init: processInit, groups, fixed: { 0: 0 } },
                },
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            estimatedObsStd = mle.obsStd;
            iterations = mle.iterations;
            const wScaled = mle.processStd.map((w, idx) => (idx === 0 ? 0 : w / Math.sqrt(scale)));
            fit = await dlmFit(ySlice, {
                ...modelSpec,
                obsStd: Math.max(estimatedObsStd, stdFloor),
                processStd: wScaled,
                timestamps: [...(cadence as Extract<DlmCadence, { kind: 'duration' }>).tau],
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
        }
    } else {
        const unc = effectiveUnc!;
        const systematicTimeSlots = unc.slots.filter(slot => slot.correlation.time === 'correlated');
        const obsNoiseSlots = unc.slots.filter(slot => slot.correlation.time !== 'correlated');

        const yForFit = Float64Array.from(ySlice);
        const rawObsStd = new Float64Array(n).fill(NaN);
        const validStds: number[] = [];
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
                validStds.push(Math.max(combined, stdFloor));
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
            validStds.sort((a, b) => a - b);
            const fillStd = validStds[validStds.length >> 1] ?? stdFloor;
            const obsStdForFit = Float64Array.from({ length: n }, (_, i) =>
                Number.isFinite(yForFit[i]!) ? Math.max(rawObsStd[i]!, stdFloor) : fillStd,
            );
            if (isUniform) {
                const mle = await dlmMLE(yForFit, {
                    ...modelSpec,
                    params: {
                        obsStd: { fixed: obsStdForFit },
                        processStd: { init: processInit, groups, fixed: { 0: 0 } },
                        ...(arOrder === 1 ? { arCoefficients: { fit: true, init: [0.2] } } : {}),
                    },
                    dtype: 'f64',
                });
                options.signal?.throwIfAborted();
                fit = mle.fit;
                iterations = mle.iterations;
                if (arOrder === 1) arCoefficient = mle.arCoefficients?.[0] ?? 0.2;
            } else {
                const { yGrid, stdGrid, scale } = binIrregularForMle(yForFit, obsStdForFit);
                const gridSpec: DlmModelSpec = {
                    order: 1,
                    ...(resolvedHarmonics > 0 ? { harmonics: resolvedHarmonics, seasonLength: seasonLength * scale } : {}),
                };
                const mle = await dlmMLE(yGrid, {
                    ...gridSpec,
                    params: {
                        obsStd: { fixed: stdGrid! },
                        processStd: { init: processInit, groups, fixed: { 0: 0 } },
                    },
                    dtype: 'f64',
                });
                options.signal?.throwIfAborted();
                iterations = mle.iterations;
                const wScaled = mle.processStd.map((w, idx) => (idx === 0 ? 0 : w / Math.sqrt(scale)));
                fit = await dlmFit(yForFit, {
                    ...modelSpec,
                    obsStd: obsStdForFit,
                    processStd: wScaled,
                    timestamps: [...(cadence as Extract<DlmCadence, { kind: 'duration' }>).tau],
                    dtype: 'f64',
                });
                options.signal?.throwIfAborted();
            }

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
            const obsInit = Math.max(sData * 0.5, stdFloor);
            const mle = await dlmMLE(yForFit, {
                ...modelSpec,
                params: {
                    obsStd: { init: obsInit },
                    processStd: { init: processInit, groups, fixed: { 0: 0 } },
                    ...(arOrder === 1 ? { arCoefficients: { fit: true, init: [0.2] } } : {}),
                },
                dtype: 'f64',
            });
            options.signal?.throwIfAborted();
            fit = mle.fit;
            estimatedObsStd = mle.obsStd;
            iterations = mle.iterations;
            if (arOrder === 1) arCoefficient = mle.arCoefficients?.[0] ?? 0.2;
        }

        const initWindowSteps = Number.isFinite(seasonLength) ? seasonLength : 12;
        systematicSlots = [];
        for (const slot of systematicTimeSlots) {
            const stateSigned = await propagateSystematicSlotDlm(fit, yForFit, slot, initWindowSteps);
            options.signal?.throwIfAborted();
            systematicSlots.push({ template: slot, stateSigned });
        }
        characterisation = unc.characterisation === 'partially_characterised' ? 'partially_characterised' : 'characterised';
        neglected = unc.neglected;
        uncharacterised = unc.uncharacterised;
    }

    const F = fit.F as number[];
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
        for (let j = 0; j < m; j++) yhatSmooth += F[j]! * fit.smoothed.get(t, j);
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

    return {
        fit,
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
        trendProcessStd: fit.processStd[1] ?? 0,
        seasonalProcessStd: resolvedHarmonics > 0 ? (fit.processStd[2] ?? 0) : 0,
        arProcessStd: arOrder === 1 ? (fit.processStd[2 + nSeasonal] ?? 0) : 0,
        arCoefficient,
        iterations,
        deviance: fit.deviance,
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

type ProjectStateCovOut = {
    mean: np.Array;
    std: np.Array;
};

const _projectStateCovCache = new Map<number, ReturnType<typeof jit<(
    xScan: np.Array,
    CScan: np.Array,
    w_sc: np.Array[],
    zero: np.Array,
) => ProjectStateCovOut>>>();

function getProjectStateCovKernel(m: number) {
    let fn = _projectStateCovCache.get(m);
    if (!fn) {
        fn = jit((
            xScan: np.Array,
            CScan: np.Array,
            w_sc: np.Array[],
            zero: np.Array,
        ): ProjectStateCovOut => {
            const wRow = stackToShape(w_sc, [1, m]);
            const zero_11 = np.reshape(zero, [1, 1]);
            const [fc, out] = lax.scan(
                (carry: np.Array, inp: { x: np.Array; C: np.Array }): [np.Array, ProjectStateCovOut] => {
                    const mean = np.matmul(wRow, inp.x);
                    const varRaw = np.einsum('ij,jk,lk->il', wRow, inp.C, wRow);
                    const varClamped = np.maximum(zero_11, varRaw);
                    varRaw.dispose();
                    const std = np.sqrt(varClamped);
                    varClamped.dispose();
                    return [carry, { mean, std }];
                },
                zero,
                { x: xScan, C: CScan },
            );
            fc.dispose();
            wRow.dispose();
            zero_11.dispose();
            return out as ProjectStateCovOut;
        }, { dynamic_axes: { 0: 'T' } });
        _projectStateCovCache.set(m, fn);
    }
    return fn;
}

type ProjectSignedOut = {
    signed: np.Array;
    abs: np.Array;
};

const _projectStateMeanCache = new Map<number, ReturnType<typeof jit<(
    xScan: np.Array,
    w_sc: np.Array[],
    zero: np.Array,
) => ProjectSignedOut>>>();

function getProjectStateMeanKernel(m: number) {
    let fn = _projectStateMeanCache.get(m);
    if (!fn) {
        fn = jit((xScan: np.Array, w_sc: np.Array[], zero: np.Array): ProjectSignedOut => {
            const wRow = stackToShape(w_sc, [1, m]);
            const [fc, out] = lax.scan(
                (carry: np.Array, inp: np.Array): [np.Array, ProjectSignedOut] => {
                    const signed = np.matmul(wRow, inp);
                    const abs = np.abs(signed);
                    return [carry, { signed, abs }];
                },
                zero,
                xScan,
            );
            fc.dispose();
            wRow.dispose();
            return out as ProjectSignedOut;
        }, { dynamic_axes: { 0: 'T' } });
        _projectStateMeanCache.set(m, fn);
    }
    return fn;
}

const _forecastSysStateCache = new Map<number, ReturnType<typeof jit<(
    GScan: np.Array,
    xLast_sc: np.Array[],
    w_sc: np.Array[],
) => ProjectSignedOut>>>();

function getForecastSysStateKernel(m: number) {
    let fn = _forecastSysStateCache.get(m);
    if (!fn) {
        fn = jit((GScan: np.Array, xLast_sc: np.Array[], w_sc: np.Array[]): ProjectSignedOut => {
            const xLast = stackToShape(xLast_sc, [m, 1]);
            const wRow = stackToShape(w_sc, [1, m]);
            const [fc, out] = lax.scan(
                (xPrev: np.Array, Gt: np.Array): [np.Array, ProjectSignedOut] => {
                    const xNext = np.matmul(Gt, xPrev);
                    const signed = np.matmul(wRow, xNext);
                    const abs = np.abs(signed);
                    return [xNext, { signed, abs }];
                },
                xLast,
                GScan,
            );
            fc.dispose();
            xLast.dispose();
            wRow.dispose();
            return out as ProjectSignedOut;
        }, { dynamic_axes: { 0: 'H' } });
        _forecastSysStateCache.set(m, fn);
    }
    return fn;
}

async function projectStateAndCovWasm(
    stateData: ArrayLike<number>,
    covData: ArrayLike<number>,
    len: number,
    m: number,
    w_sc: np.Array[],
    zero: np.Array,
): Promise<{ mean: Float64Array; std: Float64Array }> {
    const xFlat = np.array(Float64Array.from(stateData), { dtype: DType.Float64 });
    const x3d = np.reshape(xFlat, [len, m, 1]);
    xFlat.dispose();

    const cFlat = np.array(Float64Array.from(covData), { dtype: DType.Float64 });
    const c3d = np.reshape(cFlat, [len, m, m]);
    cFlat.dispose();

    let out: ProjectStateCovOut | undefined;
    try {
        const res = getProjectStateCovKernel(m)(x3d, c3d, w_sc, zero);
        out = res;
        const [meanBuf, stdBuf] = await Promise.all([res.mean.data(), res.std.data()]);
        return { mean: Float64Array.from(meanBuf), std: Float64Array.from(stdBuf) };
    } finally {
        if (out) tree.dispose(out);
        x3d.dispose();
        c3d.dispose();
    }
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

    const w_sc = scalarsFrom1D(weights);
    const zero = np.array(0, { dtype: DType.Float64 });
    let G3dForecast: np.Array | undefined;
    try {
        const fittedProj = await projectStateAndCovWasm(
            fit.smoothed.data,
            fit.smoothedCov.data,
            n,
            m,
            w_sc,
            zero,
        );
        options.signal?.throwIfAborted();
        outValues.set(fittedProj.mean, 0);
        stateStd.set(fittedProj.std, 0);

        if (forecast) {
            const fcProj = await projectStateAndCovWasm(
                forecast.predicted.data,
                forecast.predictedCov.data,
                forecastSteps,
                m,
                w_sc,
                zero,
            );
            options.signal?.throwIfAborted();
            outValues.set(fcProj.mean, n);
            stateStd.set(fcProj.std, n);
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

        if (modelFit.systematicSlots.length > 0 && forecastSteps > 0) {
            if (forecastTimestampsTau) {
                const baseTimeline = Array.from(fit.timestamps as ArrayLike<number>, Number);
                const tv = dlmGenSysTV(fit.modelSpec, [baseTimeline[n - 1]!, ...forecastTimestampsTau], fit.processStd);
                G3dForecast = np.array(tv.G.slice(0, forecastSteps), { dtype: DType.Float64 });
            } else {
                const GMat = np.array(fit.G, { dtype: DType.Float64 });
                const G1 = np.reshape(GMat, [1, m, m]);
                GMat.dispose();
                G3dForecast = np.tile(G1, [forecastSteps, 1, 1]);
                G1.dispose();
            }
        }

        for (const sys of modelFit.systematicSlots) {
            const signedValues = new Float64Array(totalLen);
            const absValues = new Float64Array(totalLen);

            const xFlat = np.array(Float64Array.from(sys.stateSigned), { dtype: DType.Float64 });
            const x3d = np.reshape(xFlat, [n, m, 1]);
            xFlat.dispose();
            let meanOut: ProjectSignedOut | undefined;
            try {
                const res = getProjectStateMeanKernel(m)(x3d, w_sc, zero);
                meanOut = res;
                const [sBuf, aBuf] = await Promise.all([res.signed.data(), res.abs.data()]);
                signedValues.set(sBuf, 0);
                absValues.set(aBuf, 0);
            } finally {
                if (meanOut) tree.dispose(meanOut);
                x3d.dispose();
            }

            if (forecastSteps > 0 && G3dForecast) {
                const xLast_sc = Array.from({ length: m }, (_, i) => np.array(sys.stateSigned[(n - 1) * m + i]!, { dtype: DType.Float64 }));
                let fcSysOut: ProjectSignedOut | undefined;
                try {
                    const res = getForecastSysStateKernel(m)(G3dForecast, xLast_sc, w_sc);
                    fcSysOut = res;
                    const [sFcBuf, aFcBuf] = await Promise.all([res.signed.data(), res.abs.data()]);
                    signedValues.set(sFcBuf, n);
                    absValues.set(aFcBuf, n);
                } finally {
                    if (fcSysOut) tree.dispose(fcSysOut);
                    disposeScalars(xLast_sc);
                }
            }
            options.signal?.throwIfAborted();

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
            trendProcessStd: modelFit.trendProcessStd,
            seasonalProcessStd: modelFit.seasonalProcessStd,
            arProcessStd: modelFit.arProcessStd,
            arCoefficient: modelFit.arCoefficient,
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
    } finally {
        G3dForecast?.dispose();
        disposeScalars(w_sc);
        zero.dispose();
    }
}

/**
 * Fits a univariate Dynamic Linear Model (`dlm-js`) to `series` and returns the requested smoothed state component
 * (`'level'`, `'slope'`, `'level+seasonal'`, or `'seasonal'`) together with its 1-sigma uncertainty and optional forecast.
 */
export async function fitDlmTrend(series: TemporalSeries, options: DlmTrendOptions = {}): Promise<DlmTrendResult> {
    const modelFit = await fitDlmModel(series, options);
    return extractDlmComponent(modelFit, options);
}


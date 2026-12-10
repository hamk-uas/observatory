/**
 * Univariate 1D time-series trend analysis powered by `dlm-js` on the shared `jax-js-nonconsuming` WASM backend.
 *
 * Kept in a dedicated `@observatory/data/dlm` subpath so applications that do not register DLM trend operations
 * never load or bundle `dlm-js`.
 *
 * @module
 */
import { dlmFit, dlmMLE, type DlmFitResult } from 'dlm-js';
import type { ComputationRange, TemporalSeries } from './computation.js';
import { ensureArrayBackend } from './ndarray/backend.js';
import { createTimeAxis, type TimeAxis } from './temporal.js';
import {
    pickUncertaintyState,
    type CorrelationAssumption,
    type UncertaintyCharacterisation,
    type UncertaintySlot,
    type UncertaintyState,
} from './uncertainty.js';

/** Milliseconds in a Julian year (365.25 days), matching D-3 seasonal/annual rate conventions. */
export const MS_PER_JULIAN_YEAR = 365.25 * 86_400_000;

/** Upper bound on total timeline length after inserting `NaN` smoother query points across omitted intervals/gaps. */
const MAX_TREND_POINTS = 50_000;

/**
 * How observation noise (`obsStd`) is supplied to the DLM linear trend fit:
 * - `'auto'`: uses declared/selected input uncertainties when `characterisation === 'characterised'`, else estimates
 *   constant observation noise from residuals via maximum likelihood (`dlmMLE`).
 * - `'input'`: uses the input series's declared/selected uncertainty slots (failing explicitly when absent).
 * - `'residuals'`: estimates scalar observation noise from residuals via maximum likelihood regardless of input slots.
 */
export type DlmObsNoiseMode = 'auto' | 'input' | 'residuals';

export function isDlmObsNoiseMode(value: unknown): value is DlmObsNoiseMode {
    return value === 'auto' || value === 'input' || value === 'residuals';
}

export interface LinearTrendOptions {
    /** Optional half-open fit window `[startMs, endMs)` in UTC milliseconds; omitted fits the full series. */
    readonly range?: ComputationRange;
    /** Observation noise source (`'auto'` by default). */
    readonly obsNoise?: DlmObsNoiseMode;
    readonly signal?: AbortSignal;
}

export interface LinearTrendFitSummary {
    /** Number of finite observations contributing to the fit. */
    readonly nobs: number;
    /** Resolved observation-noise mode actually used. */
    readonly obsNoiseMode: 'input' | 'residuals';
    /** Maximum-likelihood observation standard deviation when `obsNoiseMode === 'residuals'`, else `NaN`. */
    readonly estimatedObsStd: number;
    /** Fitted linear slope in `<series unit> / Julian year` (365.25 d). */
    readonly slopePerYear: number;
    /** 1-sigma standard uncertainty of `slopePerYear` in `<series unit> / Julian year`. */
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
    const n = tau.length;
    const values = new Float64Array(n);
    const signedValues = new Float64Array(n);
    for (let t = 0; t < n; t++) {
        const signed = deltaMean + (tau[t]! - meanTau) * deltaSlope;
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
    const yearScale = MS_PER_JULIAN_YEAR / baseStepMs;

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
        const ols = olsEstimate(tau, ySlice);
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
            const propagated = propagateSystematicSlotLinear(sysSlot, tau, yForFit, obsStdForFit);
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
        nobs: nobsUsed,
        obsNoiseMode: resolvedMode,
        estimatedObsStd,
        slopePerYear,
        slopePerYearStd,
        deviance: fit.deviance,
        rmse,
        fittedSpan: [firstObsMs, lastObsMs],
    };

    // Preserve physical units and spatial footprint (when derived from an ROI spatial reduction), while omitting
    // `cf:standard_name` / `standard_name` so the trend plots with its ±1σ band in its own synchronized chart for now.
    const attrs: Record<string, unknown> = {};
    const rawUnit = series.attrs.units ?? series.attrs.unit;
    if (typeof rawUnit === 'string' && rawUnit.trim()) {
        attrs.units = rawUnit.trim();
        attrs.unit = rawUnit.trim();
    }
    if (Array.isArray(series.attrs.bbox) && series.attrs.bbox.length === 4) {
        attrs.bbox = series.attrs.bbox;
    }
    if (series.attrs['viewer:annual'] === true) {
        attrs['viewer:annual'] = true;
    }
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

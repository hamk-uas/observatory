import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { fitLinearTrend, MS_PER_JULIAN_YEAR } from '../dist/dlm.js';
import { createTimeAxis } from '../dist/temporal.js';
import { combinedStandardUncertainty } from '../dist/uncertainty.js';

const DAY_MS = 86_400_000;

describe('fitLinearTrend (@observatory/data/dlm)', () => {
    it('recovers slope, level, and residual MLE uncertainty on a uniform daily series with interior NaN gaps', async () => {
        const n = 41;
        const t0 = Date.UTC(2024, 0, 1);
        const times = Float64Array.from({ length: n }, (_, i) => t0 + i * DAY_MS);
        // Deterministic alternating perturbation ±2 around y = 1800 + 0.5 * day
        const values = Float64Array.from({ length: n }, (_, i) => {
            if (i === 10 || i === 11 || i === 25) return NaN;
            const noise = (i % 2 === 0 ? 1 : -1) * 2.0;
            return 1800 + 0.5 * i + noise;
        });

        const result = await fitLinearTrend({
            axis: createTimeAxis(times),
            values,
            width: 1,
            attrs: { units: 'ppbv', 'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane' },
        });

        assert.equal(result.summary.obsNoiseMode, 'residuals');
        assert.equal(result.summary.nobs, n - 3);
        assert.ok(Math.abs(result.summary.estimatedObsStd - 2.0) < 0.25, `expected ~2.0, got ${result.summary.estimatedObsStd}`);

        const expectedSlopePerYear = 0.5 * (MS_PER_JULIAN_YEAR / DAY_MS);
        assert.ok(Math.abs(result.summary.slopePerYear - expectedSlopePerYear) < 3.0);
        assert.ok(result.summary.slopePerYearStd > 0 && Number.isFinite(result.summary.slopePerYearStd));

        // Interpolates smoothly across interior NaN positions and attaches 1-sigma uncertainty everywhere.
        assert.equal(result.series.values.length, n);
        assert.ok(Number.isFinite(result.series.values[10]));
        assert.ok(Math.abs(result.series.values[20] - (1800 + 0.5 * 20)) < 1.0);

        const combined = combinedStandardUncertainty(result.series.uncertainty, n, result.series.values);
        assert.ok(combined);
        for (let i = 0; i < n; i++) {
            assert.ok(Number.isFinite(combined[i]) && combined[i] > 0);
        }
        // Ends of a linear regression have wider state uncertainty than the midpoint.
        assert.ok(combined[0] > combined[20]);
        assert.ok(combined[n - 1] > combined[20]);

        // Preserves physical unit while omitting cf:standard_name so trend plots in its own chart for now.
        assert.equal(result.series.attrs.units, 'ppbv');
        assert.equal(result.series.attrs['cf:standard_name'], undefined);
    });

    it('uses declared per-timestep input uncertainty in auto mode and records undeclared temporal assumption', async () => {
        const t0 = Date.UTC(2020, 0, 1);
        // Irregular observation instants (non-uniform spacing in days)
        const dayOffsets = [0, 3, 11, 25, 60, 120, 210, 365.25];
        const times = Float64Array.from(dayOffsets, d => t0 + d * DAY_MS);
        // True line: 400 + 2.0 / year
        const values = Float64Array.from(dayOffsets, d => 400 + 2.0 * (d / 365.25));
        const inputStd = Float64Array.from(dayOffsets, (_, i) => (i === 0 ? 0.5 : 1.5));

        const result = await fitLinearTrend({
            axis: createTimeAxis(times),
            values,
            width: 1,
            attrs: { units: 'ppm', bbox: [20, 60, 30, 70] },
            uncertainty: {
                characterisation: 'characterised',
                slots: [{
                    effectId: 'tropomi:xco2:se',
                    name: 'standard_error',
                    role: 'standard_error',
                    values: inputStd,
                    signedValues: inputStd,
                    correlation: {},
                    provenance: 'declared',
                    assumptions: { space: 'correlated' },
                }],
            },
        });

        assert.equal(result.summary.obsNoiseMode, 'input');
        assert.ok(Number.isNaN(result.summary.estimatedObsStd));
        assert.ok(Math.abs(result.summary.slopePerYear - 2.0) < 1e-3);
        assert.ok(result.summary.slopePerYearStd > 0);
        assert.deepEqual(result.series.attrs.bbox, [20, 60, 30, 70]);

        // Preserves upstream space assumption and records temporal independent assumption for obsStd.
        const slot = result.series.uncertainty.slots[0];
        assert.deepEqual(slot.assumptions, { space: 'correlated', time: 'independent' });
    });

    it('preserves 100%-correlated-in-time systematic uncertainty without false 1/sqrt(N) shrinkage', async () => {
        const n = 50;
        const t0 = Date.UTC(2022, 0, 1);
        const times = Float64Array.from({ length: n }, (_, i) => t0 + i * DAY_MS);
        const values = Float64Array.from({ length: n }, (_, i) => 100 + 0.1 * i);
        const randomStd = new Float64Array(n).fill(0.2);
        const systematicBias = new Float64Array(n).fill(5.0);

        const result = await fitLinearTrend({
            axis: createTimeAxis(times),
            values,
            width: 1,
            attrs: { units: 'ppbv' },
            uncertainty: {
                characterisation: 'characterised',
                slots: [
                    {
                        effectId: 'sensor:ch4:noise',
                        name: 'noise',
                        role: 'random',
                        values: randomStd,
                        signedValues: randomStd,
                        correlation: { time: 'independent' },
                        provenance: 'declared',
                    },
                    {
                        effectId: 'sensor:ch4:calib',
                        name: 'calib',
                        role: 'systematic',
                        values: systematicBias,
                        signedValues: systematicBias,
                        correlation: { time: 'correlated' },
                        provenance: 'declared',
                    },
                ],
            },
        });

        const combined = combinedStandardUncertainty(result.series.uncertainty, n, result.series.values);
        // Random component shrinks (~0.2 / sqrt(50) ≈ 0.03 at midpoint), while the 5.0 systematic bias stays >= 5.0!
        assert.ok(combined[25] >= 5.0 && combined[25] < 5.05, `expected ~5.00, got ${combined[25]}`);
        // Constant additive bias cancels on the slope, so slope uncertainty reflects only random noise!
        const randomOnlySlopeMax = 1.0 * (MS_PER_JULIAN_YEAR / DAY_MS);
        assert.ok(result.summary.slopePerYearStd < randomOnlySlopeMax);
    });

    it('filters to optional [start, end) range and trims leading/trailing NaNs', async () => {
        const t0 = Date.UTC(2020, 0, 1);
        const times = Float64Array.from({ length: 12 }, (_, i) => t0 + i * DAY_MS);
        // Piecewise: flat (10) on days 0..4, rising (+3/day) on days 5..10, trailing NaN at day 11
        const values = Float64Array.from([10, 10, 10, 10, 10, NaN, 13, 16, 19, 22, 25, NaN]);

        const result = await fitLinearTrend(
            { axis: createTimeAxis(times), values, width: 1, attrs: { units: 'K' } },
            { range: [t0 + 5 * DAY_MS, t0 + 12 * DAY_MS], obsNoise: 'residuals' },
        );

        // Leading NaN at index 5 and trailing NaN at index 11 are trimmed; indices 6..10 remain.
        assert.equal(result.series.axis.values.length, 5);
        assert.equal(result.series.axis.values[0], t0 + 6 * DAY_MS);
        assert.equal(result.series.axis.values[4], t0 + 10 * DAY_MS);
        const expectedSlope = 3.0 * (MS_PER_JULIAN_YEAR / DAY_MS);
        assert.ok(Math.abs(result.summary.slopePerYear - expectedSlope) < 1e-3);
    });

    it('rejects insufficient observations or missing input uncertainty when obsNoise="input"', async () => {
        const times = Float64Array.from([Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 2)]);
        const values = Float64Array.from([1, 2]);
        await assert.rejects(
            () => fitLinearTrend({ axis: createTimeAxis(times), values, width: 1, attrs: {} }, { obsNoise: 'residuals' }),
            /at least 3 finite observations/,
        );
        await assert.rejects(
            () => fitLinearTrend({ axis: createTimeAxis(times), values, width: 1, attrs: {} }, { obsNoise: 'input' }),
            /no declared or selected uncertainty/,
        );
    });

    it('fills omitted cadence frames (such as missing 2021-08-04 in Arctic TROPOMI CH4) with contiguous smoother estimates and bounds', async () => {
        // Daily series Aug 1..Aug 8, 2021 with 2021-08-04 omitted from the coordinate array altogether.
        const presentDays = [0, 1, 2, /* 3 = Aug 4 omitted */ 4, 5, 6, 7];
        const aug1 = Date.UTC(2021, 7, 1);
        const starts = Float64Array.from(presentDays, d => aug1 + d * DAY_MS);
        const ends = Float64Array.from(presentDays, d => aug1 + (d + 1) * DAY_MS);
        const axis = createTimeAxis(starts, {
            bounds: { start: starts, end: ends },
            cellBounds: { start: starts, end: ends },
        });
        const values = Float64Array.from(presentDays, d => 1870 + 0.25 * d);
        const std = new Float64Array(presentDays.length).fill(1.2);

        const result = await fitLinearTrend({
            axis,
            values,
            width: 1,
            attrs: { units: 'ppbv' },
            uncertainty: {
                characterisation: 'characterised',
                slots: [{
                    effectId: 'tropomi:ch4:se',
                    name: 'standard_error',
                    role: 'standard_error',
                    values: std,
                    signedValues: std,
                    correlation: {},
                    provenance: 'declared',
                    assumptions: { space: 'correlated' },
                }],
            },
        });

        // Output has all 8 days (Aug 1..Aug 8), including 2021-08-04 at index 3, while nobs stays 7!
        assert.equal(result.summary.nobs, 7);
        assert.equal(result.series.axis.values.length, 8);
        const aug4 = Date.UTC(2021, 7, 4);
        assert.equal(result.series.axis.values[3], aug4);
        assert.equal(result.series.axis.bounds.start[3], aug4);
        assert.equal(result.series.axis.bounds.end[3], aug4 + DAY_MS);
        // Contiguous bounds across every day: bounds.start[i] === bounds.end[i - 1]
        for (let i = 1; i < result.series.axis.values.length; i++) {
            assert.equal(result.series.axis.bounds.start[i], result.series.axis.bounds.end[i - 1]);
        }
        assert.ok(Math.abs(result.series.values[3] - (1870 + 0.25 * 3)) < 1e-2);
        const combined = combinedStandardUncertainty(result.series.uncertainty, 8, result.series.values);
        assert.ok(Number.isFinite(combined[3]) && combined[3] > 0);
    });
});

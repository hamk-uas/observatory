import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { checkLeaks, clearCaches, defaultDevice, getCacheSizes } from '@hamk-uas/jax-js-nonconsuming';

import {
    extractDlmComponent, fitDlmModel, fitDlmTrend, fitLinearTrend,
    MS_PER_GREGORIAN_YEAR, MS_PER_JULIAN_YEAR,
} from '../dist/dlm.js';
import { cfCalendarYearDays, createTimeAxis, regularTimeAxis } from '../dist/temporal.js';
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

        // Preserves physical unit and semantic variable identity of the input series.
        assert.equal(result.series.attrs.units, 'ppbv');
        assert.equal(result.series.attrs['cf:standard_name'], 'dry_atmosphere_mole_fraction_of_methane');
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
        const expectedSlope = 3.0 * (MS_PER_GREGORIAN_YEAR / DAY_MS);
        assert.ok(Math.abs(result.summary.slopePerYear - expectedSlope) < 1e-3);

        const julianResult = await fitLinearTrend(
            { axis: createTimeAxis(times, { calendar: 'julian' }), values, width: 1, attrs: { units: 'K' } },
            { range: [t0 + 5 * DAY_MS, t0 + 12 * DAY_MS], obsNoise: 'residuals' },
        );
        assert.equal(julianResult.summary.calendar, 'julian');
        assert.equal(julianResult.summary.yearDays, 365.25);
        assert.ok(Math.abs(julianResult.summary.slopePerYear - 3.0 * (MS_PER_JULIAN_YEAR / DAY_MS)) < 1e-3);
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

describe('fitDlmTrend & CF calendar periods (@observatory/data/dlm)', () => {
    it('maps CF calendars to exact year lengths and respects periodDays overrides', async () => {
        assert.equal(cfCalendarYearDays(undefined), 365.2425);
        assert.equal(cfCalendarYearDays('standard'), 365.2425);
        assert.equal(cfCalendarYearDays('gregorian'), 365.2425);
        assert.equal(cfCalendarYearDays('proleptic_gregorian'), 365.2425);
        assert.equal(cfCalendarYearDays('julian'), 365.25);
        assert.equal(cfCalendarYearDays('noleap'), 365);
        assert.equal(cfCalendarYearDays('365_day'), 365);
        assert.equal(cfCalendarYearDays('all_leap'), 366);
        assert.equal(cfCalendarYearDays('366_day'), 366);
        assert.equal(cfCalendarYearDays('360_day'), 360);
        assert.equal(cfCalendarYearDays('none'), undefined);

        // Daily series with CF noleap (365 d) vs override periodDays=365.25
        const n = 90;
        const t0 = Date.UTC(2021, 0, 1);
        const times = Float64Array.from({ length: n }, (_, i) => t0 + i * DAY_MS);
        const values = Float64Array.from({ length: n }, (_, i) =>
            1860 + 0.02 * i + 8 * Math.cos((2 * Math.PI * i) / 365) + ((i % 3) - 1) * 0.4);
        const std = new Float64Array(n).fill(0.5);

        const noleapModel = await fitDlmModel({
            axis: createTimeAxis(times, { calendar: 'noleap' }),
            values,
            width: 1,
            attrs: { units: 'ppbv' },
            uncertainty: {
                characterisation: 'characterised',
                slots: [{
                    effectId: 'mod:ch4:se',
                    name: 'se',
                    role: 'standard_error',
                    values: std,
                    signedValues: std,
                    correlation: { time: 'independent' },
                    provenance: 'declared',
                }],
            },
        }, { harmonics: 1, arOrder: 0 });

        assert.equal(noleapModel.calendar, 'noleap');
        assert.equal(noleapModel.periodDays, 365);
        assert.equal(noleapModel.seasonLength, 365);

        const overridden = await fitDlmModel({
            axis: createTimeAxis(times, { calendar: 'proleptic_gregorian' }),
            values,
            width: 1,
            attrs: { units: 'ppbv' },
        }, { harmonics: 1, arOrder: 0, periodDays: 365.25 });
        assert.equal(overridden.calendar, 'proleptic_gregorian');
        assert.equal(overridden.periodDays, 365.25);
        assert.equal(overridden.seasonLength, 365.25);
    });

    it('fits D-3 default DLM (order=1, fixed level w0=0, 2 tied harmonics, AR(1)), extracts level/slope/seasonal, forecasts, and preserves systematic bias', async () => {
        // 5 years (60 months) of calendar-monthly observations with 2 omitted months (indices 14 and 33).
        const fullAxis = regularTimeAxis({ origin: Date.UTC(2020, 0, 1), step: 'P1M' }, 60);
        const keptIndices = Array.from({ length: 60 }, (_, i) => i).filter(i => i !== 14 && i !== 33);
        const times = Float64Array.from(keptIndices, i => fullAxis.values[i]);
        const bStart = Float64Array.from(keptIndices, i => fullAxis.bounds.start[i]);
        const bEnd = Float64Array.from(keptIndices, i => fullAxis.bounds.end[i]);
        const axis = createTimeAxis(times, {
            bounds: { start: bStart, end: bEnd },
            cellBounds: { start: bStart, end: bEnd },
            calendar: 'proleptic_gregorian',
        });

        // True signal: level starts at 1850, grows at +6 ppbv/yr for 2.5 yr then +12 ppbv/yr, plus annual + semi-annual harmonics + AR(1) noise.
        let ar = 0;
        const trueLevel = new Float64Array(60);
        const trueSlopeYr = new Float64Array(60);
        const fullSignal = new Float64Array(60);
        for (let m = 0; m < 60; m++) {
            const slopeYr = m < 30 ? 6.0 : 12.0;
            trueSlopeYr[m] = slopeYr;
            trueLevel[m] = m === 0 ? 1850 : trueLevel[m - 1] + slopeYr / 12;
            const seas = 10 * Math.cos((2 * Math.PI * m) / 12) + 3 * Math.sin((4 * Math.PI * m) / 12);
            ar = 0.45 * ar + (((m * 7) % 5) - 2) * 0.25;
            fullSignal[m] = trueLevel[m] + seas + ar;
        }
        const values = Float64Array.from(keptIndices, i => fullSignal[i]);
        const randStd = new Float64Array(keptIndices.length).fill(0.6);
        const sysBias = new Float64Array(keptIndices.length).fill(4.0);

        const model = await fitDlmModel({
            axis,
            values,
            width: 1,
            attrs: { units: 'ppbv', bbox: [24, 66, 28, 69] },
            uncertainty: {
                characterisation: 'characterised',
                slots: [
                    {
                        effectId: 's:ch4:rand',
                        name: 'rand',
                        role: 'random',
                        values: randStd,
                        signedValues: randStd,
                        correlation: { time: 'independent' },
                        provenance: 'declared',
                    },
                    {
                        effectId: 's:ch4:calib',
                        name: 'calib',
                        role: 'systematic',
                        values: sysBias,
                        signedValues: sysBias,
                        correlation: { time: 'correlated' },
                        provenance: 'declared',
                    },
                ],
            },
        });

        // State vector m = 2 (trend) + 4 (2 harmonics) + 1 (AR1) = 7; level w[0] === 0; harmonic w[2..5] tied equal!
        assert.equal(model.fit.m, 7);
        assert.equal(model.seasonLength, 12);
        assert.equal(model.fit.processStd[0], 0);
        assert.equal(model.fit.processStd[2], model.fit.processStd[3]);
        assert.equal(model.fit.processStd[2], model.fit.processStd[4]);
        assert.equal(model.fit.processStd[2], model.fit.processStd[5]);
        assert.ok(Number.isFinite(model.arCoefficient));

        // Extract level + 1-year (365 d -> 12 months) forecast
        const levelRes = await extractDlmComponent(model, { component: 'level', forecastDays: 365 });
        assert.equal(levelRes.summary.nobs, 58);
        assert.equal(levelRes.summary.forecastSteps, 12);
        assert.equal(levelRes.series.values.length, 72); // 60 stuffed months + 12 forecast months
        assert.equal(levelRes.series.attrs.units, 'ppbv');

        // Smoothed level tracks trueLevel closely (including omitted month 14) and carries >= 4.0 systematic uncertainty.
        assert.ok(Math.abs(levelRes.series.values[14] - trueLevel[14]) < 2.5);
        const levelUnc = combinedStandardUncertainty(levelRes.series.uncertainty, 72, levelRes.series.values);
        assert.ok(levelUnc[20] >= 4.0, `expected systematic >= 4.0 on level, got ${levelUnc[20]}`);
        // Forecast uncertainty grows monotonically across the 12 forecast months.
        assert.ok(levelUnc[71] > levelUnc[60]);

        // Extract slope: derived unit is `ppbv year^-1`, tracks upward shift from ~6 to ~12 ppbv/yr, and cancels constant systematic offset!
        const slopeRes = await extractDlmComponent(model, { component: 'slope' });
        assert.equal(slopeRes.series.attrs.units, 'ppbv year^-1');
        assert.ok(slopeRes.series.values[45] > slopeRes.series.values[10], 'slope increases in second half');
        assert.ok(Math.abs(slopeRes.series.values[48] - 12.0) < 3.5, `expected ~12 ppbv/yr, got ${slopeRes.series.values[48]}`);
        const sysSlopeSlot = slopeRes.series.uncertainty.slots.find(s => s.effectId === 's:ch4:calib');
        assert.ok(sysSlopeSlot);
        assert.ok(Math.abs(sysSlopeSlot.values[30]) < 1e-9, `constant bias must cancel on slope, got ${sysSlopeSlot.values[30]}`);

        // Extract level+seasonal and seasonal alone
        const levelSeas = await extractDlmComponent(model, { component: 'level+seasonal' });
        const seasOnly = await extractDlmComponent(model, { component: 'seasonal' });
        for (let t = 0; t < 60; t++) {
            assert.ok(Math.abs((levelRes.series.values[t] + seasOnly.series.values[t]) - levelSeas.series.values[t]) < 1e-9);
        }
        const sysSeasSlot = seasOnly.series.uncertainty.slots.find(s => s.effectId === 's:ch4:calib');
        assert.ok(Math.abs(sysSeasSlot.values[30]) < 1e-9, 'constant bias must cancel on seasonal cycle');
    });

    it('auto-reduces harmonics to 0 on annual series and rejects explicit harmonics above Nyquist', async () => {
        const annualAxis = regularTimeAxis({ origin: Date.UTC(2010, 0, 1), step: 'P1Y' }, 12);
        const values = Float64Array.from({ length: 12 }, (_, i) => 390 + 2.2 * i + (i % 2 ? 0.3 : -0.3));
        const autoFit = await fitDlmTrend({ axis: annualAxis, values, width: 1, attrs: { units: 'ppm' } });
        assert.equal(autoFit.summary.harmonics, 0);
        assert.equal(autoFit.series.values.length, 12);

        await assert.rejects(
            () => fitDlmTrend({ axis: annualAxis, values, width: 1, attrs: { units: 'ppm' } }, { harmonics: 1 }),
            /Nyquist/,
        );
    });
});

describe('polymorphic WASM JIT execution (@observatory/data/dlm)', () => {
    function makeMonthlySynthetic(months) {
        const axis = regularTimeAxis({ origin: Date.UTC(2016, 0, 1), step: 'P1M' }, months);
        const values = Float64Array.from({ length: months }, (_, k) => {
            if (k === Math.floor(months / 3)) return NaN;
            return 1850 + 0.6 * k + 7.5 * Math.sin((2 * Math.PI * k) / 12) + (k % 2 ? 0.35 : -0.35);
        });
        const randStd = new Float64Array(months).fill(0.5);
        const sysDrift = Float64Array.from({ length: months }, (_, k) => 2.5 + 0.01 * k);
        return {
            axis,
            values,
            width: 1,
            attrs: { units: 'ppbv', 'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane' },
            uncertainty: {
                characterisation: 'characterised',
                slots: [
                    {
                        effectId: 'poly:rand',
                        name: 'rand',
                        role: 'random',
                        values: randStd,
                        signedValues: randStd,
                        correlation: { time: 'independent' },
                        provenance: 'declared',
                    },
                    {
                        effectId: 'poly:sys',
                        name: 'sys',
                        role: 'systematic',
                        values: Float64Array.from(sysDrift, Math.abs),
                        signedValues: sysDrift,
                        correlation: { time: 'correlated' },
                        provenance: 'declared',
                    },
                ],
            },
        };
    }

    it('runs on WASM with zero JIT recompilation, zero retraces, and zero array leaks across non-monotone series and forecast lengths', async () => {
        // Ensure WASM backend is initialized and start leak tracking from a clean cache state.
        await fitLinearTrend(makeMonthlySynthetic(24), { obsNoise: 'residuals' });
        assert.equal(defaultDevice(), 'wasm');
        clearCaches();
        checkLeaks.start();
        try {
            // Warm up the polymorphic kernels once on N=60, forecastDays=120.
            const warmSeries = makeMonthlySynthetic(60);
            await fitLinearTrend(warmSeries, { obsNoise: 'residuals' });
            await fitLinearTrend(warmSeries, { obsNoise: 'input' });
            const warmModel = await fitDlmModel(warmSeries, { obsNoise: 'input' });
            for (const component of ['level', 'slope', 'level+seasonal', 'seasonal']) {
                await extractDlmComponent(warmModel, { component, forecastDays: 120 });
            }

            const baselineCaches = getCacheSizes();
            assert.ok(baselineCaches.jitCompile > 0, 'expected compiled WASM kernels after warmup');

            // Exercise non-monotone lengths (longer -> shorter -> medium -> shorter) and distinct forecast horizons.
            const cases = [
                { months: 96, forecastDays: 365 },
                { months: 36, forecastDays: 60 },
                { months: 72, forecastDays: 240 },
                { months: 42, forecastDays: 90 },
            ];
            for (const { months, forecastDays } of cases) {
                const s = makeMonthlySynthetic(months);
                const linRes = await fitLinearTrend(s, { obsNoise: 'residuals' });
                const linInp = await fitLinearTrend(s, { obsNoise: 'input' });
                assert.equal(linRes.series.values.length, months);
                assert.equal(linInp.series.values.length, months);
                assert.ok(
                    Math.abs(linRes.summary.slopePerYear - linInp.summary.slopePerYear) < 0.05,
                    `N=${months}: residual vs input slope mismatch (${linRes.summary.slopePerYear} vs ${linInp.summary.slopePerYear})`,
                );
                assert.ok(Math.abs(linInp.summary.slopePerYear - 7.2) < 2.0, `N=${months}: unexpected linear slope ${linInp.summary.slopePerYear}`);

                const dlmModel = await fitDlmModel(s, { obsNoise: 'input' });
                for (const component of ['level', 'slope', 'level+seasonal', 'seasonal']) {
                    const ext = await extractDlmComponent(dlmModel, { component, forecastDays });
                    assert.equal(ext.series.values.length, months + ext.summary.forecastSteps);
                    assert.ok(ext.summary.forecastSteps > 0);
                    for (const v of ext.series.values) assert.ok(Number.isFinite(v));
                }

                assert.deepEqual(
                    getCacheSizes(),
                    baselineCaches,
                    `cache sizes grew at months=${months}, forecastDays=${forecastDays}`,
                );
            }
        } finally {
            const leakReport = checkLeaks.stop();
            assert.equal(leakReport.leaked, 0, leakReport.summary);
        }
    });
});


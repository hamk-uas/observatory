import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import { aggregateTime, alignTimeAxes, createTimeAxis, decodeCFTime, floorSampleIndex, offsetTime, parseTimeStep, parseUTC, readTemporalMetadata, readVariableTemporalMetadata, regularTimeAxis, sampleIndex, sampleTime, updateCFTimeCellMethod, validateTimeBounds } from '../dist/temporal.js';
import { parseCSVTimestamp, planCSVFeatureCube } from '../dist/csv.js';
import { aggregateTimeArray, createCSVDecoder, createCSVCube, createDataArray } from '../dist/ndarray.js';
import { lintSTACDocument } from '../dist/metadata.js';

const utc = parseUTC;
const day = 86400000;
const iso = value => new Date(value).toISOString();
const grid = (step, origin = '2020-01-01T00:40:00Z') => ({ step, origin: utc(origin) });

test('timezone-free formats use declared fixed offsets, while explicit timestamp offsets remain authoritative', () => {
    const base = { startColumn: 'time', periodMilliseconds: 0, timezoneOffsetMinutes: 120 };
    const warn = () => assert.fail('Explicit fixed offsets must not issue an assumed-UTC warning');
    const expected = utc('2025-12-31T22:00:00Z');
    for (const [timestampFormat, value, step] of [
        ['yyyyMMddHHmm', '202601010000', 'PT1H'], ['yyyy', '2026', 'P1Y'], ['yyyy-MM', '2026-01', 'P1M'],
        ['iso8601', '2026-01-01', 'P1D'], ['iso8601', '2026-01-01T00:00:00', 'PT1H'],
    ]) assert.equal(parseCSVTimestamp(value, { ...base, timestampFormat, step }, warn), expected);
    for (const timezoneOffsetMinutes of [-840, -300, 0, 330, 345, 840]) {
        assert.equal(parseCSVTimestamp('2026-01', { ...base, timezoneOffsetMinutes, timestampFormat: 'yyyy-MM', step: 'P1M' }, warn),
            utc('2026-01-01T00:00:00Z') - timezoneOffsetMinutes * 60000);
    }
    const isoSampling = { ...base, timestampFormat: 'iso8601' };
    assert.equal(parseCSVTimestamp('2026-01-01T00:00:00Z', isoSampling, warn), utc('2026-01-01T00:00:00Z'));
    assert.equal(parseCSVTimestamp('2026-01-01T00:00:00-05:00', isoSampling, warn), utc('2026-01-01T05:00:00Z'));
    for (const timezoneOffsetMinutes of [841, -841, 0.5, Infinity, NaN, '120']) {
        assert.throws(() => parseCSVTimestamp('2026', { ...base, timestampFormat: 'yyyy', step: 'P1Y', timezoneOffsetMinutes }, warn), /timezoneOffsetMinutes/);
    }
});

test('calendar grids and integration offsets use the fixed-offset calendar across UTC month/year boundaries', () => {
    const sampling = { origin: utc('2020-01-01T00:40:00+02:00'), step: 'P1M', timezoneOffsetMinutes: 120 };
    const exact = ['2019-12-31T22:40:00Z', '2020-01-31T22:40:00Z', '2020-02-29T22:40:00Z'].map(utc);
    assert.deepEqual([0, 1, 2].map(index => sampleTime(sampling, index)), exact);
    assert.equal(sampleTime({ ...sampling, step: 'P1Y' }, 1), utc('2020-12-31T22:40:00Z'));
    for (const timezoneOffsetMinutes of [-840, -345, 0, 120, 330, 840]) for (const step of ['PT7S', 'P2D', 'P3M', 'P2Y']) {
        const shifted = { step, origin: utc('2020-01-01T00:00:00Z') - timezoneOffsetMinutes * 60000, timezoneOffsetMinutes };
        for (const index of [-120, -1, 0, 1, 120]) {
            const instant = sampleTime(shifted, index);
            assert.equal(sampleIndex(shifted, instant), index);
            assert.equal(floorSampleIndex(shifted, instant - 1), index - 1);
        }
    }
    const axis = createTimeAxis(exact, { sampling, integration: { start: { minutes: -40 }, end: { months: 1, minutes: -40 } } });
    assert.equal(axis.timezoneOffsetMinutes, 120);
    assert.deepEqual([...axis.bounds.start], ['2019-12-31T22:00:00Z', '2020-01-31T22:00:00Z', '2020-02-29T22:00:00Z'].map(utc));
    assert.deepEqual([...axis.bounds.end], ['2020-01-31T22:00:00Z', '2020-02-29T22:00:00Z', '2020-03-31T22:00:00Z'].map(utc));
    validateTimeBounds(axis.bounds, 3, true);
    const irregular = createTimeAxis([sampling.origin], { timezoneOffsetMinutes: 120, integration: { start: {}, end: { months: 1 } } });
    assert.equal(irregular.bounds.end[0], exact[1]);
    assert.equal(offsetTime(sampling.origin, { months: 1 }, 120), exact[1]);
    assert.throws(() => createTimeAxis(exact, { sampling, timezoneOffsetMinutes: -300 }), /conflicts/);
    assert.throws(() => sampleTime({ ...sampling, origin: utc('2020-01-29T00:00:00+02:00') }, 1), /1 through 28/);
    assert.throws(() => sampleTime({ ...sampling, step: 'P1Y', origin: utc('2020-02-29T00:00:00+02:00') }, 1), /February 29/);
    const dstDate = { ...sampling, step: 'P1D', origin: utc('2020-03-29T00:00:00+02:00') };
    assert.equal(sampleTime(dstDate, 1) - dstDate.origin, day);
});

test('shorthand labels retain a fixed-offset origin phase instead of matching the UTC calendar label', () => {
    const base = { startColumn: 'time', periodMilliseconds: 0, origin: utc('2020-01-01T00:40:00+02:00'), timezoneOffsetMinutes: 120 };
    assert.equal(parseCSVTimestamp('2026', { ...base, timestampFormat: 'yyyy', step: 'P1Y' }, () => assert.fail()), utc('2025-12-31T22:40:00Z'));
    assert.equal(parseCSVTimestamp('2020-03', { ...base, timestampFormat: 'yyyy-MM', step: 'P1M' }, () => assert.fail()), utc('2020-02-29T22:40:00Z'));
    assert.throws(() => parseCSVTimestamp('2020-02', { ...base, timestampFormat: 'yyyy-MM', step: 'P3M' }, () => assert.fail()), /outside sampling grid/);
});

test('fixed-offset monthly CSV partitions and yearly aggregation preserve calendar boundaries and coverage', async () => {
    const sampling = { startColumn: 'month', timestampFormat: 'yyyy-MM', step: 'P1M', periodMilliseconds: 0,
        timezoneOffsetMinutes: 120, origin: utc('2020-01-01T00:00:00+02:00'), integration: { start: {}, end: { months: 1 } } };
    const feature = { effectiveProperties: {}, dataAssets: [1, 2].map((part, index) => ({ key: String(part), href: `https://example.org/${part}.csv`,
        ownProperties: { type: 'text/csv', start_datetime: index ? '2020-07-01T00:00:00+02:00' : '2020-01-01T00:00:00+02:00',
            end_datetime: index ? '2021-01-01T00:00:00+02:00' : '2020-07-01T00:00:00+02:00' } })) };
    const plan = planCSVFeatureCube(feature, { sampling, assetEnd: 'exclusive', variables: [{ name: 'value' }] });
    const decoded = [];
    const starts = [], ends = [];
    for (const [index, source] of plan.sources.entries()) {
        const decoder = createCSVDecoder({ sampling, variables: [{ name: 'value' }], document: { header: ['month', 'value'],
            rows: Array.from({ length: 6 }, (_, month) => [`2020-${String(index * 6 + month + 1).padStart(2, '0')}`, '1']) } });
        const chunk = await decoder.open(source, { signal: new AbortController().signal });
        const array = await chunk.readVariable('value');
        try {
            const coord = array.coords.get('time');
            assert.equal(coord.timezoneOffsetMinutes, 120);
            decoded.push(...coord.values); starts.push(...coord.bounds.start); ends.push(...coord.bounds.end);
        } finally { array.dispose(); chunk.dispose(); }
    }
    assert.equal(plan.sources[0].start, utc('2019-12-31T22:00:00Z'));
    assert.equal(plan.sources[0].end, plan.sources[1].start);
    assert.equal(plan.sources[1].end, utc('2020-12-31T22:00:00Z'));
    const source = createTimeAxis(decoded, { bounds: { start: Float64Array.from(starts), end: Float64Array.from(ends) }, timezoneOffsetMinutes: 120 });
    const target = regularTimeAxis({ ...sampling, step: 'P1Y' }, 1);
    const result = aggregateTime(new Float64Array(12).fill(1), source, target, { method: 'integral' });
    assert.deepEqual([...result.values], [366 * 86400]);
    assert.deepEqual([...result.coverage], [1]);
    assert.equal(target.timezoneOffsetMinutes, 120);
    const utcAxis = createTimeAxis(source.values, { bounds: source.bounds });
    assert.deepEqual([...alignTimeAxes(source, utcAxis, 'interval')], Array.from({ length: 12 }, (_, index) => index));
});

test('nonuniform CSV bounds use the declared offset and retain explicit timestamp offsets', async () => {
    const sampling = { startColumn: 'time', periodMilliseconds: 0, timestampFormat: 'iso8601', irregular: true, timezoneOffsetMinutes: 330, boundsColumns: ['begin', 'end'] };
    const decoder = createCSVDecoder({ sampling, variables: [{ name: 'value' }], document: { header: ['time', 'begin', 'end', 'value'],
        rows: [['2026-01-01T00:00:00', '2026-01-01T00:00:00', '2026-01-01T19:30:00Z', '1']] } });
    const chunk = await decoder.open({ id: 'events', href: 'https://example.org/events.csv', start: utc('2025-12-31T00:00:00Z'), end: utc('2026-01-02T00:00:00Z') }, { signal: new AbortController().signal });
    const array = await chunk.readVariable('value');
    try {
        const coord = array.coords.get('time');
        assert.equal(coord.values[0], utc('2025-12-31T18:30:00Z'));
        assert.equal(coord.bounds.start[0], coord.values[0]);
        assert.equal(coord.bounds.end[0], utc('2026-01-01T19:30:00Z'));
    } finally { array.dispose(); chunk.dispose(); }
});

test('instantaneous is explicit, distinct from unknown and incompatible with integration bounds', () => {
    const values = [0, 1000];
    const point = createTimeAxis(values, { integration: 'instantaneous' });
    const unknown = createTimeAxis(values);
    const intervals = regularTimeAxis({ origin: 0, step: 'PT1S' }, 2);
    assert.equal(point.integration, 'instantaneous');
    assert.equal(point.bounds, undefined);
    assert.equal(unknown.integration, undefined);
    assert.equal(intervals.integration, undefined);
    assert.equal(structuredClone(point).integration, 'instantaneous');
    assert.throws(() => createTimeAxis(values, { integration: 'instantaneous', bounds: intervals.bounds }), /Instantaneous/);
    const contradictory = { ...point, bounds: intervals.bounds };
    assert.throws(() => aggregateTime([1, 2], contradictory, intervals, { method: 'mean' }), /Instantaneous/);
    assert.throws(() => alignTimeAxes(contradictory, intervals, 'interval'), /Instantaneous/);
    const target = regularTimeAxis({ origin: 0, step: 'PT2S' }, 1);
    assert.deepEqual([...aggregateTime([1, 3], point, target, { method: 'mean' }).values], [2]);
    assert.throws(() => aggregateTime([1, 3], point, target, { method: 'integral' }), /Point samples/);
    for (const value of [null, false, 'unknown', 'point', 0]) assert.throws(() => createTimeAxis(values, { integration: value }), /Invalid integration/);
});

test('explicit instantaneous CSV samples preserve their declaration for calendar and irregular data', async () => {
    for (const irregular of [false, true]) {
        const sampling = { startColumn: 'time', timestampFormat: irregular ? 'iso8601' : 'yyyy', periodMilliseconds: 0,
            ...(irregular ? { irregular: true } : { step: 'P1Y' }), integration: 'instantaneous' };
        const decoder = createCSVDecoder({ sampling, variables: [{ name: 'v' }], document: { header: ['time', 'v'],
            rows: (irregular ? ['2020-01-03T04:05:06Z', '2021-07-01T12:34:56Z'] : ['2020', '2021']).map((stamp, index) => [stamp, String(index + 1)]) } });
        const chunk = await decoder.open({ id: 'points', href: 'https://example.org/points.csv', start: utc('2020-01-01T00:00:00Z'), end: utc('2022-01-01T00:00:00Z') },
            { signal: new AbortController().signal });
        const array = await chunk.readVariable('v');
        try {
            assert.equal(array.coords.get('time').integration, 'instantaneous');
            assert.equal(array.coords.get('time').bounds, undefined);
            assert.deepEqual([...await array.toTypedArray()], [1, 2]);
            const target = regularTimeAxis(grid('P2Y', '2020-01-01T00:00:00Z'), 1);
            const aggregated = await aggregateTimeArray(array, target, { method: 'mean' });
            try {
                assert.deepEqual([...await aggregated.array.toTypedArray()], [1.5]);
                assert.equal(aggregated.array.coords.get('time').integration, undefined);
                assert.ok(aggregated.array.coords.get('time').bounds);
            } finally { aggregated.array.dispose(); }
        } finally { array.dispose(); chunk.dispose(); }
        for (const conflict of [{ endColumn: 'end' }, { boundsColumns: ['begin', 'end'] }]) {
            assert.throws(() => createCSVDecoder({ sampling: { ...sampling, ...conflict }, variables: [] }), /Instantaneous/);
        }
    }
});

test('all supported units and multiples retain origin, work before it, and never depend on local timezone', () => {
    for (const step of ['PT0.001S', 'PT7S', 'PT3M', 'PT6H', 'P2D', 'P3M', 'P2Y']) {
        const sampling = grid(step);
        for (const index of [-100, -1, 0, 1, 100]) {
            const time = sampleTime(sampling, index);
            assert.equal(sampleIndex(sampling, time), index, `${step}: ${index}`);
            assert.equal(floorSampleIndex(sampling, time), index);
            assert.equal(floorSampleIndex(sampling, time - 1), index - 1);
        }
    }
    assert.equal(iso(sampleTime(grid('P1Y'), 6)), '2026-01-01T00:40:00.000Z');
    assert.equal(sampleTime(grid('PT1H30M'), 1) - grid('PT1H30M').origin, 5400000);
    assert.equal(sampleTime(grid('P1Y'), 1) - sampleTime(grid('P1Y'), 0), 366 * day);
    assert.equal(sampleTime(grid('P1Y'), 81) - sampleTime(grid('P1Y'), 80), 365 * day);
    assert.equal(iso(sampleTime(grid('P1M', '0099-12-28T12:34:56Z'), 1)), '0100-01-28T12:34:56.000Z');
    for (const step of ['P1W', 'P0Y', 'P-1M', 'PT0S', 'P1.5M', 'P1DT1H', 'PT0.0001S']) assert.throws(() => parseTimeStep(step));
    assert.throws(() => sampleTime(grid('P1M', '2020-01-29T00:00:00Z'), 1), /1 through 28/);
    assert.throws(() => sampleTime(grid('P4Y', '2020-02-29T00:00:00Z'), 1), /February 29/);
    assert.throws(() => offsetTime(utc('2020-01-31T00:00:00Z'), { months: 1 }), /impossible/);
});

test('strict UTC parsing rejects rollover, unknown offsets, precision loss and leap seconds explicitly', () => {
    assert.equal(utc('2026-01-01T02:40:00+02:00'), utc('2026-01-01T00:40:00Z'));
    for (const stamp of ['2020-02-30T00:00:00Z', '2020-01-01T24:00:00Z', '2020-01-01T00:00:00', '2020-01-01T00:00:00-00:00', '2020-01-01T00:00:00.0001Z']) assert.throws(() => utc(stamp));
    assert.throws(() => utc('2016-12-31T23:59:60Z'), /Leap-second/);
    assert.deepEqual([...decodeCFTime([0, 1], 'days since 2020-2-28')], [utc('2020-02-28T00:00:00Z'), utc('2020-02-29T00:00:00Z')]);
    assert.throws(() => decodeCFTime([0], 'days since 2020-2-30'));
    assert.throws(() => decodeCFTime([0], 'days since 2020-1-1', '360_day'), /Unsupported CF calendar/);
    assert.throws(() => decodeCFTime([0], 'seconds since 2020-1-1', 'utc'), /Unsupported CF calendar/);
    assert.throws(() => decodeCFTime([0.0001], 'seconds since 2020-1-1'), /Sub-millisecond/);
    assert.throws(() => decodeCFTime([0.000001], 'seconds since 1970-1-1'), /Sub-millisecond/);
});

test('nominal daily alignment retains exact timestamps and rejects ambiguous slots', () => {
    const sampling = { ...grid('P1D'), toleranceMilliseconds: 60000 };
    const values = [sampling.origin + 12000, sampling.origin + day - 30000];
    const axis = createTimeAxis(values, { sampling, integration: { reference: 'nominal', start: {}, end: { days: 1 } } });
    assert.deepEqual([...axis.values], values);
    assert.deepEqual([...axis.nominalValues], [sampling.origin, sampling.origin + day]);
    validateTimeBounds(axis.bounds, 2, true);
    assert.deepEqual([...alignTimeAxes(axis, regularTimeAxis(sampling, 2), 'nominal')], [0, 1]);
    assert.deepEqual([...alignTimeAxes(axis, regularTimeAxis(sampling, 2), 'interval')], [0, 1]);
    assert.throws(() => createTimeAxis([sampling.origin, sampling.origin + 100], { sampling }), /duplicate nominal slot/);
    assert.throws(() => createTimeAxis([sampling.origin + 61000], { sampling }), /tolerance/);
    assert.throws(() => createTimeAxis(values, { sampling: { ...sampling, toleranceMilliseconds: day / 2 } }), /half/);
});

test('offset origins and yearly/monthly integration bounds are independent of sample labels', () => {
    const sampling = grid('P1Y');
    const axis = createTimeAxis([sampleTime(sampling, 0), sampleTime(sampling, 1)], {
        sampling, integration: { start: { minutes: -40 }, end: { years: 1, minutes: -40 } },
    });
    assert.equal(axis.bounds.start[0], utc('2020-01-01T00:00:00Z'));
    assert.equal(axis.bounds.end[0], utc('2021-01-01T00:00:00Z'));
    validateTimeBounds(axis.bounds, 2, true);
    const csv = { startColumn: 'year', timestampFormat: 'yyyy', step: 'P1Y', periodMilliseconds: 0, origin: sampling.origin };
    assert.equal(parseCSVTimestamp('2026', csv, () => assert.fail()), utc('2026-01-01T00:40:00Z'));
    assert.equal(parseCSVTimestamp('2020-02', { ...csv, step: 'P1M', timestampFormat: 'yyyy-MM' }, () => assert.fail()), utc('2020-02-01T00:40:00Z'));
    const monthly = regularTimeAxis(grid('P1M', '2020-01-01T00:00:00Z'), 3);
    assert.deepEqual(Array.from(monthly.values, (_, index) => (monthly.bounds.end[index] - monthly.bounds.start[index]) / day), [31, 29, 31]);
});

test('calendar aggregation is duration-weighted, exposes missing coverage and handles time-major raster cells', () => {
    const source = regularTimeAxis(grid('P1M', '2020-01-01T00:00:00Z'), 12);
    const target = regularTimeAxis(grid('P1Y', '2020-01-01T00:00:00Z'), 1);
    const values = Float64Array.from({ length: 24 }, (_, index) => index % 2 ? 7 : index < 2 ? 1 : 2);
    const result = aggregateTime(values, source, target, { method: 'mean', width: 2 });
    assert.equal(result.values[0], (31 + 335 * 2) / 366);
    assert.equal(result.values[1], 7);
    assert.deepEqual([...result.coverage], [1, 1]);
    assert.deepEqual([...result.counts], [12, 12]);
    values[3] = NaN;
    const missing = aggregateTime(values, source, target, { method: 'mean', width: 2 });
    assert.ok(Number.isNaN(missing.values[1]));
    assert.equal(missing.coverage[1], 337 / 366);
    assert.equal(aggregateTime(values, source, target, { method: 'mean', width: 2, partial: 'allow' }).values[1], 7);
    const integral = aggregateTime(new Float64Array(12).fill(1), source, target, { method: 'integral' });
    assert.equal(integral.values[0], 366 * 86400);
    assert.throws(() => aggregateTime([1], target, source, { method: 'sum' }), /Splitting/);
    const totals = aggregateTime([366], target, source, { method: 'sum', splitTotals: 'proportional' });
    assert.equal(totals.values[1], 29);
});

test('event aggregation uses half-open bins without fabricating integration durations', () => {
    const target = regularTimeAxis({ origin: 0, step: 'PT1S' }, 2);
    const source = createTimeAxis([0, 3, 999, 1000, 1600]);
    const result = aggregateTime([1, 2, 3, 4, 5], source, target, { method: 'sum' });
    assert.deepEqual([...result.values], [6, 9]);
    assert.deepEqual([...result.counts], [3, 2]);
    assert.throws(() => aggregateTime([1, 2, 3, 4, 5], source, target, { method: 'integral' }), /Point samples/);
    const overlapping = createTimeAxis([0, 1], { bounds: { start: new Float64Array([0, 1]), end: new Float64Array([2, 3]) } });
    assert.throws(() => aggregateTime([1, 2], overlapping, target, { method: 'mean' }), /non-overlapping/);
});

test('CSV decodes monthly labels, shifted integration periods and irregular per-row bounds', async () => {
    const sampling = { startColumn: 'time', timestampFormat: 'yyyy-MM', step: 'P1M', origin: utc('2020-01-01T00:40:00Z'), periodMilliseconds: 0,
        integration: { start: { minutes: -40 }, end: { months: 1, minutes: -40 } } };
    const source = { id: 'a', href: 'https://example.org/a.csv', start: sampling.origin, end: utc('2020-04-01T00:40:00Z') };
    const decoder = createCSVDecoder({ sampling, variables: [{ name: 'value' }], document: { header: ['time', 'value'], rows: [['2020-01', '1'], ['2020-03', '3']] } });
    const chunk = await decoder.open(source, { signal: new AbortController().signal });
    const array = await chunk.readVariable('value');
    try {
        assert.deepEqual([...await array.toTypedArray()], [1, NaN, 3]);
        validateTimeBounds(array.coords.get('time').bounds, 3, true);
        assert.equal(array.coords.get('time').bounds.end[1], utc('2020-03-01T00:00:00Z'));
    } finally { array.dispose(); chunk.dispose(); }
    const eventDecoder = createCSVDecoder({ sampling: { startColumn: 'time', timestampFormat: 'iso8601', irregular: true, periodMilliseconds: 0, boundsColumns: ['start', 'end'] },
        variables: [{ name: 'value' }], document: { header: ['time', 'start', 'end', 'value'], rows: [
            ['2020-01-01T01:00:00Z', '2020-01-01T00:00:00Z', '2020-01-01T02:00:00Z', '5'],
            ['2020-01-05T12:00:00Z', '2020-01-01T02:00:00Z', '2020-01-06T00:00:00Z', '7'],
        ] } });
    const events = await eventDecoder.open({ ...source, start: utc('2020-01-01T00:00:00Z') }, { signal: new AbortController().signal });
    const eventArray = await events.readVariable('value');
    try {
        assert.deepEqual([...await eventArray.toTypedArray()], [5, 7]);
        assert.equal(eventArray.coords.get('time').values.length, 2);
        validateTimeBounds(eventArray.coords.get('time').bounds, 2, true);
    } finally { eventArray.dispose(); events.dispose(); }
});

test('CSV plans preserve a global phase across chunks and irregular inclusive last timestamps', () => {
    const feature = { dataAssets: [{ key: 'a', href: 'https://example.org/a.csv', ownProperties: { type: 'text/csv', start_datetime: '2020-02-01T00:00:00Z', end_datetime: '2020-03-31T23:59:59Z' } }], effectiveProperties: {} };
    const plan = planCSVFeatureCube(feature, { variables: [{ name: 'x' }], assetEnd: 'inclusive', sampling: { startColumn: 't', timestampFormat: 'iso8601', periodMilliseconds: 0, ...grid('P1M') } });
    assert.equal(plan.sources[0].start, utc('2020-02-01T00:40:00Z'));
    assert.equal(plan.sources[0].end, utc('2020-04-01T00:40:00Z'));
    const irregular = planCSVFeatureCube(feature, { variables: [{ name: 'x' }], assetEnd: 'inclusive', sampling: { startColumn: 't', timestampFormat: 'iso8601', periodMilliseconds: 0, irregular: true } });
    assert.equal(irregular.sources[0].end, utc('2020-03-31T23:59:59Z') + 1);
    const jittered = { ...feature, dataAssets: [{ ...feature.dataAssets[0], ownProperties: { type: 'text/csv', start_datetime: '2020-01-01T00:00:12Z', end_datetime: '2020-01-01T23:59:30Z' } }] };
    const approximate = planCSVFeatureCube(jittered, { variables: [{ name: 'x' }], assetEnd: 'inclusive',
        sampling: { startColumn: 't', timestampFormat: 'iso8601', periodMilliseconds: 0, ...grid('P1D', '2020-01-01T00:00:00Z'), toleranceMilliseconds: 60000 } });
    assert.equal(approximate.sources[0].start, utc('2020-01-01T00:00:00Z'));
    assert.equal(approximate.sources[0].end, utc('2020-01-03T00:00:00Z'));
});

test('ndarray aggregation preserves non-leading time axes and spatial cells', async () => {
    const source = regularTimeAxis({ origin: 0, step: 'PT1S' }, 2);
    const target = regularTimeAxis({ origin: 0, step: 'PT2S' }, 1);
    const array = await createDataArray({ name: 'raster', dims: ['x', 'time'], shape: [2, 2], values: new Float64Array([1, 3, 4, 8]),
        coords: [{ name: 'time', dim: 'time', ...source, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z' } }] });
    let result;
    try {
        result = await aggregateTimeArray(array, target, { method: 'mean' });
        assert.deepEqual(result.array.shape, [2, 1]);
        assert.deepEqual([...await result.array.toTypedArray()], [2, 6]);
        assert.deepEqual([...result.coverage], [1, 1]);
    } finally { array.dispose(); result?.array.dispose(); }
});

test('ndarray reaggregation requires bounds for temporal statistics and updates integration units consistently', async () => {
    const source = regularTimeAxis({ origin: 0, step: 'PT1S' }, 2);
    const target = regularTimeAxis({ origin: 0, step: 'PT2S' }, 1);
    const make = bounds => createDataArray({ name: 'rate', dims: ['time'], shape: [2], values: new Float64Array([2, 2]),
        attrs: { unit: 'kg s-1', units: 'kg s-1', cell_methods: 'time: mean' },
        coords: [{ name: 'time', dim: 'time', values: source.values, bounds, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z' } }] });
    const unbounded = await make(undefined);
    const bounded = await make(source.bounds);
    let result;
    try {
        await assert.rejects(aggregateTimeArray(unbounded, target, { method: 'mean' }), /requires native integration bounds/);
        await assert.rejects(aggregateTimeArray(bounded, target, { method: 'integral' }), /output unit/);
        result = await aggregateTimeArray(bounded, target, { method: 'integral', unit: 'kg' });
        assert.equal(result.array.attrs.unit, 'kg');
        assert.equal(result.array.attrs.units, 'kg');
        assert.equal(result.array.attrs.source_cell_methods, 'time: mean');
        assert.deepEqual([...await result.array.toTypedArray()], [4]);
    } finally { unbounded.dispose(); bounded.dispose(); result?.array.dispose(); }
});

test('Observatory temporal schema validates placements and nominal cadence requirements', () => {
    const schema = JSON.parse(readFileSync(new URL('../src/schemas/observatory/schema.json', import.meta.url), 'utf8'));
    const cf = JSON.parse(readFileSync(new URL('../src/schemas/stac-extensions/cf/v1.0.0/schema.json', import.meta.url), 'utf8'));
    const ajv = new Ajv({ strict: false, allErrors: true });
    addFormats(ajv); ajv.addSchema(cf);
    const validate = ajv.compile(schema);
    const integrationFields = { 'obs:integration': 'instantaneous' };
    for (const container of [
        { 'table:columns': [{ name: 'point', ...integrationFields }] },
        { 'cube:variables': { point: { dimensions: ['time'], ...integrationFields } } },
    ]) for (const document of [
        { type: 'Feature', stac_extensions: [schema.$id], properties: container },
        { type: 'Collection', stac_extensions: [schema.$id], ...container },
        { type: 'Feature', stac_extensions: [schema.$id], properties: {}, assets: { data: container } },
        { type: 'Collection', stac_extensions: [schema.$id], item_assets: { data: container } },
    ]) assert.equal(validate(document), true, JSON.stringify(validate.errors));
    const falseRegular = { 'cube:dimensions': { time: { type: 'temporal', step: 'P1D', 'obs:origin': '2020-01-01T00:00:00Z', 'obs:alignment_tolerance': 1000 } } };
    assert.equal(validate({ type: 'Feature', stac_extensions: [schema.$id], properties: falseRegular }), false);
    assert.throws(() => readTemporalMetadata(falseRegular), /nominal_step/);
    falseRegular['cube:dimensions'].time['obs:alignment_tolerance'] = 0;
    assert.equal(validate({ type: 'Feature', stac_extensions: [schema.$id], properties: falseRegular }), true);
    const time = { type: 'temporal', extent: ['2020-01-01T00:00:00Z', null], step: null, 'obs:nominal_step': 'P1D',
        'obs:origin': '2020-01-01T00:00:00Z', 'obs:alignment_tolerance': 60000,
        'obs:integration': { start: {}, end: { days: 1 }, reference: 'nominal' } };
    const doc = { type: 'Feature', stac_extensions: [schema.$id], properties: { 'cube:dimensions': { time } } };
    assert.equal(validate(doc), true, JSON.stringify(validate.errors));
    assert.equal(readTemporalMetadata(doc.properties).step, 'P1D');
    const localMonthly = { 'cube:dimensions': { time: { type: 'temporal', extent: ['2020-01-01T00:00:00+02:00', null], step: 'P1M',
        'obs:origin': '2020-01-01T00:00:00+02:00', 'obs:timezone_offset': 120, 'obs:integration': { start: {}, end: { months: 1 } } } } };
    assert.equal(validate({ ...doc, properties: localMonthly }), true, JSON.stringify(validate.errors));
    assert.equal(readTemporalMetadata(localMonthly).timezoneOffsetMinutes, 120);
    for (const offset of [0, -840, 840, 345]) {
        const properties = { 'cube:dimensions': { time: { type: 'temporal', 'obs:timezone_offset': offset } } };
        assert.equal(validate({ ...doc, properties }), true, JSON.stringify(validate.errors));
        assert.equal(readTemporalMetadata(properties).timezoneOffsetMinutes, offset);
    }
    for (const offset of [-841, 841, 0.5, '120', null]) {
        const properties = { 'cube:dimensions': { time: { type: 'temporal', 'obs:timezone_offset': offset } } };
        assert.equal(validate({ ...doc, properties }), false);
        assert.throws(() => readTemporalMetadata(properties), /offset|Offset/);
    }
    assert.equal(validate({ ...doc, properties: { 'obs:timezone_offset': 120 } }), false);
    assert.equal(validate({ ...doc, properties: { 'cube:dimensions': { x: { type: 'spatial', 'obs:timezone_offset': 120 } } } }), false);
    const monthlyFindings = lintSTACDocument({ ...doc, stac_version: '1.1.0', properties: localMonthly });
    assert.equal(monthlyFindings.some(finding => finding.code === 'variable-metadata-invalid'), false);
    const instantaneous = { 'cube:dimensions': { time: { ...time, 'obs:integration': 'instantaneous' } } };
    for (const placement of [
        { ...doc, properties: instantaneous },
        { ...doc, properties: {}, assets: { data: instantaneous } },
        { type: 'Collection', stac_extensions: [schema.$id], ...instantaneous },
        { type: 'Collection', stac_extensions: [schema.$id], item_assets: { data: instantaneous } },
    ]) assert.equal(validate(placement), true, JSON.stringify(validate.errors));
    assert.equal(readTemporalMetadata(instantaneous).integration, 'instantaneous');
    assert.equal(validate({ ...doc, properties: { 'obs:integration': 'instantaneous' } }), false);
    assert.equal(validate({ ...doc, properties: { 'cube:dimensions': { time: { type: 'spatial', 'obs:integration': 'instantaneous' } } } }), false);
    for (const value of [null, false, 'unknown', 'point', { type: 'instantaneous' }, { start: {}, end: {}, instantaneous: true }]) {
        const properties = { 'cube:dimensions': { time: { ...time, 'obs:integration': value } } };
        assert.equal(validate({ ...doc, properties }), false);
        if (value === null || typeof value !== 'object' || !('start' in value)) assert.throws(() => readTemporalMetadata(properties));
    }
    for (const change of [{ step: 'P1D' }, { 'obs:nominal_step': 'P1W' }, { type: 'spatial' }, { 'obs:integration': { start: {}, end: { weeks: 1 } } }]) {
        assert.equal(validate({ ...doc, properties: { 'cube:dimensions': { time: { ...time, ...change } } } }), false);
    }
    assert.throws(() => readTemporalMetadata({ 'cube:dimensions': { time: { ...time, 'obs:origin': '2020-01-29T00:00:00Z', 'obs:nominal_step': 'P1M' } } }), /1 through 28/);
    const variable = { dimensions: ['time'], 'cf:cell_methods': ['point'] };
    const pointMetadata = { ...instantaneous, 'cube:variables': { temperature: variable } };
    assert.equal(readTemporalMetadata(pointMetadata).integration, 'instantaneous');
    const conflicting = { ...instantaneous, 'cube:variables': { temperature: { ...variable, 'cf:cell_methods': ['mean'], 'obs:integration': 'instantaneous' } } };
    assert.throws(() => readVariableTemporalMetadata(conflicting['cube:variables'].temperature), /conflicts with instantaneous/);
    const findings = lintSTACDocument({ ...doc, stac_version: '1.1.0', properties: conflicting });
    assert.ok(findings.some(finding => finding.code === 'variable-metadata-invalid' && /instantaneous/.test(finding.message)));
});

test('variable methods and overrides distinguish shared coordinate cells from integration', () => {
    const cellBounds = { start: new Float64Array([0, 500]), end: new Float64Array([2000, 2500]) };
    const defaults = { integration: { start: { seconds: -1 }, end: {} } };
    const point = readVariableTemporalMetadata({ 'cf:cell_methods': ['point'] }, 'time', defaults);
    const pointAxis = createTimeAxis([1000, 2000], { cellBounds, ...point });
    assert.equal(pointAxis.integration, 'instantaneous');
    assert.equal(pointAxis.bounds, undefined);
    assert.equal(pointAxis.cellBounds, cellBounds);
    assert.equal(createTimeAxis([1000, 2000], { cellBounds }).bounds, undefined);
    assert.equal(createTimeAxis([1000, 2000], { cellBounds, cellMethod: 'mean' }).bounds, cellBounds);
    assert.doesNotThrow(() => createTimeAxis([0], { cellBounds: { start: new Float64Array([0]), end: new Float64Array([0]) }, cellMethod: 'point' }));
    const own = readVariableTemporalMetadata({ 'obs:integration': { start: {}, end: { seconds: 3 } } }, 'time', { integration: 'instantaneous' });
    assert.equal(createTimeAxis([0], own).bounds.end[0], 3000);
});

test('native CF point cells are not integrated by the ndarray adapter', async () => {
    const target = regularTimeAxis({ origin: 0, step: 'PT1S' }, 1);
    const array = await createDataArray({ name: 'point', dims: ['time'], shape: [1], values: new Float64Array([5]),
        attrs: { units: 'K', cell_methods: 'time: point' },
        coords: [{ name: 'time', dim: 'time', values: new Float64Array([500]), cellBounds: target.bounds, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z' } }] });
    try { await assert.rejects(aggregateTimeArray(array, target, { method: 'integral', unit: 'K s' }), /Point samples/); }
    finally { array.dispose(); }
});

test('staged means retain sample counts and partial valid durations, and reject dropped statistics', () => {
    const points = createTimeAxis([0, 10, 20, 30, 40, 50, 60, 70, 80, 1000], { integration: 'instantaneous' });
    const values = [0, 0, 0, 0, 0, 0, 0, 0, 0, 10];
    const bins = regularTimeAxis({ origin: 0, step: 'PT1S' }, 2);
    const target = regularTimeAxis({ origin: 0, step: 'PT2S' }, 1);
    const first = aggregateTime(values, points, bins, { method: 'mean' });
    assert.throws(() => aggregateTime(first.values, first.axis, target, { method: 'mean' }), /sourceAggregation/);
    const second = aggregateTime(first.values, first.axis, target, { method: 'mean', sourceAggregation: structuredClone(first.aggregation) });
    assert.equal(second.values[0], aggregateTime(values, points, target, { method: 'mean' }).values[0]);
    assert.equal(second.values[0], 1);
    assert.equal(second.counts[0], 10);
    assert.ok(Number.isNaN(second.coverage[0]));
    assert.throws(() => aggregateTime(first.values, first.axis, target, { method: 'sum', sourceAggregation: first.aggregation }), /Incompatible/);
    const invalidWeights = structuredClone(first.aggregation);
    invalidWeights.weights[0] = 0;
    assert.throws(() => aggregateTime(first.values, first.axis, target, { method: 'mean', sourceAggregation: invalidWeights }), /Invalid source/);
    assert.throws(() => aggregateTime(first.values, first.axis, regularTimeAxis({ origin: 0, step: 'PT0.5S' }, 4), { method: 'mean', sourceAggregation: first.aggregation }), /cannot be split/);
    const partialSource = createTimeAxis([0], { bounds: { start: new Float64Array([0]), end: new Float64Array([500]) } });
    const partial = aggregateTime([10], partialSource, regularTimeAxis({ origin: 0, step: 'PT1S' }, 1), { method: 'mean', partial: 'allow' });
    const partialAgain = aggregateTime(partial.values, partial.axis, partial.axis, { method: 'mean', sourceAggregation: partial.aggregation });
    assert.equal(partialAgain.coverage[0], 0.5);
    assert.ok(Number.isNaN(partialAgain.values[0]));
});

test('staged integrals are summed, not integrated a second time', async () => {
    const source = regularTimeAxis({ origin: 0, step: 'PT1S' }, 4);
    const array = await createDataArray({ name: 'rate', dims: ['time'], shape: [4], values: new Float64Array([1, 2, 3, 4]),
        attrs: { units: 'kg s-1', cell_methods: 'time: mean' },
        coords: [{ name: 'time', dim: 'time', ...source, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z' } }] });
    let first, second;
    try {
        first = await aggregateTimeArray(array, regularTimeAxis({ origin: 0, step: 'PT2S' }, 2), { method: 'integral', unit: 'kg' });
        second = await aggregateTimeArray(first.array, regularTimeAxis({ origin: 0, step: 'PT4S' }, 1), { method: 'integral' });
        assert.deepEqual([...await second.array.toTypedArray()], [10]);
        assert.equal(second.array.attrs.units, 'kg');
        assert.equal(second.coverage[0], 1);
    } finally { array.dispose(); first?.array.dispose(); second?.array.dispose(); }
});

test('ndarray reaggregation carries per-cell statistics and retains spatial cell methods', async () => {
    const source = regularTimeAxis({ origin: 0, step: 'PT1S' }, 4);
    const array = await createDataArray({ name: 'v', dims: ['x', 'time'], shape: [2, 4], values: new Float64Array([1, NaN, 3, 5, 2, 4, NaN, 8]),
        attrs: { units: 'K', cell_methods: 'area: mean time: mean (interval: 1 second)' },
        coords: [{ name: 'time', dim: 'time', ...source, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z' } }] });
    let first, second, direct;
    try {
        first = await aggregateTimeArray(array, regularTimeAxis({ origin: 0, step: 'PT2S' }, 2), { method: 'mean', partial: 'allow' });
        second = await aggregateTimeArray(first.array, regularTimeAxis({ origin: 0, step: 'PT4S' }, 1), { method: 'mean', partial: 'allow' });
        direct = await aggregateTimeArray(array, regularTimeAxis({ origin: 0, step: 'PT4S' }, 1), { method: 'mean', partial: 'allow' });
        assert.deepEqual([...await second.array.toTypedArray()], [...await direct.array.toTypedArray()]);
        assert.deepEqual([...second.coverage], [0.75, 0.75]);
        assert.equal(second.array.attrs.cell_methods, 'area: mean time: mean');
        const restored = await createDataArray({ name: first.array.name, dims: first.array.dims, shape: first.array.shape,
            attrs: first.array.attrs, values: await first.array.toTypedArray(), coords: [...first.array.coords.values()].map(coord => ({ ...coord, requiresAggregationState: undefined })) });
        try {
            await assert.rejects(aggregateTimeArray(restored, regularTimeAxis({ origin: 0, step: 'PT4S' }, 1), { method: 'mean' }), /serialized derived/);
            const restoredResult = await aggregateTimeArray(restored, regularTimeAxis({ origin: 0, step: 'PT4S' }, 1),
                { method: 'mean', partial: 'allow', sourceAggregation: structuredClone(first.array.temporalAggregation.state) });
            try { assert.deepEqual([...await restoredResult.array.toTypedArray()], [...await direct.array.toTypedArray()]); }
            finally { restoredResult.array.dispose(); }
        } finally { restored.dispose(); }
    } finally { array.dispose(); first?.array.dispose(); second?.array.dispose(); direct?.array.dispose(); }
    assert.equal(updateCFTimeCellMethod('time: mean area: maximum', 'time', 'sum'), 'time: sum area: maximum');
    assert.throws(() => updateCFTimeCellMethod('time: area: mean', 'time', 'sum'), /Combined-axis/);
    assert.throws(() => updateCFTimeCellMethod('time: mean within years time: mean over years', 'time', 'sum'), /climatological/);
    assert.deepEqual([...decodeCFTime([0, 1], 'seconds since 1970-01-01 00:00:00 UTC')], [0, 1000]);
    assert.deepEqual([...decodeCFTime([0, 1], 'hours since 1970-01-01 00:00:00 GMT')], [0, 3600000]);
});

test('CSV variable overrides, canonical steps and support-based loading work together', async () => {
    const variables = [{ name: 'point', metadata: { 'cf:cell_methods': ['point'] } }, { name: 'average', metadata: { 'obs:integration': { start: { hours: -1 }, end: {} } } }];
    const plan = { sources: [{ id: 'a', href: 'https://example.org/a.csv', start: 3600000, end: 7200000 }], variables, chunkVariables: {} };
    const cube = createCSVCube(plan, { sampling: { startColumn: 'time', timestampFormat: 'iso8601', step: 'PT1H', periodMilliseconds: 0 },
        documents: new Map([['a', { header: ['time', 'point', 'average'], rows: [['1970-01-01T01:00:00Z', '5', '7']] }]]) });
    try {
        const loaded = [];
        for await (const event of cube.stream({ variables: ['point', 'average'], start: 0, end: 3600000 })) loaded.push(event);
        assert.equal(loaded.length, 1);
        assert.equal(loaded[0].status, 'loaded');
        const point = loaded[0].chunk.variables.get('point').coords.get('time');
        const average = loaded[0].chunk.variables.get('average').coords.get('time');
        assert.equal(point.integration, 'instantaneous');
        assert.equal(point.bounds, undefined);
        assert.equal(average.bounds.start[0], 0);
        assert.equal(average.bounds.end[0], 3600000);
        assert.equal(point.attrs.sampling_step, 'PT1H');
        assert.equal(point.attrs.sampling_period_ms, 3600000);
    } finally { cube.dispose(); }
    const decoder = createCSVDecoder({ sampling: { startColumn: 't', timestampFormat: 'yyyy', step: 'P1Y', periodMilliseconds: 0 },
        variables: [{ name: 'v', metadata: { nodata: -9999 } }], document: { header: ['t', 'v'], rows: [['2020', '-9999.0']] } });
    const chunk = await decoder.open({ id: 'year', href: 'https://example.org/y.csv', start: Date.UTC(2020, 0, 1), end: Date.UTC(2021, 0, 1) }, { signal: new AbortController().signal });
    const value = await chunk.readVariable('v');
    try {
        assert.equal(value.coords.get('time').attrs.sampling_calendar_step, 'P1Y');
        assert.equal(value.coords.get('time').attrs.sampling_period_ms, undefined);
        assert.ok(Number.isNaN((await value.toTypedArray())[0]));
    } finally { value.dispose(); chunk.dispose(); }
});

test('unknown per-row support loads conservatively and overlapping CSV observations remain representable', async () => {
    const variables = [{ name: 'point', metadata: { 'obs:integration': 'instantaneous' } }, { name: 'mean' }];
    const cube = createCSVCube({ sources: [{ id: 'events', href: 'https://example.org/events.csv', start: 10000, end: 20000 }], variables, chunkVariables: {} },
        { sampling: { startColumn: 't', timestampFormat: 'iso8601', irregular: true, periodMilliseconds: 0, boundsColumns: ['b', 'e'] },
            documents: new Map([['events', { header: ['t', 'b', 'e', 'point', 'mean'], rows: [
                ['1970-01-01T00:00:10Z', '1970-01-01T00:00:00Z', '1970-01-01T00:00:02Z', '1', '3'],
                ['1970-01-01T00:00:11Z', '1970-01-01T00:00:01Z', '1970-01-01T00:00:03Z', '2', '4'],
            ] }]]) });
    try {
        assert.equal(cube.sources[0].coverage, null);
        const events = [];
        for await (const event of cube.stream({ variables: ['point', 'mean'], start: 0, end: 1000 })) events.push(event);
        assert.equal(events.length, 1);
        assert.equal(events[0].status, 'loaded');
        assert.equal(events[0].chunk.variables.get('point').coords.get('time').bounds, undefined);
        assert.deepEqual([...events[0].chunk.variables.get('mean').coords.get('time').bounds.start], [0, 1000]);
    } finally { cube.dispose(); }
});

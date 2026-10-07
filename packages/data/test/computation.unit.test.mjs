import test from 'node:test';
import assert from 'node:assert/strict';
import { ComputationRuntime, createMemoryComputationSource } from '../dist/computation.js';
import { createTimeAxis, regularTimeAxis } from '../dist/temporal.js';

const hour = 3600000;
const graph = (step = 'PT3H', sampling = {}, partial = 'allow') => ({
    nodes: [
        { id: 'source', kind: 'source', source: 's' },
        { id: 'variable', kind: 'variable', input: 'source', variable: 'flux' },
        { id: 'mean', kind: 'temporal-mean', input: 'variable', sampling: { origin: 0, step, ...sampling }, partial },
    ], output: 'mean',
});
const series = (axis, values, width = 1) => ({ axis, values: Float64Array.from(values), width, attrs: { units: 'mol', cell_methods: `area: sum time: ${axis.bounds ? 'mean' : 'point'}` } });
const hourly = (count = 12) => series(regularTimeAxis({ origin: 0, step: 'PT1H' }, count), Array.from({ length: count }, (_, i) => i));
const setup = (data = hourly(), options) => {
    const runtime = new ComputationRuntime(options);
    const reads = [];
    const source = createMemoryComputationSource(new Map([['flux', data]]));
    runtime.setSource('s', { read: (...args) => { reads.push(args.slice(0, 2)); return source.read(...args); } });
    return { runtime, reads, source };
};

test('evaluates only demanded whole bins, sharing overlapping windows and equivalent serialized graphs', async () => {
    const { runtime, reads } = setup();
    try {
        const plan = JSON.parse(JSON.stringify(graph()));
        assert.equal(reads.length, 0);
        const first = await runtime.evaluate(plan, { range: [hour, 2 * hour] });
        assert.deepEqual([...first.values], [1]);
        assert.deepEqual(reads, [['flux', [0, 3 * hour]]]);
        assert.equal(first.attrs.units, 'mol');
        assert.equal(first.attrs.cell_methods, 'area: sum time: mean');
        assert.deepEqual([...first.coverage], [1]);
        assert.deepEqual([...first.counts], [3]);
        const computations = runtime.cacheInfo.computations;
        await runtime.evaluate(graph(), { range: [hour + 1, 2 * hour + 1] });
        assert.equal(runtime.cacheInfo.computations, computations);
        const next = await runtime.evaluate(graph(), { range: [2 * hour, 4 * hour] });
        assert.deepEqual([...next.values], [1, 4]);
        assert.equal(reads.length, 2);
        assert.deepEqual(reads[1][1], [3 * hour, 6 * hour]);
        assert.deepEqual([...next.aggregation.counts], [3, 3]);
    } finally { runtime.dispose(); }
});

test('preserves fixed-offset leap-year bins and partial coverage instead of changing means with zoom', async () => {
    const origin = Date.parse('2020-01-01T00:00:00+02:00');
    const axis = regularTimeAxis({ origin, step: 'P1M', timezoneOffsetMinutes: 120 }, 2);
    const { runtime, reads } = setup(series(axis, [0, 60]));
    try {
        const plan = graph('P1Y', { origin: -120 * 60000, timezoneOffsetMinutes: 120 });
        const result = await runtime.evaluate(plan, { range: [origin + hour, origin + 2 * hour] });
        assert.equal(result.values[0], 29);
        assert.equal(result.coverage[0], 60 / 366);
        assert.equal(result.axis.bounds.end[0], Date.parse('2021-01-01T00:00:00+02:00'));
        assert.equal(reads[0][1][0], origin);
        const rejected = await runtime.evaluate(graph('P1Y', { origin: -120 * 60000, timezoneOffsetMinutes: 120 }, 'reject'), { range: [origin, origin + hour] });
        assert.ok(Number.isNaN(rejected.values[0]));
        assert.equal(rejected.counts[0], 2);
    } finally { runtime.dispose(); }
});

test('retains sufficient statistics for chained means and time-major raster cells', async () => {
    const axis = createTimeAxis([...Array.from({ length: 9 }, (_, i) => i * 60000), hour], { integration: 'instantaneous' });
    const data = series(axis, [...Array.from({ length: 9 }, () => [0, 2]).flat(), 10, 12], 2);
    const { runtime } = setup(data);
    try {
        const plan = graph('PT1H');
        plan.nodes.push({ id: 'daily', kind: 'temporal-mean', input: 'mean', sampling: { origin: 0, step: 'P1D' } });
        plan.output = 'daily';
        const result = await runtime.evaluate(plan, { range: [0, hour] });
        assert.deepEqual([...result.values], [1, 3]);
        assert.deepEqual([...result.counts], [10, 10]);
        assert.equal(result.width, 2);
        assert.equal(result.aggregation.weighting, 'sample');
        assert.ok(result.coverage.every(Number.isNaN));
    } finally { runtime.dispose(); }
});

test('sums calendar-month totals, retaining coverage and separating sum and mean caches', async () => {
    const start = Date.UTC(2024, 0, 1), end = Date.UTC(2025, 0, 1);
    const axis = regularTimeAxis({ origin: start, step: 'P1M' }, 12);
    const values = Array.from({ length: 12 }, (_, i) => i + 1);
    const { runtime } = setup(series(axis, values));
    const sum = graph('P1Y', { origin: start }, 'reject');
    sum.nodes[2].kind = 'temporal-sum';
    try {
        const result = await runtime.evaluate(sum, { range: [start, end] });
        assert.deepEqual([...result.values], [78]);
        assert.deepEqual([...result.counts], [12]);
        assert.deepEqual([...result.coverage], [1]);
        assert.equal(result.attrs.cell_methods, 'area: sum time: sum');
        assert.equal(result.attrs.temporal_aggregation, 'sum');
        const mean = await runtime.evaluate(graph('P1Y', { origin: start }), { range: [start, end] });
        assert.ok(mean.values[0] < 12);
        assert.equal(mean.attrs.temporal_aggregation, 'mean');
        const partial = series(regularTimeAxis({ origin: start, step: 'P1M' }, 11), values.slice(0, 11));
        runtime.setSource('s', createMemoryComputationSource(new Map([['flux', partial]])));
        const incomplete = await runtime.evaluate(sum, { range: [start, end] });
        assert.ok(Number.isNaN(incomplete.values[0]));
        assert.equal(incomplete.counts[0], 11);
        assert.ok(incomplete.coverage[0] < 1);
    } finally { runtime.dispose(); }
});

test('updates temporal metadata without losing units or spatial cell methods', async () => {
    const data = hourly();
    data.axis = createTimeAxis(data.axis.values, { integration: 'instantaneous' });
    data.attrs.cell_methods = 'area: sum time: point';
    data.attrs = { ...data.attrs, dimensions: ['time', 'x'], 'cf:cell_methods': ['point', 'sum'],
        'obs:integration': 'instantaneous', sampling_step: 'PT1H', sampling_period_ms: hour, scale_factor: 10 };
    const { runtime } = setup(data);
    try {
        const result = await runtime.evaluate(graph('P1M'), { range: [0, hour] });
        assert.equal(result.attrs.units, 'mol');
        assert.deepEqual(result.attrs['cf:cell_methods'], ['mean', 'sum']);
        assert.deepEqual(result.attrs['obs:integration'], { start: {}, end: { months: 1 } });
        assert.equal(result.attrs.sampling_step, 'P1M');
        assert.equal(result.attrs.sampling_calendar_step, 'P1M');
        assert.equal(result.attrs.sampling_period_ms, undefined);
        assert.equal(result.attrs.scale_factor, undefined);
        assert.throws(() => createMemoryComputationSource(new Map([['flux', { ...result, aggregation: undefined }]])), /sufficient/);
    } finally { runtime.dispose(); }
});

test('cancels the source read when its last consumer leaves', async () => {
    const runtime = new ComputationRuntime();
    let start;
    const started = new Promise(resolve => { start = resolve; });
    let sourceSignal;
    runtime.setSource('s', { read(_variable, _range, signal) {
        sourceSignal = signal;
        start();
        return new Promise((_resolve, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
    } });
    try {
        const controller = new AbortController();
        const pending = runtime.evaluate(graph(), { range: [0, hour], signal: controller.signal });
        await started;
        controller.abort();
        await assert.rejects(pending, { name: 'AbortError' });
        await new Promise(resolve => setTimeout(resolve, 0));
        assert.equal(sourceSignal.aborted, true);
        assert.equal(runtime.cacheInfo.pending, 0);
    } finally { runtime.dispose(); }
});

test('source selection retains end-labelled and overlapping interval support', async () => {
    const axis = createTimeAxis([hour, 2 * hour], { bounds: {
        start: Float64Array.from([0, hour / 2]), end: Float64Array.from([hour, 2 * hour]),
    } });
    const { runtime } = setup(series(axis, [2, 4]));
    try {
        const plan = { ...graph(), output: 'variable' };
        const result = await runtime.evaluate(plan, { range: [hour / 2, hour] });
        assert.deepEqual([...result.values], [2, 4]);
        await assert.rejects(runtime.evaluate(graph(), { range: [0, hour] }), /non-overlapping/);
    } finally { runtime.dispose(); }
});

test('one cancelled consumer does not cancel work still requested by another', async () => {
    const runtime = new ComputationRuntime();
    const source = createMemoryComputationSource(new Map([['flux', hourly()]]));
    let start, release;
    const started = new Promise(resolve => { start = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    let reads = 0;
    runtime.setSource('s', { async read(...args) { reads++; start(); await gate; return source.read(...args); } });
    try {
        const controller = new AbortController();
        const first = runtime.evaluate(graph(), { range: [0, hour], signal: controller.signal });
        const second = runtime.evaluate(graph(), { range: [hour, 2 * hour] });
        await started;
        controller.abort();
        await assert.rejects(first, { name: 'AbortError' });
        release();
        assert.deepEqual([...(await second).values], [1]);
        assert.equal(reads, 1);
    } finally { release(); runtime.dispose(); }
});

test('invalidating a pending source rejects obsolete work and cannot repopulate its cache', async () => {
    const runtime = new ComputationRuntime();
    let start, release;
    const started = new Promise(resolve => { start = resolve; });
    const gate = new Promise(resolve => { release = resolve; });
    runtime.setSource('s', { async read() { start(); await gate; return hourly(); } });
    try {
        const old = runtime.evaluate(graph(), { range: [0, hour] });
        await started;
        runtime.setSource('s', createMemoryComputationSource(new Map([['flux', series(hourly(3).axis, [9, 9, 9])]])));
        await assert.rejects(old, { name: 'AbortError' });
        release();
        assert.deepEqual([...(await runtime.evaluate(graph(), { range: [0, hour] })).values], [9]);
        assert.deepEqual([...(await runtime.evaluate(graph(), { range: [hour, 2 * hour] })).values], [9]);
    } finally { release(); runtime.dispose(); }
});

test('invalidates only dependent variables and retries failures without success-shaped fallbacks', async () => {
    const { runtime, reads, source } = setup();
    try {
        await runtime.evaluate(graph(), { range: [0, hour] });
        runtime.invalidateSource('s', new Set(['unrelated']));
        await runtime.evaluate(graph(), { range: [0, hour] });
        assert.equal(reads.length, 1);
        runtime.invalidateSource('s', new Set(['flux']));
        await runtime.evaluate(graph(), { range: [0, hour] });
        assert.equal(reads.length, 2);
        let fail = true;
        runtime.setSource('s', { read: (...args) => {
            if (fail) { fail = false; throw new Error('Source unavailable'); }
            return source.read(...args);
        } });
        await assert.rejects(runtime.evaluate(graph(), { range: [0, hour] }), /Source unavailable/);
        assert.deepEqual([...(await runtime.evaluate(graph(), { range: [0, hour] })).values], [1]);
    } finally { runtime.dispose(); }
});

test('bounds cache memory and entry count without evicting active work as a failure', async () => {
    for (const options of [{ maxCacheBytes: 0 }, { maxCacheEntries: 2, maxCacheBytes: 1024 }]) {
        const { runtime } = setup(hourly(), options);
        try {
            const result = await runtime.evaluate(graph(), { range: [0, 12 * hour] });
            assert.deepEqual([...result.values], [1, 4, 7, 10]);
            assert.ok(runtime.cacheInfo.bytes <= (options.maxCacheBytes ?? Infinity));
            assert.ok(runtime.cacheInfo.entries <= (options.maxCacheEntries ?? 4096));
            assert.equal(runtime.cacheInfo.pending, 0);
        } finally { runtime.dispose(); }
    }
});

test('reports progress and cooperatively cancels unneeded bins', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const { runtime, source } = setup(hourly(60));
    let reads = 0;
    runtime.setSource('s', { read(...args) { now += 2; reads++; return source.read(...args); } });
    const controller = new AbortController();
    const progress = [];
    try {
        await assert.rejects(runtime.evaluate(graph('PT1H'), {
            range: [0, 60 * hour], signal: controller.signal,
            onProgress(event) { progress.push(event); if (event.completed === 32) controller.abort(); },
        }), { name: 'AbortError' });
        assert.equal(reads, 32);
        assert.equal(progress[0].status, 'running');
        assert.equal(progress.at(-1).status, 'cancelled');
    } finally { runtime.dispose(); }
});

test('source invalidation between bins cannot mix snapshots in one result', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const { runtime, source } = setup(hourly(60));
    runtime.setSource('s', { read(...args) { now += 2; return source.read(...args); } });
    try {
        await assert.rejects(runtime.evaluate(graph('PT1H'), {
            range: [0, 60 * hour],
            onProgress(event) {
                if (event.status === 'running' && event.completed === 32) {
                    runtime.setSource('s', createMemoryComputationSource(new Map([['flux', hourly(60)]])));
                }
            },
        }), { name: 'AbortError' });
        assert.equal(runtime.cacheInfo.entries, 0);
    } finally { runtime.dispose(); }
});

test('fast cold and cached bins do not schedule per-bin-count timers or progress messages', async t => {
    t.mock.method(performance, 'now', () => 0);
    const timer = t.mock.method(globalThis, 'setTimeout', setTimeout);
    const { runtime } = setup(hourly(1200));
    try {
        for (let attempt = 0; attempt < 2; attempt++) {
            const progress = [];
            const result = await runtime.evaluate(graph('PT3H'), { range: [0, 1200 * hour], onProgress: event => progress.push(event) });
            assert.equal(result.values.length, 400);
            assert.equal(result.values[0], 1);
            assert.equal(result.values.at(-1), 1198);
            assert.deepEqual(progress.map(event => event.status), ['running', 'completed']);
            assert.equal(timer.mock.callCount(), 0);
        }
    } finally { runtime.dispose(); }
});

test('time-budget yielding processes cancellation during nested graph evaluation', async t => {
    let now = 0;
    t.mock.method(performance, 'now', () => now);
    const { runtime, source } = setup(hourly(120));
    let reads = 0;
    const controller = new AbortController();
    runtime.setSource('s', { read(...args) { now += 2; reads++; return source.read(...args); } });
    const plan = graph('PT1H');
    plan.nodes.push({ id: 'year', kind: 'temporal-mean', input: 'mean', sampling: { origin: 0, step: 'P1Y' } });
    plan.output = 'year';
    const timer = setTimeout(() => controller.abort(), 0);
    try {
        await assert.rejects(runtime.evaluate(plan, { range: [0, hour], signal: controller.signal }), { name: 'AbortError' });
        assert.ok(reads > 0 && reads < 32, `Expected cancellation after a time slice, read ${reads} bins`);
    } finally { clearTimeout(timer); runtime.dispose(); }
});

test('three-hour aggregation avoids thousands of Chrome-clamped timer waits', async t => {
    const bins = 20_000;
    const axis = regularTimeAxis({ origin: 0, step: 'PT30M' }, bins * 6);
    const { runtime } = setup(series(axis, Array.from({ length: bins * 6 }, (_, i) => i % 6)));
    const originalTimer = setTimeout;
    const timer = t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => originalTimer(callback, Math.max(4, delay ?? 0), ...args));
    let messages = 0;
    const start = performance.now();
    try {
        const result = await runtime.evaluate(graph('PT3H'), { range: [0, bins * 3 * hour], onProgress: () => messages++ });
        const elapsed = performance.now() - start;
        assert.equal(result.values.length, bins);
        assert.ok(result.values.every(value => value === 2.5));
        assert.ok(result.counts.every(count => count === 6));
        assert.ok(result.coverage.every(coverage => coverage === 1));
        assert.ok(timer.mock.callCount() < 400, `Too many clamped timer yields: ${timer.mock.callCount()}`);
        assert.ok(messages < 150, `Too many progress messages: ${messages}`);
        assert.ok(elapsed < 6000, `Three-hour aggregation took ${elapsed.toFixed(0)} ms`);
    } finally { runtime.dispose(); }
});

test('rejects cycles, duplicate ids, missing nodes, bad ranges and splitting derived bins', async () => {
    const { runtime } = setup();
    try {
        const cycle = graph(); cycle.nodes[2].input = 'mean';
        await assert.rejects(runtime.evaluate(cycle, { range: [0, hour] }), /cycle/);
        const duplicate = graph(); duplicate.nodes.push(duplicate.nodes[0]);
        await assert.rejects(runtime.evaluate(duplicate, { range: [0, hour] }), /Duplicate/);
        await assert.rejects(runtime.evaluate({ ...graph(), output: 'absent' }, { range: [0, hour] }), /Unknown/);
        await assert.rejects(runtime.evaluate(graph(), { range: [0, 0] }), /positive/);
        const split = graph(); split.nodes.push({ id: 'split', kind: 'temporal-mean', input: 'mean', sampling: { origin: 0, step: 'PT4H' } }); split.output = 'split';
        await assert.rejects(runtime.evaluate(split, { range: [0, hour] }), /cannot be split/);
    } finally { runtime.dispose(); }
});

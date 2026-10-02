import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planRasterMosaic, rasterWindowParts, readRasterMosaicWindow } from '../dist/index.js';

const partition = (id, y, extra = {}) => ({
    id, href: `https://example.org/${id}.tif`, itemHref: `https://example.org/${id}.json`, assetKey: 'data',
    projection: 'EPSG:3067', origin: [500000, y], resolution: [16, -16], shape: [2, 3], chunks: [2, 2],
    start: 0, end: 1000, ...extra,
});

test('plans Items as aligned spatial superchunks independent of their enumeration order', () => {
    const plan = planRasterMosaic([partition('south', 6999968), partition('north', 7000000)]);
    assert.deepEqual(plan.shape, [4, 3]);
    assert.deepEqual(plan.origin, [500000, 7000000]);
    assert.deepEqual(plan.partitions.map(part => [part.id, part.offset]), [['north', [0, 0]], ['south', [2, 0]]]);
    const parts = rasterWindowParts(plan, 0, { origin: [1, 1], shape: [2, 2] });
    assert.deepEqual(parts.map(part => [part.partition.id, part.origin, part.shape, part.target]),
        [['north', [1, 1], [1, 2], [0, 0]], ['south', [0, 1], [1, 2], [1, 0]]]);
    assert.deepEqual(rasterWindowParts(plan, 1000, { origin: [1, 1], shape: [2, 2] }), []);
});

test('reads exact native values across an Item seam and partial edge chunks', async () => {
    const plan = planRasterMosaic([partition('north', 7000000), partition('south', 6999968)]);
    const calls = [];
    const values = await readRasterMosaicWindow(plan, 1, { origin: [1, 1], shape: [2, 2] }, async (part, indices) => {
        calls.push([part.id, indices]);
        const column = indices[1] * 2, width = Math.min(2, 3 - column);
        return { origin: [0, column], shape: [2, width],
            values: Float64Array.from({ length: 2 * width }, (_, i) => (part.id === 'north' ? 0 : 6) + Math.floor(i / width) * 3 + column + i % width) };
    }, new AbortController().signal);
    assert.deepEqual([...values], [4, 5, 7, 8]);
    assert.deepEqual(calls, [['north', [0, 0]], ['north', [0, 1]], ['south', [0, 0]], ['south', [0, 1]]]);
});

test('preserves gaps as NaN and distinguishes spatial overlap from another epoch', async () => {
    const plan = planRasterMosaic([partition('north', 7000000), partition('south', 6999936)]);
    const values = await readRasterMosaicWindow(plan, 1, { origin: [2, 0], shape: [2, 3] }, async () => { throw Error('Gap must not read a chunk'); }, new AbortController().signal);
    assert.ok(values.every(Number.isNaN));
    assert.doesNotThrow(() => planRasterMosaic([partition('old', 7000000), partition('new', 7000000, { start: 1000, end: 2000 })]));
    assert.throws(() => planRasterMosaic([partition('a', 7000000), partition('b', 6999984)]), /Overlapping/);
});

test('rejects incompatible grids, duplicate identities, invalid windows and unbounded allocations', async () => {
    for (const part of [
        partition('b', 6999967), partition('b', 6999968, { resolution: [32, -16] }),
        partition('b', 6999968, { projection: 'EPSG:4326' }), partition('a', 6999968),
    ]) assert.throws(() => planRasterMosaic([partition('a', 7000000), part]), /grid|Duplicate|aligned/);
    const plan = planRasterMosaic([partition('a', 7000000)]);
    assert.throws(() => rasterWindowParts(plan, 0, { origin: [-1, 0], shape: [1, 1] }), /Invalid/);
    assert.throws(() => rasterWindowParts(plan, 0, { origin: [0, 0], shape: [3, 3] }), /Invalid/);
    const large = planRasterMosaic([partition('large', 7000000, { shape: [4096, 4096] })]);
    await assert.rejects(readRasterMosaicWindow(large, 0, { origin: [0, 0], shape: large.shape }, async () => { throw Error('Must not load'); }, new AbortController().signal), /32 MiB/);
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(readRasterMosaicWindow(plan, 0, { origin: [0, 0], shape: [1, 1] }, async () => { throw Error('Must not load'); }, controller.signal), /abort/i);
});

test('rejects malformed chunk output instead of silently leaving missing cells', async () => {
    const plan = planRasterMosaic([partition('a', 7000000)]);
    await assert.rejects(readRasterMosaicWindow(plan, 0, { origin: [0, 0], shape: [1, 1] },
        async () => ({ values: new Float64Array([1]), origin: [0, 0], shape: [1, 1] }), new AbortController().signal), /Invalid raster chunk/);
});

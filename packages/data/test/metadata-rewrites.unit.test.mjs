import assert from 'node:assert/strict';
import test from 'node:test';
import { applyPatch } from 'diff';
import { MetadataRewriteSession } from '../dist/metadata.js';

const rule = { asset: 'item.json', reason: 'Verified source correction.' };

test('asset additions are detected automatically and included in delivered notices', t => {
    t.mock.method(console, 'warn', () => {});
    for (const source of [{}, { assets: { data: { href: 'original.nc' } } }]) {
        const delivered = [];
        const session = new MetadataRewriteSession('source', 'STAC', rewrite => delivered.push(rewrite));
        const result = session.apply(rule, source, draft => ({
            ...draft, assets: { ...draft.assets, areas: { href: 'areas.xlsx' }, second: { href: 'second.xlsx' } },
        }));
        assert.deepEqual(delivered[0].addedAssets, ['areas', 'second']);
        assert.equal(applyPatch(`${JSON.stringify(source, null, 2)}\n`, delivered[0].diff), `${JSON.stringify(result, null, 2)}\n`);
        session.apply(rule, result, draft => { draft.assets.areas.title = 'Updated'; return draft; });
        assert.equal(delivered[1].addedAssets, undefined);
        session.apply(rule, result, draft => { delete draft.assets.areas; return draft; });
        assert.equal(delivered[2].addedAssets, undefined);
    }
});

test('a rule that only changes metadata automatically emits a warning and an exact diff', t => {
    const log = t.mock.method(console, 'warn', () => {});
    const delivered = [];
    const session = new MetadataRewriteSession('https://example.org/item.json', 'STAC', rewrite => delivered.push(rewrite));
    const source = { properties: { old: 1 }, bbox: [1, 2, 3, 4] };
    const original = structuredClone(source);
    const result = session.run(source, [
        { ...rule, matches: () => false, transform: () => assert.fail('Unmatched rule executed') },
        { ...rule, matches: () => true, transform: draft => {
            delete draft.properties.old;
            draft.properties.collection = 'verified';
            draft.bbox[2] = 5;
            return draft;
        } },
    ]);
    assert.deepEqual(source, original);
    assert.equal(session.rewrites.length, 1);
    assert.deepEqual(delivered, session.rewrites);
    const [notice] = delivered;
    assert.equal(notice.target, 'STAC');
    assert.match(notice.message, /^Emergency STAC metadata fix/);
    assert.match(notice.message, /Verified source correction/);
    assert.match(notice.message, /Published STAC and data values are unchanged/);
    assert.equal(applyPatch(`${JSON.stringify(source, null, 2)}\n`, notice.diff), `${JSON.stringify(result, null, 2)}\n`);
    assert.equal(log.mock.callCount(), 1);
});

test('nested no-op and already-corrected rules do not emit warnings', t => {
    const log = t.mock.method(console, 'warn', () => {});
    const session = new MetadataRewriteSession('source', 'STAC', () => assert.fail('No-op was reported'));
    const source = { links: [{ href: 'correct' }] };
    assert.deepEqual(session.apply(rule, source, draft => { draft.links[0].href = 'correct'; return draft; }), source);
    assert.deepEqual(session.rewrites, []);
    assert.equal(log.mock.callCount(), 0);
});

test('failed transformations leave the source and notice collection unchanged', () => {
    const session = new MetadataRewriteSession('source', 'STAC');
    const source = { nested: { value: 1 } };
    assert.throws(() => session.apply(rule, source, draft => { draft.nested.value = 2; throw new Error('Invalid correction'); }), /Invalid correction/);
    assert.deepEqual(source, { nested: { value: 1 } });
    assert.deepEqual(session.rewrites, []);
});

test('a failing notice recipient prevents release of rewritten metadata', () => {
    const session = new MetadataRewriteSession('source', 'STAC', () => { throw new Error('Notice unavailable'); });
    const source = { value: 1 };
    assert.throws(() => session.apply(rule, source, draft => ({ ...draft, value: 2 })), /Notice unavailable/);
    assert.deepEqual(source, { value: 1 });
    assert.deepEqual(session.rewrites, []);
});

test('a missing identifier or reason is rejected before a rule executes', () => {
    const session = new MetadataRewriteSession('source', 'STAC');
    for (const invalid of [{ ...rule, reason: ' ' }, { ...rule, asset: '' }]) {
        assert.throws(() => session.apply(invalid, {}, () => assert.fail('Invalid rule executed')), /identifier and a reason/);
    }
});

test('Zarr rewrites retain automatic notices without a live UI recipient', t => {
    t.mock.method(console, 'warn', () => {});
    const session = new MetadataRewriteSession('store.zarr', 'Zarr');
    session.apply({ ...rule, asset: 'zarr.json' }, {}, () => ({ 'proj:code': 'EPSG:4326' }));
    assert.equal(session.rewrites.length, 1);
    assert.equal(session.rewrites[0].target, 'Zarr');
    assert.match(session.rewrites[0].message, /Emergency Zarr metadata fix/);
    assert.match(session.rewrites[0].diff, /^\+.*"proj:code": "EPSG:4326"/m);
});

test('adding a missing value automatically produces a removal/addition diff', t => {
    t.mock.method(console, 'warn', () => {});
    const session = new MetadataRewriteSession('source', 'STAC');
    assert.equal(session.apply(rule, undefined, () => 'collection'), 'collection');
    assert.match(session.rewrites[0].diff, /-\(missing\)\n\+"collection"/);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
    combineLinearUncertaintyStates,
    combinedStandardUncertainty,
    createUncertaintySlot,
    discoverVariableUncertainties,
    groupedStandardUncertainties,
    multiplyUncertaintyStates,
    parseUNCv1ErrorCorrelation,
    parseUNCv2ErrorCorrelation,
    scaleUncertaintyState,
} from '../dist/uncertainty.js';
import { ComputationRuntime, createMemoryComputationSource } from '../dist/computation.js';
import { createTimeAxis, regularTimeAxis } from '../dist/temporal.js';
import { listFeatureVariables } from '../dist/csv.js';
import { DataFeature, STACFeature } from '../dist/index.js';

const fixtures = new URL('../../../schemas/stac-schema-explorer/test/fixtures/embedded/', import.meta.url);

test('discovers CF ancillary_variables + standard_error on Arctic TROPOMI CH4 Zarr and STAC metadata', async () => {
    const zarr = JSON.parse(await readFile(new URL('arctic-ch4.zarr.json', fixtures), 'utf8'));
    const entries = Object.entries(zarr.consolidated_metadata.metadata)
        .filter(([, meta]) => meta.node_type === 'array')
        .map(([name, meta]) => ({ name, dims: meta.dimension_names, attrs: meta.attributes }));

    const fromZarr = discoverVariableUncertainties(entries);
    const ch4Zarr = fromZarr.get('CH4_column_volume_mixing_ratio_dry_air');
    assert.equal(ch4Zarr?.length, 1);
    assert.deepEqual(ch4Zarr[0], {
        variable: 'CH4_column_volume_mixing_ratio_dry_air_uncertainty',
        role: 'standard_error',
        representation: 'absolute',
        coverageFactor: 1,
        correlation: {},
        provenance: 'declared',
        convention: 'cf',
    });

    // STAC cube:variables lacks ancillary_variables; unique `<standard_name> standard_error` pairs cleanly.
    const stacFeature = new DataFeature(new STACFeature({
        type: 'Feature',
        stac_version: '1.1.0',
        id: 'arctic-tropomi-ch4-l3-2021',
        geometry: null,
        properties: { datetime: '2021-01-01T00:00:00Z' },
        links: [],
        sourceHref: 'https://example.org/item.json',
        assets: {
            data: {
                href: 'https://example.org/arctic.zarr',
                type: 'application/vnd.zarr; version=3',
                roles: ['data'],
                'cube:variables': {
                    CH4_column_volume_mixing_ratio_dry_air: {
                        dimensions: ['time', 'latitude', 'longitude'],
                        unit: 'ppbv',
                        'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane',
                    },
                    CH4_column_volume_mixing_ratio_dry_air_uncertainty: {
                        dimensions: ['time', 'latitude', 'longitude'],
                        unit: 'ppbv',
                        'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane standard_error',
                    },
                },
            },
        },
    }));
    const stacVars = listFeatureVariables(stacFeature);
    const ch4Stac = stacVars.find(v => v.name === 'CH4_column_volume_mixing_ratio_dry_air');
    assert.deepEqual(ch4Stac?.related, [{
        column: 'CH4_column_volume_mixing_ratio_dry_air_uncertainty',
        relation: 'standard_error',
        convention: 'stac-cf',
    }]);
});

test('discovers UNC v0.1 and draft v0.2 components, representations, and per-dimension correlations', () => {
    assert.deepEqual(
        parseUNCv2ErrorCorrelation('time: independent lat: lon: common'),
        { time: 'independent', lat: 'correlated', lon: 'correlated' },
    );
    assert.deepEqual(
        parseUNCv2ErrorCorrelation('time: (not specified) lat lon: exponential (e_folding_length: space_efl)'),
        { lat: { kind: 'kernel', form: 'exponential', params: ['space_efl'] }, lon: { kind: 'kernel', form: 'exponential', params: ['space_efl'] } },
    );
    assert.deepEqual(
        parseUNCv1ErrorCorrelation({
            err_corr_1_dim: 'time', err_corr_1_form: 'random', err_corr_1_params: [], err_corr_1_units: [],
            err_corr_2_dim: ['lat', 'lon'], err_corr_2_form: 'systematic', err_corr_2_params: [], err_corr_2_units: [],
        }),
        { time: 'independent', lat: 'correlated', lon: 'correlated' },
    );

    const discovered = discoverVariableUncertainties([
        { name: 'x', dims: ['time', 'lat'], attrs: { units: 'K', uncertainty_variables: 'u_ran u_sys', unc_comps: ['u_legacy'] } },
        {
            name: 'u_ran', dims: ['time', 'lat'],
            attrs: {
                units: 'K', coverage_interval: 'standard_deviation', coverage_probability: 0.9545, coverage_factor: 2,
                probability_distribution: 'gaussian', error_correlation: 'time: lat: independent',
            },
        },
        {
            name: 'u_sys', dims: ['time', 'lat'],
            attrs: {
                units: '%', coverage_interval: 'standard_deviation', coverage_probability: 0.6827,
                uncertainty_representation: 'relative_difference', probability_distribution: 'gaussian',
                error_correlation: 'time: lat: common',
            },
        },
        {
            name: 'u_legacy', dims: ['time', 'lat'],
            attrs: {
                err_corr_1_dim: 'time', err_corr_1_form: 'err_corr_matrix', err_corr_1_params: ['corr_t'], err_corr_1_units: [],
            },
        },
    ]);
    const comps = discovered.get('x');
    assert.equal(comps?.length, 3);
    assert.equal(comps[0].role, 'random');
    assert.equal(comps[0].coverageFactor, 2);
    assert.equal(comps[1].role, 'systematic');
    assert.equal(comps[1].representation, 'percent');
    assert.deepEqual(comps[2].correlation, { time: { kind: 'matrix', variable: 'corr_t' } });

    const slotRan = createUncertaintySlot({
        source: 's', variable: 'x', component: comps[0],
        rawValues: [4, 6], dataValues: [100, 200], dataUnit: 'K', uncertaintyUnit: 'K',
    });
    assert.deepEqual([...slotRan.values], [2, 3]);
    const slotSys = createUncertaintySlot({
        source: 's', variable: 'x', component: comps[1],
        rawValues: [5, 10], dataValues: [100, 200], dataUnit: 'K', uncertaintyUnit: '%',
    });
    assert.deepEqual([...slotSys.values], [5, 20]);
});

test('requires an explicit correlation assumption at library level when temporal correlation is undeclared', async () => {
    const day = 86400000;
    const axis = regularTimeAxis({ origin: 0, step: 'P1D' }, 4);
    const values = Float64Array.from([10, 12, 14, 16]);
    const slot = createUncertaintySlot({
        source: 'tropomi', variable: 'xch4',
        component: {
            variable: 'xch4_unc', role: 'standard_error', representation: 'absolute',
            coverageFactor: 1, correlation: {}, provenance: 'declared',
        },
        rawValues: [2, 2, 2, 2], dataValues: values, dataUnit: 'ppbv', uncertaintyUnit: 'ppbv',
    });
    const runtime = new ComputationRuntime();
    runtime.setSource('s', createMemoryComputationSource(new Map([['xch4', {
        axis, values, width: 1, attrs: { units: 'ppbv', cell_methods: 'time: mean' },
        uncertainty: { characterisation: 'characterised', slots: [slot] },
    }]])));

    try {
        const baseNodes = [
            { id: 'src', kind: 'source', source: 's' },
            { id: 'var', kind: 'variable', input: 'src', variable: 'xch4' },
        ];
        // No default correlation: omitting temporalCorrelation must reject.
        await assert.rejects(
            runtime.evaluate({
                nodes: [...baseNodes, { id: 'm', kind: 'temporal-mean', input: 'var', sampling: { origin: 0, step: 'P4D' } }],
                output: 'm',
            }, { range: [0, 4 * day] }),
            /explicit correlation assumption/,
        );

        // Independent (0%): u = 2 / sqrt(4) = 1.
        const indep = await runtime.evaluate({
            nodes: [...baseNodes, { id: 'm', kind: 'temporal-mean', input: 'var', sampling: { origin: 0, step: 'P4D' }, temporalCorrelation: 'independent' }],
            output: 'm',
        }, { range: [0, 4 * day] });
        assert.ok(Math.abs(indep.uncertainty.slots[0].values[0] - 1) < 1e-12);
        assert.deepEqual(indep.uncertainty.slots[0].assumptions, { time: 'independent' });

        // 100% autocorrelated: u = 2.
        const corr = await runtime.evaluate({
            nodes: [...baseNodes, { id: 'm', kind: 'temporal-mean', input: 'var', sampling: { origin: 0, step: 'P4D' }, temporalCorrelation: 'correlated' }],
            output: 'm',
        }, { range: [0, 4 * day] });
        assert.ok(Math.abs(corr.uncertainty.slots[0].values[0] - 2) < 1e-12);
        assert.deepEqual(corr.uncertainty.slots[0].assumptions, { time: 'correlated' });
    } finally {
        runtime.dispose();
    }
});

test('propagates random + systematic components separately and preserves split-interval correlation across stages', async () => {
    const day = 86400000;
    // One 2-day total [0, 2d] with value 20, random u = 2 and systematic u = 3.
    const axis = createTimeAxis([0], { bounds: { start: Float64Array.of(0), end: Float64Array.of(2 * day) } });
    const ranSlot = createUncertaintySlot({
        source: 's', variable: 'flux',
        component: { variable: 'u_ran', role: 'random', representation: 'absolute', coverageFactor: 1, correlation: { time: 'independent' }, provenance: 'declared' },
        rawValues: [2], dataValues: [20],
    });
    const sysSlot = createUncertaintySlot({
        source: 's', variable: 'flux',
        component: { variable: 'u_sys', role: 'systematic', representation: 'absolute', coverageFactor: 1, correlation: { time: 'correlated' }, provenance: 'declared' },
        rawValues: [3], dataValues: [20],
    });
    const runtime = new ComputationRuntime();
    runtime.setSource('s', createMemoryComputationSource(new Map([['flux', {
        axis, values: Float64Array.of(20), width: 1, attrs: { units: 'kg', cell_methods: 'time: sum' },
        uncertainty: { characterisation: 'characterised', slots: [ranSlot, sysSlot] },
    }]])));
    try {
        // Split into two 1-day bins, then sum back into one 2-day bin: random component must reconstruct u = 2, NOT sqrt(1^2 + 1^2) = sqrt(2)!
        const graph = {
            nodes: [
                { id: 'src', kind: 'source', source: 's' },
                { id: 'var', kind: 'variable', input: 'src', variable: 'flux' },
                { id: 'daily', kind: 'temporal-sum', input: 'var', sampling: { origin: 0, step: 'P1D' }, splitTotals: 'proportional' },
                { id: 'total', kind: 'temporal-sum', input: 'daily', sampling: { origin: 0, step: 'P2D' } },
            ],
            output: 'total',
        };
        const total = await runtime.evaluate(graph, { range: [0, 2 * day] });
        assert.equal(total.values[0], 20);
        const grouped = groupedStandardUncertainties(total.uncertainty, ['time'], 1);
        assert.ok(Math.abs(total.uncertainty.slots[0].values[0] - 2) < 1e-12, `expected 2, got ${total.uncertainty.slots[0].values[0]}`);
        assert.ok(Math.abs(total.uncertainty.slots[1].values[0] - 3) < 1e-12);
        assert.ok(Math.abs(grouped.total[0] - Math.hypot(2, 3)) < 1e-12);
    } finally {
        runtime.dispose();
    }
});

test('tracks shared error effects across linear combinations and first-order products without stage-by-stage loss', () => {
    const mk = (id, u) => ({
        characterisation: 'characterised',
        slots: [{ effectId: id, name: id, role: 'standard_error', values: Float64Array.of(u), signedValues: Float64Array.of(u), correlation: {}, provenance: 'declared' }],
    });
    // Case 1: z = x1 + x2, y = z - x1 with u(x1) = u(x2) = 1 -> u(y) = 1 (never sqrt(3)).
    const x1 = mk('s:x1:u', 1), x2 = mk('s:x2:u', 1);
    const z = combineLinearUncertaintyStates([10], x1, [20], x2, { leftScale: 1, rightScale: 1 });
    assert.ok(Math.abs(combinedStandardUncertainty(z, 1)[0] - Math.SQRT2) < 1e-12);
    const y = combineLinearUncertaintyStates([30], z, [10], x1, { leftScale: 1, rightScale: -1 });
    assert.ok(Math.abs(combinedStandardUncertainty(y, 1)[0] - 1) < 1e-12);

    // Case 8: x * x at x = 0, u(x) = 1 -> first-order LPU = 0, omitted Gaussian second-order term = sqrt(2).
    const sqZero = multiplyUncertaintyStates([0], x1, [0], x1);
    assert.equal(combinedStandardUncertainty(sqZero, 1)[0], 0);
    assert.ok(Math.abs(sqZero.omittedProductTerm[0] - Math.SQRT2) < 1e-12);

    // x * x at x = 3, u(x) = 1 -> first-order LPU = |2 * x * u| = 6.
    const sqThree = multiplyUncertaintyStates([3], x1, [3], x1);
    assert.ok(Math.abs(combinedStandardUncertainty(sqThree, 1)[0] - 6) < 1e-12);

    // Characterisation: product with an uncharacterised input becomes partially_characterised, hidden by default.
    const partial = multiplyUncertaintyStates([3], x1, [4], undefined, { rightLabel: 'unknown_var' });
    assert.equal(partial.characterisation, 'partially_characterised');
    assert.deepEqual(partial.uncharacterised, ['unknown_var']);
    assert.equal(combinedStandardUncertainty(partial, 1), undefined);
    assert.ok(Math.abs(combinedStandardUncertainty(partial, 1, undefined, { allowPartial: true })[0] - 4) < 1e-12);

    // Exact scaling preserves characterisation and scales uncertainties.
    const scaled = scaleUncertaintyState(x1, 0.5);
    assert.equal(combinedStandardUncertainty(scaled, 1)[0], 0.5);
});

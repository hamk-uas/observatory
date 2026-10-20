import { test } from 'node:test';
import assert from 'node:assert/strict';
import { divideUnits, formatUnit, multiplyUnits, multiplyUnitExpressions, parseUnit, powerUnit, serializeUnit, UnitSyntaxError } from '../dist/units.js';

for (const [source, expected] of [
    ['mol mol', 'mol²'], ['mol2 / mol', 'mol'], ['mol / (m2 s) * m2 / mol', '1 / s'],
    ['(mol / m2)^2', 'mol² / m⁴'], ['mol / (m-2)', 'mol m²'], ['m2 / (s / s)', 'm²'],
    ['mol mol / mol mol', 'mol²'], ['mol / mol / mol', '1 / mol'], ['m^0', '1'],
    ['kg CO2 CO2 m-2', 'kg CO2² / m²'], ['mol(CO2) mol(CO2) / mol(CH4)', 'mol²(CO2) / mol(CH4)'],
    ['mol(CO2) m-2(grid box) s-1', 'mol(CO2) / m²(grid box) / s'], ['m2(grid box) / m2', 'm²(grid box) / m²'],
    ['1e-6 mol * 1000 mol', '0.001 mol²'], ['m / cm', 'm / cm'], ['m**(-2)', '1 / m²'],
    ['ug N2O m-2 h-1', 'ug N2O / m² / h'], ['kg H2O m-2', 'kg H2O / m²'], ['mol O3 m-3', 'mol O3 / m³'],
]) {
    test(`simplifies ${source}`, () => {
        const parsed = parseUnit(source);
        assert.equal(formatUnit(parsed), expected);
        assert.deepEqual(parseUnit(serializeUnit(parsed)), parsed);
        assert.deepEqual(parseUnit(formatUnit(parsed)), parsed);
    });
}
test('unit algebra composes without mutating inputs', () => {
    const flux = parseUnit('mol m-2 s-1');
    const area = parseUnit('m2');
    const result = multiplyUnits(flux, area);
    assert.equal(formatUnit(result), 'mol / s');
    assert.equal(formatUnit(divideUnits(result, parseUnit('mol'))), '1 / s');
    assert.equal(formatUnit(powerUnit(result, -2)), 's² / mol²');
    assert.equal(formatUnit(flux), 'mol / m² / s');
    assert.equal(formatUnit(multiplyUnits(result, parseUnit('s mol-1'))), '1');
});
test('rejects unsupported syntax and unsafe exponents rather than guessing', () => {
    for (const text of ['', 'mol /', '/ mol', 'm // s', '(mol', 'm^0.5', 'm^9007199254740992', 'unknown [unit]', 'days since 2000-01-01', '0 mol', '1e999 mol']) {
        assert.throws(() => parseUnit(text), UnitSyntaxError, text);
    }
    assert.throws(() => powerUnit(parseUnit('m'), 0.5), UnitSyntaxError);
});
test('missing metadata is unknown, but explicitly dimensionless metadata cancels', () => {
    assert.equal(multiplyUnitExpressions('mol', undefined), undefined);
    assert.equal(multiplyUnitExpressions('', 'mol'), undefined);
    assert.equal(multiplyUnitExpressions('mol', '1'), 'mol');
    assert.equal(multiplyUnitExpressions('mol / s', 's / mol'), '1');
    assert.equal(multiplyUnitExpressions('kg H2O m-2', 'm2'), 'kg H2O');
});

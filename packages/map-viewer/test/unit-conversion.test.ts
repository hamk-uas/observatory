import { expect, it } from 'vitest';
import { conversionFactor, validateUnitConversion } from '../src/viewer/unit-conversion';
import { createViewerContext } from '../src/viewer/context';
import { groupLayerRows, isSeriesLayer, validateLayerGraph, type ViewerLayer } from '../src/viewer/layers';
import { computationExpression, layerRights } from '../src/viewer/layer-info';

const conversion = { fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' };

it('matches complete symbolic units irrespective of factor order, cancellation or power notation', () => {
  for (const input of ['mol year-1', 'year^-1 mol', 'mol m² / (year m^2)']) expect(conversionFactor(conversion, input)).toBe(4.40095e-11);
  for (const input of [undefined, '', 'mol / m2 / year', 'mol / s', 'mol / a', 'mmol / year', 'mol(CO2) / year']) {
    expect(() => conversionFactor(conversion, input)).toThrow('requires');
  }
});

it('rejects invalid syntax and nonpositive or nonfinite numeric factors', () => {
  for (const toValue of ['', ' ', '0', '-1', 'NaN', 'Infinity', '1e999', '0x10', '1,000', '1e-999', '1 kg']) {
    expect(() => validateUnitConversion({ ...conversion, toValue })).toThrow('positive finite');
  }
  expect(() => validateUnitConversion({ ...conversion, fromUnit: 'mol /' })).toThrow();
  expect(() => validateUnitConversion({ ...conversion, toUnit: '' })).toThrow();
  expect(validateUnitConversion({ ...conversion, toValue: '+.5e+2' })).toBe(50);
});

it('keeps frozen copies of a viewer context\'s presets and validates them', () => {
  const preset = { id: 'test-co2', title: 'CO2 equivalence', ...conversion };
  const context = createViewerContext({ unitConversions: [preset] });
  preset.toValue = '999';
  const read = context.unitConversions.find(value => value.id === preset.id)!;
  expect(read.toValue).toBe(conversion.toValue);
  expect(Object.isFrozen(read) && Object.isFrozen(context.unitConversions)).toBe(true);
  expect(() => createViewerContext({ unitConversions: [{ ...preset, fromUnit: '' }] })).toThrow();
  expect(() => createViewerContext({ unitConversions: [preset, preset] })).toThrow('Duplicate');
});

it('inherits raster/series type, variable lineage and rights through nested conversions', () => {
  const layers: ViewerLayer[] = [
    { id: 'a', featureId: 'f', variable: 'Flux' },
    { id: 'c', compute: { kind: 'convert', input: 'a', ...conversion } },
    { id: 's', compute: { kind: 'sum', input: 'c' } },
    { id: 'd', compute: { kind: 'convert', input: 's', ...conversion } },
    { id: 'e', compute: { kind: 'convert', input: 'd', ...conversion } },
  ];
  validateLayerGraph(layers);
  expect(layers.map(layer => isSeriesLayer(layer, layers))).toEqual([false, false, true, true, true]);
  expect(groupLayerRows(layers, new Set(['a'])).map(row => row.raster)).toEqual([true, true, false, false, false]);
  expect(computationExpression('d', layers, new Map([['a', 'Flux']]))).toBe('convert(sum(convert(Flux, 1 mol / year = 4.40095e-11 Mt / year)), 1 mol / year = 4.40095e-11 Mt / year)');
  expect(layerRights(['d'], layers, { a: [{ id: 'f', title: 'Original', fields: [] }] }).map(value => value.id)).toEqual(['f']);
  expect(() => validateLayerGraph([...layers, { id: 'bad', compute: { kind: 'mask', input: 'd', geometry: 'a' } }])).toThrow('Invalid inputs');
  expect(() => validateLayerGraph([...layers, { id: 'bad', compute: { kind: 'convert', input: 'bad', ...conversion } }])).toThrow('cycle');
});

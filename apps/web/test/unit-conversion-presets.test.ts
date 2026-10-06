import { expect, it } from 'vitest';
import { registerUnitConversionPresets } from '../src/viewer/unit-conversion-presets';
import { conversionFactor, unitConversionPresets } from '@observatory/map-viewer/viewer/unit-conversion';

it('registers the demo CO2 molar-mass equivalence and stores its complete definition', () => {
  registerUnitConversionPresets();
  const preset = unitConversionPresets().find(value => value.id === 'co2-mol-to-megatonnes-per-year')!;
  expect(preset).toMatchObject({ fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' });
  expect(conversionFactor(preset, 'mol year-1') * 1e12).toBeCloseTo(44.0095, 10);
});

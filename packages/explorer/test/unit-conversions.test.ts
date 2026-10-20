import { expect, it } from 'vitest';
import { unitConversionPresets } from '../src/presets/unit-conversions';
import { conversionFactor } from '@observatory/map-viewer/viewer/unit-conversion';
import { createViewerContext } from '@observatory/map-viewer/viewer/context';

it('offers the demo CO2 molar-mass equivalence with its complete definition, valid for a viewer context', () => {
  const preset = createViewerContext({ unitConversions: unitConversionPresets }).unitConversions.find(value => value.id === 'co2-mol-to-megatonnes-per-year')!;
  expect(preset).toMatchObject({ fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' });
  expect(conversionFactor(preset, 'mol year-1') * 1e12).toBeCloseTo(44.0095, 10);
});
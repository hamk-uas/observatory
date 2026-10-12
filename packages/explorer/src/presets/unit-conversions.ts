import { registerUnitConversionPreset } from '@observatory/map-viewer/viewer/unit-conversion';
import { locale } from '../i18n';

export const co2MolesToMegatonnes = {
  fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year',
};

export function registerUnitConversionPresets(): void {
  registerUnitConversionPreset({
    id: 'co2-mol-to-megatonnes-per-year',
    title: { en: 'CO₂: mol/year to Mt/year', fi: 'CO₂: mol/vuosi → Mt/vuosi', sv: 'CO₂: mol/år → Mt/år' }[locale],
    ...co2MolesToMegatonnes,
  });
}

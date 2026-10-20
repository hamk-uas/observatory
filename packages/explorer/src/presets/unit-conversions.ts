import type { UnitConversionPreset } from '@observatory/map-viewer/viewer/unit-conversion';
import { locale } from '../i18n';

export const co2MolesToMegatonnes = {
  fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year',
};

/** Unit conversions for a viewer context's `unitConversions`: CO₂ amounts per year to megatonnes per year. */
export const unitConversionPresets: readonly UnitConversionPreset[] = Object.freeze([{
  id: 'co2-mol-to-megatonnes-per-year',
  title: { en: 'CO₂: mol/year to Mt/year', fi: 'CO₂: mol/vuosi → Mt/vuosi', sv: 'CO₂: mol/år → Mt/år' }[locale],
  ...co2MolesToMegatonnes,
}]);
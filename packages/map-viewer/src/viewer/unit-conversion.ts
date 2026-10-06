import { parseUnit, serializeUnit } from '@observatory/data/units';

export interface UnitConversion { fromUnit: string; toValue: string; toUnit: string }
export interface UnitConversionPreset extends UnitConversion { id: string; title: string }
const presets = new Map<string, UnitConversionPreset>();

export function validateUnitConversion(value: UnitConversion): number {
  parseUnit(value.fromUnit);
  parseUnit(value.toUnit);
  const factor = Number(value.toValue);
  if (!/^[+]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.toValue.trim()) || !Number.isFinite(factor) || factor <= 0) {
    throw new Error('Conversion value must be a positive finite number.');
  }
  return factor;
}

/** Exact symbolic equivalence, independent of factor order and notation; no implicit unit conversions. */
export function conversionFactor(value: UnitConversion, inputUnit: unknown): number {
  const factor = validateUnitConversion(value);
  const canonical = (text: string) => {
    const unit = parseUnit(text);
    return serializeUnit({ ...unit, factors: [...unit.factors].sort((a, b) => a.symbol.localeCompare(b.symbol)) });
  };
  if (typeof inputUnit !== 'string' || !inputUnit.trim() || canonical(inputUnit) !== canonical(value.fromUnit)) {
    throw new Error(`Unit conversion requires "${value.fromUnit}", but the input unit is ${typeof inputUnit === 'string' ? `"${inputUnit}"` : 'unknown'}.`);
  }
  return factor;
}

/** Apps register domain-specific equivalences; URLs store the values, not the preset ID. */
export function registerUnitConversionPreset(preset: UnitConversionPreset): void {
  if (!preset.id.trim() || !preset.title.trim()) throw new Error('Conversion presets require an ID and title.');
  validateUnitConversion(preset);
  presets.set(preset.id, { ...preset });
}
export function unitConversionPresets(): UnitConversionPreset[] { return [...presets.values()].map(preset => ({ ...preset })); }

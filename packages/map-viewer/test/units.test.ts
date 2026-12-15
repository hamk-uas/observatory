import { describe, expect, it } from 'vitest';
import { formatUnit } from '../src/units';

describe('display units', () => {
  it.each([
    ['mol m-2 year-1', 'mol m⁻² year⁻¹'],
    ['mol(CO2) m-2(grid box) s-1', 'mol(CO2) m⁻²(grid box) s⁻¹'],
    ['kg m**-2 s**-1', 'kg m⁻² s⁻¹'],
    ['W m^-2', 'W / m²'],
    ['m^(-2)', '1 / m²'],
    ['m2 s-1', 'm² / s'],
    ['µmol m⁻² s⁻¹', 'µmol m⁻² s⁻¹'],
    ['mol / (m² s)', 'mol m⁻² s⁻¹'],
    ['mol/m2/s', 'mol m⁻² s⁻¹'],
    ['mol / (m^2)', 'mol / m²'],
    ['mol / (m^(-2))', 'mol m²'],
    ['kg CO2 m-2', 'kg CO2 / m²'],
    ['1e-6 mol m-3', '10⁻⁶ mol / m³'],
    ['m s', 'm s'],
    ['%', '%'],
    ['degree_C', 'degree_C'],
    ['days since 2000-01-01', 'days since 2000-01-01'],
    ['unknown [unit]', 'unknown [unit]'],
    ['mol /', 'mol /'],
    ['', ''],
  ])('formats %s without changing its meaning', (input, output) => {
    expect(formatUnit(input)).toBe(output);
    expect(formatUnit(output)).toBe(output);
  });
  it('handles absent metadata', () => {
    expect(formatUnit(undefined)).toBe('');
    expect(formatUnit(null)).toBe('');
  });
});
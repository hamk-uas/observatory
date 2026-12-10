import { expect, it } from 'vitest';
import { createNumberFormatter, formatNumber, formatUncertainty, formatValueWithUncertainty } from '../src/number-format';

it.each(['en', 'en-US', 'en-IN', 'fi-FI', 'de-DE', 'fr-FR', 'es-ES'])('groups digits in threes with thin non-breaking spaces in %s', locale => {
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.5).find(part => part.type === 'decimal')!.value;
  expect(formatNumber(1234567.89, locale)).toBe(`1\u202f234\u202f567${decimal}89`);
  expect(formatNumber(1000, locale)).toBe('1\u202f000');
  expect(formatNumber(999, locale)).toBe('999');
  expect(formatNumber(12345678901234567890n, locale)).toBe('12\u202f345\u202f678\u202f901\u202f234\u202f567\u202f890');
});
it('preserves precision options, signs, decimals and scientific exponents', () => {
  expect(createNumberFormatter('en', { maximumFractionDigits: 2 }).format(-12345.678)).toBe('-12\u202f345.68');
  expect(createNumberFormatter('en', { maximumSignificantDigits: 3 }).format(123456)).toBe('123\u202f000');
  expect(createNumberFormatter('en', { notation: 'scientific', maximumFractionDigits: 3 }).format(12345678)).toBe('1.235E7');
  expect(formatNumber(0.00000123456789)).toBe('0.00000123456789');
  expect(formatNumber(NaN)).toBe('NaN');
  expect(formatNumber(Infinity)).toBe(new Intl.NumberFormat('en').format(Infinity));
});
it('keeps localized digits and decimal punctuation', () => {
  const expected = new Intl.NumberFormat('ar-EG', { useGrouping: false }).formatToParts(1234567.89)
    .map(part => part.type === 'integer' ? `${part.value.slice(0, 1)}\u202f${part.value.slice(1, 4)}\u202f${part.value.slice(4)}` : part.value).join('');
  expect(formatNumber(1234567.89, 'ar-EG')).toBe(expected);
});

it('formats value and uncertainty per GUM §7.2.6 (2 significant digits in uncertainty, matching value decimal place)', () => {
  expect(formatValueWithUncertainty(1.23456, 0.1234)).toEqual({ value: '1.23', uncertainty: '0.12' });
  expect(formatValueWithUncertainty(1.234567, 0.00123)).toEqual({ value: '1.2346', uncertainty: '0.0012' });
  expect(formatValueWithUncertainty(1865.4, 12.3)).toEqual({ value: '1\u202f865', uncertainty: '12' });
  expect(formatValueWithUncertainty(1870, 5)).toEqual({ value: '1\u202f870.0', uncertainty: '5.0' });
  expect(formatValueWithUncertainty(12345.6, 123.4)).toEqual({ value: '12\u202f350', uncertainty: '120' });
  // Carry-over when rounding uncertainty (0.0996 -> 0.10, 2 decimal places, not 3).
  expect(formatValueWithUncertainty(0.45678, 0.0996)).toEqual({ value: '0.46', uncertainty: '0.10' });
  // Avoids -0.00 when a small negative value rounds to zero.
  expect(formatValueWithUncertainty(-0.001, 0.123)).toEqual({ value: '0.00', uncertainty: '0.12' });
  // Locale decimal separator and SI thin-space grouping.
  expect(formatValueWithUncertainty(1234.567, 0.1234, 'fi-FI')).toEqual({ value: '1\u202f234,57', uncertainty: '0,12' });
  // Zero / non-finite uncertainty falls back gracefully without throwing.
  expect(formatValueWithUncertainty(1.2345678, 0)).toEqual({ value: '1.23457', uncertainty: '0' });
  expect(formatValueWithUncertainty(1.2345678, -0)).toEqual({ value: '1.23457', uncertainty: '0' });
  expect(formatValueWithUncertainty(NaN, 0.1234)).toEqual({ value: 'NaN', uncertainty: '0.12' });
  // Very small uncertainties beyond 20 fraction digits do not throw RangeError.
  expect(formatValueWithUncertainty(1.2345e-24, 1.23e-25).uncertainty).toBeTruthy();
  // Standalone uncertainty formatting (component breakdown).
  expect(formatUncertainty(4.123)).toBe('4.1');
  expect(formatUncertainty(0.0996)).toBe('0.10');
  expect(formatUncertainty(123.4)).toBe('120');
  expect(formatUncertainty(0)).toBe('0');
});
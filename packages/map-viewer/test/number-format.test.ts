import { expect, it } from 'vitest';
import { createNumberFormatter, formatNumber } from '../src/number-format';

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
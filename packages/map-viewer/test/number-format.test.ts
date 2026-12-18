import { expect, it } from 'vitest';
import {
  createNumberFormatter,
  formatAlignedQuantities,
  formatIntervalBounds,
  formatNumber,
  formatQuantity,
  formatScaleTicks,
  formatUncertainty,
  formatUncertaintyComponent,
  formatValueWithUncertainty,
} from '../src/number-format';

it.each(['en', 'en-US', 'en-IN', 'fi-FI', 'de-DE', 'fr-FR', 'es-ES'])('groups digits in threes with thin non-breaking spaces in %s', locale => {
  const decimal = new Intl.NumberFormat(locale).formatToParts(1.5).find(part => part.type === 'decimal')!.value;
  expect(formatNumber(1234567.89, locale)).toBe(`1\u202f234\u202f567${decimal}89`);
  expect(formatNumber(1000, locale)).toBe('1\u202f000');
  expect(formatNumber(999, locale)).toBe('999');
  expect(formatNumber(12345678901234567890n, locale)).toBe('12\u202f345\u202f678\u202f901\u202f234\u202f567\u202f890');
});
it('preserves precision options, Unicode minus signs, decimals and SI typographic scientific notation', () => {
  expect(createNumberFormatter('en', { maximumFractionDigits: 2 }).format(-12345.678)).toBe('−12\u202f345.68');
  expect(createNumberFormatter('en', { maximumSignificantDigits: 3 }).format(123456)).toBe('123\u202f000');
  expect(createNumberFormatter('en', { notation: 'scientific', maximumFractionDigits: 3 }).format(12345678)).toBe('1.235 × 10⁷');
  expect(createNumberFormatter('en', { notation: 'scientific', maximumFractionDigits: 2 }).format(-1.23e-7)).toBe('−1.23 × 10⁻⁷');
  expect(formatNumber(0.00000123456789)).toBe('0.00000123456789');
  expect(formatNumber(NaN)).toBe('NaN');
  expect(formatNumber(Infinity)).toBe(new Intl.NumberFormat('en').format(Infinity));
});
it('uses symmetric round-half-to-even for positive and negative values', () => {
  const fmt = createNumberFormatter('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  expect(fmt.format(0.125)).toBe('0.12');
  expect(fmt.format(-0.125)).toBe('−0.12');
  expect(fmt.format(0.135)).toBe('0.14');
  expect(fmt.format(-0.135)).toBe('−0.14');
  expect(formatValueWithUncertainty(-0.125, 0.12)).toEqual({ value: '−0.12', uncertainty: '0.12' });
  expect(formatValueWithUncertainty(0.125, 0.12)).toEqual({ value: '0.12', uncertainty: '0.12' });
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
  // Avoids −0.00 when a small negative value rounds to zero.
  expect(formatValueWithUncertainty(-0.001, 0.123)).toEqual({ value: '0.00', uncertainty: '0.12' });
  // Locale decimal separator and SI thin-space grouping.
  expect(formatValueWithUncertainty(1234.567, 0.1234, 'fi-FI')).toEqual({ value: '1\u202f234,57', uncertainty: '0,12' });
  // Zero / non-finite uncertainty falls back gracefully without throwing.
  expect(formatValueWithUncertainty(1.2345678, 0)).toEqual({ value: '1.23457', uncertainty: '0' });
  expect(formatValueWithUncertainty(1.2345678, -0)).toEqual({ value: '1.23457', uncertainty: '0' });
  expect(formatValueWithUncertainty(NaN, 0.1234)).toEqual({ value: 'NaN', uncertainty: '0.12' });
  // Very small uncertainties beyond 20 fraction digits use SI scientific notation without throwing.
  expect(formatValueWithUncertainty(1.2345e-24, 1.23e-25).uncertainty).toBe('1.2 × 10⁻²⁵');
  // Standalone uncertainty formatting (component breakdown).
  expect(formatUncertainty(4.123)).toBe('4.1');
  expect(formatUncertainty(0.0996)).toBe('0.10');
  expect(formatUncertainty(123.4)).toBe('120');
  expect(formatUncertainty(1.23e-7)).toBe('1.2 × 10⁻⁷');
  expect(formatUncertainty(0)).toBe('0');
});

it('formats quantities across all four uncertainty display modes (A–D)', () => {
  // Option A: separate explicit standard uncertainty
  expect(formatQuantity(1865.4, { unit: 'ppb', uncertainty: 12.3, uncertaintyFormat: 'separate' })).toEqual({
    primary: '1\u202f865 ppb',
    uncertaintyDetail: '12 ppb',
    text: '1\u202f865 ppb (u = 12 ppb)',
  });
  // Option B: concise parenthetical notation
  expect(formatQuantity(1.23456, { unit: 'ppb', uncertainty: 0.1234, uncertaintyFormat: 'parenthetical' })).toEqual({
    primary: '1.23(12) ppb',
    text: '1.23(12) ppb',
  });
  // Option B uses scientific notation when lsdExp > 0 to avoid ambiguous trailing zeros.
  expect(formatQuantity(12345.6, { unit: 'ppb', uncertainty: 123.4, uncertaintyFormat: 'parenthetical' }).primary).toBe('1.235(12) × 10⁴ ppb');
  // Option C: parenthesized ± with de-emphasized 1σ qualifier
  expect(formatQuantity(1.23456, { unit: 'ppb', uncertainty: 0.1234, uncertaintyFormat: 'plus-minus-1sigma' })).toEqual({
    primary: '(1.23 ± 0.12) ppb',
    qualifier: '1σ',
    text: '(1.23 ± 0.12) ppb (1σ)',
  });
  // Option D: expanded 2σ uncertainty (with Gaussian ≈ 95% when declared)
  expect(formatQuantity(1.23456, { unit: 'ppb', uncertainty: 0.1234, uncertaintyFormat: 'expanded-2sigma' })).toEqual({
    primary: '(1.23 ± 0.25) ppb',
    qualifier: '2σ',
    text: '(1.23 ± 0.25) ppb (2σ)',
  });
  expect(formatQuantity(1.23456, { unit: 'ppb', uncertainty: 0.1234, uncertaintyFormat: 'expanded-2sigma', pdfShape: 'gaussian' }).qualifier).toBe('2σ, ≈ 95%');
  // Common-exponent SI scientific notation for small quantities
  expect(formatQuantity(1.2345e-8, { unit: 'mol m⁻² s⁻¹', uncertainty: 1.23e-9, uncertaintyFormat: 'plus-minus-1sigma' }).primary).toBe('(1.23 ± 0.12) × 10⁻⁸ mol m⁻² s⁻¹');
  // Missing / NaN values render cleanly as em-dash rather than "NaN ± …"
  expect(formatQuantity(null, { unit: 'ppb', uncertainty: 0.12, uncertaintyFormat: 'plus-minus-1sigma' })).toEqual({ primary: '—', text: '—' });
  expect(formatQuantity(NaN, { unit: 'ppb', uncertainty: 0.12, uncertaintyFormat: 'separate' })).toEqual({ primary: '—', text: '—' });
  // Standalone uncertainty components omit ± and include unit + coverage factor scaling
  expect(formatUncertaintyComponent(0.0996, { unit: 'ppb', uncertaintyFormat: 'separate' })).toBe('0.10 ppb');
  expect(formatUncertaintyComponent(0.0996, { unit: 'ppb', uncertaintyFormat: 'expanded-2sigma' })).toBe('0.20 ppb');
});

it('formats axis and legend scale ticks with step-derived precision without duplicates', () => {
  expect(formatScaleTicks([1870, 1865, 1860, 1855, 1850], 5)).toEqual([
    '1\u202f870', '1\u202f865', '1\u202f860', '1\u202f855', '1\u202f850',
  ]);
  expect(formatScaleTicks([0, 0.25, 0.5, 0.75, 1], 0.25)).toEqual(['0.00', '0.25', '0.50', '0.75', '1.00']);
  expect(formatScaleTicks([0, 1e-6, 2e-6], 1e-6)).toEqual(['0', '1 × 10⁻⁶', '2 × 10⁻⁶']);
});

it('formats asymmetric uncertainty and quantile intervals with aligned decimals and locale grouping', () => {
  expect(formatIntervalBounds(-202.28, 7.96, { locale: 'en', unit: 'MtCO2 / year' })).toBe('−202 … 8 MtCO2 / year');
  expect(formatIntervalBounds(-2791.4, -882.1, { locale: 'fi-FI', unit: 'kg CO₂eq / (ha · yr)' })).toBe('−2\u202f791 … −882 kg CO₂eq / (ha · yr)');
  expect(formatIntervalBounds(-1.8432, -1.152, { locale: 'sv-SE', unit: 'Mt / yr' })).toBe('−1,843 … −1,152 Mt / yr');
  expect(formatIntervalBounds(NaN, 1)).toBe('—');
});

it('aligns stacked quantities on ± when uncertainty is available and on the locale decimal separator otherwise', () => {
  // With uncertainty: aligns on ±, keeping deterministic and missing siblings aligned neatly in the lead/unit columns.
  expect(formatAlignedQuantities([
    { value: 1865.4, uncertainty: 12.3, unit: 'ppb' },
    { value: 94.26, uncertainty: 3.51, unit: 'ppb', coverageFactor: 2, pdfShape: 'gaussian' },
    { value: 1.2345e-8, uncertainty: 1.23e-9, unit: 'mol m⁻² s⁻¹' },
    { value: 1870.5, unit: 'ppb' },
    { value: null, unit: 'ppb' },
  ])).toEqual([
    { lead: '(1\u202f865', plusMinus: '±', tail: '12)', unit: 'ppb', qualifier: '1σ', text: '(1\u202f865 ± 12) ppb (1σ)' },
    { lead: '(94.3', plusMinus: '±', tail: '7.0)', unit: 'ppb', qualifier: '2σ, ≈ 95%', text: '(94.3 ± 7.0) ppb (2σ, ≈ 95%)' },
    { lead: '(1.23', plusMinus: '±', tail: '0.12) × 10⁻⁸', unit: 'mol m⁻² s⁻¹', qualifier: '1σ', text: '(1.23 ± 0.12) × 10⁻⁸ mol m⁻² s⁻¹ (1σ)' },
    { lead: '1\u202f870.5', plusMinus: '', tail: '', unit: 'ppb', text: '1\u202f870.5 ppb' },
    { lead: '—', plusMinus: '', tail: '', unit: '', text: '—' },
  ]);

  // Without uncertainty: aligns on the locale decimal separator (with integers anchored just left of it).
  expect(formatAlignedQuantities([
    { value: 1865.42, unit: 'ppb', locale: 'fi' },
    { value: 940.1, unit: 'ppb', locale: 'fi' },
    { value: 1900, unit: 'ppb', locale: 'fi' },
    { value: -0.0452, unit: 'ppb', locale: 'fi' },
    { value: 2e6, unit: 'ppb', locale: 'fi' },
  ])).toEqual([
    { lead: '1\u202f865', plusMinus: '', tail: ',42', unit: 'ppb', text: '1\u202f865,42 ppb' },
    { lead: '940', plusMinus: '', tail: ',1', unit: 'ppb', text: '940,1 ppb' },
    { lead: '1\u202f900', plusMinus: '', tail: '', unit: 'ppb', text: '1\u202f900 ppb' },
    { lead: '−0', plusMinus: '', tail: ',0452', unit: 'ppb', text: '−0,0452 ppb' },
    { lead: '2', plusMinus: '', tail: '\u00a0× 10⁶', unit: 'ppb', text: '2 × 10⁶ ppb' },
  ]);
});
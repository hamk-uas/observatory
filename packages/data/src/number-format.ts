/**
 * Standards-conformant numerical, uncertainty, and scale-tick formatting.
 *
 * Follows the SI Brochure (9th ed., §5.4.3–5.4.5), ISO 80000-1 (Annex B round-half-to-even,
 * Unicode minus sign U+2212, thin non-breaking space U+202F grouping, typographic × 10ⁿ
 * scientific notation), and JCGM 100:2008 / GUM (§7.2.2, §7.2.4, §7.2.6).
 *
 * @module
 */

const SUPERSCRIPTS = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const THIN_NBSP = '\u202f';
const UNICODE_MINUS = '\u2212';

/** How a measurement value and its uncertainty are displayed in UI readouts. */
export type UncertaintyDisplayFormat =
  /** Option A (GUM §7.2.2): separate explicit standard uncertainty (`1 865 ppb` / `u = 12 ppb`). */
  | 'separate'
  /** Option B (GUM §7.2.2 / SI §5.4.5): concise parenthetical standard uncertainty (`1 865(12) ppb`). */
  | 'parenthetical'
  /** Option C: parenthesized `±` with explicit de-emphasized `1σ` qualifier (`(1 865 ± 12) ppb`). */
  | 'plus-minus-1sigma'
  /** Option D (GUM §7.2.4): expanded uncertainty `U = 2 u_c` with `2σ` qualifier (`(1 865 ± 25) ppb`). */
  | 'expanded-2sigma';

export const UNCERTAINTY_DISPLAY_FORMATS: readonly UncertaintyDisplayFormat[] = Object.freeze([
  'separate',
  'parenthetical',
  'plus-minus-1sigma',
  'expanded-2sigma',
]);

export function isUncertaintyDisplayFormat(value: unknown): value is UncertaintyDisplayFormat {
  return typeof value === 'string' && (UNCERTAINTY_DISPLAY_FORMATS as readonly string[]).includes(value);
}

/** Coverage factor `k` implied by an {@link UncertaintyDisplayFormat}. */
export function uncertaintyCoverageFactor(format: UncertaintyDisplayFormat): 1 | 2 {
  return format === 'expanded-2sigma' ? 2 : 1;
}

function toSuperscript(value: number): string {
  return (value < 0 ? '⁻' : '') + [...String(Math.abs(value))].map(digit => SUPERSCRIPTS[Number(digit)]).join('');
}

function toSuperscriptDigits(text: string): string {
  return [...text].map(ch => {
    const code = ch.charCodeAt(0) - 48;
    return code >= 0 && code <= 9 ? SUPERSCRIPTS[code]! : ch;
  }).join('');
}

function normalizeNegativeZeroText(formatted: string): string {
  if (!formatted.startsWith(UNICODE_MINUS)) return formatted;
  const rest = formatted.slice(1);
  // Strip leading minus when every numeric digit in the formatted string is zero (e.g. −0.00 -> 0.00).
  return /[1-9\u0661-\u0669\u06F1-\u06F9]/.test(rest) ? formatted : rest;
}

/**
 * Creates a locale-aware number formatter using SI thin non-breaking space grouping (U+202F),
 * Unicode minus sign (U+2212), round-half-to-even (ISO 80000-1 Annex B), and SI typographic
 * scientific notation (`× 10ⁿ`) when `notation` is `'scientific'` or `'engineering'`.
 */
export function createNumberFormatter(
  locale = 'en',
  options: Intl.NumberFormatOptions = { maximumSignificantDigits: 21 },
) {
  const formatter = new Intl.NumberFormat(locale, {
    roundingMode: 'halfEven',
    ...options,
    useGrouping: false,
  });
  return {
    format(value: number | bigint): string {
      const text = formatter.formatToParts(value).map(part => {
        if (part.type === 'minusSign') return UNICODE_MINUS;
        if (part.type === 'exponentSeparator') return ' × 10';
        if (part.type === 'exponentMinusSign') return '⁻';
        if (part.type === 'exponentInteger') return toSuperscriptDigits(part.value);
        if (part.type !== 'integer') return part.value;
        const digits = Array.from(part.value);
        return digits.map((digit, index) => `${index > 0 && (digits.length - index) % 3 === 0 ? THIN_NBSP : ''}${digit}`).join('');
      }).join('');
      return normalizeNegativeZeroText(text);
    },
  };
}

const formatters = new Map<string, ReturnType<typeof createNumberFormatter>>();
export function formatNumber(value: number | bigint, locale = 'en'): string {
  let formatter = formatters.get(locale);
  if (!formatter) { formatter = createNumberFormatter(locale); formatters.set(locale, formatter); }
  return formatter.format(value);
}

const fixedFormatters = new Map<string, ReturnType<typeof createNumberFormatter>>();
function fixedFormatter(locale: string, fractionDigits: number) {
  const clamped = Math.max(0, Math.min(20, fractionDigits));
  const key = `${locale}\0f${clamped}`;
  let formatter = fixedFormatters.get(key);
  if (!formatter) {
    formatter = createNumberFormatter(locale, { minimumFractionDigits: clamped, maximumFractionDigits: clamped });
    fixedFormatters.set(key, formatter);
  }
  return formatter;
}

const sigFigFormatters = new Map<string, ReturnType<typeof createNumberFormatter>>();
function sigFigFormatter(locale: string, maximumSignificantDigits: number) {
  const key = `${locale}\0s${maximumSignificantDigits}`;
  let formatter = sigFigFormatters.get(key);
  if (!formatter) {
    formatter = createNumberFormatter(locale, { maximumSignificantDigits });
    sigFigFormatters.set(key, formatter);
  }
  return formatter;
}

const sciFormatters = new Map<string, ReturnType<typeof createNumberFormatter>>();
function sciFormatter(locale: string, maximumSignificantDigits: number) {
  const key = `${locale}\0e${maximumSignificantDigits}`;
  let formatter = sciFormatters.get(key);
  if (!formatter) {
    formatter = createNumberFormatter(locale, { notation: 'scientific', maximumSignificantDigits });
    sciFormatters.set(key, formatter);
  }
  return formatter;
}

const asciiSigFigFormatters = new Map<number, Intl.NumberFormat>();
function roundHalfEvenSigFigs(value: number, sigFigs: number): number {
  let fmt = asciiSigFigFormatters.get(sigFigs);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en', { maximumSignificantDigits: sigFigs, useGrouping: false, roundingMode: 'halfEven' });
    asciiSigFigFormatters.set(sigFigs, fmt);
  }
  const rounded = Number(fmt.format(value));
  return Object.is(rounded, -0) ? 0 : rounded;
}

function roundHalfEvenToStep(value: number, step: number): number {
  const scaled = value / step;
  const sign = scaled < 0 ? -1 : 1;
  const abs = Math.abs(scaled);
  const floor = Math.floor(abs);
  const diff = abs - floor;
  let roundedInt: number;
  if (Math.abs(diff - 0.5) <= 1e-12) {
    roundedInt = floor % 2 === 0 ? floor : floor + 1;
  } else {
    roundedInt = Math.round(abs);
  }
  const result = sign * roundedInt * step;
  return Object.is(result, -0) ? 0 : result;
}

function formatAtLsdExp(value: number, lsdExp: number, locale: string): string {
  if (!Number.isFinite(value)) return formatNumber(value, locale);
  if (lsdExp < 0) {
    return fixedFormatter(locale, -lsdExp).format(value);
  }
  const rounded = lsdExp === 0 ? roundHalfEvenToStep(value, 1) : roundHalfEvenToStep(value, 10 ** lsdExp);
  return fixedFormatter(locale, 0).format(rounded);
}

/**
 * Formats a standard uncertainty to `significantDigits` (default 2, per JCGM 100:2008 / GUM §7.2.6),
 * switching to SI scientific notation (`× 10ⁿ`) for very small or very large values.
 */
export function formatUncertainty(uncertainty: number, locale = 'en', significantDigits = 2): string {
  if (!Number.isFinite(uncertainty) || uncertainty <= 0) {
    return sigFigFormatter(locale, significantDigits).format(uncertainty === 0 ? 0 : uncertainty);
  }
  const rounded = roundHalfEvenSigFigs(uncertainty, significantDigits);
  const exp = Math.floor(Math.log10(rounded));
  const lsdExp = exp - (significantDigits - 1);
  if (rounded >= 1e6 || rounded < 1e-3 || -lsdExp > 6) {
    const scaled = rounded / 10 ** exp;
    const mantissa = fixedFormatter(locale, significantDigits - 1).format(scaled);
    return `${mantissa} × 10${toSuperscript(exp)}`;
  }
  if (lsdExp < 0) {
    return fixedFormatter(locale, -lsdExp).format(rounded);
  }
  return fixedFormatter(locale, 0).format(rounded);
}

/**
 * Formats a measurement value and its uncertainty per JCGM 100:2008 (GUM §7.2.6):
 * uncertainty is rounded (half-to-even) to `significantDigits` (default 2), and the value
 * is rounded (half-to-even) to the same decimal place as the rounded uncertainty.
 */
export function formatValueWithUncertainty(
  value: number,
  uncertainty: number,
  locale = 'en',
  options: { significantDigits?: number; fallbackDigits?: number } = {},
): { value: string; uncertainty: string } {
  const sigFigs = options.significantDigits ?? 2;
  const fallbackDigits = options.fallbackDigits ?? 6;
  if (!Number.isFinite(uncertainty) || uncertainty <= 0) {
    return {
      value: sigFigFormatter(locale, fallbackDigits).format(value),
      uncertainty: sigFigFormatter(locale, sigFigs).format(uncertainty === 0 ? 0 : uncertainty),
    };
  }
  const uRounded = roundHalfEvenSigFigs(uncertainty, sigFigs);
  const lsdExp = Math.floor(Math.log10(uRounded)) - (sigFigs - 1);
  if (lsdExp < 0) {
    const fractionDigits = -lsdExp;
    if (fractionDigits <= 20) {
      const fmt = fixedFormatter(locale, fractionDigits);
      return { value: fmt.format(value), uncertainty: fmt.format(uRounded) };
    }
    return {
      value: sciFormatter(locale, fallbackDigits).format(value),
      uncertainty: formatUncertainty(uRounded, locale, sigFigs),
    };
  }
  return {
    value: formatAtLsdExp(value, lsdExp, locale),
    uncertainty: fixedFormatter(locale, 0).format(uRounded),
  };
}

export interface FormatQuantityOptions {
  locale?: string;
  /** Already-formatted display unit (e.g. from `formatUnit`), or empty/undefined for dimensionless. */
  unit?: string;
  /** 1-sigma standard uncertainty in the same unit as `value`. */
  uncertainty?: number | null;
  /** Uncertainty display mode (Options A–D). Default: `'separate'`. */
  uncertaintyFormat?: UncertaintyDisplayFormat;
  /** Significant digits for uncertainty rounding (default 2, GUM §7.2.6). */
  uncertaintySignificantDigits?: number;
  /** Significant digits when uncertainty is absent or non-positive (default 6). */
  significantDigits?: number;
  /** Declared error PDF shape (e.g. `'gaussian'`); enables `≈ 95%` annotation in `expanded-2sigma` mode. */
  pdfShape?: string;
  /** Placeholder text for `null`, `undefined`, or `NaN` values (default `'—'`). */
  missingText?: string;
}

export interface FormattedQuantity {
  /** Main formatted value (including unit, and inline uncertainty for modes B/C/D). */
  readonly primary: string;
  /** Formatted standard uncertainty with unit for `'separate'` mode (Option A); `undefined` for inline modes. */
  readonly uncertaintyDetail?: string;
  /** Coverage qualifier for modes C/D (e.g. `'1σ'`, `'2σ'`, or `'2σ, ≈ 95%'`), intended for subtle UI de-emphasis. */
  readonly qualifier?: string;
  /** Single-line plain text combining primary, uncertainty detail, and qualifier (for `<output>`, `aria-label`, tables). */
  readonly text: string;
}

function appendUnit(text: string, unit: string): string {
  return unit ? `${text} ${unit}` : text;
}

/** Formats a scalar measured value with automatic SI scientific notation for extreme magnitudes. */
export function formatScalarValue(value: number, locale = 'en', significantDigits = 6): string {
  if (!Number.isFinite(value) || value === 0) {
    return sigFigFormatter(locale, significantDigits).format(value === 0 ? 0 : value);
  }
  const abs = Math.abs(value);
  if (abs < 1e-4 || abs >= 1e6) {
    return sciFormatter(locale, significantDigits).format(value);
  }
  return sigFigFormatter(locale, significantDigits).format(value);
}

/**
 * Formats a measured quantity with optional 1-sigma standard uncertainty and unit according to
 * SI Brochure (§5.4.3–5.4.5) and GUM (§7.2.2, §7.2.4, §7.2.6) across display modes A–D.
 */
export function formatQuantity(
  value: number | null | undefined,
  options: FormatQuantityOptions = {},
): FormattedQuantity {
  const locale = options.locale ?? 'en';
  const unit = options.unit?.trim() ?? '';
  const missingText = options.missingText ?? '—';
  const sigFigs = options.significantDigits ?? 6;
  const uSigFigs = options.uncertaintySignificantDigits ?? 2;
  const mode = options.uncertaintyFormat ?? 'separate';

  if (value == null || Number.isNaN(value)) {
    return { primary: missingText, text: missingText };
  }
  if (!Number.isFinite(value)) {
    const primary = appendUnit(formatNumber(value, locale), unit);
    return { primary, text: primary };
  }

  const rawUncertainty = options.uncertainty;
  if (rawUncertainty == null || !Number.isFinite(rawUncertainty) || rawUncertainty <= 0) {
    const primary = appendUnit(formatScalarValue(value, locale, sigFigs), unit);
    return { primary, text: primary };
  }

  const k = uncertaintyCoverageFactor(mode);
  const uEff = rawUncertainty * k;
  const uRounded = roundHalfEvenSigFigs(uEff, uSigFigs);
  const uExp = Math.floor(Math.log10(uRounded));
  const lsdExp = uExp - (uSigFigs - 1);
  const mag = Math.max(Math.abs(value), uRounded);

  if (mode === 'separate') {
    const useSciVal = Math.abs(value) >= 1e6 || (Math.abs(value) > 0 && Math.abs(value) < 1e-3) || -lsdExp > 6;
    let valStr: string;
    if (useSciVal && value !== 0) {
      const vExp = Math.floor(Math.log10(Math.abs(value)));
      const frac = Math.max(0, Math.min(20, vExp - lsdExp));
      valStr = `${fixedFormatter(locale, frac).format(value / 10 ** vExp)} × 10${toSuperscript(vExp)}`;
    } else {
      valStr = formatAtLsdExp(value, lsdExp, locale);
    }
    const uStr = formatUncertainty(uEff, locale, uSigFigs);
    const primary = appendUnit(valStr, unit);
    const uncertaintyDetail = appendUnit(uStr, unit);
    return {
      primary,
      uncertaintyDetail,
      text: `${primary} (u = ${uncertaintyDetail})`,
    };
  }

  if (mode === 'parenthetical') {
    // Use scientific notation for extreme magnitudes or when lsdExp > 0 (avoids ambiguous trailing zeros).
    const useSci = mag >= 1e6 || (mag > 0 && mag < 1e-3) || -lsdExp > 6 || lsdExp > 0;
    const uDigits = Math.round(uRounded / 10 ** lsdExp);
    let body: string;
    if (useSci) {
      const exp = Math.floor(Math.log10(mag));
      const frac = Math.max(0, Math.min(20, exp - lsdExp));
      const scaledVal = fixedFormatter(locale, frac).format(value / 10 ** exp);
      body = `${scaledVal}(${uDigits}) × 10${toSuperscript(exp)}`;
    } else {
      const valStr = fixedFormatter(locale, -lsdExp).format(value);
      body = `${valStr}(${uDigits})`;
    }
    const primary = appendUnit(body, unit);
    return { primary, text: primary };
  }

  // Modes C ('plus-minus-1sigma') and D ('expanded-2sigma'): parenthesized (v ± u) with unit.
  const useSci = mag >= 1e6 || (mag > 0 && mag < 1e-3) || -lsdExp > 6;
  let primary: string;
  if (useSci) {
    const exp = Math.floor(Math.log10(mag));
    const frac = Math.max(0, Math.min(20, exp - lsdExp));
    const fmt = fixedFormatter(locale, frac);
    const scaledVal = fmt.format(value / 10 ** exp);
    const scaledU = fmt.format(uRounded / 10 ** exp);
    primary = appendUnit(`(${scaledVal} ± ${scaledU}) × 10${toSuperscript(exp)}`, unit);
  } else {
    const valStr = formatAtLsdExp(value, lsdExp, locale);
    const uStr = formatAtLsdExp(uRounded, lsdExp, locale);
    const pair = unit ? `(${valStr} ± ${uStr})` : `${valStr} ± ${uStr}`;
    primary = appendUnit(pair, unit);
  }

  const qualifier = mode === 'expanded-2sigma'
    ? (options.pdfShape === 'gaussian' ? '2σ, ≈ 95%' : '2σ')
    : '1σ';

  return {
    primary,
    qualifier,
    text: `${primary} (${qualifier})`,
  };
}

export interface AlignedQuantityInput {
  readonly value: number | null | undefined;
  readonly locale?: string;
  readonly unit?: string;
  readonly uncertainty?: number | null;
  readonly coverageFactor?: 1 | 2;
  readonly uncertaintySignificantDigits?: number;
  readonly significantDigits?: number;
  readonly pdfShape?: string;
  readonly missingText?: string;
}

export interface AlignedQuantityParts {
  /** Right-aligned leading part (before `±` when aligning on `±`, or integer/sign part before the decimal separator). */
  readonly lead: string;
  /** Centered `±` sign when this entry carries uncertainty in `±` alignment mode, else `''`. */
  readonly plusMinus: string;
  /** Left-aligned trailing numeric part (uncertainty after `±`, or decimal separator + fraction/exponent when no `±` is present). */
  readonly tail: string;
  /** Left-aligned unit label (already formatted), or `''`. */
  readonly unit: string;
  /** Optional coverage qualifier such as `'1σ'` or `'2σ'`. */
  readonly qualifier?: string;
  /** Single-line plain text combining primary and qualifier. */
  readonly text: string;
}

const decimalSeparators = new Map<string, string>();
function localeDecimalSeparator(locale: string): string {
  let sep = decimalSeparators.get(locale);
  if (!sep) {
    sep = new Intl.NumberFormat(locale).formatToParts(1.1).find(part => part.type === 'decimal')?.value ?? '.';
    decimalSeparators.set(locale, sep);
  }
  return sep;
}

/**
 * Formats a vertical stack of quantities for aligned multi-value tooltips.
 *
 * When any entry has a positive finite uncertainty, entries with uncertainty are formatted with `±`
 * (`plus-minus-1sigma` or `expanded-2sigma` per `coverageFactor`) and aligned vertically on the `±` sign,
 * while entries without uncertainty align right-justified immediately to the left of the `±` column.
 * When no entry has uncertainty, values align on the locale decimal separator (with integers aligned immediately
 * left of the decimal position) and units align in a trailing column.
 */
export function formatAlignedQuantities(items: readonly AlignedQuantityInput[]): AlignedQuantityParts[] {
  const prepared = items.map(item => {
    const locale = item.locale ?? 'en';
    const unit = item.unit?.trim() ?? '';
    const missingText = item.missingText ?? '—';
    const uncertaintyFormat: UncertaintyDisplayFormat = item.coverageFactor === 2 ? 'expanded-2sigma' : 'plus-minus-1sigma';
    const formatted = formatQuantity(item.value, {
      locale,
      unit,
      uncertainty: item.uncertainty,
      uncertaintyFormat,
      uncertaintySignificantDigits: item.uncertaintySignificantDigits,
      significantDigits: item.significantDigits,
      pdfShape: item.pdfShape,
      missingText,
    });
    const isMissing = item.value == null || Number.isNaN(item.value);
    const body = !isMissing && unit && formatted.primary.endsWith(` ${unit}`)
      ? formatted.primary.slice(0, -(unit.length + 1))
      : formatted.primary;
    const pmIndex = !isMissing ? body.indexOf(' ± ') : -1;
    return { locale, unit: isMissing ? '' : unit, formatted, isMissing, body, pmIndex };
  });

  const hasPlusMinus = prepared.some(entry => entry.pmIndex >= 0);

  return prepared.map(({ locale, unit, formatted, isMissing, body, pmIndex }) => {
    if (isMissing) {
      return { lead: body, plusMinus: '', tail: '', unit: '', text: formatted.text };
    }
    if (hasPlusMinus) {
      if (pmIndex >= 0) {
        return {
          lead: body.slice(0, pmIndex),
          plusMinus: '±',
          tail: body.slice(pmIndex + 3),
          unit,
          ...(formatted.qualifier ? { qualifier: formatted.qualifier } : {}),
          text: formatted.text,
        };
      }
      return { lead: body, plusMinus: '', tail: '', unit, text: formatted.text };
    }
    const expIndex = body.indexOf(' × 10');
    const mantissa = expIndex >= 0 ? body.slice(0, expIndex) : body;
    const exponent = expIndex >= 0 ? body.slice(expIndex) : '';
    const decSep = localeDecimalSeparator(locale);
    const decIndex = mantissa.indexOf(decSep);
    if (decIndex >= 0) {
      return {
        lead: mantissa.slice(0, decIndex),
        plusMinus: '',
        tail: `${mantissa.slice(decIndex)}${exponent}`,
        unit,
        text: formatted.text,
      };
    }
    return {
      lead: mantissa,
      plusMinus: '',
      tail: exponent ? `\u00a0${exponent.slice(1)}` : '',
      unit,
      text: formatted.text,
    };
  });
}

export interface FormatIntervalOptions {
  locale?: string;
  unit?: string;
  /** Significant digits when lower and upper coincide or require scientific notation (default 6). */
  significantDigits?: number;
  /** Significant digits of the half-span used to align both endpoints to a common decimal place (default 3). */
  spanSignificantDigits?: number;
  missingText?: string;
}

/**
 * Formats an asymmetric uncertainty, quantile, or prediction interval (`lower … upper`) with
 * SI thin-space grouping, Unicode minus sign (U+2212), aligned endpoint rounding, and unit.
 */
export function formatIntervalBounds(
  lower: number | null | undefined,
  upper: number | null | undefined,
  options: FormatIntervalOptions = {},
): string {
  const missingText = options.missingText ?? '—';
  if (lower == null || upper == null || !Number.isFinite(lower) || !Number.isFinite(upper)) {
    return missingText;
  }
  const locale = options.locale ?? 'en';
  const unit = options.unit?.trim() ?? '';
  const sigFigs = options.significantDigits ?? 6;
  const spanDigits = options.spanSignificantDigits ?? 3;
  const lo = Math.min(lower, upper);
  const hi = Math.max(lower, upper);
  const halfSpan = (hi - lo) / 2;
  if (!(halfSpan > 0)) {
    const formatted = formatScalarValue(lo, locale, sigFigs);
    return appendUnit(`${formatted} \u2026 ${formatted}`, unit);
  }
  const spanRounded = roundHalfEvenSigFigs(halfSpan, spanDigits);
  const lsdExp = Math.floor(Math.log10(spanRounded)) - (spanDigits - 1);
  const mag = Math.max(Math.abs(lo), Math.abs(hi), spanRounded);
  if (mag >= 1e6 || mag < 1e-3 || -lsdExp > 6) {
    return appendUnit(`${formatScalarValue(lo, locale, sigFigs)} \u2026 ${formatScalarValue(hi, locale, sigFigs)}`, unit);
  }
  return appendUnit(`${formatAtLsdExp(lo, lsdExp, locale)} \u2026 ${formatAtLsdExp(hi, lsdExp, locale)}`, unit);
}

/**
 * Formats a standalone non-negative uncertainty component (e.g. `random`, `systematic`)
 * without `±`, scaled by the active coverage factor `k` and paired with its unit.
 */
export function formatUncertaintyComponent(
  uncertainty: number | null | undefined,
  options: { locale?: string; unit?: string; uncertaintyFormat?: UncertaintyDisplayFormat; significantDigits?: number; missingText?: string } = {},
): string {
  const missingText = options.missingText ?? '—';
  if (uncertainty == null || !Number.isFinite(uncertainty)) return missingText;
  const k = uncertaintyCoverageFactor(options.uncertaintyFormat ?? 'separate');
  const formatted = formatUncertainty(uncertainty * k, options.locale ?? 'en', options.significantDigits ?? 2);
  return appendUnit(formatted, options.unit?.trim() ?? '');
}

/**
 * Formats axis or color-scale tick values with consistent decimal places derived from `step`,
 * preventing duplicate tick labels on narrow offset ranges and switching to SI scientific
 * notation for extreme magnitudes.
 */
export function formatScaleTicks(values: readonly number[], step: number, locale = 'en'): string[] {
  const finite = values.filter(Number.isFinite);
  const maxAbs = finite.reduce((max, v) => Math.max(max, Math.abs(v)), 0);
  const absStep = Math.abs(step);
  if (maxAbs > 0 && (maxAbs < 1e-3 || maxAbs >= 1e6 || (absStep > 0 && absStep < 1e-6))) {
    const fmt = sciFormatter(locale, 4);
    return values.map(v => !Number.isFinite(v) ? formatNumber(v, locale) : v === 0 ? '0' : fmt.format(v));
  }
  let fractionDigits = 0;
  if (Number.isFinite(absStep) && absStep > 0) {
    const clean = Number(absStep.toPrecision(3));
    const fixed = clean.toFixed(10).replace(/0+$/, '');
    const dot = fixed.indexOf('.');
    fractionDigits = dot >= 0 ? Math.min(8, fixed.length - dot - 1) : 0;
  }
  const fmt = fixedFormatter(locale, fractionDigits);
  return values.map(v => {
    if (!Number.isFinite(v)) return formatNumber(v, locale);
    // Clean floating-point step accumulation noise (e.g. 0.30000000000000004).
    const clean = Math.abs(v) < absStep * 1e-9 ? 0 : v;
    return fmt.format(clean);
  });
}

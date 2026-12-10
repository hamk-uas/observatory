export function createNumberFormatter(locale = 'en', options: Intl.NumberFormatOptions = { maximumSignificantDigits: 21 }) {
  const formatter = new Intl.NumberFormat(locale, { ...options, useGrouping: false });
  return {
    format(value: number | bigint): string {
      return formatter.formatToParts(value).map(part => {
        if (part.type !== 'integer') return part.value;
        const digits = Array.from(part.value);
        return digits.map((digit, index) => `${index > 0 && (digits.length - index) % 3 === 0 ? '\u202f' : ''}${digit}`).join('');
      }).join('');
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
  const key = `${locale}\0${fractionDigits}`;
  let formatter = fixedFormatters.get(key);
  if (!formatter) {
    formatter = createNumberFormatter(locale, { minimumFractionDigits: fractionDigits, maximumFractionDigits: fractionDigits });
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

/** Formats a standard uncertainty to `significantDigits` (default 2, per JCGM 100:2008 / GUM §7.2.6). */
export function formatUncertainty(uncertainty: number, locale = 'en', significantDigits = 2): string {
  if (!Number.isFinite(uncertainty) || uncertainty <= 0) {
    return sigFigFormatter(locale, significantDigits).format(uncertainty === 0 ? 0 : uncertainty);
  }
  const rounded = Number(uncertainty.toPrecision(significantDigits));
  const lsdExp = Math.floor(Math.log10(rounded)) - (significantDigits - 1);
  if (lsdExp < 0) {
    const fractionDigits = -lsdExp;
    return fractionDigits <= 20
      ? fixedFormatter(locale, fractionDigits).format(rounded)
      : sigFigFormatter(locale, significantDigits).format(rounded);
  }
  return fixedFormatter(locale, 0).format(rounded);
}

/**
 * Formats a measurement value and its uncertainty per JCGM 100:2008 (GUM §7.2.6):
 * uncertainty is rounded to `significantDigits` (default 2), and the value is rounded
 * to the same decimal place as the rounded uncertainty.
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
  const uRounded = Number(uncertainty.toPrecision(sigFigs));
  const lsdExp = Math.floor(Math.log10(uRounded)) - (sigFigs - 1);
  if (lsdExp < 0) {
    const fractionDigits = -lsdExp;
    if (fractionDigits <= 20) {
      const fmt = fixedFormatter(locale, fractionDigits);
      let safeValue = value;
      if (Number.isFinite(value)) {
        const factor = 10 ** fractionDigits;
        if (Math.abs(value) * factor < 1e15) {
          const rounded = Math.round(value * factor) / factor;
          safeValue = Object.is(rounded, -0) ? 0 : rounded;
        }
      }
      return { value: fmt.format(safeValue), uncertainty: fmt.format(uRounded) };
    }
    return {
      value: sigFigFormatter(locale, fallbackDigits).format(value),
      uncertainty: sigFigFormatter(locale, sigFigs).format(uRounded),
    };
  }
  const fmt = fixedFormatter(locale, 0);
  let safeValue = value;
  if (Number.isFinite(value)) {
    const step = 10 ** lsdExp;
    const rounded = Math.round(value / step) * step;
    safeValue = Object.is(rounded, -0) ? 0 : rounded;
  }
  return { value: fmt.format(safeValue), uncertainty: fmt.format(uRounded) };
}
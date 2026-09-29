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
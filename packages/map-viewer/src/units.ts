import { formatUnit as displayUnit, parseUnit, UnitSyntaxError } from '@observatory/data/units';

// Parsing is pure and charts format the same few units for every column on every render.
const formatted = new Map<string, string>();

export function formatUnit(value: unknown): string {
  const original = typeof value === 'string' ? value.trim() : '';
  if (!original) return '';
  const cached = formatted.get(original);
  if (cached !== undefined) return cached;
  let display: string;
  try { display = displayUnit(parseUnit(original)); }
  catch (error) {
    // Display unsupported source notation verbatim; computational algebra remains strict.
    if (!(error instanceof UnitSyntaxError)) throw error;
    display = original;
  }
  if (formatted.size >= 256) formatted.delete(formatted.keys().next().value!);
  formatted.set(original, display);
  return display;
}

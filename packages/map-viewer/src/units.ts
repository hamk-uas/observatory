import { formatUnit as displayUnit, parseUnit, UnitSyntaxError } from '@observatory/data/units';

export function formatUnit(value: unknown): string {
  const original = typeof value === 'string' ? value.trim() : '';
  if (!original) return '';
  try { return displayUnit(parseUnit(original)); }
  catch (error) {
    // Display unsupported source notation verbatim; computational algebra remains strict.
    if (error instanceof UnitSyntaxError) return original;
    throw error;
  }
}

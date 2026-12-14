import { formatUnit as displayUnit, parseUnit, serializeUnit, UnitSyntaxError } from '@observatory/data/units';

// Parsing is pure and charts format the same few units for every column on every render.
const formatted = new Map<string, string>();
const canonical = new Map<string, string>();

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

/**
 * Canonical algebraic unit key for scale/chart compatibility, or `undefined` when no unit is declared.
 * Equivalent expressions such as `mol m-2 year-1` and `mol / m^2 / year` share one key; missing units stay `undefined`.
 */
export function canonicalUnitKey(value: unknown): string | undefined {
  const original = typeof value === 'string' ? value.trim() : '';
  if (!original) return undefined;
  const cached = canonical.get(original);
  if (cached !== undefined) return cached;
  let key: string;
  try {
    const parsed = parseUnit(original);
    const sorted = [...parsed.factors].sort((a, b) => a.symbol < b.symbol ? -1 : a.symbol > b.symbol ? 1 : 0);
    key = serializeUnit({ scale: parsed.scale, factors: sorted });
  } catch (error) {
    if (!(error instanceof UnitSyntaxError)) throw error;
    key = `raw:${original}`;
  }
  if (canonical.size >= 256) canonical.delete(canonical.keys().next().value!);
  canonical.set(original, key);
  return key;
}

/** True when both values declare equivalent non-empty physical units (missing units are unknown, never assumed equal). */
export function sameSeriesUnit(left: unknown, right: unknown): boolean {
  const leftKey = canonicalUnitKey(left);
  const rightKey = canonicalUnitKey(right);
  return leftKey !== undefined && leftKey === rightKey;
}


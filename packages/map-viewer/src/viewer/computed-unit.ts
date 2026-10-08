import { multiplyUnitExpressions, parseUnit, serializeUnit } from '@observatory/data/units';

// Pure for string inputs and evaluated for every graph frame; errors are not cached and still throw.
const results = new Map<string, string | undefined>();

export function computedUnit(override: string | undefined, left: unknown, right?: unknown, multiply = false): string | undefined {
  const cacheable = [left, right].every(value => value === undefined || typeof value === 'string');
  const key = cacheable ? JSON.stringify([override ?? null, left ?? null, right ?? null, multiply]) : undefined;
  if (key !== undefined && results.has(key)) return results.get(key);
  let unit: string | undefined;
  if (override !== undefined) unit = serializeUnit(parseUnit(override));
  else if (multiply) unit = multiplyUnitExpressions(left, right);
  else if (typeof left === 'string' && left.trim()) unit = serializeUnit(parseUnit(left));
  if (key !== undefined) {
    if (results.size >= 256) results.delete(results.keys().next().value!);
    results.set(key, unit);
  }
  return unit;
}

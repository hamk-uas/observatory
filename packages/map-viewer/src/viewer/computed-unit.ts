import { multiplyUnitExpressions, parseUnit, serializeUnit } from '@observatory/data/units';

export function computedUnit(override: string | undefined, left: unknown, right?: unknown, multiply = false): string | undefined {
  if (override !== undefined) return serializeUnit(parseUnit(override));
  if (multiply) return multiplyUnitExpressions(left, right);
  if (typeof left === 'string' && left.trim()) return serializeUnit(parseUnit(left));
}

/** Symbolic unit algebra. Symbols and qualifiers are exact: no prefix, offset or dimensional conversions. */
export interface UnitFactor { readonly symbol: string; readonly power: number }
export interface Unit { readonly scale: number; readonly factors: readonly UnitFactor[] }
export class UnitSyntaxError extends Error {
  constructor(message: string) { super(message); this.name = 'UnitSyntaxError'; }
}

const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const digits: Record<string, string> = Object.fromEntries([...superscripts].map((digit, index) => [digit, String(index)]));
digits['⁻'] = '-'; digits['⁺'] = '+';
function unit(scale: number, factors: readonly UnitFactor[]): Unit {
  if (!(scale > 0) || !Number.isFinite(scale)) throw new UnitSyntaxError('Unit scale must be positive and finite.');
  const powers = new Map<string, number>();
  for (const { symbol, power } of factors) {
    const sum = (powers.get(symbol) ?? 0) + power;
    if (!Number.isSafeInteger(sum)) throw new UnitSyntaxError('Unit powers must be safe integers.');
    powers.set(symbol, sum);
  }
  return { scale, factors: [...powers].filter(([, power]) => power !== 0).map(([symbol, power]) => ({ symbol, power })) };
}
export function multiplyUnits(left: Unit, right: Unit): Unit {
  return unit(left.scale * right.scale, [...left.factors, ...right.factors]);
}
export function powerUnit(value: Unit, power: number): Unit {
  if (!Number.isSafeInteger(power)) throw new UnitSyntaxError('Unit powers must be safe integers.');
  return unit(value.scale ** power, value.factors.map(factor => ({ ...factor, power: factor.power * power })));
}
export function divideUnits(left: Unit, right: Unit): Unit { return multiplyUnits(left, powerUnit(right, -1)); }
/** Missing metadata remains unknown, rather than being assumed dimensionless. */
export function multiplyUnitExpressions(left: unknown, right: unknown): string | undefined {
  if (typeof left !== 'string' || !left.trim() || typeof right !== 'string' || !right.trim()) return;
  return serializeUnit(multiplyUnits(parseUnit(left), parseUnit(right)));
}

/** Parses CF-style products, left-associative division, parentheses and integer powers (including superscripts). */
export function parseUnit(value: string): Unit {
  const text = value.trim().replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, power => `^${[...power].map(digit => digits[digit]).join('')}`);
  let position = 0;
  const fail = (): never => { throw new UnitSyntaxError(`Unsupported unit expression "${value}" at position ${position + 1}.`); };
  const space = () => { while (/\s/.test(text[position] ?? '') && position < text.length) position++; };
  function exponent(): number {
    const match = /^(?:\^|\*\*)\s*(?:\(\s*([+-]?\d+)\s*\)|([+-]?\d+))/.exec(text.slice(position));
    if (!match) return 1;
    position += match[0].length;
    return Number(match[1] ?? match[2]);
  }
  function factor(): Unit {
    space();
    if (text[position] === '(') {
      position++;
      const nested = product();
      space();
      if (text[position++] !== ')') fail();
      return powerUnit(nested, exponent());
    }
    const scalar = /^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?/.exec(text.slice(position));
    if (scalar) {
      position += scalar[0].length;
      return powerUnit(unit(Number(scalar[0]), []), exponent());
    }
    const atom = /^([\p{L}_%°]+(?:[0-9]+[A-Za-z]+)+|[\p{L}_%°]+(?:\([^()/*^]*\))?)(?:(?:\^|\*\*)(?:\(([+-]?\d+)\)|([+-]?\d+))|([+-]?\d+))?(\([^()/*^]*\))?/u.exec(text.slice(position));
    if (!atom) return fail();
    position += atom[0].length;
    const [, base, grouped, explicit, suffix, qualifier] = atom;
    const chemical = !!suffix && !/^[+-]/.test(suffix) && (/^[A-Z]{2,}$/.test(base!) || base === 'O' && suffix === '3' || /^[A-Z][a-z]?(?:[0-9]+[A-Z][a-z]?)+$/.test(base!));
    return unit(1, [{ symbol: `${base}${chemical ? suffix : ''}${qualifier ?? ''}`, power: chemical ? exponent() : Number(grouped ?? explicit ?? suffix ?? 1) }]);
  }
  function product(): Unit {
    let result = factor();
    while (position < text.length) {
      const beforeSpace = position;
      space();
      if (position === text.length || text[position] === ')') break;
      const operator = text[position];
      if (operator === '/' || operator === '*' || operator === '·' || operator === '⋅' || operator === '×') position++;
      else if (!/[\p{L}_%°(\d.]/u.test(operator!) || (position === beforeSpace && /[\d.]/.test(operator!))) fail();
      const next = factor();
      result = operator === '/' ? divideUnits(result, next) : multiplyUnits(result, next);
    }
    return result;
  }
  if (!text || /\bsince\b/i.test(text)) fail();
  const result = product();
  if (position !== text.length) fail();
  return result;
}

const scaleText = (scale: number) => scale < 0.001 || scale >= 1e6 ? scale.toExponential() : String(scale);
const toSuperscript = (power: number) => (power < 0 ? '⁻' : '') + [...String(Math.abs(power))].map(digit => superscripts[Number(digit)]).join('');
function displayScale(scale: number): string {
  if (scale >= 0.001 && scale < 1e6) return String(scale);
  const [mantissa, exp] = scale.toExponential().split('e');
  const power = `10${toSuperscript(Number(exp))}`;
  return mantissa === '1' ? power : `${mantissa} × ${power}`;
}
function factorText(factor: UnitFactor, power: string): string {
  const qualifier = factor.symbol.indexOf('(');
  return qualifier < 0 ? factor.symbol + power : factor.symbol.slice(0, qualifier) + power + factor.symbol.slice(qualifier);
}
/** Unambiguous ASCII notation suitable for metadata and reparsing. */
export function serializeUnit(value: Unit): string {
  return [...(value.scale !== 1 ? [scaleText(value.scale)] : []),
    ...value.factors.map(factor => factorText(factor, factor.power === 1 ? '' : `^${factor.power}`))].join(' ') || '1';
}
/** Human-readable SI-conformant notation: superscript powers, at most one solidus, negative exponents for compound denominators. */
export function formatUnit(value: Unit): string {
  const renderAbs = (factor: UnitFactor) => factorText(factor, Math.abs(factor.power) === 1 ? '' : toSuperscript(Math.abs(factor.power)));
  const renderSigned = (factor: UnitFactor) => factorText(factor, factor.power === 1 ? '' : toSuperscript(factor.power));
  const positive = value.factors.filter(factor => factor.power > 0);
  const negative = value.factors.filter(factor => factor.power < 0);
  const prefix = value.scale !== 1 ? [displayScale(value.scale)] : [];
  if (negative.length === 0) return [...prefix, ...positive.map(renderAbs)].join(' ') || '1';
  if (negative.length === 1) {
    const numerator = [...prefix, ...positive.map(renderAbs)].join(' ') || '1';
    return `${numerator} / ${renderAbs(negative[0]!)}`;
  }
  return [...prefix, ...positive.map(renderAbs), ...negative.map(renderSigned)].join(' ');
}

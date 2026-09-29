const superscripts = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const superscriptDigits: Record<string, string> = Object.fromEntries([...superscripts].map((digit, index) => [digit, String(index)]));
superscriptDigits['⁻'] = '-';
superscriptDigits['⁺'] = '+';

export function formatUnit(value: unknown): string {
  const original = typeof value === 'string' ? value.trim() : '';
  if (!original || /\bsince\b/i.test(original)) return original;
  const text = original.replace(/[⁰¹²³⁴⁵⁶⁷⁸⁹⁻⁺]+/g, power => `^${[...power].map(digit => superscriptDigits[digit]).join('')}`);
  let position = 0;
  type Factor = { symbol: string; power: number };
  function product(group = false): Factor[] | undefined {
    const factors: Factor[] = [];
    let sign = 1;
    let needsFactor = true;
    while (position < text.length) {
      const separator = /^[\s·⋅]+/.exec(text.slice(position));
      if (separator) { position += separator[0].length; continue; }
      const next = text[position];
      if (next === ')') {
        if (!group || needsFactor) return;
        position++;
        return factors;
      }
      if (next === '/' || next === '*') {
        if (needsFactor) return;
        sign = next === '/' ? -1 : 1;
        needsFactor = true;
        position++;
        continue;
      }
      if (next === '(') {
        position++;
        const nested = product(true);
        if (!nested) return;
        factors.push(...nested.map(factor => ({ ...factor, power: factor.power * sign })));
      } else {
        const atom = /^([\p{L}_%°]+(?:\([^()]*\))?|\d+(?:\.\d+)?(?:e[+-]?\d+)?)(?:(?:\^|\*\*)(?:\(([+-]?\d+)\)|([+-]?\d+))|([+-]?\d+))?(\([^()]*\))?/u.exec(text.slice(position));
        if (!atom) return;
        const [, base, groupedPower, explicitPower, suffixPower, qualifier] = atom;
        const chemical = suffixPower && !/^[+-]/.test(suffixPower) && /^[A-Z][A-Z]+$/.test(base!);
        factors.push({ symbol: `${base}${chemical ? suffixPower : ''}${qualifier ?? ''}`, power: sign * (chemical ? 1 : Number(groupedPower ?? explicitPower ?? suffixPower ?? 1)) });
        position += atom[0].length;
      }
      sign = 1;
      needsFactor = false;
    }
    return group || needsFactor ? undefined : factors;
  }
  const factors = product();
  if (!factors) return original;
  const render = (factor: Factor) => {
    const power = Math.abs(factor.power);
    const exponent = power === 1 ? '' : [...String(power)].map(digit => superscripts[Number(digit)]).join('');
    const qualifier = factor.symbol.indexOf('(');
    return qualifier < 0 ? factor.symbol + exponent : factor.symbol.slice(0, qualifier) + exponent + factor.symbol.slice(qualifier);
  };
  const numerator = factors.filter(factor => factor.power > 0).map(render).join(' ') || '1';
  const denominator = factors.filter(factor => factor.power < 0).map(render);
  return denominator.length ? `${numerator} / ${denominator.length > 1 ? `(${denominator.join(' ')})` : denominator[0]}` : numerator;
}
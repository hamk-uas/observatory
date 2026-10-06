import type { ColumnColors } from './series-protocol';

export function columnColor(value: number | null | undefined, fallback: string, colors?: ColumnColors): string {
  if (!colors || value == null || !Number.isFinite(value)) return fallback;
  return value > 0 ? colors.positive : value < 0 ? colors.negative : colors.zero;
}

const palettes = {
  light: ['#2166ac', '#aa5900', '#167445', '#b32f57', '#7651ab', '#087d88'],
  dark: ['#90c8ff', '#f3b96b', '#83d4a3', '#f29bac', '#b7a6ee', '#76d6db'],
};
const hashOf = (id: string) => [...id].reduce((value, character) => value * 31 + character.charCodeAt(0), 0) >>> 0;

/** Palette indexes by color key: the hashed color unless taken, so keys in use stay distinct while the palette lasts. */
export function assignLayerColors(keys: Iterable<string>): Record<string, number> {
  const size = palettes.light.length;
  const counts = new Array<number>(size).fill(0);
  const assigned: Record<string, number> = {};
  for (const key of [...new Set(keys)].sort((left, right) => left.length - right.length || (left < right ? -1 : left > right ? 1 : 0))) {
    const start = hashOf(key) % size;
    const least = Math.min(...counts);
    let index = start;
    while (counts[index] !== least) index = (index + 1) % size;
    counts[index]!++;
    assigned[key] = index;
  }
  return assigned;
}

export function layerColor(id: string, dark = false, assigned?: Record<string, number>): string {
  const palette = dark ? palettes.dark : palettes.light;
  return palette[assigned?.[id] ?? hashOf(id) % palette.length]!;
}

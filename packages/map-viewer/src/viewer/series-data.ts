export function layerColor(id: string, dark = false): string {
  const palette = dark ? ['#90c8ff', '#f3b96b', '#83d4a3', '#f29bac', '#b7a6ee', '#76d6db'] : ['#2166ac', '#aa5900', '#167445', '#b32f57', '#7651ab', '#087d88'];
  const hash = [...id].reduce((value, character) => value * 31 + character.charCodeAt(0), 0);
  return palette[(hash >>> 0) % palette.length]!;
}

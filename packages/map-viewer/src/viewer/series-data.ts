import type { ChartLayer } from './layers';

export function layerColor(id: string, dark = false): string {
  const palette = dark ? ['#90c8ff', '#f3b96b', '#83d4a3', '#f29bac', '#b7a6ee', '#76d6db'] : ['#2166ac', '#aa5900', '#167445', '#b32f57', '#7651ab', '#087d88'];
  const hash = [...id].reduce((value, character) => value * 31 + character.charCodeAt(0), 0);
  return palette[(hash >>> 0) % palette.length]!;
}

export function alignLayerSamples(layers: readonly ChartLayer[]) {
  const timestamps = new Set<number>();
  const points = layers.map(layer => {
    const values = new Map<number, { value: number | null; quality: Record<string, number | null> }>();
    let previousEnd: number | undefined;
    for (const chunk of layer.chunks) {
      const data = chunk.values.get(layer.variable);
      if (!data) continue;
      if (previousEnd !== undefined && previousEnd < chunk.start) values.set(previousEnd / 1000, { value: null, quality: {} });
      const related = chunk.related.get(layer.variable) ?? [];
      for (let index = 0; index < chunk.time.length; index++) {
        const quality = Object.fromEntries(related.map(name => {
          const value = chunk.values.get(name)?.[index];
          return [name, Number.isFinite(value) ? value! : null];
        }));
        values.set(chunk.time[index]! / 1000, { value: Number.isFinite(data[index]) ? data[index]! : null, quality });
      }
      previousEnd = chunk.end;
    }
    for (const instant of values.keys()) timestamps.add(instant);
    return values;
  });
  const time = [...timestamps].sort((left, right) => left - right);
  return { time, series: points.map(values => ({
    values: time.map(instant => values.get(instant)?.value),
    quality: time.map(instant => values.get(instant)?.quality ?? {}),
  })) };
}
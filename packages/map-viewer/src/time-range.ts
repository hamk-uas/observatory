export type TimeRange = readonly [number, number];

export function timelinePointGroups(points: readonly number[], bounds: TimeRange, width: number): TimeRange[] {
  if (width <= 0 || bounds[1] <= bounds[0]) return [];
  const ordered = points.filter(value => Number.isFinite(value) && value >= bounds[0] && value <= bounds[1]).sort((left, right) => left - right);
  const groups: [number, number][] = [];
  let previous = -Infinity;
  for (const value of ordered) {
    const position = width * (value - bounds[0]) / (bounds[1] - bounds[0]);
    const last = groups.at(-1);
    if (last && position - previous < 2) last[1] = position;
    else groups.push([position, position]);
    previous = position;
  }
  return groups;
}

export function formatDate(value: number, locale: string): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).format(value);
}

export function parseDate(value: string, locale: string): number | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  const parts = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' }).formatToParts(Date.UTC(2006, 10, 22));
  const fields = parts.filter(part => ['year', 'month', 'day'].includes(part.type)).map(part => part.type);
  if (!iso && value.match(/\d+/g)?.[fields.indexOf('year')]?.length !== 4) return;
  const numbers = value.trim().match(/^\d{1,4}[^\d]+\d{1,2}[^\d]+\d{1,4}$/) ? value.match(/\d+/g)?.map(Number) : undefined;
  const calendar = iso ? { year: Number(iso[1]), month: Number(iso[2]), day: Number(iso[3]) }
    : numbers?.length === 3 ? Object.fromEntries(fields.map((field, index) => [field, numbers[index]!])) : undefined;
  if (!calendar || !calendar.year || calendar.year < 100 || calendar.month! < 1 || calendar.month! > 12 || calendar.day! < 1 || calendar.day! > 31) return;
  const instant = Date.UTC(calendar.year, calendar.month! - 1, calendar.day);
  const date = new Date(instant);
  if (date.getUTCFullYear() !== calendar.year || date.getUTCMonth() + 1 !== calendar.month || date.getUTCDate() !== calendar.day) return;
  return instant;
}

export function clampRange(range: TimeRange, bounds: TimeRange): TimeRange {
  const minimum = Math.max(bounds[0], Math.min(bounds[1] - 1, range[0]));
  return [minimum, Math.max(minimum + 1, Math.min(bounds[1], range[1]))];
}
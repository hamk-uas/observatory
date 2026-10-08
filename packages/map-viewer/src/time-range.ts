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

const dateFormats = new Map<string, Intl.DateTimeFormat>();
/** Constructing a formatter costs far more than formatting, and dates are formatted on every timeline render. */
function dateFormat(locale: string): Intl.DateTimeFormat {
  let format = dateFormats.get(locale);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, { year: 'numeric', month: '2-digit', day: '2-digit', timeZone: 'UTC' });
    if (dateFormats.size >= 16) dateFormats.delete(dateFormats.keys().next().value!);
    dateFormats.set(locale, format);
  }
  return format;
}

export function formatDate(value: number, locale: string): string {
  return dateFormat(locale).format(value);
}

export function parseDate(value: string, locale: string): number | undefined {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  const parts = dateFormat(locale).formatToParts(Date.UTC(2006, 10, 22));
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

/** Completes a date typed character by character at the end of the input with the locale's numeric separators. */
export function autoDateSeparators(value: string, inserted: string, locale: string): string {
  const parts = dateFormat(locale).formatToParts(Date.UTC(2006, 10, 22));
  const fields = parts.filter(part => part.type === 'year' || part.type === 'month' || part.type === 'day');
  const separators = parts.filter(part => part.type === 'literal').map(part => part.value);
  if (fields.length !== 3 || separators.length !== 2 || separators.some(separator => /\d/.test(separator))) return value;
  // Typing the separator right after an auto-inserted one would double it.
  if (separators.includes(inserted) && value.endsWith(inserted + inserted)) return value.slice(0, -inserted.length);
  const segments: string[] = [];
  let rest = value;
  for (const separator of separators) {
    const index = rest.indexOf(separator);
    if (index < 0) break;
    segments.push(rest.slice(0, index));
    rest = rest.slice(index + separator.length);
  }
  segments.push(rest);
  if (segments.some(segment => !/^\d*$/.test(segment))) return value;
  const field = segments.length - 1;
  return /^\d$/.test(inserted) && field < 2 && segments[field]!.length === fields[field]!.value.length ? value + separators[field] : value;
}

export function clampRange(range: TimeRange, bounds: TimeRange): TimeRange {
  // Interactive ranges are fractional; downstream time handling requires integer Unix milliseconds.
  const minimum = Math.max(bounds[0], Math.min(bounds[1] - 1, Math.floor(range[0])));
  return [minimum, Math.max(minimum + 1, Math.min(bounds[1], Math.ceil(range[1])))];
}

/** Adds a half-open interval to sorted, disjoint coverage, merging touching or overlapping intervals. */
export function addCoverage(coverage: readonly TimeRange[], interval: TimeRange): TimeRange[] {
  if (!(interval[1] > interval[0])) return [...coverage];
  const merged: [number, number][] = [];
  let [start, end] = interval;
  for (const [left, right] of coverage) {
    if (right < start) merged.push([left, right]);
    else if (left > end) {
      if (start !== Infinity) { merged.push([start, end]); start = Infinity; }
      merged.push([left, right]);
    } else { start = Math.min(start, left); end = Math.max(end, right); }
  }
  if (start !== Infinity) merged.push([start, end]);
  return merged;
}

/** Parts of `range` not yet in sorted, disjoint coverage. */
export function uncoveredRanges(range: TimeRange, coverage: readonly TimeRange[]): TimeRange[] {
  const gaps: TimeRange[] = [];
  let cursor = range[0];
  for (const [left, right] of coverage) {
    if (right <= cursor) continue;
    if (left >= range[1]) break;
    if (left > cursor) gaps.push([cursor, left]);
    cursor = Math.max(cursor, right);
    if (cursor >= range[1]) break;
  }
  if (cursor < range[1]) gaps.push([cursor, range[1]]);
  return gaps;
}

/**
 * Integer instants spread over `range` in base-2 van der Corput order (?, ?, ?, ?, ?), so any prefix covers
 * the range roughly evenly; duplicates from rounding are dropped.
 */
export function spreadInstants(range: TimeRange, count: number): number[] {
  const instants = new Set<number>();
  for (let index = 1; instants.size < count && index < 4 * count + 4; index++) {
    let fraction = 0, base = 0.5;
    for (let bits = index; bits; bits >>= 1, base /= 2) if (bits & 1) fraction += base;
    instants.add(Math.min(range[1] - 1, Math.max(range[0], Math.floor(range[0] + fraction * (range[1] - range[0])))));
  }
  return [...instants];
}
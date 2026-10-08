import { expect, it } from 'vitest';
import { addCoverage, autoDateSeparators, clampRange, formatDate, parseDate, spreadInstants, timelinePointGroups, uncoveredRanges } from '../src/time-range';

it('merges coverage intervals and finds the uncovered parts of a range', () => {
  let coverage = addCoverage([], [10, 20]);
  coverage = addCoverage(coverage, [40, 50]);
  coverage = addCoverage(coverage, [0, 5]);
  expect(coverage).toEqual([[0, 5], [10, 20], [40, 50]]);
  expect(addCoverage(coverage, [20, 40])).toEqual([[0, 5], [10, 50]]);
  expect(addCoverage(coverage, [3, 45])).toEqual([[0, 50]]);
  expect(addCoverage(coverage, [60, 60])).toEqual(coverage);
  expect(addCoverage(coverage, [55, 60])).toEqual([[0, 5], [10, 20], [40, 50], [55, 60]]);
  expect(uncoveredRanges([0, 60], coverage)).toEqual([[5, 10], [20, 40], [50, 60]]);
  expect(uncoveredRanges([12, 18], coverage)).toEqual([]);
  expect(uncoveredRanges([-5, 2], coverage)).toEqual([[-5, 0]]);
  expect(uncoveredRanges([15, 45], coverage)).toEqual([[20, 40]]);
  expect(uncoveredRanges([0, 10], [])).toEqual([[0, 10]]);
});

it('spreads preview instants over a range in base-2 order without duplicates', () => {
  expect(spreadInstants([0, 1600], 7)).toEqual([800, 400, 1200, 200, 1000, 600, 1400]);
  expect(spreadInstants([5, 8], 10)).toEqual([6, 5, 7]);
  for (const instant of spreadInstants([1000, 2000], 64)) expect(instant >= 1000 && instant < 2000).toBe(true);
  expect(new Set(spreadInstants([0, 1e6], 64)).size).toBe(64);
});

it('groups consecutive sub-two-pixel gaps into pills, preserving gaps of exactly two pixels', () => {
  expect(timelinePointGroups([20, 0, 1, 2.9, 4.8, 6.8, 20, NaN, -1, 101], [0, 100], 100)).toEqual([[0, 4.8], [6.8, 6.8], [20, 20]]);
  expect(timelinePointGroups([0, 1, 2], [0, 100], 200)).toEqual([[0, 0], [2, 2], [4, 4]]);
  expect(timelinePointGroups(Array.from({ length: 100000 }, (_, index) => index), [0, 100000], 320)).toEqual([[0, 319.9968]]);
  expect(timelinePointGroups([0, 10], [0, 10], 0)).toEqual([]);
  expect(timelinePointGroups([], [0, 10], 100)).toEqual([]);
});

it('accepts locale dates and ISO dates without normalizing invalid calendar dates', () => {
  const leap = Date.UTC(2020, 1, 29);
  for (const locale of ['en-US', 'fi-FI', 'sv-SE', 'de-DE']) expect(parseDate(formatDate(leap, locale), locale)).toBe(leap);
  expect(parseDate('2020-02-29', 'en-US')).toBe(leap);
  for (const value of ['2021-02-29', '2020-04-31', '2020-00-01', '2020-01', 'not a date']) expect(parseDate(value, 'en')).toBeUndefined();
});

it('auto-types locale date separators after complete fields', () => {
  const type = (keys: string, locale: string) => [...keys].reduce((value, key) => autoDateSeparators(value + key, key, locale), '');
  expect(type('20201122', 'en-CA')).toBe('2020-11-22');
  expect(type('2020-11-22', 'en-CA')).toBe('2020-11-22');
  expect(type('22112020', 'fi')).toBe('22.11.2020');
  expect(type('1.2.2020', 'fi')).toBe('1.2.2020');
  expect(autoDateSeparators('from 2020', '0', 'en-CA')).toBe('from 2020');
});

it('keeps ranges ordered and within available data without changing the full timeline extent', () => {
  expect(clampRange([-100, 300], [0, 200])).toEqual([0, 200]);
  expect(clampRange([120, 80], [0, 200])).toEqual([120, 121]);
});

it('snaps fractional interactive ranges outward to integer milliseconds', () => {
  expect(clampRange([10.4, 20.2], [0, 200])).toEqual([10, 21]);
  expect(clampRange([50.3, 50.6], [0, 200])).toEqual([50, 51]);
});
import { expect, it } from 'vitest';
import { autoDateSeparators, clampRange, formatDate, parseDate, timelinePointGroups } from '../src/time-range';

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
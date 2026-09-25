import { expect, it } from 'vitest';
import { clampRange, formatDate, parseDate } from '../src/time-range';

it('accepts locale dates and ISO dates without normalizing invalid calendar dates', () => {
  const leap = Date.UTC(2020, 1, 29);
  for (const locale of ['en-US', 'fi-FI', 'sv-SE', 'de-DE']) expect(parseDate(formatDate(leap, locale), locale)).toBe(leap);
  expect(parseDate('2020-02-29', 'en-US')).toBe(leap);
  for (const value of ['2021-02-29', '2020-04-31', '2020-00-01', '2020-01', 'not a date']) expect(parseDate(value, 'en')).toBeUndefined();
});

it('keeps ranges ordered and within available data without changing the full timeline extent', () => {
  expect(clampRange([-100, 300], [0, 200])).toEqual([0, 200]);
  expect(clampRange([120, 80], [0, 200])).toEqual([120, 121]);
});
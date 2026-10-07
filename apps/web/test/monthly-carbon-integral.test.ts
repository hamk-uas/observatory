import { expect, it } from 'vitest';
import { createTimeAxis } from '@observatory/data/temporal';
import type { TemporalSeries } from '@observatory/data/computation';
import { monthlyCarbonIntegral } from '../src/viewer/monthly-carbon-integral';

const sample = (year: number, month: number, value = 1e12, unit = 'gC hr-1'): TemporalSeries => ({
  width: 1, values: Float64Array.of(value), axis: createTimeAxis([Date.UTC(year, month, 1)]), attrs: { units: unit },
});
async function collect(samples: TemporalSeries[], year = 2024) {
  const output: TemporalSeries[] = [];
  for await (const result of monthlyCarbonIntegral([Date.UTC(year, 0, 1), Date.UTC(year + 1, 0, 1)], async function* () { yield* samples; })) output.push(result);
  return output;
}

it.each([2023, 2024])('integrates all months using calendar hours and converts C to CO2 for %i', async year => {
  const output = await collect(Array.from({ length: 12 }, (_, month) => sample(year, month)), year);
  expect(output).toHaveLength(12);
  const hours = (Date.UTC(year + 1, 0, 1) - Date.UTC(year, 0, 1)) / 3_600_000;
  expect(output.reduce((sum, part) => sum + part.values[0]!, 0)).toBeCloseTo(hours * 44.0095 / 12.0107, 8);
  expect(output[0]!.attrs).toMatchObject({ units: 'Mt / month', 'viewer:annual': false });
  expect(output[0]!.axis.bounds!.start[0]).toBe(Date.UTC(year, 0, 1));
  expect(output[0]!.axis.bounds!.end[0]).toBe(Date.UTC(year, 1, 1));
  expect(output[11]!.axis.bounds!.end[0]).toBe(Date.UTC(year + 1, 0, 1));
});

it('weights differing monthly values, preserves signs, and expands partial requests to full years', async () => {
  const output: TemporalSeries[] = [];
  for await (const value of monthlyCarbonIntegral([Date.UTC(2024, 5, 1), Date.UTC(2024, 6, 1)], async function* (range) {
    expect(range).toEqual([Date.UTC(2024, 0, 1), Date.UTC(2025, 0, 1)]);
    for (let month = 0; month < 12; month++) yield sample(2024, month, month === 1 ? -1e12 : 0);
  })) output.push(value);
  expect(output[1]!.values[0]).toBeCloseTo(-29 * 24 * 44.0095 / 12.0107, 8);
});

it('streams available months without requiring a complete year', async () => {
  expect(await collect([])).toEqual([]);
  expect(await collect([sample(2024, 0)])).toHaveLength(1);
});

it('rejects duplicate, invalid and wrongly dated or unit-labelled samples', async () => {
  await expect(collect([sample(2024, 0), sample(2024, 0)])).rejects.toThrow('Duplicate');
  await expect(collect([sample(2024, 0, NaN)])).rejects.toThrow('Missing');
  await expect(collect([sample(2024, 0, 1, 'mol / year')])).rejects.toThrow('requires');
  const invalid = sample(2024, 0);
  invalid.axis.values[0]! += 86400000;
  await expect(collect([invalid])).rejects.toThrow('month-start');
});

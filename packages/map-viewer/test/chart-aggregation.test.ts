import { expect, it } from 'vitest';
import { createTimeAxis, regularTimeAxis } from '@observatory/data/temporal';
import { aggregateChartSeries, chartAggregationTarget, defaultChartAggregationLevels, mergeAggregationSeries } from '../src/viewer/chart-aggregation';

const hour = 3600000;

it('allows choosing sum or mean without changing the original observations', () => {
  const source = { axis: createTimeAxis([0, 1, 2, hour, hour + 1], { integration: 'instantaneous' }), values: [2, 4, NaN, 0, 0] };
  const target = chartAggregationTarget(source.axis, 'PT1H')!;
  const sum = aggregateChartSeries(source, target, 'sum');
  const mean = aggregateChartSeries(source, target, 'mean');
  expect([...sum.values]).toEqual([6, 0]);
  expect([...mean.values]).toEqual([3, 0]);
  expect([...sum.counts]).toEqual([2, 2]);
  expect(source.values).toEqual([2, 4, NaN, 0, 0]);
});

it('offers only coarser reductions, including configurable multiples', () => {
  const axis = regularTimeAxis({ origin: 0, step: 'PT1H' }, 48);
  expect(defaultChartAggregationLevels.filter(level => chartAggregationTarget(axis, level.step)).map(level => level.step))
    .toEqual(['P1Y', 'P1M', 'P1D', 'PT6H', 'PT3H']);
  expect(chartAggregationTarget(axis, 'PT2H')?.values).toHaveLength(24);
  const annual = regularTimeAxis({ origin: Date.UTC(2020, 0, 1), step: 'P1Y' }, 3);
  expect(defaultChartAggregationLevels.filter(level => chartAggregationTarget(annual, level.step))).toEqual([]);
  expect(chartAggregationTarget(annual, 'P2Y')?.values).toHaveLength(2);
});

it('merges chunks before taking a sample mean, not a mean of chunk means', () => {
  const source = mergeAggregationSeries([
    { axis: createTimeAxis([9 * 60000], { integration: 'instantaneous' }), values: [10] },
    { axis: createTimeAxis(Array.from({ length: 9 }, (_, i) => i * 60000), { integration: 'instantaneous' }), values: Array(9).fill(0) },
  ])!;
  const result = aggregateChartSeries(source, chartAggregationTarget(source.axis, 'PT1H')!);
  expect([...result.values]).toEqual([1]);
  expect([...result.counts]).toEqual([10]);
  expect(result.coverage[0]).toBeNaN();
  expect(source.axis.integration).toBe('instantaneous');
});

it('uses duration-weighted means and real month lengths in the fixed-offset calendar', () => {
  const axis = regularTimeAxis({ origin: Date.parse('2020-01-01T00:00:00+02:00'), step: 'P1M', timezoneOffsetMinutes: 120 }, 2);
  const result = aggregateChartSeries({ axis, values: [0, 60] }, chartAggregationTarget(axis, 'P1Y')!);
  expect(result.values[0]).toBe(29);
  expect(result.coverage[0]).toBeCloseTo(60 / 366);
  expect(result.axis.bounds!.start[0]).toBe(Date.parse('2020-01-01T00:00:00+02:00'));
  expect(result.axis.bounds!.end[0]).toBe(Date.parse('2021-01-01T00:00:00+02:00'));
});

it('keeps missing and partial bins explicit and never treats missing values as zero', () => {
  const axis = regularTimeAxis({ origin: 0, step: 'PT1H' }, 7);
  const result = aggregateChartSeries({ axis, values: [2, 4, NaN, NaN, NaN, NaN, 8] }, chartAggregationTarget(axis, 'PT3H')!);
  expect([...result.values]).toEqual([3, NaN, 8]);
  expect([...result.counts]).toEqual([2, 0, 1]);
  expect([...result.coverage]).toEqual([2 / 3, 0, 1 / 3]);
  expect(result.axis.bounds!.end[0]).toBe(result.axis.bounds!.start[1]);
});

it('retains sparse nonuniform sampling and uses nominal coordinates only for availability', () => {
  const axis = createTimeAxis([0, 10, 90 * 60000, 2 * hour], { integration: 'instantaneous' });
  const result = aggregateChartSeries({ axis, values: [1, 3, 10, 20] }, chartAggregationTarget(axis, 'PT1H')!);
  expect([...result.values]).toEqual([2, 10, 20]);
  const nominal = { ...axis, nominalValues: Float64Array.from([0, hour, 2 * hour, 3 * hour]) };
  expect(chartAggregationTarget(nominal, 'PT1H')).toBeUndefined();
});

it('does not offer overlapping, duplicate, single-sample or excessively large reductions', () => {
  expect(chartAggregationTarget(createTimeAxis([0]), 'P1Y')).toBeUndefined();
  expect(chartAggregationTarget({ values: new Float64Array([0, 0]) }, 'PT1H')).toBeUndefined();
  const overlap = createTimeAxis([0, hour], { bounds: { start: new Float64Array([0, hour]), end: new Float64Array([2 * hour, 3 * hour]) } });
  expect(chartAggregationTarget(overlap, 'P1D')).toBeUndefined();
  expect(chartAggregationTarget(createTimeAxis([0, 1, 100001 * hour]), 'PT1H')).toBeUndefined();
});

it('rejects unsupported configuration and incompatible chunk semantics explicitly', () => {
  expect(() => chartAggregationTarget(createTimeAxis([0, 1]), 'P1W')).toThrow(/Unsupported/);
  const points = { axis: createTimeAxis([0], { integration: 'instantaneous' }), values: [1] };
  const integrated = { axis: regularTimeAxis({ origin: hour, step: 'PT1H' }, 1), values: [2] };
  expect(() => mergeAggregationSeries([points, integrated])).toThrow(/different integration/);
  expect(() => mergeAggregationSeries([{ ...points, axis: { ...points.axis, requiresAggregationState: true } }])).toThrow(/original observations/);
});

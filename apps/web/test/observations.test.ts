import { strToU8, zipSync } from 'fflate';
import { expect, it } from 'vitest';
import { csvTextsFromArchive, dailyMeanCO2 } from '../src/viewer/observations';

it('combines CSV files chronologically and averages valid CO2 readings by UTC date', () => {
  const points = dailyMeanCO2([
    'TIMESTAMP_START;CO2;other\n202401020000;410.5;x\n202401011200;400.0;x\n202401011300;-9999;x',
    'timestamp,co2\n2024-01-01T00:00:00Z,402.0\n2024-01-02T12:00:00Z,411.5',
  ]);
  expect(points).toEqual([
    { date: '2024-01-01', value: 401 },
    { date: '2024-01-02', value: 411 },
  ]);
});

it('ignores CSVs that do not provide a timestamp and CO2 column', () => {
  expect(dailyMeanCO2(['time,ch4\n2024-01-01T00:00:00Z,1.9'])).toEqual([]);
});

it('finds CSVs recursively in the nested ICOS release archives', () => {
  const inner = zipSync({ 'data/co2.csv': strToU8('TIMESTAMP,CO2\n2024-01-01T00:00:00Z,400') });
  const outer = zipSync({ 'ICOS_ATC_L2.zip': inner });
  expect(csvTextsFromArchive(outer)).toEqual(['TIMESTAMP,CO2\n2024-01-01T00:00:00Z,400']);
});
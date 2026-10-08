import type { SpreadsheetCell, SpreadsheetWorkbook } from '@observatory/data/xlsx';
import type { TemporalSeries } from '@observatory/data/computation';
import { createTimeAxis } from '@observatory/data/temporal';

export const prebasClimates = ['RCP2.6', 'RCP4.5', 'RCP8.5'] as const;
export const prebasHarvests = ['BaseHarv', 'LowHarv', 'MaxHarv', 'NoHarv'] as const;
export const prebasStatistics = ['q_0.025', 'q_0.05', 'q_0.25', 'mean', 'q_0.75', 'q_0.95', 'q_0.975'] as const;
export type PrebasClimate = typeof prebasClimates[number];
export type PrebasHarvest = typeof prebasHarvests[number];
export const prebasRegions = ['FI', '01', '02', ...Array.from({ length: 16 }, (_, i) => String(i + 4).padStart(2, '0'))];
/** Catalog path of the PREBAS NBE STAC Item. */
export const prebasItemPath: readonly string[] = ['ecosystem-modelling', 'uh-prebas-data', 'prebas-nbe'];
export const prebasUnit = 'Mt / year';

export interface PrebasData {
  readonly years: readonly number[];
  readonly series: ReadonlyMap<string, TemporalSeries>;
}
export const prebasSeriesKey = (climate: string, harvest: string, region: string, statistic = 'mean') => `${climate}:${harvest}:${region}:${statistic}`;

function regionId(id: SpreadsheetCell | undefined, name: SpreadsheetCell | undefined, area = false): string {
  if (id === 'Whole Country' || (area && (id == null || String(id).trim() === '') && name === 'Whole country')) return 'FI';
  const value = typeof id === 'number' && Number.isInteger(id) ? String(id).padStart(2, '0') : id;
  if (typeof value !== 'string' || !prebasRegions.includes(value) || value === 'FI') throw new Error(`Unknown PREBAS regID: ${String(id)}`);
  return value;
}
function number(value: SpreadsheetCell | undefined, context: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`Missing or non-numeric PREBAS value: ${context}`);
  return value;
}

/** PREBAS-specific sheet layout and forest-area conversion; no spreadsheet conventions leak into the data library. */
export function parsePrebas(nbe: SpreadsheetWorkbook, areas: SpreadsheetWorkbook): PrebasData {
  const areaSheet = areas.find(sheet => sheet.name === 'Area_1000ha');
  if (!areaSheet || areaSheet.rows[0]?.[0] !== 'regID' || areaSheet.rows[0]?.[1] !== 'region'
    || areaSheet.rows[0]?.[2] !== 'total area [1000 ha]') throw new Error('Unexpected PREBAS forest-area workbook layout or units');
  const hectares = new Map<string, number>();
  for (const row of areaSheet.rows.slice(1)) {
    const id = regionId(row[0], row[1], true);
    if (hectares.has(id)) throw new Error(`Duplicate PREBAS forest area: ${id}`);
    const value = number(row[2], `forest area ${id}`) * 1000;
    if (value <= 0) throw new Error(`Invalid PREBAS forest area: ${id}`);
    hectares.set(id, value);
  }
  if (hectares.size !== prebasRegions.length) throw new Error('PREBAS forest-area coverage is incomplete');
  if (nbe.length !== prebasClimates.length || new Set(nbe.map(sheet => sheet.name)).size !== nbe.length) throw new Error('PREBAS requires all three distinct RCP sheets');
  let years: number[] | undefined;
  const series = new Map<string, TemporalSeries>();
  for (const sheet of nbe) {
    if (!prebasClimates.some(climate => climate === sheet.name)) throw new Error(`Unknown PREBAS climate sheet: ${sheet.name}`);
    const header = sheet.rows[0];
    if (!header || header.slice(0, 6).join('|') !== 'regID|region|climScen|harvScen|variable|unit') throw new Error(`Unexpected PREBAS header: ${sheet.name}`);
    const sheetYears = header.slice(6).map(value => number(typeof value === 'string' && /^\d{4}$/.test(value) ? Number(value) : value, `${sheet.name} year`));
    if (!sheetYears.length || sheetYears.some((year, i) => !Number.isInteger(year) || year < 1900 || year > 2200 || (i > 0 && year !== sheetYears[i - 1]! + 1))
      || (years && years.join() !== sheetYears.join())) throw new Error(`Invalid or inconsistent PREBAS years: ${sheet.name}`);
    years = sheetYears;
    const axis = createTimeAxis(years.map(year => Date.UTC(year, 0, 1)), { integration: { start: {}, end: { years: 1 } } });
    for (const [index, row] of sheet.rows.slice(1).entries()) {
      const id = regionId(row[0], row[1]);
      const harvest = row[3], statistic = row[4];
      if (row[2] !== sheet.name || !prebasHarvests.some(value => value === harvest) || !prebasStatistics.some(value => value === statistic)
        || row[5] !== 'kgCO2eqha-1' || row.length !== header.length) throw new Error(`Invalid PREBAS scenario, statistic, units or row width: ${sheet.name} row ${index + 2}`);
      const key = prebasSeriesKey(sheet.name, String(harvest), id, String(statistic));
      if (series.has(key)) throw new Error(`Duplicate PREBAS series: ${key}`);
      const area = hectares.get(id)!;
      const values = Float64Array.from(row.slice(6), (value, i) => number(value, `${key} ${years![i]}`) * area / 1e9);
      series.set(key, { axis, values, width: 1, attrs: { units: prebasUnit, species: 'CO2eq', native_units: 'kgCO2eqha-1',
        forest_area_ha: area, region: id, climate: sheet.name, harvest, statistic, cell_methods: 'time: sum',
        description: 'Annual PREBAS forest NBE in Mt CO2-equivalent/year: published kg CO2eq/ha multiplied by the published forest area in hectares and divided by 1e9. Negative values are a sink. Finland represents mainland forest coverage, excluding Aland and undrained peatlands.' } });
    }
  }
  const expected = prebasClimates.length * prebasHarvests.length * prebasRegions.length * prebasStatistics.length;
  if (!years || series.size !== expected) throw new Error(`Incomplete PREBAS scenario/region/statistic coverage: expected ${expected} series, found ${series.size}`);
  return { years, series };
}

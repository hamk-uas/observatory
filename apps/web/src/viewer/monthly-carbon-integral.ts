import { createTimeAxis } from '@observatory/data/temporal';
import type { ComputedSeriesTransform } from '@observatory/map-viewer/viewer/useLayerViewer';
import { conversionFactor } from '@observatory/map-viewer/viewer/unit-conversion';

/** CIF-FLEXPART samples are monthly mean carbon fluxes, dated at the start of each month. */
export const monthlyCarbonIntegral: ComputedSeriesTransform = async function* (range, read) {
  const firstYear = new Date(range[0]).getUTCFullYear();
  const lastYear = new Date(range[1] - 1).getUTCFullYear();
  const seen = new Set<number>();
  for await (const series of read([Date.UTC(firstYear, 0, 1), Date.UTC(lastYear + 1, 0, 1)])) {
    if (series.width !== 1) throw new Error('Monthly carbon integration requires a scalar regional series.');
    conversionFactor({ fromUnit: 'gC / hr', toUnit: 'gC / hr', toValue: '1' }, series.attrs.units);
    for (let index = 0; index < series.axis.values.length; index++) {
      const time = series.axis.nominalValues?.[index] ?? series.axis.values[index]!;
      const date = new Date(time), year = date.getUTCFullYear(), month = date.getUTCMonth();
      if (time !== Date.UTC(year, month, 1)) throw new Error('Monthly carbon integration requires month-start samples.');
      if (seen.has(time)) throw new Error(`Duplicate CIF-FLEXPART sample for ${year}-${month + 1}.`);
      seen.add(time);
      const value = series.values[index]!;
      if (!Number.isFinite(value)) throw new Error(`Missing CIF-FLEXPART regional flux for ${year}-${month + 1}.`);
      const hours = (Date.UTC(year, month + 1, 1) - time) / 3_600_000;
      // gC -> mol C -> g CO2 -> Mt CO2, using the same CO2 molar mass as the molar preset.
      const total = value * hours * 44.0095 / 12.0107 / 1e12;
      yield {
        width: 1, values: Float64Array.of(total),
        axis: createTimeAxis([time], { integration: { start: {}, end: { months: 1 } } }),
        attrs: { ...series.attrs, units: 'Mt / month', 'viewer:annual': false,
          description: 'Monthly CO2 totals integrated from monthly mean carbon fluxes using calendar-month durations. The yearly sum requires complete calendar-year coverage.',
          cell_methods: 'area: sum time: sum' },
      };
    }
  }
};

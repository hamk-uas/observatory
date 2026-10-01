import { aggregateTime, createTimeAxis, decodeCFTime, readVariableTemporalMetadata, updateCFTimeCellMethod, type TemporalAggregationOptions, type TimeAxis } from '../temporal.js';
import { createDataArray } from './data-array.js';
import type { NdDataArray } from './types.js';

/** Aggregate any time dimension, preserving the order and coordinates of the spatial dimensions. */
export async function aggregateTimeArray(array: NdDataArray, target: TimeAxis, options: TemporalAggregationOptions & { dimension?: string; unit?: string }) {
    const dimension = options.dimension ?? 'time';
    const axis = array.dims.indexOf(dimension);
    const coordinate = array.coords.get(dimension);
    if (axis < 0 || !coordinate) throw new Error(`Missing time dimension/coordinate: ${dimension}`);
    const times = decodeCFTime(coordinate.values, String(coordinate.attrs.units), String(coordinate.attrs.calendar ?? 'standard'));
    const semantics = readVariableTemporalMetadata(array.attrs, dimension, { integration: coordinate.integration });
    const source = { ...createTimeAxis(times, { bounds: coordinate.bounds, cellBounds: coordinate.cellBounds, ...semantics, timezoneOffsetMinutes: coordinate.timezoneOffsetMinutes }),
        ...(coordinate.requiresAggregationState ? { requiresAggregationState: true as const } : {}) };
    const method = semantics.cellMethod;
    if (method && method !== 'point' && !source.bounds) throw new Error('Time-aggregated input requires native integration bounds before reaggregation');
    const cellMethods = updateCFTimeCellMethod(array.attrs.cell_methods, dimension, options.method === 'integral' ? 'sum' : options.method);
    if (array.temporalAggregation && array.temporalAggregation.dimension !== dimension) throw new Error('Aggregation across a different dimension requires an explicit statistics transformation');
    const sourceAggregation = array.temporalAggregation?.state ?? options.sourceAggregation;
    if (array.attrs.temporal_aggregation !== undefined && !sourceAggregation) throw new Error('Reaggregating a serialized derived variable requires sourceAggregation sufficient statistics');
    const before = array.shape.slice(0, axis).reduce((size, length) => size * length, 1);
    const after = array.shape.slice(axis + 1).reduce((size, length) => size * length, 1);
    const count = array.shape[axis]!;
    const width = before * after;
    const input = await array.toTypedArray();
    const timeMajor = new Float64Array(input.length);
    for (let outer = 0; outer < before; outer++) for (let time = 0; time < count; time++) for (let inner = 0; inner < after; inner++) {
        timeMajor[time * width + outer * after + inner] = input[(outer * count + time) * after + inner]!;
    }
    if (options.method === 'integral' && !sourceAggregation && !options.unit) throw new Error('Time integration requires an explicit output unit (input rate multiplied by seconds)');
    if (sourceAggregation && options.unit && options.unit !== (array.attrs.units ?? array.attrs.unit)) throw new Error('Reaggregation cannot change units without an explicit conversion');
    const aggregated = aggregateTime(timeMajor, source, target, { ...options, sourceAggregation, width });
    const values = new Float64Array(aggregated.values.length);
    const coverage = new Float64Array(values.length);
    const counts = new Uint32Array(values.length);
    for (let outer = 0; outer < before; outer++) for (let time = 0; time < target.values.length; time++) for (let inner = 0; inner < after; inner++) {
        const from = time * width + outer * after + inner, to = (outer * target.values.length + time) * after + inner;
        values[to] = aggregated.values[from]!; coverage[to] = aggregated.coverage[from]!; counts[to] = aggregated.counts[from]!;
    }
    const shape = [...array.shape]; shape[axis] = target.values.length;
    const attrs = Object.fromEntries(Object.entries(array.attrs).filter(([key]) => !['_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'cell_methods'].includes(key)));
    const result = await createDataArray({ name: array.name, dims: array.dims, shape, values,
        attrs: { ...attrs, ...(options.unit ? { units: options.unit, ...(array.attrs.unit !== undefined ? { unit: options.unit } : {}) } : {}),
            ...(array.attrs.cell_methods !== undefined ? { source_cell_methods: array.attrs.cell_methods } : {}),
            cell_methods: cellMethods,
            temporal_aggregation: options.method, temporal_weighting: aggregated.aggregation.weighting, temporal_time_scale: 'UTC/Unix milliseconds' },
        coords: [...array.coords.values()].map(coord => coord.dim === dimension
            ? { name: coord.name, dim: dimension, ...aggregated.axis, attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z', calendar: 'proleptic_gregorian' } } : coord),
        temporalAggregation: { dimension, state: aggregated.aggregation } });
    return { array: result, coverage, counts };
}

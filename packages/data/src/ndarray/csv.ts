import { csvSampleIndex, csvSampleTime, csvTimeSampling, parseCSVTimestamp as timestamp, readCSVDocument, yieldToEventLoop, type CSVDocument, type CSVSampling } from '../csv.js';
import { createTimeAxis, parseTimeStep, readVariableTemporalMetadata, validateTimezoneOffset, type TimeBounds } from '../temporal.js';
import { createDataArray } from './data-array.js';
import type { ChunkDecoder, ChunkVariable } from './chunked.js';
import type { NdAttributes, NdCoordinate } from './types.js';

export { parseCSVTimestamp, readCSVDocument, yieldToEventLoop, type CSVDocument, type CSVSampling } from '../csv.js';

export interface CSVDecoderOptions {
    readonly document?: CSVDocument;
    readonly loadDocument?: typeof readCSVDocument;
    readonly onWarning?: (message: string) => void;
    readonly sampling: CSVSampling;
    readonly variables: readonly ChunkVariable[];
    readonly delimiter?: string;
    readonly missingValues?: readonly string[];
    readonly maxBytes?: number;
    readonly maxSamples?: number;
}

/** Decodes a time-chunked CSV once; numeric arrays are constructed only when requested. */
export function createCSVDecoder(options: CSVDecoderOptions): ChunkDecoder {
    const sampling = { ...options.sampling };
    const maxSamples = options.maxSamples ?? 1_000_000;
    const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
    if (!sampling.startColumn) throw new Error('Sampling requires a timestamp column');
    validateTimezoneOffset(sampling.timezoneOffsetMinutes ?? 0);
    if (!sampling.irregular) csvTimeSampling(sampling, -(sampling.timezoneOffsetMinutes ?? 0) * 60000);
    if (!['iso8601', 'yyyyMMddHHmm', 'yyyy', 'yyyy-MM'].includes(sampling.timestampFormat)) throw new Error('Unsupported timestamp format');
    if (sampling.timestampFormat === 'yyyy' && !/^P[1-9]\d*Y$/.test(sampling.step ?? sampling.calendarStep ?? '')) throw new Error('Year labels require calendar-year sampling');
    if (sampling.irregular && (sampling.step || sampling.calendarStep || sampling.origin !== undefined || sampling.toleranceMilliseconds !== undefined)) throw new Error('Irregular sampling cannot declare a uniform grid');
    if (sampling.integration === 'instantaneous' && (sampling.boundsColumns || sampling.endColumn)) throw new Error('Instantaneous samples cannot declare integration bounds or an interval end column');
    if (sampling.integration && sampling.boundsColumns) throw new Error('Specify integration offsets or bounds columns, not both');
    if (!Number.isSafeInteger(maxSamples) || maxSamples < 1 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw new Error('Invalid CSV resource limits');
    const variables = new Map(options.variables.map(variable => [variable.name, variable]));
    const missing = new Set(['', 'NaN', 'nan', ...(options.missingValues ?? [])]);
    let warned = false;
    const warn = () => {
        if (warned) return;
        warned = true;
        (options.onWarning ?? console.warn)('CSV timestamps have no timezone; UTC is assumed. Confirm the source timezone before interpreting results.');
    };
    return {
        async open(source, context) {
            if (sampling.timestampFormat === 'yyyy' && sampling.origin === undefined && !new Date(source.start + (sampling.timezoneOffsetMinutes ?? 0) * 60000).toISOString().endsWith('-01-01T00:00:00.000Z')) throw new Error('Year labels without an explicit origin require January 1 at 00:00 in the sampling calendar');
            let count = sampling.irregular ? 0 : csvSampleIndex(source.end, source.start, { ...sampling, toleranceMilliseconds: 0 });
            if (!sampling.irregular && (!Number.isSafeInteger(count) || count < 1 || count > maxSamples)) throw new Error(`Invalid sample count for ${source.id}`);
            const document = options.document ?? await (options.loadDocument ?? readCSVDocument)(source.href, { ...context, maxBytes, delimiter: options.delimiter });
            await yieldToEventLoop();
            context.signal.throwIfAborted();
            const { header } = document;
            const startIndex = header.indexOf(sampling.startColumn);
            const endIndex = sampling.endColumn ? header.indexOf(sampling.endColumn) : -1;
            if (startIndex < 0 || (sampling.endColumn && endIndex < 0)) throw new Error(`Missing timestamp column: ${source.id}`);
            const rows: (readonly string[] | undefined)[] = new Array(count);
            const times: number[] = sampling.irregular ? [] : Array.from({ length: count }, (_, index) => csvSampleTime(source.start, index, sampling));
            let missingTimestamps = 0;
            for (const row of document.rows) {
                context.signal.throwIfAborted();
                if (row.length !== header.length) throw new Error(`CSV row width differs from header: ${source.id}`);
                const start = row[startIndex]!.trim();
                if (!start) { missingTimestamps++; continue; }
                const instant = timestamp(start, sampling, warn);
                const slot = sampling.irregular ? rows.length : csvSampleIndex(instant, source.start, sampling);
                if (!Number.isInteger(slot) || slot < 0 || (!sampling.irregular && slot >= count) || instant < source.start - (sampling.toleranceMilliseconds ?? 0) || instant >= source.end + (sampling.toleranceMilliseconds ?? 0)) throw new Error(`Timestamp outside chunk or off sampling grid: ${start}`);
                if (rows[slot]) throw new Error(`Duplicate timestamp: ${start}`);
                rows[slot] = row;
                times[slot] = instant;
                if (rows.length > maxSamples) throw new Error(`Invalid sample count for ${source.id}`);
            }
            count = rows.length;
            const grid = sampling.irregular ? undefined : csvTimeSampling(sampling, source.start);
            const step = grid ? parseTimeStep(grid.step) : undefined;
            const coordinateAttrs: NdAttributes = { units: 'milliseconds since 1970-01-01T00:00:00Z', calendar: 'proleptic_gregorian',
                ...(grid && step ? { sampling_step: grid.step, ...(step.unit === 'month' || step.unit === 'year'
                    ? { sampling_calendar_step: grid.step } : { sampling_period_ms: csvSampleTime(source.start, 1, sampling) - source.start }) } : {}) };
            const base = createTimeAxis(times, { sampling: grid, timezoneOffsetMinutes: sampling.timezoneOffsetMinutes });
            function variableCoordinate(metadata: Readonly<Record<string, unknown>>): NdCoordinate {
                const semantics = readVariableTemporalMetadata(metadata, 'time', sampling);
                const legacyEnd = semantics.integration === undefined && !semantics.boundsColumns && endIndex >= 0;
                const boundIndexes = semantics.boundsColumns?.map(name => header.indexOf(name));
                if (boundIndexes?.some(index => index < 0)) throw new Error(`Missing integration bounds column: ${source.id}`);
                let bounds: TimeBounds | undefined;
                if (boundIndexes || (legacyEnd && sampling.irregular)) {
                    const start = new Float64Array(count), end = new Float64Array(count);
                    for (let index = 0; index < count; index++) {
                        const row = rows[index];
                        if (!row) throw new Error('Missing sample-specific integration bounds; use offsets to define bounds for unobserved grid slots');
                        const parseBound = (column: number) => timestamp(row[column]!.trim(), { ...sampling,
                            timestampFormat: sampling.timestampFormat === 'yyyy' || sampling.timestampFormat === 'yyyy-MM' ? 'iso8601' : sampling.timestampFormat }, warn);
                        start[index] = boundIndexes ? parseBound(boundIndexes[0]!) : times[index]!;
                        end[index] = parseBound(boundIndexes?.[1] ?? endIndex);
                    }
                    bounds = { start, end };
                } else if (legacyEnd) {
                    bounds = { start: Float64Array.from(times), end: Float64Array.from(times, value => csvSampleTime(value, 1, sampling)) };
                    for (let index = 0; index < count; index++) {
                        const end = rows[index]?.[endIndex]?.trim();
                        if (end && timestamp(end, sampling, warn) !== bounds.end[index]) throw new Error('Sampling end does not match period');
                    }
                }
                const axis = createTimeAxis(base.values, { sampling: grid, timezoneOffsetMinutes: sampling.timezoneOffsetMinutes, bounds, ...semantics });
                if (axis.bounds && endIndex >= 0 && !semantics.boundsColumns && metadata['obs:integration'] === undefined) {
                    for (let index = 0; index < count; index++) {
                        const end = rows[index]?.[endIndex]?.trim();
                        if (end && timestamp(end, { ...sampling, timestampFormat: sampling.timestampFormat === 'yyyy' || sampling.timestampFormat === 'yyyy-MM' ? 'iso8601' : sampling.timestampFormat }, warn) !== axis.bounds.end[index]) throw new Error('Integration metadata conflicts with CSV end column');
                    }
                }
                return { name: 'time', dim: 'time', ...axis, attrs: coordinateAttrs };
            }
            let disposed = false;
            return {
                async readVariable(name) {
                    await yieldToEventLoop();
                    if (disposed) throw new Error('CSV chunk disposed');
                    const column = header.indexOf(name);
                    if (column < 0) throw new Error(`Missing CSV variable: ${name}`);
                    const metadata = variables.get(name)?.metadata ?? {};
                    const coord = variableCoordinate(metadata);
                    const cellMethod = readVariableTemporalMetadata(metadata, 'time', sampling).cellMethod;
                    const attrs = Object.fromEntries(Object.entries(metadata).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))) as NdAttributes;
                    const sentinel = metadata.nodata ?? metadata._FillValue;
                    const numericSentinel = typeof sentinel === 'number' ? sentinel
                        : typeof sentinel === 'string' && sentinel.trim() !== '' && Number.isFinite(Number(sentinel)) ? Number(sentinel) : undefined;
                    const values = new Float64Array(count).fill(NaN);
                    for (let index = 0; index < count; index++) {
                        const raw = rows[index]?.[column]?.trim();
                        if (raw === undefined || missing.has(raw) || (sentinel !== undefined && raw === String(sentinel))) continue;
                        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) throw new Error(`Non-numeric value for ${name} at sample ${index}`);
                        const parsed = Number(raw);
                        if (numericSentinel !== undefined && parsed === numericSentinel) continue;
                        values[index] = parsed;
                    }
                    return createDataArray({ name, dims: ['time'], shape: [count], values, coords: [coord],
                        attrs: { ...attrs, ...(cellMethod ? { cell_methods: `time: ${cellMethod}` } : {}), source_href: source.href, missing_timestamp_rows: missingTimestamps } });
                },
                dispose() { disposed = true; rows.length = 0; },
            };
        },
    };
}
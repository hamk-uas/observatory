import { csvSampleIndex, csvSampleTime, parseCSVTimestamp as timestamp, readCSVDocument, yieldToEventLoop, type CSVDocument, type CSVSampling } from '../csv.js';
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
    if (!sampling.startColumn || (sampling.calendarStep !== 'P1Y' && (!Number.isSafeInteger(sampling.periodMilliseconds) || sampling.periodMilliseconds <= 0))) throw new Error('Sampling requires a start column and a positive integer period or calendar step P1Y');
    if (!['iso8601', 'yyyyMMddHHmm', 'yyyy'].includes(sampling.timestampFormat)) throw new Error('Unsupported timestamp format');
    if (sampling.timestampFormat === 'yyyy' && (sampling.calendarStep !== 'P1Y' || (sampling.timezoneOffsetMinutes ?? 0) !== 0)) throw new Error('Year labels require calendar-year sampling in UTC');
    if (sampling.timezoneOffsetMinutes !== undefined && (!Number.isInteger(sampling.timezoneOffsetMinutes) || Math.abs(sampling.timezoneOffsetMinutes) > 14 * 60)) throw new Error('Invalid timezoneOffsetMinutes');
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
            const count = csvSampleIndex(source.end, source.start, sampling);
            if (!Number.isSafeInteger(count) || count < 1 || count > maxSamples) throw new Error(`Invalid sample count for ${source.id}`);
            const document = options.document ?? await (options.loadDocument ?? readCSVDocument)(source.href, { ...context, maxBytes, delimiter: options.delimiter });
            await yieldToEventLoop();
            context.signal.throwIfAborted();
            const { header } = document;
            const startIndex = header.indexOf(sampling.startColumn);
            const endIndex = sampling.endColumn ? header.indexOf(sampling.endColumn) : -1;
            if (startIndex < 0 || (sampling.endColumn && endIndex < 0)) throw new Error(`Missing timestamp column: ${source.id}`);
            const rows: (readonly string[] | undefined)[] = new Array(count);
            let missingTimestamps = 0;
            for (const row of document.rows) {
                context.signal.throwIfAborted();
                if (row.length !== header.length) throw new Error(`CSV row width differs from header: ${source.id}`);
                const start = row[startIndex]!.trim();
                if (!start) { missingTimestamps++; continue; }
                const instant = timestamp(start, sampling, warn);
                const slot = csvSampleIndex(instant, source.start, sampling);
                if (!Number.isInteger(slot) || slot < 0 || slot >= count) throw new Error(`Timestamp outside chunk or off sampling grid: ${start}`);
                if (rows[slot]) throw new Error(`Duplicate timestamp: ${start}`);
                if (endIndex >= 0 && row[endIndex]!.trim() && timestamp(row[endIndex]!.trim(), sampling, warn) !== csvSampleTime(instant, 1, sampling)) throw new Error(`Sampling end does not match period: ${start}`);
                rows[slot] = row;
            }
            const coord: NdCoordinate = { name: 'time', dim: 'time', values: Float64Array.from({ length: count }, (_, index) => csvSampleTime(source.start, index, sampling)),
                attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z', calendar: 'proleptic_gregorian', ...(sampling.calendarStep ? { sampling_calendar_step: sampling.calendarStep } : { sampling_period_ms: sampling.periodMilliseconds }) } };
            let disposed = false;
            return {
                async readVariable(name) {
                    await yieldToEventLoop();
                    if (disposed) throw new Error('CSV chunk disposed');
                    const column = header.indexOf(name);
                    if (column < 0) throw new Error(`Missing CSV variable: ${name}`);
                    const metadata = variables.get(name)?.metadata ?? {};
                    const attrs = Object.fromEntries(Object.entries(metadata).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))) as NdAttributes;
                    const sentinel = metadata.nodata ?? metadata._FillValue;
                    const values = new Float64Array(count).fill(NaN);
                    for (let index = 0; index < count; index++) {
                        const raw = rows[index]?.[column]?.trim();
                        if (raw === undefined || missing.has(raw) || (sentinel !== undefined && raw === String(sentinel))) continue;
                        if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw) || !Number.isFinite(Number(raw))) throw new Error(`Non-numeric value for ${name} at sample ${index}`);
                        values[index] = Number(raw);
                    }
                    return createDataArray({ name, dims: ['time'], shape: [count], values, coords: [coord],
                        attrs: { ...attrs, source_href: source.href, missing_timestamp_rows: missingTimestamps } });
                },
                dispose() { disposed = true; rows.length = 0; },
            };
        },
    };
}
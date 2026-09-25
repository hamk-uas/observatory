import Papa from 'papaparse';
import { createDataArray } from './data-array.js';
import type { ChunkDecoder, ChunkVariable } from './chunked.js';
import type { NdAttributes, NdCoordinate } from './types.js';

export interface CSVSampling {
    readonly startColumn: string;
    readonly endColumn?: string;
    readonly periodMilliseconds: number;
    readonly timestampFormat: 'iso8601' | 'yyyyMMddHHmm';
    /** Minutes east of UTC. Defaults to UTC with a warning. */
    readonly timezoneOffsetMinutes?: number;
}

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

export interface CSVDocument {
    readonly header: readonly string[];
    readonly rows: readonly (readonly string[])[];
}

export async function readCSVDocument(href: string, options: { signal: AbortSignal; fetch?: typeof fetch; maxBytes?: number; delimiter?: string }): Promise<CSVDocument> {
    const response = await (options.fetch ?? globalThis.fetch)(href, { signal: options.signal });
    const text = await readText(response, options.maxBytes ?? 32 * 1024 * 1024, options.signal);
    const parsed = Papa.parse<string[]>(text, { delimiter: options.delimiter ?? ',', skipEmptyLines: 'greedy' });
    if (parsed.errors.length) throw new Error(`Malformed CSV: ${parsed.errors[0]!.message}`);
    const header = parsed.data.shift()?.map(value => value.trim());
    if (!header?.length || header.some(name => !name) || new Set(header).size !== header.length) throw new Error('Invalid or duplicate CSV headers');
    if (parsed.data.some(row => row.length !== header.length)) throw new Error('CSV row width differs from header');
    return { header, rows: parsed.data };
}

function timestamp(value: string, sampling: CSVSampling, warn: () => void): number {
    if (sampling.timestampFormat === 'yyyyMMddHHmm') {
        if (!/^\d{12}$/.test(value)) throw new Error(`Invalid compact timestamp: ${value}`);
        const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:00.000Z`;
        const parsed = Date.parse(date);
        if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== date) throw new Error(`Invalid calendar timestamp: ${value}`);
        if (sampling.timezoneOffsetMinutes === undefined) warn();
        return parsed - (sampling.timezoneOffsetMinutes ?? 0) * 60000;
    }
    let offset = 0;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(value)) {
        if (sampling.timezoneOffsetMinutes === undefined) warn();
        offset = sampling.timezoneOffsetMinutes ?? 0;
        value += 'Z';
    }
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)) throw new Error(`Invalid timestamp: ${value}`);
    const date = value.slice(0, 10);
    const midnight = Date.parse(`${date}T00:00:00Z`);
    const parsed = Date.parse(value);
    if (!Number.isFinite(midnight) || new Date(midnight).toISOString().slice(0, 10) !== date || !Number.isFinite(parsed)
        || Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) throw new Error(`Invalid timestamp: ${value}`);
    return parsed - offset * 60000;
}

async function readText(response: Response, maxBytes: number, signal: AbortSignal): Promise<string> {
    if (!response.ok) throw new Error(`CSV fetch failed: HTTP ${response.status}`);
    if (Number(response.headers.get('content-length')) > maxBytes) { await response.body?.cancel(); throw new Error('CSV exceeds maxBytes'); }
    if (!response.body) throw new Error('CSV response has no body');
    const reader = response.body.getReader();
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const abort = () => { void reader.cancel(signal.reason).catch(() => {}); };
    signal.addEventListener('abort', abort, { once: true });
    let bytes = 0;
    const pieces: string[] = [];
    try {
        while (true) {
            signal.throwIfAborted();
            const { value, done } = await reader.read();
            signal.throwIfAborted();
            if (done) break;
            bytes += value.byteLength;
            if (bytes > maxBytes) throw new Error('CSV exceeds maxBytes');
            pieces.push(decoder.decode(value, { stream: true }));
        }
        return pieces.join('') + decoder.decode();
    } finally {
        signal.removeEventListener('abort', abort);
        await reader.cancel().catch(() => {});
        reader.releaseLock();
    }
}

/** Decodes a time-chunked CSV once; numeric arrays are constructed only when requested. */
export function createCSVDecoder(options: CSVDecoderOptions): ChunkDecoder {
    const sampling = { ...options.sampling };
    const maxSamples = options.maxSamples ?? 1_000_000;
    const maxBytes = options.maxBytes ?? 32 * 1024 * 1024;
    if (!sampling.startColumn || !Number.isSafeInteger(sampling.periodMilliseconds) || sampling.periodMilliseconds <= 0) throw new Error('Sampling requires a start column and a positive integer period');
    if (!['iso8601', 'yyyyMMddHHmm'].includes(sampling.timestampFormat)) throw new Error('Unsupported timestamp format');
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
            const count = (source.end - source.start) / sampling.periodMilliseconds;
            if (!Number.isSafeInteger(count) || count < 1 || count > maxSamples) throw new Error(`Invalid sample count for ${source.id}`);
            const document = options.document ?? await (options.loadDocument ?? readCSVDocument)(source.href, { ...context, maxBytes, delimiter: options.delimiter });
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
                const slot = (instant - source.start) / sampling.periodMilliseconds;
                if (!Number.isInteger(slot) || slot < 0 || slot >= count) throw new Error(`Timestamp outside chunk or off sampling grid: ${start}`);
                if (rows[slot]) throw new Error(`Duplicate timestamp: ${start}`);
                if (endIndex >= 0 && row[endIndex]!.trim() && timestamp(row[endIndex]!.trim(), sampling, warn) !== instant + sampling.periodMilliseconds) throw new Error(`Sampling end does not match period: ${start}`);
                rows[slot] = row;
            }
            const coord: NdCoordinate = { name: 'time', dim: 'time', values: Float64Array.from({ length: count }, (_, index) => source.start + index * sampling.periodMilliseconds),
                attrs: { units: 'milliseconds since 1970-01-01T00:00:00Z', calendar: 'proleptic_gregorian', sampling_period_ms: sampling.periodMilliseconds } };
            let disposed = false;
            return {
                async readVariable(name) {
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
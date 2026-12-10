// Array-backend-free CSV entry: metadata planning and document reads safe for any thread.
import Papa from 'papaparse';
import type { DataAsset, DataFeature } from './data.js';
import { isRecord } from './document-fields.js';
import type { ChunkVariable, DataChunkSource, VariableRelation } from './ndarray/chunked.js';
import { floorSampleIndex, offsetTime, parseTimeStep, parseUTC, readVariableTemporalMetadata, sampleIndex, sampleTime, validateTimeSampling, validateTimezoneOffset, type TimeIntegration, type TimeSampling } from './temporal.js';
import { discoverVariableUncertainties } from './uncertainty.js';

export interface CSVSampling {
    readonly startColumn: string;
    readonly endColumn?: string;
    readonly periodMilliseconds: number;
    /** Legacy alias for step; retained for existing callers. */
    readonly calendarStep?: string;
    readonly step?: string;
    readonly origin?: number;
    readonly irregular?: boolean;
    readonly toleranceMilliseconds?: number;
    readonly integration?: TimeIntegration;
    readonly boundsColumns?: readonly [string, string];
    readonly timestampFormat: 'iso8601' | 'yyyyMMddHHmm' | 'yyyy' | 'yyyy-MM';
    /** Fixed minutes east of UTC, for timezone-free labels and calendar arithmetic. No DST. */
    readonly timezoneOffsetMinutes?: number;
}

export interface CSVDocument {
    readonly header: readonly string[];
    readonly rows: readonly (readonly string[])[];
}

/** Lets timers and messages run between CPU-heavy steps; buffered responses otherwise decode in one microtask cascade. */
export function yieldToEventLoop(): Promise<void> {
    const scheduler = (globalThis as { scheduler?: { yield?: () => Promise<void> } }).scheduler;
    return scheduler?.yield ? scheduler.yield() : new Promise(resolve => setTimeout(resolve, 0));
}

export async function readCSVDocument(href: string, options: { signal: AbortSignal; fetch?: typeof fetch; maxBytes?: number; delimiter?: string }): Promise<CSVDocument> {
    const response = await (options.fetch ?? globalThis.fetch)(href, { signal: options.signal });
    const text = await readText(response, options.maxBytes ?? 32 * 1024 * 1024, options.signal);
    await yieldToEventLoop();
    options.signal.throwIfAborted();
    const parsed = Papa.parse<string[]>(text, { delimiter: options.delimiter ?? ',', skipEmptyLines: 'greedy' });
    if (parsed.errors.length) throw new Error(`Malformed CSV: ${parsed.errors[0]!.message}`);
    const header = parsed.data.shift()?.map(value => value.trim());
    if (!header?.length || header.some(name => !name) || new Set(header).size !== header.length) throw new Error('Invalid or duplicate CSV headers');
    if (parsed.data.some(row => row.length !== header.length)) throw new Error('CSV row width differs from header');
    return { header, rows: parsed.data };
}

/** Parses a sample label to Unix milliseconds; `warn` is called when UTC is assumed. */
export function parseCSVTimestamp(value: string, sampling: CSVSampling, warn: () => void): number {
    const timezoneOffsetMinutes = sampling.timezoneOffsetMinutes ?? 0;
    validateTimezoneOffset(timezoneOffsetMinutes);
    const offsetMilliseconds = timezoneOffsetMinutes * 60000;
    if (sampling.timestampFormat === 'yyyy' || sampling.timestampFormat === 'yyyy-MM') {
        const yearly = sampling.timestampFormat === 'yyyy';
        if (!(yearly ? /^\d{4}$/ : /^\d{4}-\d{2}$/).test(value)) throw new Error(`Invalid ${yearly ? 'year timestamp' : 'month timestamp'}: ${value}`);
        const step = parseTimeStep(sampling.step ?? sampling.calendarStep ?? '');
        if (step.unit !== (yearly ? 'year' : 'month')) throw new Error('Year labels require calendar-year sampling; month labels require calendar-month sampling');
        const midnight = parseUTC(`${value}${yearly ? '-01' : ''}-01T00:00:00Z`) - offsetMilliseconds;
        if (sampling.origin === undefined) return midnight;
        const grid = csvTimeSampling(sampling, midnight);
        const index = floorSampleIndex(grid, midnight);
        const candidate = sampleTime(grid, index) < midnight ? sampleTime(grid, index + 1) : sampleTime(grid, index);
        if (new Date(candidate + offsetMilliseconds).toISOString().slice(0, yearly ? 4 : 7) !== value) throw new Error(`Calendar label outside sampling grid: ${value}`);
        return candidate;
    }
    if (sampling.timestampFormat === 'yyyyMMddHHmm') {
        if (!/^\d{12}$/.test(value)) throw new Error(`Invalid compact timestamp: ${value}`);
        const date = `${value.slice(0, 4)}-${value.slice(4, 6)}-${value.slice(6, 8)}T${value.slice(8, 10)}:${value.slice(10, 12)}:00.000Z`;
        let parsed: number;
        try { parsed = parseUTC(date); } catch (cause) { throw new Error(`Invalid calendar timestamp: ${value}`, { cause }); }
        if (sampling.timezoneOffsetMinutes === undefined) warn();
        return parsed - offsetMilliseconds;
    }
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) value += 'T00:00:00';
    let offset = 0;
    if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?$/.test(value)) {
        if (sampling.timezoneOffsetMinutes === undefined) warn();
        offset = sampling.timezoneOffsetMinutes ?? 0;
        value += 'Z';
    }
    return parseUTC(value) - offset * 60000;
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

export function csvSampleTime(origin: number, index: number, sampling: CSVSampling): number {
    return sampleTime({ ...csvTimeSampling(sampling, origin), origin }, index);
}

export function csvSampleIndex(instant: number, origin: number, sampling: CSVSampling): number {
    return sampleIndex({ ...csvTimeSampling(sampling, origin), origin }, instant);
}

export function csvTimeSampling(sampling: CSVSampling, fallbackOrigin: number): TimeSampling {
    if (sampling.irregular) throw new Error('Irregular sampling has no uniform grid');
    const step = sampling.step ?? sampling.calendarStep ?? `PT${sampling.periodMilliseconds / 1000}S`;
    const grid = { step, origin: sampling.origin ?? fallbackOrigin, toleranceMilliseconds: sampling.toleranceMilliseconds, timezoneOffsetMinutes: sampling.timezoneOffsetMinutes };
    validateTimeSampling(grid);
    return grid;
}

/** Conservative loading envelope; unknown per-row bounds must not prevent a chunk from loading. */
export function csvSourceCoverage(source: DataChunkSource, sampling: CSVSampling, variables: readonly ChunkVariable[]): DataChunkSource {
    if (source.coverage !== undefined) return source;
    let start = source.start, end = source.end;
    const last = sampling.irregular ? source.end : csvSampleTime(source.start, csvSampleIndex(source.end, source.start, { ...sampling, toleranceMilliseconds: 0 }) - 1, sampling);
    for (const variable of variables) {
        const semantics = readVariableTemporalMetadata(variable.metadata ?? {}, 'time', sampling);
        if (semantics.boundsColumns || (sampling.irregular && sampling.endColumn && semantics.integration !== 'instantaneous')) return { ...source, coverage: null };
        const integration = semantics.integration;
        if (!integration || integration === 'instantaneous') continue;
        if (sampling.irregular && (integration.start.months || integration.start.years || integration.end.months || integration.end.years)
            || sampling.toleranceMilliseconds && integration.reference !== 'nominal') return { ...source, coverage: null };
        for (const instant of [source.start, last]) {
            start = Math.min(start, offsetTime(instant, integration.start, sampling.timezoneOffsetMinutes));
            end = Math.max(end, offsetTime(instant, integration.end, sampling.timezoneOffsetMinutes));
        }
    }
    return start === source.start && end === source.end ? source : { ...source, coverage: [start, end] };
}

function assetMetadata(feature: DataFeature, asset: DataAsset): Record<string, unknown> {
    const inherited = feature.effectiveProperties;
    const templates = inherited.item_assets;
    const candidate = isRecord(templates) ? templates[asset.key] : undefined;
    const template = isRecord(candidate) ? candidate : {};
    return { ...inherited, ...template, ...asset.ownProperties };
}

function variablesFrom(metadata: Readonly<Record<string, unknown>>): ChunkVariable[] {
    const columns = metadata['table:columns'];
    let base: ChunkVariable[] = [];
    if (Array.isArray(columns)) {
        base = columns.map(column => {
            if (!isRecord(column) || typeof column.name !== 'string' || !column.name) throw new Error('Invalid table column metadata');
            const related = column['obs:related'];
            if (related !== undefined && (!Array.isArray(related) || related.some(relation => !isRecord(relation) || typeof relation.column !== 'string' || typeof relation.relation !== 'string'))) throw new Error(`Invalid relationships: ${column.name}`);
            return { name: column.name, metadata: column, related: related as VariableRelation[] | undefined };
        });
    } else {
        const variables = metadata['cube:variables'];
        if (isRecord(variables)) base = Object.entries(variables).map(([name, value]) => ({ name, metadata: isRecord(value) ? value : {} }));
    }
    if (!base.length) return base;
    const discovered = discoverVariableUncertainties(base.map(variable => ({
        name: variable.name,
        dims: Array.isArray(variable.metadata?.dimensions) ? variable.metadata.dimensions.filter((d): d is string => typeof d === 'string') : undefined,
        attrs: variable.metadata ?? {},
        related: variable.related,
    })));
    return base.map(variable => {
        const components = discovered.get(variable.name);
        if (!components?.length) return variable;
        const existing = variable.related ?? [];
        const extra: VariableRelation[] = components
            .filter(comp => !existing.some(rel => rel.column === comp.variable && ['standard_error', 'random_uncertainty', 'systematic_uncertainty'].includes(rel.relation)))
            .map(comp => ({
                column: comp.variable,
                relation: comp.role === 'random' ? 'random_uncertainty' : comp.role === 'systematic' ? 'systematic_uncertainty' : 'standard_error',
                ...(comp.representation !== 'absolute' ? { uncertainty_type: 'relative' } : {}),
                ...(comp.coverageFactor !== 1 ? { multiplier: comp.coverageFactor } : {}),
                ...(comp.convention ? { convention: comp.convention } : {}),
            }));
        return extra.length ? { ...variable, related: [...existing, ...extra] } : variable;
    });
}

/** Metadata-only discovery. Does not fetch data or guess quality companions from names. */
export function listFeatureVariables(feature: DataFeature): readonly ChunkVariable[] {
    const variables = new Map<string, ChunkVariable>();
    for (const metadata of [feature.effectiveProperties, ...feature.dataAssets.map(asset => assetMetadata(feature, asset))]) {
        for (const variable of variablesFrom(metadata)) variables.set(variable.name, variable);
    }
    return [...variables.values()];
}

export interface CSVCubePlanOptions {
    readonly sampling: CSVSampling;
    /** Explicitly choose how asset end_datetime relates to sample labels. */
    readonly assetEnd: 'inclusive' | 'exclusive';
    readonly variables?: readonly ChunkVariable[];
    readonly assetKeys?: readonly string[];
    readonly resolveHref?: (href: string) => string;
    /** Override incomplete or inaccurate asset coverage without editing the STAC document. */
    readonly interval?: (asset: DataAsset) => { start: number; end: number } | undefined;
    readonly onWarning?: (message: string) => void;
}

/** Structured-cloneable chunk layout; chunk ids are asset keys. */
export interface CSVCubePlan {
    readonly sources: readonly DataChunkSource[];
    readonly variables: readonly ChunkVariable[];
    /** Variables declared for each chunk's decoder, keyed by chunk id. */
    readonly chunkVariables: Readonly<Record<string, readonly ChunkVariable[]>>;
}

/** Resolves CSV chunks from inherited metadata without fetching data. */
export function planCSVFeatureCube(feature: DataFeature, options: CSVCubePlanOptions): CSVCubePlan {
    if (!['inclusive', 'exclusive'].includes(options.assetEnd)) throw new Error('Specify inclusive or exclusive assetEnd');
    const assets = feature.dataAssets.filter(asset => options.assetKeys ? options.assetKeys.includes(asset.key) : /^text\/csv(?:;|$)/i.test(String(assetMetadata(feature, asset).type ?? '')));
    if (!assets.length) throw new Error('No CSV data assets selected');
    if (options.assetKeys?.some(key => !assets.some(asset => asset.key === key))) throw new Error('Unknown data asset key');
    const variables = options.variables ?? listFeatureVariables(feature);
    if (!variables.length) throw new Error('No variable metadata; supply explicit variables or inherited table:columns');
    const chunkVariables: Record<string, readonly ChunkVariable[]> = {};
    const sources: DataChunkSource[] = assets.map(asset => {
        const metadata = assetMetadata(feature, asset);
        if (!/^text\/csv(?:;|$)/i.test(String(metadata.type ?? ''))) throw new Error(`Not a CSV asset: ${asset.key}`);
        const href = options.resolveHref?.(asset.href) ?? asset.href;
        if (!['https:', 'http:'].includes(new URL(href).protocol)) throw new Error(`Asset requires an HTTP(S) resolver: ${asset.key}`);
        let interval = options.interval?.(asset);
        if (!interval) {
            const coverage = (value: unknown) => {
                if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)) throw new Error(`Asset requires start/end coverage: ${asset.key}`);
                if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
                    (options.onWarning ?? console.warn)('Asset coverage has no timezone; UTC is assumed. Confirm the source timezone before interpreting results.');
                    return parseUTC(`${value}Z`);
                }
                return parseUTC(value);
            };
            const start = coverage(metadata.start_datetime);
            const last = coverage(metadata.end_datetime);
            if (!Number.isFinite(start) || !Number.isFinite(last) || last < start) throw new Error(`Invalid asset coverage: ${asset.key}`);
            if (options.sampling.irregular) {
                interval = { start, end: options.assetEnd === 'inclusive' ? last + 1 : last };
            } else {
                const grid = csvTimeSampling(options.sampling, start);
                const firstMatch = sampleIndex(grid, start), lastMatch = sampleIndex(grid, last);
                const first = floorSampleIndex(grid, start);
                const alignedStart = Number.isFinite(firstMatch) ? sampleTime(grid, firstMatch) : sampleTime(grid, first) < start ? sampleTime(grid, first + 1) : sampleTime(grid, first);
                const end = options.assetEnd === 'inclusive' ? sampleTime(grid, (Number.isFinite(lastMatch) ? lastMatch : floorSampleIndex(grid, last)) + 1) : last;
                interval = { start: alignedStart, end };
            }
        }
        const localVariables = options.variables ?? variablesFrom(metadata);
        for (const variable of localVariables) {
            const global = variables.find(candidate => candidate.name === variable.name);
            if (global && (JSON.stringify(variable.related ?? []) !== JSON.stringify(global.related ?? []) || variable.metadata?.unit !== global.metadata?.unit)) throw new Error(`Inconsistent variable metadata across assets: ${variable.name}; supply reviewed overrides`);
        }
        chunkVariables[asset.key] = localVariables.length ? localVariables : variables;
        return csvSourceCoverage({ id: asset.key, href, ...interval }, options.sampling, chunkVariables[asset.key]!);
    });
    const origin = sources[0]!.start;
    if (!options.sampling.irregular) for (const source of sources) if (!Number.isInteger(csvSampleIndex(source.start, origin, options.sampling))) throw new Error(`Asset starts off the common sampling grid: ${source.id}`);
    return { sources, variables, chunkVariables };
}

import type { DataAsset, DataFeature } from '../data.js';
import { isRecord } from '../document-fields.js';
import { LazyDataCube, type ChunkVariable, type DataChunkSource, type VariableRelation } from './chunked.js';
import { createCSVDecoder, type CSVDecoderOptions, type CSVDocument } from './csv.js';

function assetMetadata(feature: DataFeature, asset: DataAsset): Record<string, unknown> {
    const inherited = feature.effectiveProperties;
    const templates = inherited.item_assets;
    const candidate = isRecord(templates) ? templates[asset.key] : undefined;
    const template = isRecord(candidate) ? candidate : {};
    return { ...inherited, ...template, ...asset.ownProperties };
}

function variablesFrom(metadata: Readonly<Record<string, unknown>>): ChunkVariable[] {
    const columns = metadata['table:columns'];
    if (Array.isArray(columns)) return columns.map(column => {
        if (!isRecord(column) || typeof column.name !== 'string' || !column.name) throw new Error('Invalid table column metadata');
        const related = column['obs:related'];
        if (related !== undefined && (!Array.isArray(related) || related.some(relation => !isRecord(relation) || typeof relation.column !== 'string' || typeof relation.relation !== 'string'))) throw new Error(`Invalid relationships: ${column.name}`);
        return { name: column.name, metadata: column, related: related as VariableRelation[] | undefined };
    });
    const variables = metadata['cube:variables'];
    if (isRecord(variables)) return Object.entries(variables).map(([name, value]) => ({ name, metadata: isRecord(value) ? value : {} }));
    return [];
}

/** Metadata-only discovery. Does not fetch data or guess quality companions from names. */
export function listFeatureVariables(feature: DataFeature): readonly ChunkVariable[] {
    const variables = new Map<string, ChunkVariable>();
    for (const metadata of [feature.effectiveProperties, ...feature.dataAssets.map(asset => assetMetadata(feature, asset))]) {
        for (const variable of variablesFrom(metadata)) variables.set(variable.name, variable);
    }
    return [...variables.values()];
}

export interface CSVFeatureCubeOptions extends Omit<CSVDecoderOptions, 'variables' | 'document'> {
    readonly documents?: ReadonlyMap<string, CSVDocument>;
    /** Explicitly choose how asset end_datetime relates to sample labels. */
    readonly assetEnd: 'inclusive' | 'exclusive';
    readonly variables?: readonly ChunkVariable[];
    readonly assetKeys?: readonly string[];
    readonly resolveHref?: (href: string) => string;
    /** Override incomplete or inaccurate asset coverage without editing the STAC document. */
    readonly interval?: (asset: DataAsset) => { start: number; end: number };
    readonly fetch?: typeof fetch;
    readonly concurrency?: number;
}

/** Builds a lazy CSV cube using inherited metadata. No data is fetched until a read/stream. */
export function createCSVFeatureCube(feature: DataFeature, options: CSVFeatureCubeOptions): LazyDataCube {
    if (!['inclusive', 'exclusive'].includes(options.assetEnd)) throw new Error('Specify inclusive or exclusive assetEnd');
    const assets = feature.dataAssets.filter(asset => options.assetKeys ? options.assetKeys.includes(asset.key) : /^text\/csv(?:;|$)/i.test(String(assetMetadata(feature, asset).type ?? '')));
    if (!assets.length) throw new Error('No CSV data assets selected');
    if (options.assetKeys?.some(key => !assets.some(asset => asset.key === key))) throw new Error('Unknown data asset key');
    const variables = options.variables ?? listFeatureVariables(feature);
    if (!variables.length) throw new Error('No variable metadata; supply explicit variables or inherited table:columns');
    const decoders = new Map<string, ReturnType<typeof createCSVDecoder>>();
    const sources: DataChunkSource[] = assets.map(asset => {
        const metadata = assetMetadata(feature, asset);
        if (!/^text\/csv(?:;|$)/i.test(String(metadata.type ?? ''))) throw new Error(`Not a CSV asset: ${asset.key}`);
        const href = options.resolveHref?.(asset.href) ?? asset.href;
        if (!['https:', 'http:'].includes(new URL(href).protocol)) throw new Error(`Asset requires an HTTP(S) resolver: ${asset.key}`);
        let interval = options.interval?.(asset);
        if (!interval) {
            const startValue = metadata.start_datetime;
            const endValue = metadata.end_datetime;
            const coverage = (value: unknown) => {
                if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})?$/.test(value)) throw new Error(`Asset requires start/end coverage: ${asset.key}`);
                if (!/(?:Z|[+-]\d{2}:\d{2})$/.test(value)) {
                    (options.onWarning ?? console.warn)('Asset coverage has no timezone; UTC is assumed. Confirm the source timezone before interpreting results.');
                    return Date.parse(`${value}Z`);
                }
                return Date.parse(value);
            };
            const start = coverage(startValue);
            const last = coverage(endValue);
            if (!Number.isFinite(start) || !Number.isFinite(last) || last < start) throw new Error(`Invalid asset coverage: ${asset.key}`);
            const end = options.assetEnd === 'inclusive' ? start + (Math.floor((last - start) / options.sampling.periodMilliseconds) + 1) * options.sampling.periodMilliseconds : last;
            interval = { start, end };
        }
        const localVariables = options.variables ?? variablesFrom(metadata);
        for (const variable of localVariables) {
            const global = variables.find(candidate => candidate.name === variable.name);
            if (global && (JSON.stringify(variable.related ?? []) !== JSON.stringify(global.related ?? []) || variable.metadata?.unit !== global.metadata?.unit)) throw new Error(`Inconsistent variable metadata across assets: ${variable.name}; supply reviewed overrides`);
        }
        decoders.set(asset.key, createCSVDecoder({ ...options, document: options.documents?.get(asset.key), variables: localVariables.length ? localVariables : variables }));
        return { id: asset.key, href, ...interval };
    });
    const origin = sources[0]!.start;
    for (const source of sources) if (!Number.isInteger((source.start - origin) / options.sampling.periodMilliseconds)) throw new Error(`Asset starts off the common sampling grid: ${source.id}`);
    return new LazyDataCube({ sources, variables, concurrency: options.concurrency, fetch: options.fetch,
        decoder: { open: (source, context) => decoders.get(source.id)!.open(source, context) } });
}
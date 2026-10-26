import type { ValidateFunction } from 'ajv';

import { getSchemaPathInfo, type STACSchemaInfo, type STACValuePathSegment } from '../schema-metadata.js';
import type { SchemaRegistry } from '../schema-registry.js';
import { isRecord } from '../utils.js';
import { otherConventions } from './conventions.js';
import { crosswalkEntries, type CrosswalkEntry } from './registry.js';
import type { EmbeddedConvention, EmbeddedConventionDeclaration, EmbeddedMetadata, EmbeddedNode, EmbeddedValidationWarning } from './types.js';

const MAX_WARNINGS_PER_SCHEMA = 10;

/** Validates every node against its format schema and the schemas of the conventions that apply to it. */
export async function validateEmbeddedNodes(schemas: SchemaRegistry, metadata: Pick<EmbeddedMetadata, 'format' | 'nodes' | 'conventions'>, signal?: AbortSignal): Promise<EmbeddedValidationWarning[]> {
    const compile = (uri: string): Promise<ValidateFunction> => {
        const key = `embedded:${uri}`;
        let validator = schemas.validators.get(key);
        if (!validator) {
            validator = schemas.ajv().compileAsync({ $ref: uri });
            validator.catch(() => schemas.validators.delete(key));
            schemas.validators.set(key, validator);
        }
        return validator;
    };
    const warnings: EmbeddedValidationWarning[] = [];
    const checks: { source: string; uri: string; paths: ReadonlySet<string> }[] = [
        { source: metadata.format.id, uri: metadata.format.schemaUri, paths: new Set(metadata.nodes.map(node => node.path)) },
        ...metadata.conventions.filter(convention => convention.schemaUri && convention.resolution !== 'disallowed' && convention.resolution !== 'unresolved')
            .map(convention => ({ source: convention.id, uri: convention.schemaUri!, paths: new Set(convention.nodes) })),
    ];
    for (const check of checks) {
        signal?.throwIfAborted();
        const validate = await compile(check.uri);
        let count = 0;
        for (const node of metadata.nodes) {
            if (!check.paths.has(node.path) || validate(node.metadata)) continue;
            for (const error of validate.errors ?? []) {
                if (count++ >= MAX_WARNINGS_PER_SCHEMA) break;
                warnings.push({ node: node.path, source: check.source, schemaUri: check.uri, path: error.instancePath, message: error.message ?? error.keyword });
            }
        }
    }
    return warnings;
}

/** Where a field's documentation came from: the format schema or a convention. */
export interface EmbeddedFieldSource {
    readonly kind: 'format' | 'convention';
    /** Format id or convention id. */
    readonly id: string;
    readonly title: string;
    /** How a convention came to apply. */
    readonly declaration?: EmbeddedConventionDeclaration;
}

export interface EmbeddedFieldInfo extends STACSchemaInfo {
    /** True when the format schema or a convention that applies to the node documents the field. */
    readonly defined: boolean;
    readonly source?: EmbeddedFieldSource;
    /** For undocumented fields: known conventions, not used by the document, that define a field at this path. */
    readonly candidates?: readonly { readonly id: string; readonly title: string }[];
}

export interface DescribeEmbeddedFieldOptions {
    /** The registry the metadata was read with (`context.schemas`), which has loaded the schemas. */
    readonly schemas: SchemaRegistry;
    readonly locale?: string;
}

const conventionsOf = (metadata: EmbeddedMetadata, node: EmbeddedNode) =>
    metadata.conventions.filter(convention => convention.documentationUri && convention.nodes.includes(node.path));

/** Members of a node whose entries are fields of their own. */
const CONTAINERS = new Set(['attributes', 'tags', 'geo_keys']);
const prefixOf = (key: string) => /^([a-z0-9_]+):/i.exec(key)?.[1];

function schemaAt(schemas: SchemaRegistry, base: string, pointer: string): unknown {
    let node = schemas.get(base);
    for (const segment of pointer ? pointer.slice(1).split('/') : []) {
        if (!isRecord(node)) return undefined;
        node = node[segment.replaceAll('~1', '/').replaceAll('~0', '~')];
    }
    return node;
}

/** Keys a schema node defines, with their schemas, following `$ref`, `allOf`/`anyOf`/`oneOf` and `then`/`else`. */
function propertiesOf(schemas: SchemaRegistry, base: string, pointer: string, out = new Map<string, [string, string][]>(), seen = new Set<string>()) {
    if (seen.has(`${base}#${pointer}`)) return out;
    seen.add(`${base}#${pointer}`);
    const node = schemaAt(schemas, base, pointer);
    if (!isRecord(node)) return out;
    if (isRecord(node.properties)) {
        for (const key of Object.keys(node.properties)) {
            out.set(key, [...out.get(key) ?? [], [base, `${pointer}/properties/${key.replaceAll('~', '~0').replaceAll('/', '~1')}`]]);
        }
    }
    if (typeof node.$ref === 'string') {
        const target = new URL(node.$ref, base);
        const fragment = decodeURIComponent(target.hash.slice(1));
        target.hash = '';
        propertiesOf(schemas, target.toString(), fragment, out, seen);
    }
    for (const keyword of ['allOf', 'anyOf', 'oneOf']) {
        const list = node[keyword];
        if (Array.isArray(list)) list.forEach((_, i) => propertiesOf(schemas, base, `${pointer}/${keyword}/${i}`, out, seen));
    }
    for (const keyword of ['then', 'else']) if (isRecord(node[keyword])) propertiesOf(schemas, base, `${pointer}/${keyword}`, out, seen);
    return out;
}

const entryPrefixCache = new WeakMap<SchemaRegistry, Map<string, ReadonlySet<string>>>();

/** Prefixes of the container entries a convention schema defines (`proj`, `spatial`); none for CF, ACDD or multiscales. */
function entryPrefixes(schemas: SchemaRegistry, uri: string): ReadonlySet<string> {
    let cache = entryPrefixCache.get(schemas);
    if (!cache) entryPrefixCache.set(schemas, cache = new Map());
    let prefixes = cache.get(uri);
    if (!prefixes) {
        const found = new Set<string>();
        for (const [key, refs] of propertiesOf(schemas, uri, '')) {
            if (!CONTAINERS.has(key)) continue;
            const entries = new Map<string, [string, string][]>();
            for (const [base, pointer] of refs) propertiesOf(schemas, base, pointer, entries);
            for (const entry of entries.keys()) if (prefixOf(entry)) found.add(prefixOf(entry)!);
        }
        cache.set(uri, prefixes = found);
    }
    return prefixes;
}

/**
 * Whether a convention owns a path inside a container: as for STAC extensions, a convention whose entries have prefixes
 * owns only keys with them; its other keys are objects of other conventions it adds to (the spatial schema's
 * `multiscales`, which belongs to the multiscales convention). The key is the deepest prefixed one (`spatial:shape` in
 * `multiscales.layout[0]` is spatial's), else the container entry.
 */
function ownsPath(schemas: SchemaRegistry, uri: string, path: readonly STACValuePathSegment[]): boolean {
    if (typeof path[0] !== 'string' || !CONTAINERS.has(path[0])) return true;
    const keys = path.slice(1).filter((segment): segment is string => typeof segment === 'string');
    const key = [...keys].reverse().find(segment => prefixOf(segment)) ?? keys[0] ?? '';
    const prefixes = entryPrefixes(schemas, uri);
    return prefixes.size === 0 ? !prefixOf(key) : prefixes.has(prefixOf(key) ?? '');
}

/**
 * Title and description of a path inside a node, such as `['attributes', 'proj:code']` or `['tags', 'ImageWidth']`, from the
 * schemas that govern the node: for its own top-level keys the format schema first, deeper the conventions that apply to it
 * first (those that own the path, then the others, each declared before recognised), then the format schema. A field none
 * of them documents is `defined: false`, with the known conventions that would document it.
 */
export function describeEmbeddedField(metadata: EmbeddedMetadata, node: EmbeddedNode, path: readonly STACValuePathSegment[],
    options: DescribeEmbeddedFieldOptions): EmbeddedFieldInfo {
    const format = { kind: 'format' as const, id: metadata.format.id, title: metadata.format.title, uri: metadata.format.schemaUri };
    const conventions = conventionsOf(metadata, node).map(convention => ({ kind: 'convention' as const, id: convention.id,
        title: convention.title, declaration: convention.declaration, uri: convention.documentationUri! }));
    const owners = conventions.filter(convention => ownsPath(options.schemas, convention.uri, path));
    const order = path.length <= 1 ? [format, ...conventions] : [...owners, ...conventions.filter(convention => !owners.includes(convention)), format];
    for (const { uri, ...source } of order) {
        const info = getSchemaPathInfo(options.schemas, uri, path, options.locale, node.metadata);
        if (info?.title || info?.description) return { ...info, defined: true, source };
    }
    const candidates = otherConventions(metadata.format.id, metadata.conventions)
        .filter(convention => getSchemaPathInfo(options.schemas, convention.versions[0]!.schema, path, options.locale, node.metadata))
        .map(convention => ({ id: convention.id, title: convention.title }));
    return candidates.length ? { defined: false, candidates } : { defined: false };
}

/** The STAC objects to compare with: the asset, and the document that holds it (an Item's properties with its top-level keys, or a Collection). */
export interface STACComparisonTarget {
    readonly asset?: Readonly<Record<string, unknown>>;
    readonly document?: Readonly<Record<string, unknown>>;
}

/**
 * - `same`: equal (after the entry's conversion);
 * - `different`: the entry says they should be equal, but they are not;
 * - `related`: they describe the same thing in different forms, compare them yourself;
 * - `missing`: STAC has no such field.
 */
export type STACCorrespondenceStatus = 'same' | 'different' | 'related' | 'missing';

/** One embedded field and the STAC field it corresponds to. */
export interface STACCorrespondence {
    readonly entry: CrosswalkEntry;
    /** Path of the field inside the node. */
    readonly path: readonly (string | number)[];
    readonly value: unknown;
    /** Path of the STAC field that was found (or the first one tried), and where. */
    readonly stacPath: readonly (string | number)[];
    readonly stacIn?: 'asset' | 'document';
    readonly stacValue?: unknown;
    readonly status: STACCorrespondenceStatus;
}

/** Concrete paths of a node matching a crosswalk path with `*` wildcards, with the keys the wildcards matched. */
function expand(value: unknown, pattern: readonly string[]): { path: (string | number)[]; captures: (string | number)[]; value: unknown }[] {
    let found = [{ path: [] as (string | number)[], captures: [] as (string | number)[], value }];
    for (const segment of pattern) {
        const next: typeof found = [];
        for (const item of found) {
            if (segment === '*') {
                const entries: [string | number, unknown][] = Array.isArray(item.value) ? item.value.map((child, index) => [index, child])
                    : isRecord(item.value) ? Object.entries(item.value) : [];
                for (const [key, child] of entries) next.push({ path: [...item.path, key], captures: [...item.captures, key], value: child });
            } else if (isRecord(item.value) && segment in item.value) {
                next.push({ path: [...item.path, segment], captures: item.captures, value: item.value[segment] });
            }
        }
        found = next;
    }
    return found;
}

function lookup(value: unknown, path: readonly (string | number)[]): unknown {
    for (const segment of path) {
        if (Array.isArray(value) && typeof segment === 'number') value = value[segment];
        else if (isRecord(value) && typeof segment === 'string') value = value[segment];
        else return undefined;
    }
    return value;
}

const nearly = (left: number, right: number) => left === right || (Number.isNaN(left) && Number.isNaN(right))
    || Math.abs(left - right) <= 1e-9 * Math.max(Math.abs(left), Math.abs(right));

function equal(left: unknown, right: unknown): boolean {
    if (typeof left === 'number' && typeof right === 'number') return nearly(left, right);
    if (typeof left === 'string' && typeof right === 'string') return left.trim() === right.trim();
    if (Array.isArray(left) && Array.isArray(right)) return left.length === right.length && left.every((item, index) => equal(item, right[index]));
    if (isRecord(left) && isRecord(right)) {
        const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
        return [...keys].every(key => equal(left[key], right[key]));
    }
    return left === right;
}

function toNumber(value: unknown): number | undefined {
    if (typeof value === 'number') return value;
    if (typeof value !== 'string') return undefined;
    const text = value.trim().toLowerCase();
    if (text === 'nan') return Number.NaN;
    if (text === 'inf' || text === 'infinity' || text === '+inf') return Number.POSITIVE_INFINITY;
    if (text === '-inf' || text === '-infinity') return Number.NEGATIVE_INFINITY;
    const number = Number(text);
    return text !== '' && Number.isFinite(number) ? number : undefined;
}

/** Compares after the entry's conversion; `undefined` when the embedded value cannot be converted. */
function converted(entry: CrosswalkEntry, value: unknown, stacValue: unknown): boolean | undefined {
    switch (entry.conversion) {
        case 'comma-list': {
            if (typeof value !== 'string' || !Array.isArray(stacValue)) return undefined;
            const embedded = new Set(value.split(',').map(item => item.trim()).filter(Boolean));
            const stac = new Set(stacValue.map(item => String(item).trim()));
            return embedded.size === stac.size && [...embedded].every(item => stac.has(item));
        }
        case 'datetime': {
            const left = typeof value === 'string' ? Date.parse(value) : Number.NaN;
            const right = typeof stacValue === 'string' ? Date.parse(stacValue) : Number.NaN;
            return Number.isNaN(left) || Number.isNaN(right) ? undefined : left === right;
        }
        case 'epsg-code':
            return typeof value === 'number' ? typeof stacValue === 'string' && stacValue.trim().toUpperCase() === `EPSG:${value}` : undefined;
        case 'gdal-geotransform': {
            const numbers = typeof value === 'string' ? value.trim().split(/[\s,]+/).map(Number) : [];
            if (numbers.length !== 6 || numbers.some(Number.isNaN) || !Array.isArray(stacValue)) return undefined;
            const [c, a, b, f, d, e] = numbers as [number, number, number, number, number, number];
            return equal([a, b, c, d, e, f], stacValue.slice(0, 6));
        }
        case 'number': {
            const left = toNumber(value);
            const right = toNumber(stacValue);
            return left === undefined || right === undefined ? undefined : nearly(left, right);
        }
        default:
            return undefined;
    }
}

function appliesTo(entry: CrosswalkEntry, metadata: EmbeddedMetadata, node: EmbeddedNode): boolean {
    const { nodes, schema } = entry.embedded;
    if (nodes === 'root' ? node.path !== '' : nodes !== 'any' && !nodes.includes(node.nodeType)) return false;
    return schema === metadata.format.schemaUri || conventionsOf(metadata, node).some(convention => convention.documentationUri === schema);
}

/**
 * The fields of a node that correspond to STAC fields (crosswalk.json), each with the STAC value found in the asset or its
 * document and whether the two agree. Fields without a correspondence are not listed.
 */
export function compareWithSTAC(metadata: EmbeddedMetadata, node: EmbeddedNode, target: STACComparisonTarget): STACCorrespondence[] {
    const out: STACCorrespondence[] = [];
    for (const entry of crosswalkEntries) {
        if (!appliesTo(entry, metadata, node)) continue;
        for (const found of expand(node.metadata, entry.embedded.path)) {
            const candidates = entry.stac.paths.map(path => path.map(segment => segment === '{name}' ? node.name
                : segment === '{0}' ? found.captures[0] ?? segment : segment));
            let match: { path: (string | number)[]; where: 'asset' | 'document'; value: unknown } | undefined;
            for (const path of candidates) {
                for (const where of entry.stac.in) {
                    const value = path.length ? lookup(where === 'asset' ? target.asset : target.document, path) : (where === 'asset' ? target.asset : target.document);
                    if (value !== undefined) { match = { path, where, value }; break; }
                }
                if (match) break;
            }
            if (!match) {
                out.push({ entry, path: found.path, value: found.value, stacPath: candidates[0] ?? [], status: 'missing' });
                continue;
            }
            const agree = entry.relation === 'same' ? equal(found.value, match.value) : entry.relation === 'converted' ? converted(entry, found.value, match.value) : undefined;
            out.push({ entry, path: found.path, value: found.value, stacPath: match.path, stacIn: match.where, stacValue: match.value,
                status: agree === undefined ? 'related' : agree ? 'same' : 'different' });
        }
    }
    return out;
}

/** Conventions of a metadata document that apply to a node. */
export function nodeConventions(metadata: EmbeddedMetadata, node: EmbeddedNode): EmbeddedConvention[] {
    return metadata.conventions.filter(convention => convention.nodes.includes(node.path));
}

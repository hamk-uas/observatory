import jsonpointer from 'jsonpointer';

import { stacSchemaEntries, stacSchemaIds } from './schemas.js';
import type { STACComponentType } from './types.js';

const schemaByUri = new Map<string, unknown>();

for (const { schema, uri } of stacSchemaEntries) {
    schemaByUri.set(uri, schema);
}

/**
 * Default origins whose JSON Schemas may be fetched at runtime when a document declares an unvendored STAC extension or
 * Zarr convention. An entry is a host name (`proj.org`) or a host with a path prefix (`raw.githubusercontent.com/zarr-conventions/`).
 */
export const SCHEMA_HOST_ALLOWLIST: readonly string[] = [
    'schemas.stacspec.org',
    'stac-extensions.github.io',
    'geojson.org',
    'proj.org',
    'cs-si.github.io',
    'raw.githubusercontent.com/zarr-conventions/',
];

let schemaHosts: readonly string[] | 'any' = SCHEMA_HOST_ALLOWLIST;

/**
 * Sets which origins runtime schemas may be fetched from: a list of hosts or host/path prefixes (see
 * {@link SCHEMA_HOST_ALLOWLIST}, the default) or `'any'` to allow every HTTPS origin, for tools that inspect arbitrary
 * catalogs. Schemas already fetched or refused stay cached for the page.
 */
export function configureSchemaHosts(hosts: readonly string[] | 'any'): void {
    schemaHosts = hosts === 'any' ? 'any' : [...hosts];
}

/** The origins currently allowed by {@link configureSchemaHosts}. */
export function allowedSchemaHosts(): readonly string[] | 'any' {
    return schemaHosts;
}

const MAX_SCHEMA_BYTES = 1_000_000;

export type SchemaResolution = 'vendored' | 'fetched' | 'disallowed' | 'unresolved';

const runtimeSchemaLoads = new Map<string, Promise<unknown>>();

const componentSchemaPathByType: Record<STACComponentType, string> = {
    Catalog: 'catalog-spec/json-schema/catalog.json',
    Collection: 'collection-spec/json-schema/collection.json',
    Feature: 'item-spec/json-schema/item.json',
};

export function normalizeSchemaUri(uri: string): string {
    return uri.replace(/#$/, '');
}

export function isAllowedSchemaUri(uri: string): boolean {
    try {
        const url = new URL(uri);
        if (url.protocol !== 'https:') return false;
        if (schemaHosts === 'any') return true;
        const location = `${url.hostname}${url.pathname}`;
        return schemaHosts.some(entry => entry.includes('/') ? location.startsWith(entry) : url.hostname === entry);
    } catch {
        return false;
    }
}

async function fetchSchemaDocument(uri: string): Promise<unknown> {
    const response = await fetch(uri, { headers: { accept: 'application/schema+json, application/json' } });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const text = await response.text();
    if (text.length > MAX_SCHEMA_BYTES) throw new Error('schema exceeds the size limit');
    const schema: unknown = JSON.parse(text);
    if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) throw new Error('schema is not a JSON object');
    return schema;
}

/**
 * Loads a schema that is not vendored, once per URI for the lifetime of the page, and registers it so
 * that field lookups and validation see it exactly like a vendored copy. Rejections are cached too, so
 * an unreachable host is asked once, not once per document.
 */
export function loadSchemaDocument(uri: string): Promise<unknown> {
    const key = normalizeSchemaUri(uri);
    const registered = schemaByUri.get(key);
    if (registered !== undefined) return Promise.resolve(registered);
    if (!isAllowedSchemaUri(key)) return Promise.reject(new Error(`schema host is not allowed: ${key}`));

    let pending = runtimeSchemaLoads.get(key);
    if (!pending) {
        pending = fetchSchemaDocument(key).then((schema) => {
            schemaByUri.set(key, schema);
            return schema;
        });
        pending.catch(() => {});
        runtimeSchemaLoads.set(key, pending);
    }
    return pending;
}

/** Resolves a declared extension URI and reports where its schema came from. */
export async function resolveSchemaUri(uri: string): Promise<SchemaResolution> {
    const key = normalizeSchemaUri(uri);
    if (stacSchemaIds.has(key)) return 'vendored';
    if (!isAllowedSchemaUri(key)) return 'disallowed';
    try {
        await loadSchemaDocument(key);
        return 'fetched';
    } catch {
        return 'unresolved';
    }
}

export function getSchemaVersionRoot(stacVersion: string): string {
    return `https://schemas.stacspec.org/v${stacVersion}`;
}

export function getComponentSchemaUri(type: STACComponentType, stacVersion: string): string {
    return `${getSchemaVersionRoot(stacVersion)}/${componentSchemaPathByType[type]}`;
}

/** True for vendored schemas and for schemas fetched earlier in this session. */
export function isRegisteredSchemaUri(uri: string): boolean {
    return schemaByUri.has(normalizeSchemaUri(uri));
}

export function isVendoredSchemaUri(uri: string): boolean {
    return stacSchemaIds.has(normalizeSchemaUri(uri));
}

export function getRegisteredSchema(uri: string): unknown {
    return schemaByUri.get(normalizeSchemaUri(uri));
}

const CORE_SCHEMA_HOSTS = new Set(['schemas.stacspec.org', 'geojson.org', 'proj.org']);

/** Vendored extension schemas, i.e. every vendored schema that is not STAC core or one of its dependencies. */
export function getVendoredExtensionUris(): readonly string[] {
    return stacSchemaEntries.map((entry) => entry.uri).filter((uri) => !CORE_SCHEMA_HOSTS.has(new URL(uri).hostname));
}

export function resolveSchemaNode(uri: string): unknown {
    const url = new URL(uri);
    const pointer = decodeURIComponent(url.hash.slice(1));
    url.hash = '';
    const schema = schemaByUri.get(url.toString());
    if (!schema || typeof schema !== 'object') return undefined;
    return pointer ? jsonpointer.get(schema, pointer) : schema;
}

export function getVersionSchemaUris(stacVersion: string): readonly string[] {
    const versionPrefix = `${getSchemaVersionRoot(stacVersion)}/`;
    return stacSchemaEntries
        .map((entry) => entry.uri)
        .filter((uri) => uri.startsWith(versionPrefix));
}

/** Item-spec field-group schemas (e.g. basics, datetime, licensing), excluding item.json itself. */
export function getFieldGroupSchemaUris(stacVersion: string): readonly string[] {
    return getVersionSchemaUris(stacVersion).filter(
        (uri) => uri.includes('/item-spec/json-schema/') && !uri.endsWith('/item.json'),
    );
}

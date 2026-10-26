import type Ajv from 'ajv';
import type { ValidateFunction } from 'ajv';
import jsonpointer from 'jsonpointer';

import { lazySchemaLoaders } from './lazy-schemas.js';
import { stacSchemaEntries, stacSchemaIds } from './schemas.js';
import type { STACComponentType } from './types.js';
import { createAjv } from './validator.js';

/** Vendored schemas, shared by every {@link SchemaRegistry}; they never change. */
const vendored: ReadonlyMap<string, unknown> = new Map(stacSchemaEntries.map(({ schema, uri }) => [uri, schema]));

/**
 * Default origins whose JSON Schemas may be fetched at runtime when a document declares an unvendored STAC extension or
 * Zarr convention. An entry is a host name (`proj.org`) or a host with a path prefix (`raw.githubusercontent.com/zarr-conventions/`).
 */
export const SCHEMA_HOST_ALLOWLIST: readonly string[] = Object.freeze([
    'schemas.stacspec.org',
    'stac-extensions.github.io',
    'geojson.org',
    'proj.org',
    'cs-si.github.io',
    'raw.githubusercontent.com/zarr-conventions/',
]);

/** Origins runtime schemas may be fetched from: hosts or host/path prefixes, or `'any'` HTTPS origin. */
export type SchemaHosts = readonly string[] | 'any';

const MAX_SCHEMA_BYTES = 1_000_000;

export type SchemaResolution = 'vendored' | 'fetched' | 'disallowed' | 'unresolved';

const componentSchemaPathByType: Record<STACComponentType, string> = {
    Catalog: 'catalog-spec/json-schema/catalog.json',
    Collection: 'collection-spec/json-schema/collection.json',
    Feature: 'item-spec/json-schema/item.json',
};

export function normalizeSchemaUri(uri: string): string {
    return uri.replace(/#$/, '');
}

async function fetchSchemaDocument(uri: string): Promise<unknown> {
    const response = await fetch(uri, { headers: { accept: 'application/schema+json, application/json' } });
    if (!response.ok) throw new Error(`${response.status} ${response.statusText}`);
    const text = await response.text();
    if (text.length > MAX_SCHEMA_BYTES) throw new Error('schema exceeds the size limit');
    const schema: unknown = JSON.parse(text);
    if (typeof schema !== 'object' || schema === null || Array.isArray(schema)) throw new Error('schema is not a JSON object');
    // A schema published at several URLs (a Zarr convention at a tag and at a commit) declares one `$id`; registered under
    // that id it would collide with the copy from the other URL, so it is registered under the URL it was declared by.
    const id = (schema as { $id?: unknown }).$id;
    return typeof id === 'string' && normalizeSchemaUri(new URL(id, uri).toString()) !== uri ? { ...schema, $id: uri } : schema;
}

/**
 * The JSON Schemas one {@link DataContext} validates and describes documents with: the vendored STAC, extension and
 * convention schemas, plus schemas of other declared extensions fetched from {@link SchemaRegistry.hosts}. Fetched
 * schemas (and refusals) are kept for the registry's lifetime and never seen by other registries, so a permissive
 * registry cannot change what a strict one validates.
 */
export interface SchemaRegistry {
    /** Origins runtime schemas may be fetched from. */
    readonly hosts: SchemaHosts;
    /** True for an HTTPS URI on one of {@link hosts}. */
    isAllowed(uri: string): boolean;
    /**
     * Loads a schema that is not vendored, once per URI for the registry's lifetime, so that field lookups and
     * validation see it exactly like a vendored copy. Rejections are kept too, so an unreachable host is asked once.
     */
    load(uri: string): Promise<unknown>;
    /** Resolves a declared extension URI and reports where its schema came from. */
    resolve(uri: string): Promise<SchemaResolution>;
    /** True for vendored schemas and for schemas this registry fetched. */
    has(uri: string): boolean;
    /** A vendored or fetched schema document. */
    get(uri: string): unknown;
    /** The schema node a URI with an optional JSON Pointer fragment names. */
    resolveNode(uri: string): unknown;
    /** @internal Compiled validators by base schema and extensions. */
    readonly validators: Map<string, Promise<ValidateFunction>>;
    /** @internal Ajv with the vendored schemas; nested `$ref`s of fetched schemas load through {@link load}. */
    ajv(): Ajv;
}

// Typed by the SchemaRegistry interface, so registries stay assignable across bundled type declarations and Vue's reactive types.
export const SchemaRegistry: new (hosts?: SchemaHosts) => SchemaRegistry = class implements SchemaRegistry {
    /** Origins runtime schemas may be fetched from. */
    readonly hosts: SchemaHosts;
    readonly #fetched = new Map<string, unknown>();
    readonly #loads = new Map<string, Promise<unknown>>();
    #ajv: Ajv | undefined;
    /** @internal Compiled validators by base schema and extensions. */
    readonly validators = new Map<string, Promise<ValidateFunction>>();

    constructor(hosts: SchemaHosts = SCHEMA_HOST_ALLOWLIST) {
        this.hosts = hosts === 'any' ? 'any' : Object.freeze(hosts.map(String));
    }

    /** True for an HTTPS URI on one of {@link hosts}. */
    isAllowed(uri: string): boolean {
        try {
            const url = new URL(uri);
            if (url.protocol !== 'https:') return false;
            if (this.hosts === 'any') return true;
            const location = `${url.hostname}${url.pathname}`;
            return this.hosts.some(entry => entry.includes('/') ? location.startsWith(entry) : url.hostname === entry);
        } catch {
            return false;
        }
    }

    /**
     * Loads a schema that is not vendored, once per URI for the registry's lifetime, so that field lookups and
     * validation see it exactly like a vendored copy. Rejections are kept too, so an unreachable host is asked once.
     * Bundled schemas of embedded metadata (formats and conventions) load from their own chunks, never from the network.
     */
    load(uri: string): Promise<unknown> {
        const key = normalizeSchemaUri(uri);
        const registered = this.get(key);
        if (registered !== undefined) return Promise.resolve(registered);
        const bundled = lazySchemaLoaders[key];
        if (!bundled && !this.isAllowed(key)) return Promise.reject(new Error(`schema host is not allowed: ${key}`));
        let pending = this.#loads.get(key);
        if (!pending) {
            pending = (bundled ? bundled() : fetchSchemaDocument(key)).then(schema => {
                this.#fetched.set(key, schema);
                return schema;
            });
            pending.catch(() => {});
            this.#loads.set(key, pending);
        }
        return pending;
    }

    /** Resolves a declared extension URI and reports where its schema came from. */
    async resolve(uri: string): Promise<SchemaResolution> {
        const key = normalizeSchemaUri(uri);
        if (stacSchemaIds.has(key)) return 'vendored';
        if (lazySchemaLoaders[key]) {
            await this.load(key);
            return 'vendored';
        }
        if (!this.isAllowed(key)) return 'disallowed';
        try {
            await this.load(key);
            return 'fetched';
        } catch {
            return 'unresolved';
        }
    }

    /** True for vendored schemas and for schemas this registry fetched. */
    has(uri: string): boolean {
        const key = normalizeSchemaUri(uri);
        return vendored.has(key) || this.#fetched.has(key);
    }

    /** A vendored or fetched schema document. */
    get(uri: string): unknown {
        const key = normalizeSchemaUri(uri);
        return vendored.get(key) ?? this.#fetched.get(key);
    }

    /** The schema node a URI with an optional JSON Pointer fragment names. */
    resolveNode(uri: string): unknown {
        const url = new URL(uri);
        const pointer = decodeURIComponent(url.hash.slice(1));
        url.hash = '';
        const schema = this.get(url.toString());
        if (!schema || typeof schema !== 'object') return undefined;
        return pointer ? jsonpointer.get(schema, pointer) : schema;
    }

    /** @internal Ajv with the vendored schemas; nested `$ref`s of fetched schemas load through {@link load}. */
    ajv(): Ajv {
        return this.#ajv ??= createAjv(uri => this.load(uri));
    }
};

/** A {@link SchemaRegistry} fetching runtime schemas from `hosts` (default {@link SCHEMA_HOST_ALLOWLIST}). */
export function createSchemaRegistry(hosts: SchemaHosts = SCHEMA_HOST_ALLOWLIST): SchemaRegistry {
    return new SchemaRegistry(hosts);
}

export function getSchemaVersionRoot(stacVersion: string): string {
    return `https://schemas.stacspec.org/v${stacVersion}`;
}

export function getComponentSchemaUri(type: STACComponentType, stacVersion: string): string {
    return `${getSchemaVersionRoot(stacVersion)}/${componentSchemaPathByType[type]}`;
}

export function isVendoredSchemaUri(uri: string): boolean {
    return stacSchemaIds.has(normalizeSchemaUri(uri));
}

const CORE_SCHEMA_HOSTS = new Set(['schemas.stacspec.org', 'geojson.org', 'proj.org']);

/** Vendored extension schemas, i.e. every vendored schema that is not STAC core or one of its dependencies. */
export function getVendoredExtensionUris(): readonly string[] {
    return stacSchemaEntries.map((entry) => entry.uri).filter((uri) => !CORE_SCHEMA_HOSTS.has(new URL(uri).hostname));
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

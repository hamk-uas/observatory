import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import addFormatsDraft2019 from 'ajv-formats-draft2019';

import { stacSchemaEntries, stacSchemaIds } from './schemas.js';
import type { STACComponentType } from './types.js';

/** Shared Ajv instance with every vendored STAC and GeoJSON schema registered by canonical URI. */
export const ajv = new Ajv({
    allErrors: true,
    strict: false,
});
addFormats(ajv);
addFormatsDraft2019(ajv);

const schemaByUri = new Map<string, unknown>();

for (const { schema, uri } of stacSchemaEntries) {
    ajv.addSchema(schema, uri);
    schemaByUri.set(uri, schema);
}

const componentSchemaPathByType: Record<STACComponentType, string> = {
    Catalog: 'catalog-spec/json-schema/catalog.json',
    Collection: 'collection-spec/json-schema/collection.json',
    Feature: 'item-spec/json-schema/item.json',
};

export function getSchemaVersionRoot(stacVersion: string): string {
    return `https://schemas.stacspec.org/v${stacVersion}`;
}

export function getComponentSchemaUri(type: STACComponentType, stacVersion: string): string {
    return `${getSchemaVersionRoot(stacVersion)}/${componentSchemaPathByType[type]}`;
}

export function isRegisteredSchemaUri(uri: string): boolean {
    return stacSchemaIds.has(uri);
}

export function getRegisteredSchema(uri: string): unknown {
    return schemaByUri.get(uri);
}

/** Resolves a schema node by absolute URI, including JSON-pointer fragments, via Ajv's ref resolution. */
export function resolveSchemaNode(uri: string): unknown {
    return ajv.getSchema(uri)?.schema ?? schemaByUri.get(uri);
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

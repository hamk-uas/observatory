import jsonpointer from 'jsonpointer';

import { stacSchemaEntries, stacSchemaIds } from './schemas.js';
import type { STACComponentType } from './types.js';

const schemaByUri = new Map<string, unknown>();

for (const { schema, uri } of stacSchemaEntries) {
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

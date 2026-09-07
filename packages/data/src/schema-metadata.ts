import {
    getComponentSchemaUri,
    getFieldGroupSchemaUris,
    getSchemaVersionRoot,
    resolveSchemaNode,
} from './schema-registry.js';
import type { STACComponentType } from './types.js';

export interface STACSchemaInfo {
    readonly description?: string;
    readonly title?: string;
}

type LocalizedText = {
    description?: string;
    title?: string;
};

type JSONSchema = {
    $ref?: string;
    allOf?: JSONSchema[];
    anyOf?: JSONSchema[];
    description?: string;
    else?: JSONSchema;
    if?: JSONSchema;
    oneOf?: JSONSchema[];
    properties?: Record<string, JSONSchema>;
    then?: JSONSchema;
    title?: string;
    'x-i18n'?: Record<string, LocalizedText>;
};

type PropertyEntry = {
    baseUri: string;
    node: JSONSchema;
};

const componentFieldCache = new Map<string, Map<string, PropertyEntry>>();
const versionFieldCache = new Map<string, Map<string, PropertyEntry>>();

function isSchemaObject(value: unknown): value is JSONSchema {
    return typeof value === 'object' && value !== null;
}

function documentBase(uri: string): string {
    return uri.split('#')[0];
}

function resolveNode(uri: string): JSONSchema | undefined {
    const node = resolveSchemaNode(uri);
    return isSchemaObject(node) ? node : undefined;
}

function hasReadableText(node: JSONSchema): boolean {
    return Boolean(node.title || node.description);
}

function setProperty(out: Map<string, PropertyEntry>, key: string, entry: PropertyEntry): void {
    const existing = out.get(key);
    // First occurrence wins, but prefer a later one that actually carries displayable text.
    if (!existing || (!hasReadableText(existing.node) && hasReadableText(entry.node))) {
        out.set(key, entry);
    }
}

// Merges the effective object properties of a schema node, following `$ref`, `allOf`/`anyOf`/`oneOf`
// and `if`/`then`/`else`, so a field's metadata is found wherever the STAC schemas compose it.
function gatherProperties(node: JSONSchema, baseUri: string, seenRefs: Set<string>, out: Map<string, PropertyEntry>): void {
    if (typeof node.$ref === 'string') {
        const refUri = new URL(node.$ref, baseUri).toString();
        if (!seenRefs.has(refUri)) {
            seenRefs.add(refUri);
            const target = resolveNode(refUri);
            if (target) {
                gatherProperties(target, documentBase(refUri), seenRefs, out);
            }
        }
    }

    for (const [key, propertyNode] of Object.entries(node.properties ?? {})) {
        if (isSchemaObject(propertyNode)) {
            setProperty(out, key, { baseUri, node: propertyNode });
        }
    }

    for (const branch of [...node.allOf ?? [], ...node.anyOf ?? [], ...node.oneOf ?? []]) {
        if (isSchemaObject(branch)) {
            gatherProperties(branch, baseUri, seenRefs, out);
        }
    }

    for (const conditional of [node.if, node.then, node.else]) {
        if (isSchemaObject(conditional)) {
            gatherProperties(conditional, baseUri, seenRefs, out);
        }
    }
}

function getComponentFields(type: STACComponentType, stacVersion: string): Map<string, PropertyEntry> {
    const componentUri = getComponentSchemaUri(type, stacVersion);
    const cached = componentFieldCache.get(componentUri);
    if (cached) {
        return cached;
    }

    const out = new Map<string, PropertyEntry>();
    const root = resolveNode(componentUri);
    if (root) {
        gatherProperties(root, componentUri, new Set<string>([componentUri]), out);
    }

    componentFieldCache.set(componentUri, out);
    return out;
}

function getVersionFields(stacVersion: string): Map<string, PropertyEntry> {
    const cached = versionFieldCache.get(stacVersion);
    if (cached) {
        return cached;
    }

    const out = new Map<string, PropertyEntry>();
    const commonUri = `${getSchemaVersionRoot(stacVersion)}/item-spec/json-schema/common.json`;
    const commonNode = resolveNode(commonUri);
    if (commonNode) {
        gatherProperties(commonNode, commonUri, new Set<string>([commonUri]), out);
    }

    for (const uri of getFieldGroupSchemaUris(stacVersion)) {
        const node = resolveNode(uri);
        if (node) {
            gatherProperties(node, uri, new Set<string>([uri]), out);
        }
    }

    versionFieldCache.set(stacVersion, out);
    return out;
}

// Single extraction point for displayable schema text; selects a locale from the vendored `x-i18n`
// annotation and falls back to the canonical English `title`/`description`.
function readSchemaInfo(node: JSONSchema, locale?: string): STACSchemaInfo | undefined {
    const localized = locale ? node['x-i18n']?.[locale] : undefined;
    const title = localized?.title ?? node.title;
    const description = localized?.description ?? node.description;

    return title || description ? { description, title } : undefined;
}

export function getSTACComponentSchemaInfo(type: STACComponentType, stacVersion: string, locale?: string): STACSchemaInfo | undefined {
    const root = resolveNode(getComponentSchemaUri(type, stacVersion));
    return root ? readSchemaInfo(root, locale) : undefined;
}

export function getSTACComponentFieldSchemaInfo(
    type: STACComponentType,
    stacVersion: string,
    fieldKey: string,
    locale?: string,
): STACSchemaInfo | undefined {
    const entry = getComponentFields(type, stacVersion).get(fieldKey);
    const info = entry ? readSchemaInfo(entry.node, locale) : undefined;

    return info ?? getSTACFieldSchemaInfo(stacVersion, fieldKey, locale);
}

export function getSTACFieldSchemaInfo(stacVersion: string, fieldKey: string, locale?: string): STACSchemaInfo | undefined {
    const entry = getVersionFields(stacVersion).get(fieldKey);
    return entry ? readSchemaInfo(entry.node, locale) : undefined;
}

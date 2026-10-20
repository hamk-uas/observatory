import {
    getComponentSchemaUri,
    getFieldGroupSchemaUris,
    getSchemaVersionRoot,
    getVendoredExtensionUris,
    isRegisteredSchemaUri,
    resolveSchemaNode,
} from './schema-registry.js';
import type { STACComponentType } from './types.js';

export interface STACSchemaInfo {
    readonly description?: string;
    readonly title?: string;
}

/** Where a field sits in a STAC document; each place is governed by a different part of the schemas. */
export type STACFieldScope = 'component' | 'properties' | 'asset';

/** The parts of a loaded document that decide which schemas apply to its fields. */
export interface STACSchemaContext {
    readonly type: STACComponentType;
    readonly stacVersion: string;
    /** Raw `stac_extensions` value; non-string entries and unvendored URIs are ignored. */
    readonly stacExtensions?: unknown;
}

/** A vendored extension that defines a field the document did not declare an extension for. */
export interface STACExtensionCandidate {
    /** Schema URI as it would appear in `stac_extensions`. */
    readonly uri: string;
    /** Schema title with the version appended, e.g. "File Info Extension v2.1.0". */
    readonly title: string;
}

export interface STACFieldSchemaInfo extends STACSchemaInfo {
    /** True when STAC core for this version or a declared, resolved extension defines the field. */
    readonly defined: boolean;
    /** For undefined fields: vendored extensions that define a field of this name (possibly forgotten declarations). */
    readonly candidates?: readonly STACExtensionCandidate[];
}

type LocalizedText = {
    description?: string;
    title?: string;
};

type JSONSchema = {
    $ref?: string;
    allOf?: JSONSchema[];
    anyOf?: JSONSchema[];
    definitions?: Record<string, JSONSchema>;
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
const assetFieldCache = new Map<string, Map<string, PropertyEntry>>();
const extensionFieldCache = new Map<string, Map<string, PropertyEntry>>();
const candidateCache = new Map<string, readonly STACExtensionCandidate[]>();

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

function getAssetFields(stacVersion: string): Map<string, PropertyEntry> {
    const cached = assetFieldCache.get(stacVersion);
    if (cached) {
        return cached;
    }

    const out = new Map<string, PropertyEntry>();
    const assetUri = `${getSchemaVersionRoot(stacVersion)}/item-spec/json-schema/item.json#/definitions/asset`;
    const assetNode = resolveNode(assetUri);
    if (assetNode) {
        gatherProperties(assetNode, documentBase(assetUri), new Set<string>([assetUri]), out);
    }

    assetFieldCache.set(stacVersion, out);
    return out;
}

// Extension schemas list their fields under `definitions.fields`; the top level only wires that node
// into Items/Collections/assets. Extensions without it (e.g. Language) spread fields over several
// definitions, so every definition is scanned for them instead.
function getExtensionFields(extensionUri: string): Map<string, PropertyEntry> {
    const cached = extensionFieldCache.get(extensionUri);
    if (cached) {
        return cached;
    }

    const out = new Map<string, PropertyEntry>();
    const definitions = resolveNode(extensionUri)?.definitions ?? {};
    const sources = isSchemaObject(definitions.fields) ? [definitions.fields] : Object.values(definitions);
    for (const definition of sources) {
        if (isSchemaObject(definition)) {
            gatherProperties(definition, extensionUri, new Set<string>(), out);
        }
    }

    extensionFieldCache.set(extensionUri, out);
    return out;
}

function getDeclaredExtensionUris(stacExtensions: unknown): string[] {
    return Array.isArray(stacExtensions)
        ? stacExtensions.filter((uri): uri is string => typeof uri === 'string' && isRegisteredSchemaUri(uri))
        : [];
}

function extensionTitle(uri: string): string {
    const title = resolveNode(uri)?.title ?? uri;
    const version = /\/(v\d+(?:\.\d+)*(?:-[\w.]+)?)\//.exec(uri)?.[1];
    return version ? `${title} ${version}` : title;
}

/**
 * Vendored extensions that define a field of this name, whatever the document declares. Meant for
 * undefined fields: a hit usually means the producer forgot to list the extension. Computed once per
 * field name for the session; the per-extension field indexes are shared with the label lookup.
 */
export function findExtensionsDefiningField(fieldKey: string): readonly STACExtensionCandidate[] {
    const cached = candidateCache.get(fieldKey);
    if (cached) {
        return cached;
    }

    const candidates = getVendoredExtensionUris()
        .filter((uri) => getExtensionFields(uri).has(fieldKey))
        .map((uri) => ({ uri, title: extensionTitle(uri) }));
    candidateCache.set(fieldKey, candidates);
    return candidates;
}

// The definition a pure reference (`{"$ref": …}` or a single-`allOf` reference) points to, so that field help placed on
// a shared definition is found. References to whole documents are not followed: they are not one field's definition.
function referenceTarget(node: JSONSchema, baseUri: string): PropertyEntry | undefined {
    const keys = Object.keys(node).filter((key) => key !== 'title' && key !== 'description' && key !== '$comment' && key !== 'x-i18n');
    let ref: string | undefined;
    if (keys.length === 1 && typeof node.$ref === 'string') ref = node.$ref;
    else if (keys.length === 1 && node.allOf?.length === 1 && isSchemaObject(node.allOf[0])
        && Object.keys(node.allOf[0]).length === 1 && typeof node.allOf[0].$ref === 'string') {
        ref = node.allOf[0].$ref;
    }
    if (!ref) return undefined;
    const uri = new URL(ref, baseUri).toString();
    if (!uri.includes('#') || uri.endsWith('#')) return undefined;
    const target = resolveNode(uri);
    return target ? { node: target, baseUri: documentBase(uri) } : undefined;
}

// Single extraction point for displayable schema text; selects a locale from the vendored `x-i18n`
// annotation and falls back to the canonical English `title`/`description`. The nearest title and description along
// the field's reference chain win.
function readSchemaInfo(node: JSONSchema, locale?: string, baseUri?: string): STACSchemaInfo | undefined {
    const chain = [node];
    for (let base = baseUri; base && chain.length < 8;) {
        const target = referenceTarget(chain[chain.length - 1], base);
        if (!target) break;
        chain.push(target.node);
        base = target.baseUri;
    }
    const titled = chain.find((link) => link.title);
    const described = chain.find((link) => link.description);
    const title = titled && ((locale ? titled['x-i18n']?.[locale]?.title : undefined) ?? titled.title);
    const description = described && ((locale ? described['x-i18n']?.[locale]?.description : undefined) ?? described.description);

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
    const info = entry ? readSchemaInfo(entry.node, locale, entry.baseUri) : undefined;

    return info ?? getSTACFieldSchemaInfo(stacVersion, fieldKey, locale);
}

export function getSTACFieldSchemaInfo(stacVersion: string, fieldKey: string, locale?: string): STACSchemaInfo | undefined {
    const entry = getVersionFields(stacVersion).get(fieldKey);
    return entry ? readSchemaInfo(entry.node, locale, entry.baseUri) : undefined;
}

/**
 * Resolves a field against the schemas that actually govern the document: STAC core for its version
 * and scope, then only the extensions the document declares in `stac_extensions` whose schema is
 * registered (vendored, or fetched from an allowlisted host while the document was validated).
 * Fields defined nowhere in that set come back with `defined: false` so a browser can flag them as
 * non-standard instead of dressing them up with a title borrowed from an undeclared extension.
 */
export function getSTACDocumentFieldSchemaInfo(
    context: STACSchemaContext,
    scope: STACFieldScope,
    fieldKey: string,
    locale?: string,
): STACFieldSchemaInfo {
    const core = scope === 'component'
        ? getComponentFields(context.type, context.stacVersion).get(fieldKey) ?? getVersionFields(context.stacVersion).get(fieldKey)
        : scope === 'asset'
            ? getAssetFields(context.stacVersion).get(fieldKey) ?? getVersionFields(context.stacVersion).get(fieldKey)
            : getVersionFields(context.stacVersion).get(fieldKey);
    if (core) {
        return { defined: true, ...readSchemaInfo(core.node, locale, core.baseUri) };
    }

    for (const uri of getDeclaredExtensionUris(context.stacExtensions)) {
        const entry = getExtensionFields(uri).get(fieldKey);
        if (entry) {
            return { defined: true, ...readSchemaInfo(entry.node, locale, entry.baseUri) };
        }
    }

    const candidates = findExtensionsDefiningField(fieldKey);
    return candidates.length ? { defined: false, candidates } : { defined: false };
}

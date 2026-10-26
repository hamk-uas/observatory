import {
    getComponentSchemaUri,
    getFieldGroupSchemaUris,
    getSchemaVersionRoot,
    getVendoredExtensionUris,
    type SchemaRegistry,
} from './schema-registry.js';
import { defaultDataContext } from './context.js';
import type { STACComponentType } from './types.js';
import { isRecord } from './utils.js';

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
    /**
     * The registry the document was validated with (its data context's `schemas`), whose fetched extension schemas
     * describe its fields; by default that of `defaultDataContext`.
     */
    readonly schemas?: SchemaRegistry;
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
    additionalProperties?: JSONSchema | boolean;
    allOf?: JSONSchema[];
    anyOf?: JSONSchema[];
    const?: unknown;
    definitions?: Record<string, JSONSchema>;
    description?: string;
    else?: JSONSchema;
    enum?: unknown[];
    if?: JSONSchema;
    items?: JSONSchema | JSONSchema[];
    oneOf?: JSONSchema[];
    patternProperties?: Record<string, JSONSchema>;
    properties?: Record<string, JSONSchema>;
    then?: JSONSchema;
    title?: string;
    'x-i18n'?: Record<string, LocalizedText>;
};

type PropertyEntry = {
    baseUri: string;
    node: JSONSchema;
};

// STAC core and vendored extensions are the same in every registry, so their indexes are shared; extensions are indexed
// per registry, since only the registry that fetched an extension's schema knows it.
const componentFieldCache = new Map<string, Map<string, PropertyEntry>>();
const versionFieldCache = new Map<string, Map<string, PropertyEntry>>();
const assetFieldCache = new Map<string, Map<string, PropertyEntry>>();
const extensionFieldCaches = new WeakMap<SchemaRegistry, Map<string, Map<string, PropertyEntry>>>();
const candidateCache = new Map<string, readonly STACExtensionCandidate[]>();

// The registry of the lookup in progress. Lookups are synchronous, so binding it for one call (see `using`) cannot
// interleave with another.
let schemas: SchemaRegistry = defaultDataContext.schemas;

function using<T>(registry: SchemaRegistry | undefined, lookup: () => T): T {
    const previous = schemas;
    schemas = registry ?? defaultDataContext.schemas;
    try {
        return lookup();
    } finally {
        schemas = previous;
    }
}

function isSchemaObject(value: unknown): value is JSONSchema {
    return typeof value === 'object' && value !== null;
}

function documentBase(uri: string): string {
    return uri.split('#')[0];
}

function resolveNode(uri: string): JSONSchema | undefined {
    const node = schemas.resolveNode(uri);
    return isSchemaObject(node) ? node : undefined;
}

function hasReadableText(node: JSONSchema, baseUri?: string): boolean {
    return Boolean(readSchemaInfo(node, undefined, baseUri));
}

function setProperty(out: Map<string, PropertyEntry>, key: string, entry: PropertyEntry): void {
    const existing = out.get(key);
    // First occurrence wins, but prefer a later one that actually carries displayable text.
    if (!existing || (!hasReadableText(existing.node, existing.baseUri) && hasReadableText(entry.node, entry.baseUri))) {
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
    let extensionFieldCache = extensionFieldCaches.get(schemas);
    if (!extensionFieldCache) extensionFieldCaches.set(schemas, extensionFieldCache = new Map());
    const cached = extensionFieldCache.get(extensionUri);
    if (cached) {
        return cached;
    }

    const out = new Map<string, PropertyEntry>();
    const definitions = resolveNode(extensionUri)?.definitions ?? {};
    const sources = isSchemaObject(definitions.fields) ? [definitions.fields] : Object.values(definitions);
    for (const definition of sources) {
        if (!isSchemaObject(definition)) continue;
        gatherProperties(definition, extensionUri, new Set<string>(), out);
        if (isSchemaObject(definition.additionalProperties) && !hasReadableText(definition, extensionUri)) {
            gatherProperties(definition.additionalProperties, extensionUri, new Set<string>(), out);
        }
    }

    extensionFieldCache.set(extensionUri, out);
    return out;
}

function getDeclaredExtensionUris(stacExtensions: unknown): string[] {
    return Array.isArray(stacExtensions)
        ? stacExtensions.filter((uri): uri is string => typeof uri === 'string' && schemas.has(uri))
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
        .filter((uri) => {
            const entry = getExtensionFields(uri).get(fieldKey);
            return Boolean(entry && hasReadableText(entry.node, entry.baseUri));
        })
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
    return using(context.schemas, () => {
        const entries = fieldEntries(context, scope, fieldKey);
        if (entries.length) {
            return { defined: true, ...firstInfo(entries, locale) };
        }

        const candidates = findExtensionsDefiningField(fieldKey);
        return candidates.length ? { defined: false, candidates } : { defined: false };
    });
}

/** A key or an array index within a field's value. */
export type STACValuePathSegment = string | number;

// The schema nodes a field key resolves to in this document: STAC core, then every declared extension that defines it.
function fieldEntries(context: STACSchemaContext, scope: STACFieldScope, fieldKey: string): PropertyEntry[] {
    const core = scope === 'component'
        ? getComponentFields(context.type, context.stacVersion).get(fieldKey) ?? getVersionFields(context.stacVersion).get(fieldKey)
        : scope === 'asset'
            ? getAssetFields(context.stacVersion).get(fieldKey) ?? getVersionFields(context.stacVersion).get(fieldKey)
            : getVersionFields(context.stacVersion).get(fieldKey);
    const extensions = getDeclaredExtensionUris(context.stacExtensions).flatMap((uri) => getExtensionFields(uri).get(fieldKey) ?? []);
    return [...core ? [core] : [], ...extensions];
}

// The values a node admits when it pins them down (`const`, `enum` or a `oneOf`/`anyOf` of constants), following `$ref` and `allOf`.
function fixedValues(entry: PropertyEntry, depth = 0): unknown[] | undefined {
    const { node, baseUri } = entry;
    if ('const' in node) return [node.const];
    if (Array.isArray(node.enum)) return node.enum;
    const choices = node.oneOf ?? node.anyOf;
    if (choices?.length && choices.every((choice) => isSchemaObject(choice) && 'const' in choice)) return choices.map((choice) => choice.const);
    if (depth > 8) return undefined;
    if (typeof node.$ref === 'string') {
        const uri = new URL(node.$ref, baseUri).toString();
        const target = resolveNode(uri);
        const values = target && fixedValues({ node: target, baseUri: documentBase(uri) }, depth + 1);
        if (values) return values;
    }
    for (const part of node.allOf ?? []) {
        const values = isSchemaObject(part) ? fixedValues({ node: part, baseUri }, depth + 1) : undefined;
        if (values) return values;
    }
    return undefined;
}

const sameValue = (left: unknown, right: unknown) => left === right || JSON.stringify(left) === JSON.stringify(right);

// True when an alternative cannot describe the value: one of its properties pins down values that the value's property does not
// have, like the `type` of a Datacube dimension. Only the alternative itself, its `$ref`s and `allOf` parts are consulted.
function contradicts(entry: PropertyEntry, value: unknown, seen = new Set<JSONSchema>()): boolean {
    if (!isRecord(value) || seen.has(entry.node)) return false;
    seen.add(entry.node);
    const { node, baseUri } = entry;
    for (const [key, property] of Object.entries(node.properties ?? {})) {
        if (!(key in value) || !isSchemaObject(property)) continue;
        const allowed = fixedValues({ node: property, baseUri });
        if (allowed && !allowed.some((candidate) => sameValue(candidate, value[key]))) return true;
    }
    if (typeof node.$ref === 'string') {
        const uri = new URL(node.$ref, baseUri).toString();
        const target = resolveNode(uri);
        if (target && contradicts({ node: target, baseUri: documentBase(uri) }, value, seen)) return true;
    }
    return (node.allOf ?? []).some((part) => isSchemaObject(part) && contradicts({ node: part, baseUri }, value, seen));
}

// A node with everything it composes: `$ref` targets (whole documents included), `allOf`/`anyOf`/`oneOf` and `if`/`then`/`else`.
// Given the value, alternatives (`anyOf`/`oneOf` branches) that contradict it are left out.
function composedNodes(entry: PropertyEntry, value?: unknown, out: PropertyEntry[] = [], seen = new Set<JSONSchema>()): PropertyEntry[] {
    if (seen.has(entry.node)) return out;
    seen.add(entry.node);
    out.push(entry);
    const { node, baseUri } = entry;
    if (typeof node.$ref === 'string') {
        const uri = new URL(node.$ref, baseUri).toString();
        const target = resolveNode(uri);
        if (target) composedNodes({ node: target, baseUri: documentBase(uri) }, value, out, seen);
    }
    for (const branch of [...node.allOf ?? [], node.if, node.then, node.else]) {
        if (isSchemaObject(branch)) composedNodes({ node: branch, baseUri }, value, out, seen);
    }
    for (const branch of [...node.anyOf ?? [], ...node.oneOf ?? []]) {
        if (isSchemaObject(branch) && !contradicts({ node: branch, baseUri }, value)) composedNodes({ node: branch, baseUri }, value, out, seen);
    }
    return out;
}

// Schema nodes for one step into a value. `named` is true when a key is one of the schema's own `properties`, as opposed to a
// name chosen by the document's author (an asset key, a dimension name) that only `additionalProperties` describes.
function stepInto(entries: readonly PropertyEntry[], segment: STACValuePathSegment, value: unknown): { entries: PropertyEntry[]; named: boolean } {
    const named: PropertyEntry[] = [];
    const other: PropertyEntry[] = [];
    for (const { node, baseUri } of entries.flatMap((entry) => composedNodes(entry, value))) {
        if (typeof segment === 'number') {
            const items = Array.isArray(node.items) ? node.items[segment] : node.items;
            if (isSchemaObject(items)) other.push({ node: items, baseUri });
            continue;
        }
        const property = node.properties?.[segment];
        if (isSchemaObject(property)) named.push({ node: property, baseUri });
        for (const [pattern, patternNode] of Object.entries(node.patternProperties ?? {})) {
            try {
                if (isSchemaObject(patternNode) && new RegExp(pattern, 'u').test(segment)) other.push({ node: patternNode, baseUri });
            } catch {
                // Patterns JavaScript cannot compile describe nothing here.
            }
        }
        if (isSchemaObject(node.additionalProperties)) other.push({ node: node.additionalProperties, baseUri });
    }
    return named.length ? { entries: named, named: true } : { entries: other, named: false };
}

function firstInfo(entries: readonly PropertyEntry[], locale?: string): STACSchemaInfo | undefined {
    const infos = entries.flatMap((entry) => readSchemaInfo(entry.node, locale, entry.baseUri) ?? []);
    const titled = infos.find((info) => info.title) ?? infos[0];
    if (!titled) return undefined;
    return { title: titled.title, description: titled.description ?? infos.find((info) => info.description)?.description };
}

function walkPath(context: STACSchemaContext, entries: PropertyEntry[], path: readonly STACValuePathSegment[], value: unknown, locale?: string): STACSchemaInfo | undefined {
    let named = true;
    for (const [index, segment] of path.entries()) {
        // Author-named maps (`cube:dimensions`, `cube:variables`) match any key via `additionalProperties`; do not confuse
        // a dimension or variable name that happens to equal a core field name with a field of its own.
        const authorMap = entries.some(({ node }) => isSchemaObject(node.additionalProperties) && !node.properties);
        ({ entries, named } = stepInto(entries, segment, value));
        // Extensions also place fields inside other extensions' or Common Metadata's objects (CF in Datacube variables,
        // Common Metadata `unit`/`nodata`/`data_type` in Table columns); such a field is defined by a declared extension or core.
        if (!named && (!authorMap || segment.toString().includes(':')) && typeof segment === 'string') {
            const defined = getDeclaredExtensionUris(context.stacExtensions).flatMap((uri) => getExtensionFields(uri).get(segment) ?? []);
            const core = getVersionFields(context.stacVersion).get(segment);
            const fallback = [...defined, ...(core ? [core] : [])];
            if (fallback.length) {
                const sub = path.slice(index + 1);
                const resolved = sub.length ? walkPath(context, fallback, sub, child(value, segment), locale) : firstInfo(fallback, locale);
                if (resolved) return resolved;
            }
        }
        if (!entries.length) return undefined;
        value = child(value, segment);
    }
    return named ? firstInfo(entries, locale) : undefined;
}

function child(value: unknown, segment: STACValuePathSegment): unknown {
    if (typeof segment === 'number') return Array.isArray(value) ? value[segment] : undefined;
    return isRecord(value) ? value[segment] : undefined;
}

/**
 * Title and description of a path inside an instance of any registered JSON Schema, such as `['attributes', 'proj:code']` in
 * a Zarr node checked by a Zarr convention schema. `value` is the whole instance, so that alternatives which do not fit it
 * are skipped (a codec's configuration gets the text of its own codec). Like {@link getSTACDocumentPathSchemaInfo}, only keys
 * that a schema lists in `properties` get text, never names chosen by the author that only `additionalProperties` describes.
 * The schema must already be loaded in `registry` (see {@link SchemaRegistry.load}).
 */
export function getSchemaPathInfo(
    registry: SchemaRegistry,
    schemaUri: string,
    path: readonly STACValuePathSegment[],
    locale?: string,
    value?: unknown,
): STACSchemaInfo | undefined {
    return using(registry, () => {
        const root = resolveNode(schemaUri);
        if (!root) return undefined;
        let entries: PropertyEntry[] = [{ node: root, baseUri: documentBase(schemaUri) }];
        let named = true;
        for (const segment of path) {
            ({ entries, named } = stepInto(entries, segment, value));
            if (!entries.length) return undefined;
            value = child(value, segment);
        }
        return named ? firstInfo(entries, locale) : undefined;
    });
}

/**
 * Title and description of a key inside a field's value, e.g. `['extent', 'spatial', 'bbox']` or `['providers', 0, 'roles']`,
 * from the schemas that govern the document (see getSTACDocumentFieldSchemaInfo). Array indices pass through `items`; only keys
 * that a schema lists in `properties` get text, never names chosen by the author such as asset keys or dimension names.
 * Asset objects (`assets` and `item_assets` entries) resolve as assets, `summaries` keys as Item properties.
 * With the field's `value`, alternatives that do not fit it are skipped: a temporal Datacube dimension gets the text of the
 * temporal dimension's `type`, not of the first dimension kind listed.
 */
export function getSTACDocumentPathSchemaInfo(
    context: STACSchemaContext,
    scope: STACFieldScope,
    path: readonly STACValuePathSegment[],
    locale?: string,
    value?: unknown,
): STACSchemaInfo | undefined {
    return using(context.schemas, () => pathSchemaInfo(context, scope, path, locale, value));
}

function pathSchemaInfo(
    context: STACSchemaContext,
    scope: STACFieldScope,
    path: readonly STACValuePathSegment[],
    locale?: string,
    value?: unknown,
): STACSchemaInfo | undefined {
    const [fieldKey, name, ...rest] = path;
    if (typeof fieldKey !== 'string' || typeof path.at(-1) !== 'string') return undefined;
    if (path.length === 1) {
        const { title, description } = getSTACDocumentFieldSchemaInfo(context, scope, fieldKey, locale);
        return title || description ? { title, description } : undefined;
    }
    if (scope !== 'properties' && (fieldKey === 'assets' || (scope === 'component' && fieldKey === 'item_assets')) && typeof name === 'string') {
        return rest.length ? pathSchemaInfo(context, 'asset', rest, locale, child(child(value, name), rest[0]!)) : undefined;
    }
    if (scope === 'component' && fieldKey === 'summaries' && typeof name === 'string') {
        // A summary is a set of the property's values (or of its items, for arrays), a range or a JSON Schema.
        const summary = child(value, name);
        const summarized = pathSchemaInfo(context, 'properties', [name, ...rest], locale, summary)
            ?? (typeof rest[0] === 'number'
                ? pathSchemaInfo(context, 'properties', [name, ...rest.slice(1)], locale, child(summary, rest[0]))
                : undefined);
        if (summarized) return summarized;
    }
    return walkPath(context, fieldEntries(context, scope, fieldKey), path.slice(1), value, locale);
}

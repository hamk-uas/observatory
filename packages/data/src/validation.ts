import type { AnySchemaObject, ErrorObject, ValidateFunction } from 'ajv';

import { getComponentSchemaUri, getRegisteredSchema, isRegisteredSchemaUri, normalizeSchemaUri, resolveSchemaUri } from './schema-registry.js';
import { getAjv } from './validator.js';
import { isRecord, resolveSTACHref } from './document-fields.js';
import type { STACComponentType } from './types.js';

type STACDocument = Record<string, unknown> & {
    stac_extensions?: unknown;
    stac_version: string;
    type: STACComponentType;
};

const validatorCache = new Map<string, Promise<ValidateFunction>>();

export interface STACValidationWarning {
    message: string;
    path: string;
}

function formatValidationErrors(errors: ErrorObject[] | null | undefined): string {
    return (errors ?? [])
        .map((error) => {
            const path = error.instancePath || '/';
            return `${path} ${error.message ?? 'is invalid'}`;
        })
        .join('; ');
}

function toValidationWarnings(errors: ErrorObject[] | null | undefined): readonly STACValidationWarning[] {
    return (errors ?? []).map((error) => ({
        message: error.message ?? 'is invalid',
        path: error.instancePath || '/',
    }));
}

/**
 * Resolves every declared extension to a schema the validator can use: vendored copies first, then a
 * one-time fetch from an allowlisted host. Extensions that cannot be resolved are dropped from
 * validation and reported, so their fields show up as non-standard with a reason attached.
 */
async function resolveDeclaredExtensions(data: Record<string, unknown>): Promise<{ uris: string[]; warnings: STACValidationWarning[] }> {
    if (!Array.isArray(data.stac_extensions)) {
        return { uris: [], warnings: [] };
    }

    const uris: string[] = [];
    const warnings: STACValidationWarning[] = [];
    await Promise.all(data.stac_extensions.map(async (extensionUri, index) => {
        if (typeof extensionUri !== 'string') return;
        const resolution = await resolveSchemaUri(extensionUri);
        if (resolution === 'vendored' || resolution === 'fetched') {
            uris.push(normalizeSchemaUri(extensionUri));
        } else {
            warnings.push({
                path: `/stac_extensions/${index}`,
                message: resolution === 'disallowed'
                    ? 'extension schema host is not on the allowlist; its fields are shown as non-standard'
                    : 'extension schema could not be loaded; its fields are shown as non-standard',
            });
        }
    }));
    warnings.sort((left, right) => left.path.localeCompare(right.path, 'en', { numeric: true }));
    return { uris, warnings };
}

function getValidator(baseSchemaUri: string, extensionSchemaUris: readonly string[]): Promise<ValidateFunction> {
    const extensions = [...new Set(extensionSchemaUris)].sort();
    const cacheKey = [baseSchemaUri, ...extensions].join('\n');
    const cached = validatorCache.get(cacheKey);

    if (cached) {
        return cached;
    }

    const ajv = getAjv();
    const base = ajv.getSchema(baseSchemaUri);
    if (!base) {
        throw new Error(`Missing AJV schema registration for ${baseSchemaUri}`);
    }
    if (extensions.length === 0) {
        const validator = Promise.resolve(base);
        validatorCache.set(cacheKey, validator);
        return validator;
    }

    for (const uri of extensions) {
        // Fetched schemas are registered lazily; vendored ones were added when Ajv was created.
        if (!ajv.getSchema(uri) && isRegisteredSchemaUri(uri)) {
            ajv.addSchema(getRegisteredSchema(uri) as AnySchemaObject, uri);
        }
    }
    const validator = ajv.compileAsync({
        $id: `urn:observatory:stac-validation:${validatorCache.size + 1}`,
        allOf: [
            { $ref: baseSchemaUri },
            ...extensions.map((uri) => ({ $ref: uri })),
        ],
    });
    validator.catch(() => validatorCache.delete(cacheKey));
    validatorCache.set(cacheKey, validator);
    return validator;
}

function getHrefWarnings(data: Record<string, unknown>, sourceHref: string): STACValidationWarning[] {
    const entries: [string, unknown][] = [
        ...(Array.isArray(data.links) ? data.links.map((link, index): [string, unknown] => [`/links/${index}/href`, link]) : []),
        ...(isRecord(data.assets) ? Object.entries(data.assets).map(([key, asset]): [string, unknown] => [`/assets/${key.replaceAll('~', '~0').replaceAll('/', '~1')}/href`, asset]) : []),
    ];
    return entries.flatMap(([path, value]) => isRecord(value) && typeof value.href === 'string' && !resolveSTACHref(value.href, sourceHref)
        ? [{ path, message: 'must be a resolvable URL' }] : []);
}

export async function validateLoadedSTACDocument(data: unknown, sourceHref: string): Promise<readonly STACValidationWarning[]> {
    if (!isRecord(data)) {
        throw new Error(`STAC component from ${sourceHref} is not a JSON object`);
    }

    const { stac_version: stacVersion, type } = data;

    if (type !== 'Catalog' && type !== 'Collection' && type !== 'Feature') {
        throw new Error(`STAC component from ${sourceHref} has an unsupported or missing "type"`);
    }

    if (typeof stacVersion !== 'string' || stacVersion.length === 0) {
        throw new Error(`STAC component from ${sourceHref} is missing a required "stac_version"`);
    }

    if (typeof data.id !== 'string' || data.id.length === 0) {
        throw new Error(`STAC component from ${sourceHref} failed schema validation: / must have required property 'id'`);
    }

    const baseSchemaUri = getComponentSchemaUri(type, stacVersion);
    if (!isRegisteredSchemaUri(baseSchemaUri)) {
        throw new Error(`STAC component from ${sourceHref} uses unsupported STAC version ${stacVersion}`);
    }

    const extensions = await resolveDeclaredExtensions(data);
    let validator: ValidateFunction;
    try {
        validator = await getValidator(baseSchemaUri, extensions.uris);
    } catch (error) {
        // A fetched schema that fails to compile must not block the document; validate against core alone.
        extensions.warnings.push({ path: '/stac_extensions', message: `extension schemas could not be compiled (${error instanceof Error ? error.message : String(error)}); validated against STAC core only` });
        validator = await getValidator(baseSchemaUri, []);
    }
    if (!validator(data)) {
        const errors = validator.errors ?? [];
        // Only STAC core decides whether a document is structurally unusable; extension schemas report
        // `required` from inside their anyOf/oneOf placement branches and those are mere warnings.
        const base = await getValidator(baseSchemaUri, []);
        const fatalErrors = base(data) ? [] : (base.errors ?? []).filter((error) => error.keyword === 'required');

        if (fatalErrors.length > 0) {
            throw new Error(`STAC component from ${sourceHref} failed schema validation: ${formatValidationErrors(fatalErrors)}`);
        }

        return [...toValidationWarnings(errors), ...extensions.warnings, ...getHrefWarnings(data, sourceHref)];
    }

    return [...extensions.warnings, ...getHrefWarnings(data, sourceHref)];
}

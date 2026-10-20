import type { ErrorObject, ValidateFunction } from 'ajv';
import type { AnySchemaObject } from 'ajv';

import { getComponentSchemaUri, normalizeSchemaUri, type SchemaRegistry } from './schema-registry.js';
import { defaultDataContext } from './context.js';
import { isRecord, resolveSTACHref } from './document-fields.js';
import { getDatacubeDiagnostics } from './datacube-diagnostics.js';
import { collapseValueListErrors } from './value-lists.js';
import type { STACComponentType } from './types.js';

type STACDocument = Record<string, unknown> & {
    stac_extensions?: unknown;
    stac_version: string;
    type: STACComponentType;
};

let validatorSequence = 0;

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

function extensionErrorMessage(error: ErrorObject, schemaUri: string, schemas: SchemaRegistry): string {
    const schema = schemas.get(schemaUri);
    const name = isRecord(schema) && typeof schema.title === 'string' ? schema.title : schemaUri;
    switch (error.keyword) {
        case 'anyOf':
            return `None of the allowed alternatives in ${name} matches here. The alternatives are choices, not cumulative requirements.`;
        case 'oneOf':
            return Array.isArray(error.params.passingSchemas) && error.params.passingSchemas.length > 1
                ? `More than one alternative in ${name} matches here, but exactly one is allowed.`
                : `None of the allowed alternatives in ${name} matches here; exactly one must match. Do not add every field mentioned by the alternative branches.`;
        case 'not':
            return `This value fails an exclusion check in ${name}. If the check belongs to an alternative branch, another branch may be used instead; this does not by itself mean the entire field is forbidden.`;
        case 'required':
            if (/\/(?:anyOf|oneOf)\/\d+(?:\/|$)/.test(error.schemaPath)) {
                return `One alternative in ${name} requires "${error.params.missingProperty}" here. Other alternatives may not require it.`;
            }
            break;
        case 'const':
            if (/\/(?:anyOf|oneOf)\/\d+(?:\/|$)/.test(error.schemaPath)) {
                return `One alternative in ${name} expects ${JSON.stringify(error.params.allowedValue)} here. This may be a branch for a different document type.`;
            }
            break;
    }
    return error.message ?? 'is invalid';
}

function toValidationWarnings(rawErrors: ErrorObject[], data: STACDocument, schemas: SchemaRegistry, schemaUri?: string): readonly STACValidationWarning[] {
    const datacubeWarnings = schemaUri ? getDatacubeDiagnostics(data, schemaUri, schemas.ajv()) : undefined;
    if (datacubeWarnings) return datacubeWarnings;
    const errors = collapseValueListErrors(rawErrors);
    const selfLinkErrors = new Set(errors.filter(error => {
        const match = /^\/links\/(\d+)\/href$/.exec(error.instancePath);
        const link = match && Array.isArray(data.links) ? data.links[Number(match[1])] : undefined;
        return error.keyword === 'format' && error.params.format === 'iri' && isRecord(link) && link.rel === 'self';
    }));
    return errors.filter(error => {
        if (error.keyword !== 'if' || error.params.failingKeyword !== 'then') return true;
        const branchPath = error.schemaPath.replace(/\/if$/, '/then/');
        const causes = errors.filter(cause => cause.schemaPath.startsWith(branchPath)
            && cause.instancePath.startsWith(`${error.instancePath}/`));
        return !causes.length || !causes.every(cause => selfLinkErrors.has(cause));
    }).map((error) => ({
        message: selfLinkErrors.has(error) ? 'The self link must use an absolute URL.'
            : schemaUri ? extensionErrorMessage(error, schemaUri, schemas) : error.message ?? 'is invalid',
        path: error.instancePath || '/',
    }));
}

/**
 * Resolves every declared extension to a schema the validator can use: vendored copies first, then a
 * one-time fetch from an allowlisted host. Extensions that cannot be resolved are dropped from
 * validation and reported, so their fields show up as non-standard with a reason attached.
 */
async function resolveDeclaredExtensions(data: Record<string, unknown>, schemas: SchemaRegistry): Promise<{ uris: string[]; warnings: STACValidationWarning[] }> {
    if (!Array.isArray(data.stac_extensions)) {
        return { uris: [], warnings: [] };
    }

    const uris: string[] = [];
    const warnings: STACValidationWarning[] = [];
    await Promise.all(data.stac_extensions.map(async (extensionUri, index) => {
        if (typeof extensionUri !== 'string') return;
        const resolution = await schemas.resolve(extensionUri);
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

function getValidator(schemas: SchemaRegistry, baseSchemaUri: string, extensionSchemaUris: readonly string[]): Promise<ValidateFunction> {
    const extensions = [...new Set(extensionSchemaUris)].sort();
    const cacheKey = [baseSchemaUri, ...extensions].join('\n');
    const validatorCache = schemas.validators;
    const cached = validatorCache.get(cacheKey);

    if (cached) {
        return cached;
    }

    const ajv = schemas.ajv();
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
        if (!ajv.getSchema(uri) && schemas.has(uri)) {
            ajv.addSchema(schemas.get(uri) as AnySchemaObject, uri);
        }
    }
    const schemaId = `urn:observatory:stac-validation:${++validatorSequence}`;
    const validator = ajv.compileAsync({
        $id: schemaId,
        allOf: [
            { $ref: baseSchemaUri },
            ...extensions.map((uri) => ({ $ref: uri })),
        ],
    });
    validator.catch(() => {
        ajv.removeSchema(schemaId);
        validatorCache.delete(cacheKey);
    });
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

/**
 * Validates a loaded STAC document against STAC core and its declared extensions, resolving extension schemas through
 * `schemas` (a data context's registry; by default that of {@link defaultDataContext}). Throws when the document is
 * structurally unusable; other mismatches are returned as warnings.
 */
export async function validateLoadedSTACDocument(data: unknown, sourceHref: string, schemas: SchemaRegistry = defaultDataContext.schemas): Promise<readonly STACValidationWarning[]> {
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
    if (!schemas.has(baseSchemaUri)) {
        throw new Error(`STAC component from ${sourceHref} uses unsupported STAC version ${stacVersion}`);
    }

    const extensions = await resolveDeclaredExtensions(data, schemas);
    let validatedExtensionUris = extensions.uris;
    let validator: ValidateFunction;
    try {
        validator = await getValidator(schemas, baseSchemaUri, extensions.uris);
    } catch (error) {
        // A fetched schema that fails to compile must not block the document; validate against core alone.
        extensions.warnings.push({ path: '/stac_extensions', message: `extension schemas could not be compiled (${error instanceof Error ? error.message : String(error)}); validated against STAC core only` });
        validatedExtensionUris = [];
        validator = await getValidator(schemas, baseSchemaUri, []);
    }
    if (!validator(data)) {
        // Only STAC core decides whether a document is structurally unusable; extension schemas report
        // `required` from inside their anyOf/oneOf placement branches and those are mere warnings.
        const base = await getValidator(schemas, baseSchemaUri, []);
        const baseErrors = base(data) ? [] : base.errors ?? [];
        const fatalErrors = baseErrors.filter((error) => error.keyword === 'required');

        if (fatalErrors.length > 0) {
            throw new Error(`STAC component from ${sourceHref} failed schema validation: ${formatValidationErrors(fatalErrors)}`);
        }

        const extensionWarnings = await Promise.all(validatedExtensionUris.map(async uri => {
            const extensionValidator = await getValidator(schemas, uri, []);
            return extensionValidator(data) ? [] : toValidationWarnings(extensionValidator.errors ?? [], data as STACDocument, schemas, uri);
        }));
        return [...toValidationWarnings(baseErrors, data as STACDocument, schemas), ...extensionWarnings.flat(), ...extensions.warnings, ...getHrefWarnings(data, sourceHref)];
    }

    return [...extensions.warnings, ...getHrefWarnings(data, sourceHref)];
}

import type { ErrorObject, ValidateFunction } from 'ajv';

import { getComponentSchemaUri, isRegisteredSchemaUri } from './schema-registry.js';
import { getAjv } from './validator.js';
import { isRecord, resolveSTACHref } from './document-fields.js';
import type { STACComponentType } from './types.js';

type STACDocument = Record<string, unknown> & {
    stac_extensions?: unknown;
    stac_version: string;
    type: STACComponentType;
};

const validatorCache = new Map<string, ValidateFunction>();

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

function getKnownExtensionSchemaUris(data: Record<string, unknown>): string[] {
    if (!Array.isArray(data.stac_extensions)) {
        return [];
    }

    return data.stac_extensions.filter(
        (extensionUri): extensionUri is string => typeof extensionUri === 'string' && isRegisteredSchemaUri(extensionUri),
    );
}

function getValidator(baseSchemaUri: string, extensionSchemaUris: readonly string[]): ValidateFunction {
    const extensions = [...new Set(extensionSchemaUris)].sort();
    const cacheKey = [baseSchemaUri, ...extensions].join('\n');
    const cached = validatorCache.get(cacheKey);

    if (cached) {
        return cached;
    }

    const ajv = getAjv();
    if (extensions.length === 0) {
        const validator = ajv.getSchema(baseSchemaUri);
        if (!validator) {
            throw new Error(`Missing AJV schema registration for ${baseSchemaUri}`);
        }

        validatorCache.set(cacheKey, validator);
        return validator;
    }

    const validator = ajv.compile({
        $id: `urn:observatory:stac-validation:${validatorCache.size + 1}`,
        allOf: [
            { $ref: baseSchemaUri },
            ...extensions.map((uri) => ({ $ref: uri })),
        ],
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

export function validateLoadedSTACDocument(data: unknown, sourceHref: string): readonly STACValidationWarning[] {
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

    const validator = getValidator(baseSchemaUri, getKnownExtensionSchemaUris(data));
    if (!validator(data)) {
        const fatalErrors = (validator.errors ?? []).filter((error) => error.keyword === 'required');

        if (fatalErrors.length > 0) {
            throw new Error(`STAC component from ${sourceHref} failed schema validation: ${formatValidationErrors(fatalErrors)}`);
        }

        return [...toValidationWarnings(validator.errors), ...getHrefWarnings(data, sourceHref)];
    }

    return getHrefWarnings(data, sourceHref);
}

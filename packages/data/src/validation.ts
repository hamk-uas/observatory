import type { ErrorObject, ValidateFunction } from 'ajv';

import { ajv, getComponentSchemaUri, isRegisteredSchemaUri } from './schema-registry.js';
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
    const cacheKey = [baseSchemaUri, ...extensionSchemaUris].join('\n');
    const cached = validatorCache.get(cacheKey);

    if (cached) {
        return cached;
    }

    if (extensionSchemaUris.length === 0) {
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
            ...extensionSchemaUris.map((uri) => ({ $ref: uri })),
        ],
    });
    validatorCache.set(cacheKey, validator);
    return validator;
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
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

        return toValidationWarnings(validator.errors);
    }

    return [];
}

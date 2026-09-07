import Ajv, { type ErrorObject, type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import addFormatsDraft2019 from 'ajv-formats-draft2019';

import { stacSchemaEntries, stacSchemaIds } from './schemas.js';
import type { STACComponentType } from './types.js';

type STACDocument = Record<string, unknown> & {
    stac_extensions?: unknown;
    stac_version: string;
    type: STACComponentType;
};

const ajv = new Ajv({
    allErrors: true,
    strict: false,
});
addFormats(ajv);
addFormatsDraft2019(ajv);

for (const { schema, uri } of stacSchemaEntries) {
    ajv.addSchema(schema, uri);
}

const validatorCache = new Map<string, ValidateFunction>();

function formatValidationErrors(errors: ErrorObject[] | null | undefined): string {
    return (errors ?? [])
        .map((error) => {
            const path = error.instancePath || '/';
            return `${path} ${error.message ?? 'is invalid'}`;
        })
        .join('; ');
}

function getBaseSchemaUri(type: STACComponentType, stacVersion: string): string {
    const versionRoot = `https://schemas.stacspec.org/v${stacVersion}`;

    switch (type) {
        case 'Catalog':
            return `${versionRoot}/catalog-spec/json-schema/catalog.json`;
        case 'Collection':
            return `${versionRoot}/collection-spec/json-schema/collection.json`;
        case 'Feature':
            return `${versionRoot}/item-spec/json-schema/item.json`;
    }
}

function getKnownExtensionSchemaUris(data: Record<string, unknown>): string[] {
    if (!Array.isArray(data.stac_extensions)) {
        return [];
    }

    return data.stac_extensions.filter(
        (extensionUri): extensionUri is string => typeof extensionUri === 'string' && stacSchemaIds.has(extensionUri),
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

export function validateLoadedSTACDocument(data: unknown, sourceHref: string): asserts data is STACDocument {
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

    const baseSchemaUri = getBaseSchemaUri(type, stacVersion);
    if (!stacSchemaIds.has(baseSchemaUri)) {
        throw new Error(`STAC component from ${sourceHref} uses unsupported STAC version ${stacVersion}`);
    }

    const validator = getValidator(baseSchemaUri, getKnownExtensionSchemaUris(data));
    if (!validator(data)) {
        throw new Error(`STAC component from ${sourceHref} failed schema validation: ${formatValidationErrors(validator.errors)}`);
    }
}

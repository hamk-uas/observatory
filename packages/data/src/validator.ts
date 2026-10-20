import Ajv, { type AnySchemaObject } from 'ajv';
import addFormats from 'ajv-formats';
import addFormatsDraft2019 from 'ajv-formats-draft2019';
import { stacSchemaEntries } from './schemas.js';

/** A validator with the vendored schemas; `loadSchema` resolves nested `$ref`s of fetched schemas (through the allowlist). */
export function createAjv(loadSchema: (uri: string) => Promise<unknown>): Ajv {
    const ajv = new Ajv({
        allErrors: true,
        strict: false,
        loadSchema: (uri) => loadSchema(uri) as Promise<AnySchemaObject>,
    });
    addFormats(ajv);
    addFormatsDraft2019(ajv);
    for (const { schema, uri } of stacSchemaEntries) ajv.addSchema(schema, uri);
    return ajv;
}

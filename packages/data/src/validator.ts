import Ajv, { type AnySchemaObject } from 'ajv';
import addFormats from 'ajv-formats';
import addFormatsDraft2019 from 'ajv-formats-draft2019';
import { loadSchemaDocument } from './schema-registry.js';
import { stacSchemaEntries } from './schemas.js';

let instance: Ajv | undefined;

export function getAjv(): Ajv {
    if (!instance) {
        instance = new Ajv({
            allErrors: true,
            strict: false,
            // Nested `$ref`s of fetched extension schemas go through the same allowlisted loader.
            loadSchema: (uri) => loadSchemaDocument(uri) as Promise<AnySchemaObject>,
        });
        addFormats(instance);
        addFormatsDraft2019(instance);
        for (const { schema, uri } of stacSchemaEntries) instance.addSchema(schema, uri);
    }
    return instance;
}
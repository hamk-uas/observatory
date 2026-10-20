import type Ajv from 'ajv';
import type { ErrorObject } from 'ajv';
import { isRecord } from './document-fields.js';
import type { STACValidationWarning } from './validation.js';
import { collapseValueListErrors } from './value-lists.js';

function pointer(key: string): string {
    return key.replaceAll('~', '~0').replaceAll('/', '~1');
}

function checkDefinition(ajv: Ajv, uri: string, definition: string, value: unknown): ErrorObject[] {
    const validator = ajv.getSchema(`${uri}#/definitions/${definition}`);
    if (!validator) throw new Error(`Missing Datacube definition: ${definition}`);
    return validator(value) ? [] : [...validator.errors ?? []];
}

function describeErrors(rawErrors: ErrorObject[], basePath: string): STACValidationWarning[] {
    const errors = collapseValueListErrors(rawErrors);
    const alternatives = errors.filter(error => error.keyword === 'anyOf' || error.keyword === 'oneOf');
    const warnings = errors.flatMap((error): STACValidationWarning[] => {
        if (alternatives.some(other => other !== error
            && (error.schemaPath.startsWith(`${other.schemaPath}/`)
                || (other.instancePath.endsWith('/reference_system')
                    && ((error.instancePath === other.instancePath && errors.indexOf(error) < errors.indexOf(other))
                        || error.instancePath.startsWith(`${other.instancePath}/`)))))) return [];
        let path = `${basePath}${error.instancePath}`;
        let message: string;
        switch (error.keyword) {
            case 'required':
                path += `/${pointer(error.params.missingProperty)}`;
                message = `Datacube requires the field "${error.params.missingProperty}" here.`;
                break;
            case 'type':
                message = `Datacube expects ${Array.isArray(error.params.type) ? error.params.type.join(' or ') : error.params.type} here.`;
                break;
            case 'enum':
                message = `Datacube allows these values here: ${error.params.allowedValues.map((value: unknown) => JSON.stringify(value)).join(', ')}.`;
                break;
            case 'const':
                message = `Datacube requires ${JSON.stringify(error.params.allowedValue)} here.`;
                break;
            case 'additionalProperties':
                path += `/${pointer(error.params.additionalProperty)}`;
                message = `The declared Datacube release does not define "${error.params.additionalProperty}" here. Check the spelling and extension version.`;
                break;
            case 'not':
                if (error.instancePath === '') {
                    path += '/axis';
                    message = 'Temporal and additional Datacube dimensions must not have an "axis" field; use it only for spatial dimensions.';
                } else {
                    message = 'This value is excluded by the declared Datacube dimension definition.';
                }
                break;
            case 'anyOf':
            case 'oneOf':
                message = error.instancePath.endsWith('/reference_system')
                    ? 'Use WKT2 text, a non-negative integer EPSG code, or a valid PROJJSON object for this spatial reference system.'
                    : error.instancePath.endsWith('/bbox')
                        ? 'A Datacube bounding box must contain exactly 4 or 6 numbers.'
                        : error.instancePath === ''
                            ? 'This Datacube dimension requires "type" and either "extent" or "values" (and "axis" for a spatial dimension).'
                            : 'This Datacube value does not match an allowed form. Check its value type and structure against the declared extension.';
                break;
            default:
                message = `Datacube value ${error.message ?? 'does not satisfy the declared schema'}.`;
        }
        return [{ path: path || '/', message }];
    });
    return warnings;
}

function dimensionWarnings(ajv: Ajv, uri: string, dimensions: Record<string, unknown>, basePath: string): STACValidationWarning[] {
    const definitions = ['vector_dimension', 'horizontal_spatial_dimension', 'vertical_spatial_dimension', 'temporal_dimension', 'additional_dimension'];
    return Object.entries(dimensions).flatMap(([name, dimension]) => {
        if (definitions.some(definition => checkDefinition(ajv, uri, definition, dimension).length === 0)) return [];
        const path = `${basePath}/${pointer(name)}`;
        if (!isRecord(dimension)) return [{ path, message: 'Each Datacube dimension must be an object.' }];
        if (dimension.type === 'spatial' && !['x', 'y', 'z'].includes(String(dimension.axis))) {
            return [{ path: `${path}/axis`, message: 'A spatial Datacube dimension needs "axis": "x", "y", or "z".' }];
        }
        const definition = dimension.type === 'spatial'
            ? dimension.axis === 'z' ? 'vertical_spatial_dimension' : 'horizontal_spatial_dimension'
            : dimension.type === 'geometry' ? 'vector_dimension'
                : dimension.type === 'temporal' && Array.isArray(dimension.extent)
                    && (dimension.extent.some(value => typeof value === 'string') || dimension.extent.every(value => value === null))
                    ? 'temporal_dimension' : 'additional_dimension';
        return describeErrors(checkDefinition(ajv, uri, definition, dimension), path);
    });
}

/** Explains a failed Datacube placement union without changing the published schema's pass/fail result. */
export function getDatacubeDiagnostics(data: Record<string, unknown>, uri: string, ajv: Ajv): readonly STACValidationWarning[] | undefined {
    uri = uri.replace(/#$/, '');
    if (!/^https:\/\/stac-extensions\.github\.io\/datacube\/v2\.[23]\.0\/schema\.json$/.test(uri)) return undefined;
    const declarationIndex = Array.isArray(data.stac_extensions)
        ? data.stac_extensions.findIndex(value => typeof value === 'string' && value.replace(/#$/, '') === uri) : 0;
    const declarationPath = `/stac_extensions/${Math.max(0, declarationIndex)}`;
    if (data.type !== 'Feature' && data.type !== 'Collection') {
        return [{ path: declarationPath, message: 'Datacube applies to Items and Collections, not Catalogs. Remove this declaration from the Catalog and describe the data on its Items or Collections.' }];
    }
    const scopes: { value: Record<string, unknown>; path: string; partial: boolean }[] = [];
    const addScope = (value: unknown, path: string, partial = false) => {
        if (isRecord(value) && Object.keys(value).some(key => key.startsWith('cube:'))) scopes.push({ value, path, partial });
    };
    if (data.type === 'Collection') addScope(data, '');
    else addScope(data.properties, '/properties');
    for (const key of data.type === 'Collection' ? ['assets', 'item_assets'] : ['assets']) {
        const assets = data[key];
        if (isRecord(assets)) {
            for (const [name, asset] of Object.entries(assets)) addScope(asset, `/${key}/${pointer(name)}`, key === 'item_assets');
        }
    }
    const warnings: STACValidationWarning[] = [];
    for (const { value, path, partial } of scopes) {
        if (!partial && value['cube:dimensions'] === undefined) {
            warnings.push({ path: `${path}/cube:dimensions`, message: 'Datacube metadata at this location requires "cube:dimensions". Describe the dimensions here, or use another supported placement for the Datacube metadata.' });
        }
        if (partial && value['cube:dimensions'] === undefined && value['cube:variables'] === undefined) {
            warnings.push({ path, message: 'A Datacube Item Asset Definition must include "cube:dimensions" or "cube:variables".' });
        }
        const dimensions = value['cube:dimensions'];
        const variables = value['cube:variables'];
        const errors = checkDefinition(ajv, uri, 'fields', value).filter(error =>
            !(isRecord(dimensions) && (error.instancePath === '/cube:dimensions' || error.instancePath.startsWith('/cube:dimensions/')))
            && !(Array.isArray(variables) && error.instancePath === '/cube:variables'));
        warnings.push(...describeErrors(errors, path));
        if (isRecord(dimensions)) warnings.push(...dimensionWarnings(ajv, uri, dimensions, `${path}/cube:dimensions`));
        if (Array.isArray(variables)) warnings.push({ path: `${path}/cube:variables`, message: 'Datacube variables must be an object keyed by variable name, not an array. Preserve each variable\'s metadata and include its dimensions.' });
    }
    if (!warnings.length) {
        warnings.push({ path: declarationPath, message: data.type === 'Collection'
            ? 'Datacube is declared, but no supported placement satisfies its schema. Use valid Datacube metadata at Collection level, in at least one asset or Item Asset Definition, or in Collection summaries. These are alternatives, not requirements to add every container.'
            : 'Datacube is declared, but neither Item properties nor any asset contains valid Datacube metadata. Provide "cube:dimensions" and any optional "cube:variables" in at least one of those locations.' });
    }
    return [...new Map(warnings.map(warning => [JSON.stringify(warning), warning])).values()];
}
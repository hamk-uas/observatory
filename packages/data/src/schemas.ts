/* This file is generated from vendored schema copies. */

import schema0 from './schemas/geojson/Feature.json';
import schema1 from './schemas/geojson/Geometry.json';
import schema2 from './schemas/observatory/schema.json';
import schema3 from './schemas/proj/v0.7/projjson.schema.json';
import schema4 from './schemas/stac-extensions/attribution/v0.1.0/schema.json';
import schema5 from './schemas/stac-extensions/cf/v1.0.0/schema.json';
import schema6 from './schemas/stac-extensions/classification/v2.0.0/schema.json';
import schema7 from './schemas/stac-extensions/datacube/v2.3.0/schema.json';
import schema8 from './schemas/stac-extensions/eo/v2.0.0/schema.json';
import schema9 from './schemas/stac-extensions/file/v2.1.0/schema.json';
import schema10 from './schemas/stac-extensions/grid/v1.1.0/schema.json';
import schema11 from './schemas/stac-extensions/language/v1.0.0/schema.json';
import schema12 from './schemas/stac-extensions/mgrs/v1.0.0/schema.json';
import schema13 from './schemas/stac-extensions/processing/v1.2.0/schema.json';
import schema14 from './schemas/stac-extensions/product/v1.0.0/schema.json';
import schema15 from './schemas/stac-extensions/projection/v2.0.0/schema.json';
import schema16 from './schemas/stac-extensions/raster/v2.0.0/schema.json';
import schema17 from './schemas/stac-extensions/sat/v1.2.0/schema.json';
import schema18 from './schemas/stac-extensions/scientific/v1.0.0/schema.json';
import schema19 from './schemas/stac-extensions/table/v1.2.0/schema.json';
import schema20 from './schemas/stac-extensions/table/v1.3.0/schema.json';
import schema21 from './schemas/stac-extensions/timestamps/v1.1.0/schema.json';
import schema22 from './schemas/stac-extensions/version/v1.2.0/schema.json';
import schema23 from './schemas/stac-extensions/view/v1.1.0/schema.json';
import schema24 from './schemas/stac-extensions/zarr/v1.1.0/schema.json';
import schema25 from './schemas/stacspec/v1.0.0/catalog-spec/json-schema/catalog.json';
import schema26 from './schemas/stacspec/v1.0.0/collection-spec/json-schema/collection.json';
import schema27 from './schemas/stacspec/v1.0.0/item-spec/json-schema/basics.json';
import schema28 from './schemas/stacspec/v1.0.0/item-spec/json-schema/datetime.json';
import schema29 from './schemas/stacspec/v1.0.0/item-spec/json-schema/instrument.json';
import schema30 from './schemas/stacspec/v1.0.0/item-spec/json-schema/item.json';
import schema31 from './schemas/stacspec/v1.0.0/item-spec/json-schema/licensing.json';
import schema32 from './schemas/stacspec/v1.0.0/item-spec/json-schema/provider.json';
import schema33 from './schemas/stacspec/v1.1.0/catalog-spec/json-schema/catalog.json';
import schema34 from './schemas/stacspec/v1.1.0/collection-spec/json-schema/collection.json';
import schema35 from './schemas/stacspec/v1.1.0/item-spec/json-schema/bands.json';
import schema36 from './schemas/stacspec/v1.1.0/item-spec/json-schema/basics.json';
import schema37 from './schemas/stacspec/v1.1.0/item-spec/json-schema/common.json';
import schema38 from './schemas/stacspec/v1.1.0/item-spec/json-schema/data-values.json';
import schema39 from './schemas/stacspec/v1.1.0/item-spec/json-schema/datetime.json';
import schema40 from './schemas/stacspec/v1.1.0/item-spec/json-schema/instrument.json';
import schema41 from './schemas/stacspec/v1.1.0/item-spec/json-schema/item.json';
import schema42 from './schemas/stacspec/v1.1.0/item-spec/json-schema/licensing.json';
import schema43 from './schemas/stacspec/v1.1.0/item-spec/json-schema/provider.json';

type STACSchemaDocument = { $id: string };

const stacSchemaDocumentsList = [
    schema0,
    schema1,
    schema2,
    schema3,
    schema4,
    schema5,
    schema6,
    schema7,
    schema8,
    schema9,
    schema10,
    schema11,
    schema12,
    schema13,
    schema14,
    schema15,
    schema16,
    schema17,
    schema18,
    schema19,
    schema20,
    schema21,
    schema22,
    schema23,
    schema24,
    schema25,
    schema26,
    schema27,
    schema28,
    schema29,
    schema30,
    schema31,
    schema32,
    schema33,
    schema34,
    schema35,
    schema36,
    schema37,
    schema38,
    schema39,
    schema40,
    schema41,
    schema42,
    schema43,
] as const satisfies readonly STACSchemaDocument[];

export const stacSchemaDocuments = stacSchemaDocumentsList;

// stac-extensions schemas declare `$id` with a trailing empty fragment (`...schema.json#`),
// while documents reference them without it in `stac_extensions`.
const normalizeSchemaUri = (id: string): string => id.replace(/#$/, '');

export const stacSchemaEntries = stacSchemaDocumentsList.map((schema) => ({
    schema,
    uri: normalizeSchemaUri(schema.$id),
}));

export const stacSchemaIds = new Set<string>(
    stacSchemaEntries.map((entry) => entry.uri),
);

/* This file is generated from vendored schema copies. */

import schema0 from './schemas/geojson/Feature.json';
import schema1 from './schemas/geojson/Geometry.json';
import schema2 from './schemas/stacspec/v1.0.0/catalog-spec/json-schema/catalog.json';
import schema3 from './schemas/stacspec/v1.0.0/collection-spec/json-schema/collection.json';
import schema4 from './schemas/stacspec/v1.0.0/item-spec/json-schema/basics.json';
import schema5 from './schemas/stacspec/v1.0.0/item-spec/json-schema/datetime.json';
import schema6 from './schemas/stacspec/v1.0.0/item-spec/json-schema/instrument.json';
import schema7 from './schemas/stacspec/v1.0.0/item-spec/json-schema/item.json';
import schema8 from './schemas/stacspec/v1.0.0/item-spec/json-schema/licensing.json';
import schema9 from './schemas/stacspec/v1.0.0/item-spec/json-schema/provider.json';
import schema10 from './schemas/stacspec/v1.0.0-beta.2/catalog-spec/json-schema/catalog.json';
import schema11 from './schemas/stacspec/v1.0.0-beta.2/collection-spec/json-schema/collection.json';
import schema12 from './schemas/stacspec/v1.0.0-beta.2/extensions/checksum/json-schema/schema.json';
import schema13 from './schemas/stacspec/v1.0.0-beta.2/extensions/collection-assets/json-schema/schema.json';
import schema14 from './schemas/stacspec/v1.0.0-beta.2/extensions/datacube/json-schema/schema.json';
import schema15 from './schemas/stacspec/v1.0.0-beta.2/extensions/eo/json-schema/schema.json';
import schema16 from './schemas/stacspec/v1.0.0-beta.2/extensions/item-assets/json-schema/schema.json';
import schema17 from './schemas/stacspec/v1.0.0-beta.2/extensions/label/json-schema/schema.json';
import schema18 from './schemas/stacspec/v1.0.0-beta.2/extensions/pointcloud/json-schema/schema.json';
import schema19 from './schemas/stacspec/v1.0.0-beta.2/extensions/projection/json-schema/schema.json';
import schema20 from './schemas/stacspec/v1.0.0-beta.2/extensions/sar/json-schema/schema.json';
import schema21 from './schemas/stacspec/v1.0.0-beta.2/extensions/sat/json-schema/schema.json';
import schema22 from './schemas/stacspec/v1.0.0-beta.2/extensions/scientific/json-schema/schema.json';
import schema23 from './schemas/stacspec/v1.0.0-beta.2/extensions/single-file-stac/json-schema/schema.json';
import schema24 from './schemas/stacspec/v1.0.0-beta.2/extensions/tiled-assets/json-schema/schema.json';
import schema25 from './schemas/stacspec/v1.0.0-beta.2/extensions/timestamps/json-schema/schema.json';
import schema26 from './schemas/stacspec/v1.0.0-beta.2/extensions/version/json-schema/schema.json';
import schema27 from './schemas/stacspec/v1.0.0-beta.2/extensions/view/json-schema/schema.json';
import schema28 from './schemas/stacspec/v1.0.0-beta.2/item-spec/json-schema/basics.json';
import schema29 from './schemas/stacspec/v1.0.0-beta.2/item-spec/json-schema/datetime.json';
import schema30 from './schemas/stacspec/v1.0.0-beta.2/item-spec/json-schema/instrument.json';
import schema31 from './schemas/stacspec/v1.0.0-beta.2/item-spec/json-schema/item.json';
import schema32 from './schemas/stacspec/v1.0.0-beta.2/item-spec/json-schema/licensing.json';
import schema33 from './schemas/stacspec/v1.0.0-beta.2/item-spec/json-schema/provider.json';
import schema34 from './schemas/stacspec/v1.0.0-rc.1/catalog-spec/json-schema/catalog.json';
import schema35 from './schemas/stacspec/v1.0.0-rc.1/catalog-spec/json-schema/catalog-core.json';
import schema36 from './schemas/stacspec/v1.0.0-rc.1/collection-spec/json-schema/collection.json';
import schema37 from './schemas/stacspec/v1.0.0-rc.1/extensions/eo/json-schema/schema.json';
import schema38 from './schemas/stacspec/v1.0.0-rc.1/extensions/projection/json-schema/schema.json';
import schema39 from './schemas/stacspec/v1.0.0-rc.1/extensions/scientific/json-schema/schema.json';
import schema40 from './schemas/stacspec/v1.0.0-rc.1/extensions/view/json-schema/schema.json';
import schema41 from './schemas/stacspec/v1.0.0-rc.1/item-spec/json-schema/basics.json';
import schema42 from './schemas/stacspec/v1.0.0-rc.1/item-spec/json-schema/datetime.json';
import schema43 from './schemas/stacspec/v1.0.0-rc.1/item-spec/json-schema/instrument.json';
import schema44 from './schemas/stacspec/v1.0.0-rc.1/item-spec/json-schema/item.json';
import schema45 from './schemas/stacspec/v1.0.0-rc.1/item-spec/json-schema/licensing.json';
import schema46 from './schemas/stacspec/v1.0.0-rc.1/item-spec/json-schema/provider.json';
import schema47 from './schemas/stacspec/v1.0.0-rc.2/catalog-spec/json-schema/catalog.json';
import schema48 from './schemas/stacspec/v1.0.0-rc.2/catalog-spec/json-schema/catalog-core.json';
import schema49 from './schemas/stacspec/v1.0.0-rc.2/collection-spec/json-schema/collection.json';
import schema50 from './schemas/stacspec/v1.0.0-rc.2/item-spec/json-schema/basics.json';
import schema51 from './schemas/stacspec/v1.0.0-rc.2/item-spec/json-schema/datetime.json';
import schema52 from './schemas/stacspec/v1.0.0-rc.2/item-spec/json-schema/instrument.json';
import schema53 from './schemas/stacspec/v1.0.0-rc.2/item-spec/json-schema/item.json';
import schema54 from './schemas/stacspec/v1.0.0-rc.2/item-spec/json-schema/licensing.json';
import schema55 from './schemas/stacspec/v1.0.0-rc.2/item-spec/json-schema/provider.json';
import schema56 from './schemas/stacspec/v1.0.0-rc.3/catalog-spec/json-schema/catalog.json';
import schema57 from './schemas/stacspec/v1.0.0-rc.3/catalog-spec/json-schema/catalog-core.json';
import schema58 from './schemas/stacspec/v1.0.0-rc.3/collection-spec/json-schema/collection.json';
import schema59 from './schemas/stacspec/v1.0.0-rc.3/item-spec/json-schema/basics.json';
import schema60 from './schemas/stacspec/v1.0.0-rc.3/item-spec/json-schema/datetime.json';
import schema61 from './schemas/stacspec/v1.0.0-rc.3/item-spec/json-schema/instrument.json';
import schema62 from './schemas/stacspec/v1.0.0-rc.3/item-spec/json-schema/item.json';
import schema63 from './schemas/stacspec/v1.0.0-rc.3/item-spec/json-schema/licensing.json';
import schema64 from './schemas/stacspec/v1.0.0-rc.3/item-spec/json-schema/provider.json';
import schema65 from './schemas/stacspec/v1.0.0-rc.4/catalog-spec/json-schema/catalog.json';
import schema66 from './schemas/stacspec/v1.0.0-rc.4/collection-spec/json-schema/collection.json';
import schema67 from './schemas/stacspec/v1.0.0-rc.4/item-spec/json-schema/basics.json';
import schema68 from './schemas/stacspec/v1.0.0-rc.4/item-spec/json-schema/datetime.json';
import schema69 from './schemas/stacspec/v1.0.0-rc.4/item-spec/json-schema/instrument.json';
import schema70 from './schemas/stacspec/v1.0.0-rc.4/item-spec/json-schema/item.json';
import schema71 from './schemas/stacspec/v1.0.0-rc.4/item-spec/json-schema/licensing.json';
import schema72 from './schemas/stacspec/v1.0.0-rc.4/item-spec/json-schema/provider.json';
import schema73 from './schemas/stacspec/v1.1.0/catalog-spec/json-schema/catalog.json';
import schema74 from './schemas/stacspec/v1.1.0/collection-spec/json-schema/collection.json';
import schema75 from './schemas/stacspec/v1.1.0/item-spec/json-schema/bands.json';
import schema76 from './schemas/stacspec/v1.1.0/item-spec/json-schema/basics.json';
import schema77 from './schemas/stacspec/v1.1.0/item-spec/json-schema/common.json';
import schema78 from './schemas/stacspec/v1.1.0/item-spec/json-schema/data-values.json';
import schema79 from './schemas/stacspec/v1.1.0/item-spec/json-schema/datetime.json';
import schema80 from './schemas/stacspec/v1.1.0/item-spec/json-schema/instrument.json';
import schema81 from './schemas/stacspec/v1.1.0/item-spec/json-schema/item.json';
import schema82 from './schemas/stacspec/v1.1.0/item-spec/json-schema/licensing.json';
import schema83 from './schemas/stacspec/v1.1.0/item-spec/json-schema/provider.json';
import schema84 from './schemas/stacspec/v1.1.0-beta.1/catalog-spec/json-schema/catalog.json';
import schema85 from './schemas/stacspec/v1.1.0-beta.1/collection-spec/json-schema/collection.json';
import schema86 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/bands.json';
import schema87 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/basics.json';
import schema88 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/common.json';
import schema89 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/data-values.json';
import schema90 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/datetime.json';
import schema91 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/instrument.json';
import schema92 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/item.json';
import schema93 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/licensing.json';
import schema94 from './schemas/stacspec/v1.1.0-beta.1/item-spec/json-schema/provider.json';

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
    schema44,
    schema45,
    schema46,
    schema47,
    schema48,
    schema49,
    schema50,
    schema51,
    schema52,
    schema53,
    schema54,
    schema55,
    schema56,
    schema57,
    schema58,
    schema59,
    schema60,
    schema61,
    schema62,
    schema63,
    schema64,
    schema65,
    schema66,
    schema67,
    schema68,
    schema69,
    schema70,
    schema71,
    schema72,
    schema73,
    schema74,
    schema75,
    schema76,
    schema77,
    schema78,
    schema79,
    schema80,
    schema81,
    schema82,
    schema83,
    schema84,
    schema85,
    schema86,
    schema87,
    schema88,
    schema89,
    schema90,
    schema91,
    schema92,
    schema93,
    schema94,
] as const satisfies readonly STACSchemaDocument[];

export const stacSchemaDocuments = stacSchemaDocumentsList;

export const stacSchemaEntries = stacSchemaDocumentsList.map((schema) => ({
    schema,
    uri: schema.$id,
}));

export const stacSchemaIds = new Set<string>(
    stacSchemaDocumentsList.map((schema) => schema.$id),
);

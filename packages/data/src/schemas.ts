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

export const stacSchemaEntries = [
    { schema: schema0, uri: 'https://geojson.org/schema/Feature.json' },
    { schema: schema1, uri: 'https://geojson.org/schema/Geometry.json' },
    { schema: schema2, uri: 'https://schemas.stacspec.org/v1.0.0/catalog-spec/json-schema/catalog.json' },
    { schema: schema3, uri: 'https://schemas.stacspec.org/v1.0.0/collection-spec/json-schema/collection.json' },
    { schema: schema4, uri: 'https://schemas.stacspec.org/v1.0.0/item-spec/json-schema/basics.json' },
    { schema: schema5, uri: 'https://schemas.stacspec.org/v1.0.0/item-spec/json-schema/datetime.json' },
    { schema: schema6, uri: 'https://schemas.stacspec.org/v1.0.0/item-spec/json-schema/instrument.json' },
    { schema: schema7, uri: 'https://schemas.stacspec.org/v1.0.0/item-spec/json-schema/item.json' },
    { schema: schema8, uri: 'https://schemas.stacspec.org/v1.0.0/item-spec/json-schema/licensing.json' },
    { schema: schema9, uri: 'https://schemas.stacspec.org/v1.0.0/item-spec/json-schema/provider.json' },
    { schema: schema10, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/catalog-spec/json-schema/catalog.json' },
    { schema: schema11, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/collection-spec/json-schema/collection.json' },
    { schema: schema12, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/checksum/json-schema/schema.json' },
    { schema: schema13, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/collection-assets/json-schema/schema.json' },
    { schema: schema14, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/datacube/json-schema/schema.json' },
    { schema: schema15, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/eo/json-schema/schema.json' },
    { schema: schema16, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/item-assets/json-schema/schema.json' },
    { schema: schema17, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/label/json-schema/schema.json' },
    { schema: schema18, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/pointcloud/json-schema/schema.json' },
    { schema: schema19, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/projection/json-schema/schema.json' },
    { schema: schema20, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/sar/json-schema/schema.json' },
    { schema: schema21, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/sat/json-schema/schema.json' },
    { schema: schema22, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/scientific/json-schema/schema.json' },
    { schema: schema23, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/single-file-stac/json-schema/schema.json' },
    { schema: schema24, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/tiled-assets/json-schema/schema.json' },
    { schema: schema25, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/timestamps/json-schema/schema.json' },
    { schema: schema26, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/version/json-schema/schema.json' },
    { schema: schema27, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/extensions/view/json-schema/schema.json' },
    { schema: schema28, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/item-spec/json-schema/basics.json' },
    { schema: schema29, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/item-spec/json-schema/datetime.json' },
    { schema: schema30, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/item-spec/json-schema/instrument.json' },
    { schema: schema31, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/item-spec/json-schema/item.json' },
    { schema: schema32, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/item-spec/json-schema/licensing.json' },
    { schema: schema33, uri: 'https://schemas.stacspec.org/v1.0.0-beta.2/item-spec/json-schema/provider.json' },
    { schema: schema34, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/catalog-spec/json-schema/catalog.json' },
    { schema: schema35, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/catalog-spec/json-schema/catalog-core.json' },
    { schema: schema36, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/collection-spec/json-schema/collection.json' },
    { schema: schema37, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/extensions/eo/json-schema/schema.json' },
    { schema: schema38, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/extensions/projection/json-schema/schema.json' },
    { schema: schema39, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/extensions/scientific/json-schema/schema.json' },
    { schema: schema40, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/extensions/view/json-schema/schema.json' },
    { schema: schema41, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/item-spec/json-schema/basics.json' },
    { schema: schema42, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/item-spec/json-schema/datetime.json' },
    { schema: schema43, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/item-spec/json-schema/instrument.json' },
    { schema: schema44, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/item-spec/json-schema/item.json' },
    { schema: schema45, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/item-spec/json-schema/licensing.json' },
    { schema: schema46, uri: 'https://schemas.stacspec.org/v1.0.0-rc.1/item-spec/json-schema/provider.json' },
    { schema: schema47, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/catalog-spec/json-schema/catalog.json' },
    { schema: schema48, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/catalog-spec/json-schema/catalog-core.json' },
    { schema: schema49, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/collection-spec/json-schema/collection.json' },
    { schema: schema50, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/item-spec/json-schema/basics.json' },
    { schema: schema51, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/item-spec/json-schema/datetime.json' },
    { schema: schema52, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/item-spec/json-schema/instrument.json' },
    { schema: schema53, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/item-spec/json-schema/item.json' },
    { schema: schema54, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/item-spec/json-schema/licensing.json' },
    { schema: schema55, uri: 'https://schemas.stacspec.org/v1.0.0-rc.2/item-spec/json-schema/provider.json' },
    { schema: schema56, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/catalog-spec/json-schema/catalog.json' },
    { schema: schema57, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/catalog-spec/json-schema/catalog-core.json' },
    { schema: schema58, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/collection-spec/json-schema/collection.json' },
    { schema: schema59, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/item-spec/json-schema/basics.json' },
    { schema: schema60, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/item-spec/json-schema/datetime.json' },
    { schema: schema61, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/item-spec/json-schema/instrument.json' },
    { schema: schema62, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/item-spec/json-schema/item.json' },
    { schema: schema63, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/item-spec/json-schema/licensing.json' },
    { schema: schema64, uri: 'https://schemas.stacspec.org/v1.0.0-rc.3/item-spec/json-schema/provider.json' },
    { schema: schema65, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/catalog-spec/json-schema/catalog.json' },
    { schema: schema66, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/collection-spec/json-schema/collection.json' },
    { schema: schema67, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/item-spec/json-schema/basics.json' },
    { schema: schema68, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/item-spec/json-schema/datetime.json' },
    { schema: schema69, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/item-spec/json-schema/instrument.json' },
    { schema: schema70, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/item-spec/json-schema/item.json' },
    { schema: schema71, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/item-spec/json-schema/licensing.json' },
    { schema: schema72, uri: 'https://schemas.stacspec.org/v1.0.0-rc.4/item-spec/json-schema/provider.json' },
    { schema: schema73, uri: 'https://schemas.stacspec.org/v1.1.0/catalog-spec/json-schema/catalog.json' },
    { schema: schema74, uri: 'https://schemas.stacspec.org/v1.1.0/collection-spec/json-schema/collection.json' },
    { schema: schema75, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/bands.json' },
    { schema: schema76, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/basics.json' },
    { schema: schema77, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/common.json' },
    { schema: schema78, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/data-values.json' },
    { schema: schema79, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/datetime.json' },
    { schema: schema80, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/instrument.json' },
    { schema: schema81, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/item.json' },
    { schema: schema82, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/licensing.json' },
    { schema: schema83, uri: 'https://schemas.stacspec.org/v1.1.0/item-spec/json-schema/provider.json' },
    { schema: schema84, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/catalog-spec/json-schema/catalog.json' },
    { schema: schema85, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/collection-spec/json-schema/collection.json' },
    { schema: schema86, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/bands.json' },
    { schema: schema87, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/basics.json' },
    { schema: schema88, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/common.json' },
    { schema: schema89, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/data-values.json' },
    { schema: schema90, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/datetime.json' },
    { schema: schema91, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/instrument.json' },
    { schema: schema92, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/item.json' },
    { schema: schema93, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/licensing.json' },
    { schema: schema94, uri: 'https://schemas.stacspec.org/v1.1.0-beta.1/item-spec/json-schema/provider.json' }
] as const;

export const stacSchemaDocuments = stacSchemaEntries.map(entry => entry.schema);

export const stacSchemaIds = new Set<string>(
    stacSchemaEntries.flatMap(({ schema, uri }) => {
        const schemaIds: string[] = [uri];
        if (typeof schema.$id === 'string') {
            schemaIds.push(schema.$id);
        }
        return schemaIds;
    }),
);

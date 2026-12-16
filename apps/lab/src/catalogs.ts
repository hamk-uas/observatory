import { createDataContext, defaultBuiltinCatalogs, type BuiltinCatalog } from '@observatory/data';

/**
 * Sample catalogs the lab adds to the quick picks: STAC published next to its data by the pipelines in
 * hamk-uas/cards-zarr-optim, each a root Collection of its own that the lab offers without it becoming the lab's root.
 */
export const labCatalogs: readonly BuiltinCatalog[] = [
  {
    name: 'arctic-tropomi-ch4',
    title: 'Arctic TROPOMI CH4 Level 3',
    href: 'https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/stac/collection.json',
    description: 'Daily Sentinel-5P TROPOMI methane (XCH4) over 50–90°N (2018–2026) as lossless Zstandard, single-scale LPCodec and 4-level spatial multiscale LPCodec Zarr v3 stores.',
  },
  {
    name: 'blue-marble',
    title: 'NASA Blue Marble: Next Generation',
    href: 'https://cardsmirror.blob.core.windows.net/blue-marble/stac/collection.json',
    description: 'NASA Blue Marble true-colour mosaic as multiscale Zarr v3 pyramids in EPSG:4326 and ETRS-TM35FIN.',
  },
];

/**
 * The lab's data context: the built-in catalogs and its samples as quick picks, and schemas of any STAC extension or Zarr
 * convention a catalog declares, wherever they are published.
 */
export const labDataContext = createDataContext({ schemaHosts: 'any', catalogs: [...defaultBuiltinCatalogs, ...labCatalogs] });

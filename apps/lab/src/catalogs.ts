import { registerBuiltinCatalog, type BuiltinCatalog } from '@observatory/data';

/**
 * Sample catalogs the lab adds to the quick picks: STAC published next to its data by the pipelines in
 * hamk-uas/cards-zarr-optim, each a root Collection of its own that the lab registers without becoming its root.
 */
export const labCatalogs: readonly BuiltinCatalog[] = [
  {
    name: 'arctic-tropomi-ch4',
    title: 'Arctic TROPOMI CH4 Level 3',
    href: 'https://cardsmirror.blob.core.windows.net/arctic-tropomi-ch4-l3/stac/collection.json',
    description: 'Daily Sentinel-5P TROPOMI methane (XCH4) over 50–90°N as a self-describing Zarr v3 store, following the Observatory STAC and Zarr conventions.',
  },
  {
    name: 'blue-marble',
    title: 'NASA Blue Marble: Next Generation',
    href: 'https://cardsmirror.blob.core.windows.net/blue-marble/stac/collection.json',
    description: 'NASA Blue Marble true-colour mosaic as multiscale Zarr v3 pyramids in EPSG:4326 and ETRS-TM35FIN.',
  },
];

/** Registers the lab's sample catalogs. */
export function registerLabCatalogs() {
  for (const catalog of labCatalogs) registerBuiltinCatalog(catalog);
}

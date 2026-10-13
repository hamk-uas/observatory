import { createCatalogPathResolver, DataFeature, type DataComponent } from '@observatory/data';
import { asViewerFeature } from '@observatory/map-viewer/viewer/feature-source';
import { rememberCollection } from '@observatory/map-viewer/viewer/collection-metadata';
import { catalogRootLoader } from '../catalog/registrations';

/**
 * Resolves catalog paths to viewable features (Items, or Collections with raster assets or COG item_assets) below a
 * root: by default the configured catalog, or the virtual root of registered catalogs from `catalogRootLoader`.
 */
export function createFeaturePathResolver(loadRoot: () => Promise<DataComponent> = catalogRootLoader([])) {
  const resolve = createCatalogPathResolver(loadRoot, { onCollection: rememberCollection });
  return async (path: readonly string[], signal?: AbortSignal): Promise<DataFeature> => {
    signal?.throwIfAborted();
    const component = await resolve(path);
    signal?.throwIfAborted();
    const feature = asViewerFeature(component);
    if (!feature) throw new Error(`Select an Item or a Collection with raster assets or COG item_assets, not a catalog: ${path.join('.')}`);
    return feature;
  };
}

/** Shared resolver for views that name fixed catalog sources by path in a single-catalog app (the configured catalog). */
export const resolveCatalogFeature = createFeaturePathResolver();

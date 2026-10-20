import { createCatalogPathResolver, DataFeature, type DataComponent } from '@observatory/data';
import { asViewerFeature } from '@observatory/map-viewer/viewer/feature-source';
import { rememberCollection } from '@observatory/map-viewer/viewer/collection-metadata';
import type { RasterSourceAdapter } from '@observatory/map-viewer/viewer/source-adapters';
import type { FeatureResolver } from '../explorer';

/**
 * Resolves catalog paths to viewable features (Items, or Collections with raster assets or COG item_assets) below a
 * root, such as the configured catalog or the virtual root of registered catalogs from `catalogRootLoader`. `adapters`
 * are the viewer context's raster source adapters.
 */
export function createFeaturePathResolver(loadRoot: () => Promise<DataComponent>, adapters: readonly RasterSourceAdapter[] = []): FeatureResolver {
  const resolve = createCatalogPathResolver(loadRoot, { onCollection: rememberCollection });
  return async (path: readonly string[], signal?: AbortSignal): Promise<DataFeature> => {
    signal?.throwIfAborted();
    const component = await resolve(path);
    signal?.throwIfAborted();
    const feature = asViewerFeature(component, adapters);
    if (!feature) throw new Error(`Select an Item or a Collection with raster assets or COG item_assets, not a catalog: ${path.join('.')}`);
    return feature;
  };
}

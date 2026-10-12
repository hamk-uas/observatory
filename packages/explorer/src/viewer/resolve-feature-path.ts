import { buildDataFrom, DataCatalogLike, DataCollection, DataFeature, type DataComponent } from '@observatory/data';
import { asViewerFeature } from '@observatory/map-viewer/viewer/feature-source';
import { rememberCollection } from '@observatory/map-viewer/viewer/collection-metadata';
import { hrefNamesId } from '../catalog/node-path';
import { explorerConfig } from '../config';

export function createFeaturePathResolver(loadRoot: () => Promise<DataComponent> = () => buildDataFrom(explorerConfig.catalogHref)) {
  const paths = new Map<string, Promise<DataComponent>>();
  const children = new WeakMap<DataCatalogLike, Promise<DataComponent[]>>();
  let root: Promise<DataComponent> | undefined;
  function loadChildren(parent: DataCatalogLike): Promise<DataComponent[]> {
    let pending = children.get(parent);
    if (!pending) {
      pending = (async () => {
        const links = [...parent.childNodes, ...parent.itemNodes];
        const loaded: DataComponent[] = [];
        for (let offset = 0; offset < links.length; offset += 6) loaded.push(...await Promise.all(links.slice(offset, offset + 6).map(child => child.get())));
        return loaded;
      })().catch(error => { children.delete(parent); throw error; });
      children.set(parent, pending);
    }
    return pending;
  }
  function resolve(path: readonly string[]): Promise<DataComponent> {
    const key = JSON.stringify(path);
    let pending = paths.get(key);
    if (!pending) {
      pending = (async () => {
        root ??= loadRoot().catch(error => { root = undefined; throw error; });
        let current = await root;
        let offset = 0;
        while (offset < path.length) {
          if (!(current instanceof DataCatalogLike)) throw new Error(`Not a catalog: ${path.slice(0, offset).join('.')}`);
          if (current instanceof DataCollection) rememberCollection(current);
          const id = path[offset]!;
          const hinted = [...current.childNodes, ...current.itemNodes].find(link => hrefNamesId(link.href, id));
          const hintedComponent = await hinted?.get().catch(() => undefined);
          const matches = hintedComponent?.id === id ? [hintedComponent] : (await loadChildren(current)).filter(child => child.id === id);
          if (!matches.length && current instanceof DataCollection) {
            const apiItem = await current.findApiItem(id);
            if (apiItem) matches.push(await apiItem.get());
          }
          if (matches.length !== 1) throw new Error(`${matches.length ? 'Ambiguous' : 'Unknown'} catalog ID: ${path.slice(0, offset + 1).join('.')}`);
          current = matches[0]!;
          offset++;
        }
        return current;
      })().catch(error => { paths.delete(key); throw error; });
      paths.set(key, pending);
    }
    return pending;
  }
  return async (path: readonly string[], signal?: AbortSignal): Promise<DataFeature> => {
    signal?.throwIfAborted();
    const component = await resolve(path);
    signal?.throwIfAborted();
    const feature = asViewerFeature(component);
    if (!feature) throw new Error(`Select an Item or a Collection with raster assets or COG item_assets, not a catalog: ${path.join('.')}`);
    return feature;
  };
}

/** Shared resolver for views that name fixed catalog sources by path (the national carbon balance). */
export const resolveCatalogFeature = createFeaturePathResolver();

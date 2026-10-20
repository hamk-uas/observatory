import { shallowRef, type ShallowRef } from 'vue';
import { buildDataFrom, DataCollection, defaultDataContext, type DataContext, type DataFeature } from '@observatory/data';

// Collections are shared per data context: a context's mirrors and repairs decide what its Collections are.
interface CollectionCache {
  loaded: ShallowRef<Readonly<Record<string, DataCollection>>>;
  pending: Map<string, Promise<DataCollection | undefined>>;
  failed: Set<string>;
}
const caches = new WeakMap<DataContext, CollectionCache>();

function cache(context: DataContext): CollectionCache {
  let entry = caches.get(context);
  if (!entry) caches.set(context, entry = { loaded: shallowRef({}), pending: new Map(), failed: new Set() });
  return entry;
}

/** The Collection an Item belongs to, from its `collection` link; undefined for Collections shown as features. */
export function featureCollectionHref(feature: DataFeature): string | undefined {
  const links = feature.stac.raw.links;
  const link = Array.isArray(links) ? links.find(candidate => !!candidate && typeof candidate === 'object'
    && Reflect.get(candidate, 'rel') === 'collection' && typeof Reflect.get(candidate, 'href') === 'string') : undefined;
  if (!link) return undefined;
  try {
    const href = new URL(String(Reflect.get(link, 'href')), feature.href).href;
    return href === feature.href ? undefined : href;
  } catch { return undefined; }
}

/** Shares a Collection loaded elsewhere (for example while resolving a catalog path) within its data context, so it is not fetched again. */
export function rememberCollection(collection: DataCollection, href = collection.href): void {
  const { loaded } = cache(collection.context);
  if (loaded.value[href] !== collection) loaded.value = { ...loaded.value, [href]: collection };
}

/** Loads a Collection once per data context; rejects (and allows a retry) when loading fails. */
export function loadCollection(href: string, context: DataContext = defaultDataContext): Promise<DataCollection | undefined> {
  const { loaded, pending } = cache(context);
  const known = loaded.value[href];
  if (known) return Promise.resolve(known);
  let request = pending.get(href);
  if (!request) {
    request = buildDataFrom(href, { context }).then(component => {
      if (!(component instanceof DataCollection)) return undefined;
      rememberCollection(component, href);
      return component;
    });
    request.catch(() => pending.delete(href));
    pending.set(href, request);
  }
  return request;
}

/** The loaded Collection of a feature (in the feature's data context), reactively; starts loading it on first use. Failed loads are not retried. */
export function featureCollection(feature: DataFeature): DataCollection | undefined {
  const href = featureCollectionHref(feature);
  if (!href) return undefined;
  const { loaded, failed } = cache(feature.context);
  const collection = loaded.value[href];
  if (!collection && !failed.has(href)) loadCollection(href, feature.context).catch(() => failed.add(href));
  return collection;
}

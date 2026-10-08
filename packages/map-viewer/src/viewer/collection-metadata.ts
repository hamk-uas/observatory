import { shallowRef } from 'vue';
import { buildDataFrom, DataCollection, type DataFeature } from '@observatory/data';

const loaded = shallowRef<Readonly<Record<string, DataCollection>>>({});
const pending = new Map<string, Promise<DataCollection | undefined>>();
const failed = new Set<string>();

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

/** Shares a Collection loaded elsewhere (for example while resolving a catalog path), so it is not fetched again. */
export function rememberCollection(collection: DataCollection, href = collection.href): void {
  if (loaded.value[href] !== collection) loaded.value = { ...loaded.value, [href]: collection };
}

/** Loads a Collection once per session; rejects (and allows a retry) when loading fails. */
export function loadCollection(href: string): Promise<DataCollection | undefined> {
  const known = loaded.value[href];
  if (known) return Promise.resolve(known);
  let request = pending.get(href);
  if (!request) {
    request = buildDataFrom(href).then(component => {
      if (!(component instanceof DataCollection)) return undefined;
      rememberCollection(component, href);
      return component;
    });
    request.catch(() => pending.delete(href));
    pending.set(href, request);
  }
  return request;
}

/** The loaded Collection of a feature, reactively; starts loading it on first use. Failed loads are not retried. */
export function featureCollection(feature: DataFeature): DataCollection | undefined {
  const href = featureCollectionHref(feature);
  if (!href) return undefined;
  const collection = loaded.value[href];
  if (!collection && !failed.has(href)) loadCollection(href).catch(() => failed.add(href));
  return collection;
}

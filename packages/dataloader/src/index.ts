import { buildSTACFrom } from '@observatory/stac';

export { buildSTACFrom } from '@observatory/stac';
export type {
  STACChildComponentRef,
  STACComponentType,
  STACLink,
} from '@observatory/stac';

export interface LoadSTACOptions {
  href: string;
}

export async function loadSTAC({ href }: LoadSTACOptions) {
  return buildSTACFrom(href);
}

/**
 * DataLoader load, parses, and caches data.
 * 
 * Each data item is uniquely identified by its sourceHref or in case of computed data, by a GUID.
 *
 */
export class DataLoader {
  #cache = new Map<string, Promise<any>>();

  addDataAsset(sourceHref: string): Promise<unknown> {
    const cached = this.#cache.get(sourceHref);

    if (cached) {
      return cached;
    }

    const request = loadSTAC({ href: sourceHref });
    this.#cache.set(sourceHref, request);
    return request;
  }
}
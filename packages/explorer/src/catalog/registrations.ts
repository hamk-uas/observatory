import type { LocationQuery, LocationQueryRaw } from 'vue-router';
import { buildDataFrom, catalogParameterPrefix, createCatalogRoot, readCatalogRegistrations, suggestCatalogKey, writeCatalogRegistrations,
  type CatalogRegistration, type DataComponent } from '@observatory/data';
import { explorerConfig } from '../config';
import { messages } from '../i18n';

/**
 * Catalogs of a page's query (`stac.<key>=<source>`), or none when the app browses its single configured catalog
 * (`explorerConfig.catalogHref`).
 */
export function queryRegistrations(query: LocationQuery | LocationQueryRaw): CatalogRegistration[] {
  return explorerConfig.catalogHref ? [] : readCatalogRegistrations(query as Record<string, unknown>);
}

/** Loads the browsing root: the configured catalog, or a virtual root of the registered catalogs. */
export function catalogRootLoader(registrations: readonly CatalogRegistration[]): () => Promise<DataComponent> {
  return async () => {
    const href = explorerConfig.catalogHref;
    return href ? buildDataFrom(href) : createCatalogRoot(registrations, { id: 'catalogs', title: messages.browser.registeredTitle });
  };
}

/** Query entries naming the catalog a path starts in (`stac.<key>`), so links into another page resolve it. */
export function pathRegistrationQuery(path: readonly string[], query: LocationQuery | LocationQueryRaw): Record<string, string> {
  const registration = queryRegistrations(query).find(entry => entry.key === path[0]);
  return registration ? writeCatalogRegistrations([registration]) : {};
}

/** The query with its catalog registrations replaced. */
export function withRegistrations(query: LocationQuery, registrations: readonly CatalogRegistration[]): LocationQueryRaw {
  const rest = Object.fromEntries(Object.entries(query).filter(([key]) => !key.startsWith(catalogParameterPrefix)));
  return { ...rest, ...writeCatalogRegistrations(registrations) };
}

/**
 * The query with registration sources in their shared form (a published built-in catalog by its root URL instead of an
 * older `builtin(<name>)` link), or `undefined` when it already is. Other parameters, including invalid registrations,
 * are kept as they are.
 */
export function canonicalRegistrationQuery(query: LocationQuery): LocationQueryRaw | undefined {
  let changed = false;
  const next: LocationQueryRaw = { ...query };
  for (const { key, source } of queryRegistrations(query)) {
    const parameter = `${catalogParameterPrefix}${key}`;
    const raw = query[parameter];
    if ((Array.isArray(raw) ? raw[0] : raw) === source) continue;
    next[parameter] = source;
    changed = true;
  }
  return changed ? next : undefined;
}

/**
 * Merges the registrations needed by an added path into a page's registrations. A key already naming another source is
 * renamed, and the path's first ID follows it.
 */
export function mergePathRegistration(path: readonly string[], needed: Readonly<Record<string, string>>, query: LocationQuery): { path: string[]; registrations: Record<string, string> } {
  const incoming = readCatalogRegistrations(needed).find(entry => entry.key === path[0]);
  if (!incoming || explorerConfig.catalogHref) return { path: [...path], registrations: {} };
  const current = queryRegistrations(query);
  const same = current.find(entry => entry.source === incoming.source);
  if (same) return { path: [same.key, ...path.slice(1)], registrations: {} };
  const key = current.some(entry => entry.key === incoming.key) ? suggestCatalogKey(incoming.source, current.map(entry => entry.key)) : incoming.key;
  return { path: [key, ...path.slice(1)], registrations: writeCatalogRegistrations([{ key, source: incoming.source }]) };
}

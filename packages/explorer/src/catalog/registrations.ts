import type { LocationQuery, LocationQueryRaw } from 'vue-router';
import { buildDataFrom, catalogParameterPrefix, createCatalogRoot, readCatalogRegistrations, suggestCatalogKey, writeCatalogRegistrations,
  type CatalogRegistration, type DataComponent } from '@observatory/data';
import type { Explorer } from '../explorer';

/** What the registration helpers read from an explorer: its configuration, data context and texts. */
export type RegistrationContext = Pick<Explorer, 'config' | 'context' | 'messages'>;

/**
 * Catalogs of a page's query (`stac.<key>=<source>`), or none when the app browses its single configured catalog
 * (`config.catalogHref`).
 */
export function queryRegistrations(query: LocationQuery | LocationQueryRaw, explorer: RegistrationContext): CatalogRegistration[] {
  return explorer.config.catalogHref ? [] : readCatalogRegistrations(query as Record<string, unknown>, { context: explorer.context.data });
}

/** Loads the browsing root: the configured catalog, or a virtual root of the registered catalogs. */
export function catalogRootLoader(registrations: readonly CatalogRegistration[], explorer: RegistrationContext): () => Promise<DataComponent> {
  return async () => {
    const href = explorer.config.catalogHref;
    const context = explorer.context.data;
    return href ? buildDataFrom(href, { context }) : createCatalogRoot(registrations, { id: 'catalogs', title: explorer.messages.browser.registeredTitle, context });
  };
}

/** Query entries naming the catalog a path starts in (`stac.<key>`), so links into another page resolve it. */
export function pathRegistrationQuery(path: readonly string[], query: LocationQuery | LocationQueryRaw, explorer: RegistrationContext): Record<string, string> {
  const registration = queryRegistrations(query, explorer).find(entry => entry.key === path[0]);
  return registration ? writeCatalogRegistrations([registration], explorer.context.data) : {};
}

/** The query with its catalog registrations replaced. */
export function withRegistrations(query: LocationQuery, registrations: readonly CatalogRegistration[], explorer: RegistrationContext): LocationQueryRaw {
  const rest = Object.fromEntries(Object.entries(query).filter(([key]) => !key.startsWith(catalogParameterPrefix)));
  return { ...rest, ...writeCatalogRegistrations(registrations, explorer.context.data) };
}

/**
 * The query with registration sources in their shared form (a published built-in catalog by its root URL instead of an
 * older `builtin(<name>)` link), or `undefined` when it already is. Other parameters, including invalid registrations,
 * are kept as they are.
 */
export function canonicalRegistrationQuery(query: LocationQuery, explorer: RegistrationContext): LocationQueryRaw | undefined {
  let changed = false;
  const next: LocationQueryRaw = { ...query };
  for (const { key, source } of queryRegistrations(query, explorer)) {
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
export function mergePathRegistration(path: readonly string[], needed: Readonly<Record<string, string>>, query: LocationQuery,
  explorer: RegistrationContext): { path: string[]; registrations: Record<string, string> } {
  const context = explorer.context.data;
  const incoming = readCatalogRegistrations(needed, { context }).find(entry => entry.key === path[0]);
  if (!incoming || explorer.config.catalogHref) return { path: [...path], registrations: {} };
  const current = queryRegistrations(query, explorer);
  const same = current.find(entry => entry.source === incoming.source);
  if (same) return { path: [same.key, ...path.slice(1)], registrations: {} };
  const key = current.some(entry => entry.key === incoming.key) ? suggestCatalogKey(incoming.source, current.map(entry => entry.key), context) : incoming.key;
  return { path: [key, ...path.slice(1)], registrations: writeCatalogRegistrations([{ key, source: incoming.source }], context) };
}

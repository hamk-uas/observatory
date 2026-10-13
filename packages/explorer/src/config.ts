import { builtinCatalogs, configureSchemaHosts } from '@observatory/data';
import { overrideMessages, type ExplorerMessageOverrides } from './i18n';

/**
 * Where the STAC Browser and Data viewer pages find their catalogs and each other. By default the pages browse the
 * catalogs registered in their URL (`stac.<key>=<URL or builtin(name)>`, see `@observatory/data` catalog
 * registrations) and let users register more; an app with one catalog sets `catalogHref` instead.
 */
export interface ExplorerConfig {
  /**
   * Root STAC document of a single-catalog app. Catalog paths (`node=a.b`, viewer `a=a.b`) are then IDs below it and
   * registrations in URLs are ignored. Without it, paths start with a registration key (`node=eopf.collection.item`).
   */
  catalogHref?: string;
  /** Whether the STAC Browser offers registering and removing catalogs (only without `catalogHref`). */
  registration: boolean;
  /** Built-in catalog names offered for quick registration, in order. Defaults to every built-in catalog. */
  quickCatalogs?: readonly string[];
  /** Router paths of the paired pages; the browser links into the viewer and back. */
  routes: { catalog: string; viewer: string };
  /**
   * Map projection of the Data viewer, an optional geometry (`builtin(...)`) it frames instead of the layers' footprints,
   * and its deepest zoom level (the map's default is 10; fine rasters such as 10 m Sentinel-2 need about 18 in Web Mercator).
   */
  viewer: { projection: string; roi?: string; maxZoom?: number };
}

export const explorerConfig: ExplorerConfig = {
  registration: true,
  routes: { catalog: '/catalog/', viewer: '/viewer/' },
  viewer: { projection: 'EPSG:3857' },
};

/** The built-in catalogs offered for quick registration. */
export function quickCatalogs() {
  const all = builtinCatalogs();
  return explorerConfig.quickCatalogs ? explorerConfig.quickCatalogs.flatMap(name => all.filter(entry => entry.name === name)) : all;
}

/**
 * Configures the pages before the app mounts: a single catalog or registration, routes, viewer projection, the origins
 * runtime schemas of STAC extensions and Zarr conventions may come from (`'any'` for a lab inspecting arbitrary
 * catalogs), and per-locale text overrides (for example the catalog's name).
 */
export function configureExplorer(options: {
  catalogHref?: string;
  registration?: boolean;
  quickCatalogs?: readonly string[];
  routes?: Partial<ExplorerConfig['routes']>;
  viewer?: Partial<ExplorerConfig['viewer']>;
  schemaHosts?: readonly string[] | 'any';
  messages?: ExplorerMessageOverrides;
}) {
  if (options.catalogHref) explorerConfig.catalogHref = options.catalogHref;
  if (options.registration !== undefined) explorerConfig.registration = options.registration;
  if (options.quickCatalogs) explorerConfig.quickCatalogs = [...options.quickCatalogs];
  Object.assign(explorerConfig.routes, options.routes);
  Object.assign(explorerConfig.viewer, options.viewer);
  if (options.schemaHosts) configureSchemaHosts(options.schemaHosts);
  if (options.messages) overrideMessages(options.messages);
}

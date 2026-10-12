import { overrideMessages, type ExplorerMessageOverrides } from './i18n';

/**
 * Where the STAC Browser and Data viewer pages find their catalog and each other. The HIKET STAC catalog is the
 * default until Observatory publishes its own; its known metadata problems are repaired by the session-only STAC
 * rewrites in `@observatory/data` and `@observatory/map-viewer`, which apply to whichever app shows it.
 */
export interface ExplorerConfig {
  /** Root STAC Catalog of the browser; catalog paths (`node=a.b`, viewer `a=a.b`) are IDs below it. */
  catalogHref: string;
  /** Router paths of the paired pages; the browser links into the viewer and back. */
  routes: { catalog: string; viewer: string };
}

export const explorerConfig: ExplorerConfig = {
  catalogHref: 'https://lake.fmi.fi/hiket-stac/catalog.json',
  routes: { catalog: '/catalog/', viewer: '/viewer/' },
};

/** Configures the pages before the app mounts: catalog, routes, and per-locale text overrides (for example the catalog's name). */
export function configureExplorer(options: { catalogHref?: string; routes?: Partial<ExplorerConfig['routes']>; messages?: ExplorerMessageOverrides }) {
  if (options.catalogHref) explorerConfig.catalogHref = options.catalogHref;
  Object.assign(explorerConfig.routes, options.routes);
  if (options.messages) overrideMessages(options.messages);
}

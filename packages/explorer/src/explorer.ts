/**
 * The explorer plugin: one immutable configuration of the STAC Browser and Data viewer pages, installed in a Vue app.
 *
 * @module
 */
import { inject, type App, type InjectionKey } from 'vue';
import { resolveAssetHref, type BuiltinCatalog, type DataFeature } from '@observatory/data';
import { createFeatureSource, type FeatureSource } from '@observatory/map-viewer/viewer/feature-source';
import { defaultViewerContext, viewerContextKey, type ViewerContext } from '@observatory/map-viewer/viewer/context';
import { createExplorerMessages, type ExplorerMessageOverrides, type ExplorerMessages } from './i18n';
import { catalogRootLoader } from './catalog/registrations';
import { createFeaturePathResolver } from './viewer/resolve-feature-path';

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
  readonly catalogHref?: string;
  /** Whether the STAC Browser offers registering and removing catalogs (only without `catalogHref`). */
  readonly registration: boolean;
  /** Built-in catalog names offered for quick registration, in order. Defaults to every built-in catalog of the data context. */
  readonly quickCatalogs?: readonly string[];
  /** Router paths of the paired pages; the browser links into the viewer and back. */
  readonly routes: { readonly catalog: string; readonly viewer: string };
  /**
   * Map projection of the Data viewer, an optional geometry (`builtin(...)`) it frames instead of the layers' footprints,
   * and its deepest zoom level (the map's default is 10; fine rasters such as 10 m Sentinel-2 need about 18 in Web Mercator).
   */
  readonly viewer: { readonly projection: string; readonly roi?: string; readonly maxZoom?: number };
}

/** What {@link createExplorer} configures. */
export interface ExplorerOptions {
  catalogHref?: string;
  registration?: boolean;
  quickCatalogs?: readonly string[];
  routes?: Partial<ExplorerConfig['routes']>;
  viewer?: Partial<ExplorerConfig['viewer']>;
  /** Per-locale text overrides, for example the catalog's name. */
  messages?: ExplorerMessageOverrides;
  /**
   * The viewer context of the pages: its data context (with href resolvers, mirrors, STAC repairs and the origins
   * runtime schemas may come from, `'any'` for a lab inspecting arbitrary catalogs), geometries, source adapters and presets.
   */
  context?: ViewerContext;
}

/** An installed explorer configuration; pages and components read it with {@link useExplorer}. */
export interface Explorer {
  readonly config: ExplorerConfig;
  readonly context: ViewerContext;
  /** Texts of the current locale with the app's overrides. */
  readonly messages: ExplorerMessages;
  /** Loads and inspects the features of the Data viewer and the STAC Browser's previews, with {@link context}. */
  readonly featureSource: FeatureSource;
  /** The built-in catalogs offered for quick registration. */
  quickCatalogs(): BuiltinCatalog[];
  /** The URL to request for an asset href, through the data context's resolvers; told whether this is a development build. */
  resolveHref(href: string, report?: (message: string) => void): string;
  /** A viewable feature at a catalog path below the configured catalog (single-catalog apps); resolved paths are cached. */
  resolveFeature: FeatureResolver;
  /** Installs the explorer, and its viewer context for the map-viewer components. */
  install(app: App): void;
}

// A registered symbol, so copies of this package loaded from different paths agree.
export const explorerKey: InjectionKey<Explorer> = Symbol.for('@observatory/explorer') as InjectionKey<Explorer>;

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) deepFreeze(child);
  }
  return value;
}

/**
 * An explorer configuration for `app.use(...)`: a single catalog or registration, routes, the Data viewer's map, texts
 * and the viewer context. It cannot change after creation.
 */
export function createExplorer(options: ExplorerOptions = {}): Explorer {
  const context = options.context ?? defaultViewerContext;
  const config: ExplorerConfig = deepFreeze({
    ...(options.catalogHref ? { catalogHref: options.catalogHref } : {}),
    registration: options.registration ?? true,
    ...(options.quickCatalogs ? { quickCatalogs: [...options.quickCatalogs] } : {}),
    routes: { catalog: '/catalog/', viewer: '/viewer/', ...options.routes },
    viewer: { projection: 'EPSG:3857', ...options.viewer },
  });
  const messages = deepFreeze(createExplorerMessages(options.messages));
  const featureSource = createFeatureSource(context);
  let resolver: FeatureResolver | undefined;
  const explorer: Explorer = {
    config, context, messages, featureSource,
    quickCatalogs() {
      const all = [...context.data.catalogs];
      return config.quickCatalogs ? config.quickCatalogs.flatMap(name => all.filter(entry => entry.name === name)) : all;
    },
    resolveHref: (href, report) => resolveAssetHref(href, { context: context.data, report, development: import.meta.env.DEV }),
    resolveFeature: (path, signal) => (resolver ??= createFeaturePathResolver(catalogRootLoader([], explorer), context.sourceAdapters))(path, signal),
    install(app) {
      app.provide(explorerKey, explorer);
      app.provide(viewerContextKey, context);
    },
  };
  return Object.freeze(explorer);
}

let fallback: Explorer | undefined;

/** The installed explorer, or a default one (no overrides, `defaultViewerContext`) outside an app that installed one. */
export function useExplorer(): Explorer {
  return inject(explorerKey, null) ?? (fallback ??= createExplorer());
}

/** A feature at a catalog path, for views naming fixed sources in the configured catalog; see `createFeaturePathResolver`. */
export type FeatureResolver = (path: readonly string[], signal?: AbortSignal) => Promise<DataFeature>;

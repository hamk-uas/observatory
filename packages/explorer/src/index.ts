/**
 * STAC Browser and Data viewer pages for Observatory web apps.
 *
 * Apps route `views/CatalogBrowserView.vue` and `views/FeatureViewerView.vue` (default paths `/catalog/` and
 * `/viewer/`), call {@link configureExplorer} before mounting, and may register the optional Finland builtin geometries
 * (`finland/geometries`) and CO2 unit preset (`presets/unit-conversions`). Opened from each other, the two pages pair
 * as browser tabs of one data workspace: catalog selections are added to the viewer, and the viewer's links return to
 * the catalog tab.
 *
 * @module
 */
export { configureExplorer, explorerConfig, type ExplorerConfig } from './config';
export { explorerMessages, formatLocale, locale, messages, overrideMessages, type ExplorerMessageOverrides, type ExplorerMessages } from './i18n';
export { chartAggregationLevels, createSiteRoutes, isLocale, locales, resolveLocale, type Locale } from './site';
export { parseLayerQuery, serializeLayerQuery, nextViewerAlias, type LayerReference } from './viewer/layer-query';
export { encodeNodePath, parseNodePath } from './catalog/node-path';
export { createFeaturePathResolver } from './viewer/resolve-feature-path';
export { resolveViewerHref } from './viewer/asset-href';
export { useDataWorkspace, useWorkspaceRoute } from './viewer/data-workspace';
export { useCatalogLink } from './viewer/catalog-link';
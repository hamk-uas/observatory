/**
 * STAC Browser and Data viewer pages for Observatory web apps.
 *
 * Apps route `views/CatalogBrowserView.vue` and `views/FeatureViewerView.vue` (default paths `/catalog/` and
 * `/viewer/`) and install an explorer before mounting: `app.use(createExplorer({ ... }))`, with a viewer context
 * (`createViewerContext` of `@observatory/map-viewer`) that may offer the optional Finland builtin geometries
 * (`finland/geometries`), the CO2 unit preset (`presets/unit-conversions`) and display presets
 * (`presets/display-presets`). Opened from each other, the two pages pair as browser tabs of one data workspace:
 * catalog selections are added to the viewer, and the viewer's links return to the catalog tab.
 *
 * @module
 */
export { createExplorer, explorerKey, useExplorer, type Explorer, type ExplorerConfig, type ExplorerOptions, type FeatureResolver } from './explorer';
export { createExplorerMessages, explorerMessages, formatLocale, locale, type ExplorerMessageOverrides, type ExplorerMessages } from './i18n';
export { chartAggregationLevels, createSiteRoutes, isLocale, locales, resolveLocale, type Locale } from './site';
export { parseLayerQuery, serializeLayerQuery, nextViewerAlias, type LayerReference } from './viewer/layer-query';
export { encodeNodePath, parseNodePath } from './catalog/node-path';
export { createFeaturePathResolver } from './viewer/resolve-feature-path';
export type { RegistrationContext } from './catalog/registrations';
export { isEditQuery, useDataWorkspace, useWorkspaceRoute } from './viewer/data-workspace';
export {
  FULLSCREEN_SESSION_KEY,
  FULLSCREEN_STATE_KEY,
  preserveFullscreenHistoryState,
  useRouterFullscreenHistory,
  type FullscreenHistoryController,
} from './viewer/fullscreen-history';
export { useCatalogLink } from './viewer/catalog-link';
export {
  DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY,
  persistUncertaintyFormat,
  readStoredUncertaintyFormat,
  uncertaintyFormatLabels,
  useUncertaintyFormatPreference,
  type UncertaintyFormatLabels,
} from './uncertainty-format';

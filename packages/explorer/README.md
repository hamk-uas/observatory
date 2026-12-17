# @observatory/explorer

STAC Browser and Data viewer pages for Observatory web apps, such as the Observatory lab (`apps/lab`) or a site that includes this repository as a git submodule.

- **STAC Browser** (`views/CatalogBrowserView.vue`): catalog registration (`components/CatalogRegistry.vue`), catalog tree with search and recursive search, raw and schema-described fields, lint findings and repair previews, catalog scans, map footprints, asset previews, the [embedded metadata](../../docs/embedded-metadata.md) of Zarr, netCDF and TIFF assets beside their STAC asset fields (`components/CatalogEmbeddedMetadata.vue`, `catalog/embedded-fields.ts`), and variable plus uncertainty-companion selection (`standard_error` or separate `random`/`systematic` slots, pre-populated from CF/UNC metadata when declared) for the Data viewer.
- **Data viewer** (`views/FeatureViewerView.vue`): a [`MapDataViewer`](../map-viewer/README.md) whose layers, uncertainty bindings (`unc=…`), computations (including spatial correlation assumptions such as `weighted-mean(b,independent)`, multiscale level selections such as `mask(b,g,level=2)` and `weighted-mean(b,independent,level=3)`, and opt-in 1D DLM trend layers such as `linear-trend(b,2020-01-01,2024-12-31)` and `dlm-trend(b,out=slope,forecast=365)`) and view settings (`noOutline=…`, `noLabels=…`, `noFit=…`, `columns=…`, custom chart groupings and legend drawing order `charts=b-c,d`, chart display settings `chartOpts=…`, and per-series display/autocorrelation overrides `seriesOpts=…`) live in the URL (`a=eopf.collection.item&b=a.variable…`, see `viewer/layer-query.ts`), with the catalogs they come from (`stac.<key>=…`), an optional initial view (`center=<longitude>,<latitude>&zoom=<level>`), and an optional one-shot `edit=true` handoff that opens a populated view in edit mode and strips `edit` on arrival. Full-screened charts and layer/series info panels are mirrored in ephemeral `vue-router` Session History (`viewer/fullscreen-history.ts`, `useRouterFullscreenHistory`) rather than query parameters, so Browser Back and Forward unwind and restore nested full-screen views in LIFO order while preserving edits made inside full-screen and keeping shared URLs clean.
- **Tab pairing**: opened from each other, the two pages are browser tabs of one data workspace (`viewer/data-workspace.ts`, `workspace-tabs.ts`, `workspace-channel.ts`). The browser adds selections to the paired viewer over a `BroadcastChannel`, and catalog links in the viewer switch to the paired catalog tab.
- **Browser internals**: `catalog/useCatalogTree.ts` (lazy tree, search, navigation), `useCatalogScan.ts` (the debug scan) and `useResizableTree.ts` (the tree/details splitter); the page's styles are in `views/CatalogBrowserView.css`.
- **Header actions** (`components/ViewerHeaderActions.vue`, `components/SiteSettingsMenu.vue`, `theme.ts`, `uncertainty-format.ts`): the slot for the viewer's edit toggle, a Share panel (also used on the catalog page to share its registered catalogs), and the shared cog settings menu (language switcher, persisted `system`/`light`/`dark` color-theme override synced to `<html data-theme>`, persisted uncertainty display format radio selector synced across tabs, and viewer layout-reset slot).
- **Optional data**: Finland 2025 administrative boundaries as builtin geometries (`finland/geometries.ts`, `finlandGeometries`: `builtin(finland_administrative)`, `builtin(finland_regions,<code>)`, `builtin(finland_mainland)`), bundled as assets, a CO₂ mol/year → Mt/year unit preset (`presets/unit-conversions.ts`, `unitConversionPresets`), and default colour scales of quantities identified by CF standard name and unit (`presets/display-presets.ts`, `variableDisplayPresets`), all for a viewer context.
- **Site helpers**: `site.ts` locales (`en`, `fi`, `sv`) and base-path-aware route helpers for static multilingual sites; `tooling/vite.mjs` static per-route pages and workspace source aliases.

## Use

```ts
import { createApp } from 'vue';
import { createDataContext } from '@observatory/data';
import { createViewerContext } from '@observatory/map-viewer/viewer/context';
import { createExplorer } from '@observatory/explorer/explorer';
import { finlandGeometries } from '@observatory/explorer/finland/geometries';
import { unitConversionPresets } from '@observatory/explorer/presets/unit-conversions';
import '@observatory/explorer/style.css';

// Users register catalogs in the STAC Browser (the default), with the data context's built-in catalogs as quick picks:
const lab = createExplorer({
  registration: true,
  quickCatalogs: ['eopf', 'tessera'],                          // optional subset and order of the quick picks
  viewer: { projection: 'EPSG:3857', maxZoom: 22 },            // the default projection; deeper zoom for fine rasters
  context: createViewerContext({ data: createDataContext({ schemaHosts: 'any' }) }), // fetch extension schemas from any host
});

// Or one fixed catalog, without registration:
const site = createExplorer({
  catalogHref: 'https://example.org/stac/catalog.json',
  registration: false,
  viewer: { projection: 'EPSG:3067', roi: 'builtin(finland_administrative)' },
  messages: { en: { browser: { title: 'My data catalog' } } }, // per-locale text overrides
  context: createViewerContext({ geometries: finlandGeometries, unitConversions: unitConversionPresets }),
});

createApp(App).use(router).use(site).mount('#app');
```

Route `@observatory/explorer/views/CatalogBrowserView.vue` as `catalog` and `FeatureViewerView.vue` as `viewer`, and render `ViewerHeaderActions` in the site header on the viewer route. The installed explorer is immutable; pages and components read it with `useExplorer()` (configuration, texts, viewer context, the shared feature source, `resolveHref` for assets and `resolveFeature` for catalog paths), and it provides its viewer context to the map-viewer components. The pages read the locale from the URL path (`/fi/…`, `/sv/…`, English otherwise). Texts are in `i18n.ts` (`explorerMessages`); `createExplorer({ messages })` merges app overrides, and `createExplorerMessages(overrides)` gives an app the same merged texts to extend with its own keys. The map-viewer texts (English by default) are translated in `viewer/viewer-labels.ts` and `viewer/time-labels.ts`, for apps that use the map-viewer components on their own.

The package exports TypeScript and Vue sources (no build step), so apps bundle it with Vite. During development, `workspaceSourceAliases` resolves the other Observatory packages to their sources as well.

## Catalogs, registrations and repairs

Without `catalogHref`, the STAC Browser's root lists the catalogs registered in its URL (`stac.<key>=<https URL or builtin(name)>`, read and written by `@observatory/data`'s `readCatalogRegistrations`/`writeCatalogRegistrations`); its panel registers any STAC catalog or STAC API URL or a built-in catalog, and removes registrations. Node paths then begin with the registration key (`node=eopf.sentinel-2-l2a.<item>`), and links between the pages carry the registrations they need (`catalog/registrations.ts`). With `catalogHref`, registrations are ignored and paths are IDs below that root.

Known metadata problems of a catalog are repaired for the session (never in the published STAC) by the deployment, in the explorer's viewer context: STAC rewriters and asset href resolvers in its data context (`createDataContext({ rewriters, hrefResolvers })`) and raster source adapters (`createViewerContext({ sourceAdapters })` in `@observatory/map-viewer`). The pages list every applied repair to users as a warning with its diff.

## Checks

```sh
pnpm --filter @observatory/explorer typecheck
pnpm --filter @observatory/explorer test
```

`boundaries:build` regenerates the boundary assets from the National Land Survey of Finland shapefiles (see the root README).

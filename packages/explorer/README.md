# @observatory/explorer

STAC Browser and Data viewer pages for Observatory web apps, shared by the Observatory lab (`apps/lab`) and the HIKET visualisation site (the separate `hiket-viz` repository, which includes this repository as a submodule).

- **STAC Browser** (`views/CatalogBrowserView.vue`): catalog tree with search and recursive search, raw and schema-described fields, lint findings and repair previews, catalog scans, map footprints, asset previews, and variable selection for the Data viewer.
- **Data viewer** (`views/FeatureViewerView.vue`): a [`MapDataViewer`](../map-viewer/README.md) whose layers, computations and view settings live in the URL (`a=ecosystem-modelling.x.y&b=a.variable…`, see `viewer/layer-query.ts`).
- **Tab pairing**: opened from each other, the two pages are browser tabs of one data workspace (`viewer/data-workspace.ts`, `workspace-tabs.ts`, `workspace-channel.ts`). The browser adds selections to the paired viewer over a `BroadcastChannel`, and catalog links in the viewer switch to the paired catalog tab.
- **Browser internals**: `catalog/useCatalogTree.ts` (lazy tree, search, navigation), `useCatalogScan.ts` (the debug scan) and `useResizableTree.ts` (the tree/details splitter); the page's styles are in `views/CatalogBrowserView.css`.
- **Header actions** (`components/ViewerHeaderActions.vue`): the slot for the viewer's edit toggle and a Share panel.
- **Optional data**: Finland 2025 administrative boundaries as builtin geometries (`finland/geometries.ts`, `builtin(finland_administrative)`, `builtin(finland_regions,<code>)`, `builtin(finland_mainland)`), bundled as assets, and a CO₂ mol/year → Mt/year unit preset (`presets/unit-conversions.ts`).
- **Site helpers**: `site.ts` locales (`en`, `fi`, `sv`) and base-path-aware route helpers for static multilingual sites; `tooling/vite.mjs` static per-route pages, API docs serving, development data-host proxies and workspace source aliases.

## Use

```ts
import { configureExplorer } from '@observatory/explorer/config';
import { registerBuiltinGeometries } from '@observatory/explorer/finland/geometries';
import '@observatory/explorer/style.css';

configureExplorer({
  catalogHref: 'https://lake.fmi.fi/hiket-stac/catalog.json', // the default
  routes: { catalog: '/catalog/', viewer: '/viewer/' },        // the defaults
  messages: { en: { browser: { title: 'My data catalog' } } }, // per-locale text overrides
});
registerBuiltinGeometries();
```

Route `@observatory/explorer/views/CatalogBrowserView.vue` as `catalog` and `FeatureViewerView.vue` as `viewer`, and render `ViewerHeaderActions` in the site header on the viewer route. The pages read the locale from the URL path (`/fi/…`, `/sv/…`, English otherwise). Texts are in `i18n.ts` (`explorerMessages`); `configureExplorer({ messages })` merges app overrides, and apps may add their own keys to the same `messages` object.

The package exports TypeScript and Vue sources (no build step), so apps bundle it with Vite. During development, `workspaceSourceAliases` resolves the other Observatory packages to their sources as well.

## Catalog and STAC rewrites

Until Observatory publishes its own catalog, the default is the HIKET STAC catalog. Its known metadata problems are repaired for the session (never in the published STAC) by the rewrites in `@observatory/data` (`stac-rewrites.ts`) and `@observatory/map-viewer` (raster metadata recovery, Collection item-asset fixes), and listed to users as warnings. Development asset proxies for hosts without CORS (Paituli) and production URL repairs are in `viewer/asset-href.ts` and `tooling/vite.mjs`.

## Checks

```sh
pnpm --filter @observatory/explorer typecheck
pnpm --filter @observatory/explorer test
```

`boundaries:build` regenerates the boundary assets from the National Land Survey of Finland shapefiles (see the root README).

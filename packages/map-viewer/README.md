# @observatory/map-viewer

Reusable Vue 3 map-based data viewer, controls and responsive overlay layout. The package owns the OpenLayers basemap, worker-rendered SVG time-series charts, shared time range/cursor, Layers control, collapsible timeline, attribution decoration, and the mobile 48px chart preview. The map has no Source control or source selector; source details remain available through the host's browser preview. The host owns navigation, locale, labels and storage URL resolution.

## Embed

Build workspace libraries with `pnpm build`. In a Vue application:

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { MapDataViewer } from '@observatory/map-viewer';
import '@observatory/map-viewer/style.css';

defineProps<{ itemHref: string }>();
const variables = ref(['flux']);
</script>

<template>
  <MapDataViewer :href="itemHref" v-model:variables="variables" locale="en-GB" />
</template>
```

This is a client-side component. Vue 3.5+ is a peer dependency. The host must allow network access to its STAC/CSV endpoints and the NASA GIBS Blue Marble basemap. HTTP sources need appropriate CORS headers.

Optional props:

- `collectionHref`: collection context when the Item has no collection link.
- `variables`: selected column names; omitted selects the first available measurement, `[]` selects none. Handle `update:variables` or use `v-model:variables`.
- `resolveHref`: asset URL resolver, for example a host-supplied S3-to-HTTPS mapping. The default is identity; no observatory endpoint is hard-coded.
- `locale`: BCP-47 locale for displayed dates, chart axes, cursor readouts and numbers. Default `en`.
- `labels`: partial `ViewerLabels` override for controls and `OverlayLabels` for docking. Defaults are English.
- `source`: optional `FeatureSource` from `createFeatureSource()` for a deliberate catalog-to-viewer inspection handoff. Normally each viewer creates and disposes its own session. Do not share one source between concurrently mounted viewers.

Catalog navigation belongs to the host. The demo adapter in `apps/web` adds route queries, translated labels and its own URL resolver; none are imported by this package.

## Ordered Layers

For multiple features, pass `features: ViewerFeature[]` and bind `v-model:layers="layers"` instead of `href`/`variables`:

```ts
const features = [
  { id: 'a', href: 'https://example.org/station-one.json' },
  { id: 'c', href: 'https://example.org/station-two.json' },
];
const layers = ref([
  { id: 'b', featureId: 'a', variable: 'flux' },
  { id: 'd', featureId: 'c', variable: 'flux' },
]);
```

Each feature gets an independent loading/sampling session. All sessions share the time range and cursor. Reordering preserves those sessions and parsed data; repeated references to one feature share a session. `ViewerFeature.feature` can supply an already resolved `DataFeature`, retaining inherited catalog metadata.

Layers is a map control in the outer `right` region, aligned `start`, not a chart-lane item. Drag its rows to reorder layers; ArrowUp/ArrowDown reorder a focused row. Its separate overlay grip moves the entire control among the four map-control regions. The list remains on the map in compact layouts.

Array order is draw order, first to last (later geometry/series paints over earlier data). Chart layout order is independent: existing charts retain their positions when layers reorder, new charts are appended, and chart grips control placement and ordering. Variables with the same explicit `cf:standard_name` share a chart, including across features; missing definitions are never inferred from variable names. Different units have separate labelled axes in the same chart, with no implicit conversion. Cursor readouts and CSV exports preserve feature/variable identities and quality columns.

The optional `map` slot receives `{ layers, records, series, range, padding, attributionTarget }`. `layers` is the authoritative ordered list; `records` and `series` carry its numeric `order`. Custom map/raster adapters should use these indices as their z-order. The default map renders feature geometries in this order. Raster data loading is still adapter-owned; the CSV viewer does not decode raster or Zarr assets.

`OverlayItem.order` optionally pins an item's flex order to an external model. The viewer's charts leave it unset to retain manual neighbor ordering independently of layer drawing order.

## Demo URLs

The demo `/viewer/` uses one- and two-letter lowercase query aliases. Feature values are dot-separated STAC ID chains starting below the default root catalog; layer values are `<feature alias>.<variable>`. Layer entries retain their query-string order. Catalog links use this format, and reordering/removing layers updates the URL and browser history.

```text
/en/viewer/?a=in-situ-observations.uh-inar-data.smear-data.Hyytiala_2_flux&b=a.NEE&c=a.CO2
```

IDs are resolved through actual catalog child/item links, not filenames or directory paths. The root ID is omitted. Missing or ambiguous IDs are errors. Encode literal dots and percent signs inside an ID or variable before joining segments (for example `flux.mean` becomes `flux%2Emean` in the query value, then `flux%252Emean` in a serialized URL). A feature with no layer entries loads its source settings without implicitly adding a variable. The old absolute `node`/`collection`/`variable` viewer queries are replaced; catalog `node` bookmarks also use dot-separated IDs.

The demo uses separate paired tabs for the browser and viewer, retaining each page's mounted state. The browser's first/default **Variables** tab uses `FeatureSourceControl` with `embedded` and an `actions` slot for **View data**. Embedded mode renders source details directly, with variables expanded and without a Source selector, back button, or load-status/refresh controls; warnings and errors remain visible. Standalone use still supports `inline` and `v-model:expanded`. The web app owns the acknowledged `BroadcastChannel` handoff and background favicon dot; neither is required by the reusable viewer package. Adding appends missing variables without replacing existing layers or remounting charts, and the dot clears when that tab gains focus. Navigation between pages uses the browser's tab controls.

## Time And Data

Currently supports time-chunked CSV Items via `@observatory/data/ndarray`. Parsed CSV documents are shared across inspection, range changes, variable selection and retries within a source session. Sampling/quality changes rebuild arrays while retaining parsed documents. Missing samples are NaN; failed assets remain explicit errors. Metadata descriptions and raw quality codes are not executable scientific rules.

All charts share a half-open Unix-millisecond range and cursor. Each chart's title chevron collapses its body without losing plot or selection state. Dragging a chart selection zooms every chart; the reset icon restores total data bounds. The collapsible timeline initially selects the full range of all available CSV assets, extending to the union as features finish preparing unless the user has narrowed the range. Its two handles update the chart view immediately; network loading is debounced by 100ms.

Date fields accept ISO `YYYY-MM-DD` or numeric dates in locale order, with calendar-date validation and no calendar popup. The displayed Through date is inclusive; internal range ends are exclusive. Valid dates outside the data bounds are clamped rather than rejected. Displayed times use UTC; missing source timezone metadata produces a UTC-assumption warning in the source preview. CSV downloads retain ISO timestamps for machine readability.

The `raster-time` slot receives `{ bounds, range }` and reserves a location for a future raster-time selector. No raster selector, raster adapter or Zarr adapter is implemented here.

## Reuse Parts

The root export also provides `MapOverlayLayout`, `MapSelector`, `CatalogMap`, `TimeRangeTimeline`, `useFeatureViewer`, `createSeriesClient`, `mountAttribution`, range/date helpers, and their public types. Vue-aware workspace consumers may import SFC source subpaths to retain lazy component boundaries. Import the package stylesheet once when using the built root export.

Data loading and chart drawing run in one module worker per viewer (`createSeriesClient`). The main thread reads STAC metadata, inspects the first CSV and sends a structured-cloneable `planCSVFeatureCube` plan. The worker owns the jax-js `LazyDataCube` per feature (the arrays stay available for later analyses), starts every chunk download in the requested range at once, aborts downloads no request needs any longer after zooming, and renders min/max-decimated SVG markup per chart. Only charts whose layers, size, range or data changed are re-rendered; the main thread inserts the markup and draws the cursor and zoom selection. Without module-worker support (e.g. jsdom tests) the same engine runs in-process with identical messages.

`MapOverlayLayout` accepts `OverlayItem` descriptors plus slots named by item ID and emits OpenLayers fit padding. Each of the six chart alignment groups scrolls vertically within the map instead of increasing its height. Groups on the same side share the available height. Charts move below the map without remounting when the viewport is narrower than 72rem, or when a column cannot fit its tallest group-leading chart plus a single 48px preview of another chart (when present). Splitting charts between alignment groups does not add full-chart height requirements. Empty chart lanes remain available as drop targets while dragging. The below-map stack stays in normal page flow, with its first chart overlapping the lower map edge by 48px. Controls remain collapsible, draggable and keyboard-dockable. Existing `.site-header` and `.site-footer` elements, when present, participate in its page-height measurements.

Default CSS tokens use low-specificity fallbacks. Host design tokens such as `--surface-raised`, `--surface-glass`, `--text`, `--text-muted`, `--heading`, `--border` and `--link` override them. Fonts inherit from the host.

## Checks

```sh
pnpm --filter @observatory/map-viewer test
pnpm --filter @observatory/map-viewer typecheck
pnpm --filter @observatory/map-viewer build
```
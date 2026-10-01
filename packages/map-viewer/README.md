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

This is a client-side component. Vue 3.5+ is a peer dependency. The host must allow network access to its STAC/CSV endpoints and the Blue Marble basemap on Azure Blob Storage (`cardsmirror.blob.core.windows.net`; range requests and CORS are required). HTTP sources need appropriate CORS headers.

The basemap starts from the STAC Collection `blueMarbleCollection` in `components/blue-marble.ts`, which has one Item per projection. `createBlueMarbleSource(projection)` uses the Item whose `proj:code` matches the view projection, so EPSG:3067 maps show the native ETRS-TM35FIN pyramid without reprojection; other projections reproject the EPSG:4326 pyramid. Only Items whose projection is registered with OpenLayers are used, and `CatalogMap` swaps the source when its view projection changes. The chosen Item's visual Zarr v3 asset gives the store and the RGB band order (`eo:common_name`), and `cube:variables` names the data array. The store's consolidated `zarr.json` supplies the `multiscales` levels and `proj:code`, which become the tile grid and source projection (`spatial:transform`/`spatial:shape`). The attribution combines the Zarr `acknowledgement` with the Item's `via` and `license` links, and is HTML-escaped. The source stays `loading` until this metadata is read. The store is opened with `openZarrStore` from `@observatory/data/zarr` (zarrita), and each tile is one native chunk read with `array.getChunk`, so the tile size is the chunk (for sharded arrays, inner chunk) size. Arrays must be `uint8` with the bands in one chunk; the published stores use lossy JPEG chunks (quality 90, decoded natively by the browser) and, being lossy, can turn a few very dark pixels into exact (0, 0, 0), which counts as no data. Pixels equal to the array `fill_value` in every band are no data and transparent (RGB 0, 0, 0 outside the projection's domain; also chunks missing from a shard), as are tiles outside a level. Each pyramid and its byte cache (96 responses, 24 MiB) are shared by every map. `pnpm --filter @observatory/map-viewer bench` measures the reader against the live stores.

Optional props:

- `collectionHref`: collection context when the Item has no collection link.
- `variables`: selected column names; omitted selects the first available measurement, `[]` selects none. Handle `update:variables` or use `v-model:variables`.
- `resolveHref`: asset URL resolver, for example a host-supplied S3-to-HTTPS mapping. The default is identity; no observatory endpoint is hard-coded.
- `locale`: BCP-47 locale for displayed dates, chart axes, cursor readouts and numbers. Default `en`.
- `projection`: optional target map CRS, for example `projection="EPSG:3067"`. Also supported by `CatalogMap`. When set, it overrides automatic footprint-based projection selection on initialization and after data, time, layout or prop changes. Source geometry and raster CRSs are preserved and reprojected for display. Omit it for the existing automatic Finland (EPSG:3067) / geographic (EPSG:4326) choice. EPSG:3067, OpenLayers' built-in CRSs and WGS84 UTM zones are available; register other CRSs with OpenLayers/proj4 before use. Unknown configured CRSs produce an error instead of silently falling back.
- `labels`: partial `ViewerLabels` override for controls and `OverlayLabels` for docking. Defaults are English.
- `source`: optional `FeatureSource` from `createFeatureSource()` for a deliberate catalog-to-viewer inspection handoff. Normally each viewer creates and disposes its own session. Do not share one source between concurrently mounted viewers.
- `loading`: optional host source-resolution state, shown with the map's loading indicator instead of a separate status box.
- `aggregationLevels`: ordered `{ step, label }[]` for chart mean aggregation. Defaults to yearly (`P1Y`), monthly (`P1M`), daily (`P1D`), 6-hourly (`PT6H`), 3-hourly (`PT3H`) and hourly (`PT1H`). Pass `[]` to disable, or supply other supported single-unit integer multiples (for example `P3M`). Labels belong to the host; `labels.aggregation` customizes the control and explanatory text. The demo configures the list and translated level names in `apps/web/src/site-config.ts`.

### Chart time aggregation

Bar highlighting follows the interval containing the map time (or the shared cursor when no map time is set), not all samples in the same year. Intervals include their start and exclude their end, so a boundary selects the following bar. Visual outlines and accessible selection states use the same rule.

The chart shows its three-dot working indicator while waiting for a new aggregation/render result, as well as while loading data. Rapid changes keep it active until the latest requested result arrives; stale worker frames are ignored.

Chart aggregation uses the shared `@observatory/data/computation` runtime. Source, variable and temporal-mean nodes form a serializable graph; only output bins intersecting the displayed range are evaluated. Each bin uses its whole integration interval, not just the visible portion. Equivalent graphs share cached bins and in-flight work across charts. Zooming, resizing or restyling reuses existing bins; panning computes only newly requested bins that are not cached. Changing aggregation level can reuse previously requested bins at that level. Available-level metadata is also cached, independently of viewport changes.

New or changed source-variable data invalidates dependent graph results. The worker's result cache is bounded to 64 MiB / 4096 entries; loaded source buffers and currently displayed frames have separate ownership. Rapid range changes cancel superseded evaluations, while shared work continues for any other interested chart. Progress keeps the working dots active; errors remain visible, and downloads are disabled until the requested frame is ready.

Each shared time-series chart starts at **Native** resolution. Click the calendar icon in the chart header to open a dropdown containing Native and the configured levels applicable to **every** displayed layer, in configuration order. The native dropdown supports keyboard selection and dismissal. Native resolution is shown as a greyed calendar with a large X; aggregated levels show **Y**, **M**, **D**, **6h**, **3h**, or **1h** for the defaults, and corresponding unit/count symbols for custom levels. The tooltip and accessible label give the full level name, and the icon is highlighted when aggregation is active. The tooltip also explains partial-bin behavior without using extra chart space. A level must actually combine observations and must not subdivide coarser integration intervals. Each visible evaluation is limited to 100,000 output bins, rather than imposing that limit on the full loaded history. Availability is based on loaded data (nominal coordinates when supplied), so more levels may appear as chunks arrive. Already-yearly charts have no coarser default level and need no control.

Every switch starts from original loaded observations, combining files before computing a mean. Interval observations use duration-weighted means; instantaneous or unspecified-support observations use sample means. Units are unchanged. Calendar bins start at civil boundaries in each source's fixed-offset calendar (UTC by default), anchored at 1970-01-01 for multi-unit steps; source sampling phase does not shift these calendar aggregation boundaries. Months and leap years retain their real lengths.

Means include available finite observations in partial bins, **not** zero-filled gaps. Hover readouts and CSV downloads include `<variable>:count` (contributing observations) and `<variable>:coverage` (fraction of interval covered, undefined for point observations). Aggregated CSVs also include `interval_start` and `interval_end` as UTC timestamps. Empty bins remain missing. Only loaded data participates; aggregation does not fetch missing chunks or claim a partial bin is complete. Rendering, hover and CSV export use the same aggregated values; native resolution restores original values and quality flags. Original quality flags are not averaged. Changing a chart's aggregation does not aggregate or alter its map raster.

Overlapping integration intervals and duplicate timestamps cannot be aggregated by this control. Incompatible chunk semantics and invalid configuration are reported explicitly. If a selected level becomes unavailable after the data/layers change, the chart reports it and allows returning to Native rather than silently displaying another resolution.

Catalog navigation belongs to the host. The demo adapter in `apps/web` adds route queries, translated labels and its own URL resolver; none are imported by this package. Its generic data viewer explicitly uses EPSG:3067 (ETRS-TM35FIN), matching National land carbon balance, irrespective of the selected data's CRS or footprint. Catalog previews retain automatic projection selection.

The interactive map fits the selected footprints into the current ROI once when the viewer opens, after initial sources and raster frames are prepared and the layout settles. An empty viewer fits the whole of Finland, accounting for the viewport size and control padding. It fits again only on browser viewport resize, including browser zoom changes that emit resize. Adding data, changing dates, hiding or reordering layers, moving or collapsing controls, resizing the map element, and returning to an offscreen map preserve the camera. An automatically chosen interactive projection stays stable as data changes. Noninteractive catalog previews continue adapting to their records and layout.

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

Each feature gets an independent loading/sampling session. All sessions share the time range and cursor. Reordering preserves those sessions and parsed data; repeated references to one feature share a session. `ViewerFeature.feature` can supply an already resolved `DataFeature`, retaining inherited catalog metadata. Set `ViewerFeature.catalogHref` to the host's STAC Browser URL for that feature: the viewer then shows only the prominent emergency-fix warning and a link to the catalog's fix details and runtime diffs. Without a catalog URL, the inline details remain available.

### Geometry Layers

Besides data layers (`DataLayer`: a feature variable shown as a chart series or a raster), `ViewerLayer` can be a `GeometryLayer`: a standalone region of interest, typically (multi)polygons, that references no feature:

```ts
import { registerBuiltinGeometry } from '@observatory/map-viewer/viewer/geometry';

registerBuiltinGeometry('finland_administrative', {
  title: 'Finland (administrative area)',
  load: () => fetch('/country-borders.geojson').then(response => response.json()),
});
const layers = ref([{ id: 'g', geometry: 'builtin(finland_administrative)' }, { id: 'b', featureId: 'a', variable: 'flux' }]);
```

The package ships no builtins; the host registers them by name (`[A-Za-z0-9_-]+`) before use, and layers reference them as `builtin(<name>)`. `load` returns a GeoJSON FeatureCollection, Feature or bare Geometry in WGS84 longitude/latitude, synchronously or as a promise. Features without geometries are skipped. A builtin loads once per page and is shared by all viewers and layers using it; a failed load is retried on next use, and re-registering a name replaces it. Unknown names and load failures are shown as errors in Layers. Use `isGeometryLayer`/`isDataLayer` to narrow a `ViewerLayer`.

A geometry layer has its own Layers row with a polygon icon and its `name`, else the registered title (the name when untitled), its own color, and no variable lines. It is outlined in that color on the map, stacked in list order with other layers, hidden by its checkbox, and included in the initial fit. It adds no charts, rasters, legend or time controls. A view may contain only geometry layers.

### Adding Layers

Expanded Layers ends with an **Add layer** (plus) button. It opens a floating panel below the control, styled like other floating map panels (translucent, blurred, shadowed, with an accent tint). The panel lists registered builtins (`listBuiltinLayers()`; geometries now, rasters possibly later), a **Compute from layers** placeholder that lists existing layers as future inputs but cannot be added yet, and a required layer-name field preset to the selected option's title. **Add** inserts the layer on top of the list via `update:layers` with a new `layer-<n>` ID, which hosts may re-alias. A name equal to the preset is not stored, so the registered title remains localized. Escape or the close button closes only the panel; collapsing Layers also closes it.

Set `catalogHref` to show a catalog link in the panel. Clicking it emits `open-catalog` with the `MouseEvent` and closes the panel; call `preventDefault()` to handle navigation yourself, otherwise the link opens in a new tab. An empty viewer expands Layers regardless of viewport width, and becomes expanded again whenever all layers are removed.

Layers is a map control in the outer `right` region, aligned `start`, not a chart-lane item. Drag its rows to reorder layers; ArrowUp/ArrowDown reorder a focused row. Its separate overlay grip moves the entire control among the four map-control regions. The list remains on the map in compact layouts.

Each row has a visibility checkbox. Unchecking hides the layer's map geometry/raster, legend and chart series without removing the row, changing its order or disposing its source session and loaded data. Checking it restores the layer. Visibility is local to the mounted viewer, survives layer reordering and does not change the URL; removing a layer clears its hidden state. All layers are initially visible.

Array order is stacking order, top to bottom, matching the Layers list: the first layer paints over later ones (geometry, series and rasters), and newly added layers append below existing ones. Chart layout order is independent: existing charts retain their positions when layers reorder, new charts are appended, and chart grips control placement and ordering. Variables with the same explicit `cf:standard_name` share a chart, including across features; missing definitions are never inferred from variable names. Different units have separate labelled axes in the same chart, with no implicit conversion. Cursor readouts and CSV exports preserve feature/variable identities and quality columns.

The optional `map` slot receives `{ layers, records, rasters, series, range, padding, projection, fitReady, attributionTarget }`. `layers` is the visible ordered list, including geometry layers; `records` (one per GeoJSON feature for geometry layers) and `series` retain numeric `order` from the complete list. Hidden layers are excluded from all four slot collections. `projection` carries the configured target CRS for custom map implementations. `fitReady` indicates that source and frame preparation have settled; pass it to `CatalogMap` to defer the initial or pending resize fit. Its default is `true` for standalone maps, and later readiness changes do not request another fit. The default map draws NetCDF raster layers top to bottom in list order; raster footprints (bounding box or feature geometry) are outlined over the raster in the layer's assigned color, like other footprints. Polygon edges are straight in their source CRS: when the map CRS differs, each segment is bisected (at most 5 times) until its projected midpoint is within 0.5px of the chord, recomputed per zoom resolution. Zarr is not connected.

Map loading uses the same three animated dots as charts, centered in the layout's remaining map flex region without intercepting map gestures or changing layout. They cover host/source preparation, frame preparation and pending tiles from active data rasters. Basemap downloads and inactive cached layers do not keep the data indicator running; tile success and failure both settle loading. `MapOverlayLayout` exposes this central region through its `map-status` slot, and `CatalogMap` emits `loading` for active raster tiles.

A separate four-slot raster queue supplements OpenLayers' shared tile queue so stalled basemap requests cannot prevent data rasters from loading, including on large viewports. It starts only currently wanted, idle tiles, reprioritizes after view changes, and requests a redraw when a tile settles. Existing tile caches and the worker's native chunk cache remain shared; loading the same tile through both queues does not decode it twice.

`OverlayItem.order` optionally pins an item's flex order to an external model. The viewer's charts leave it unset to retain manual neighbor ordering independently of layer drawing order.

## Demo URLs

The demo `/viewer/` uses one- and two-letter lowercase query aliases. Feature values are dot-separated STAC ID chains starting below the default root catalog; layer values are `<feature alias>.<variable>` or a geometry definition such as `builtin(finland_administrative)`, optionally followed by `.<encoded layer name>`. Layer entries retain their query-string order. Catalog links use this format, and reordering/removing layers updates the URL and browser history.

```text
/en/viewer/?a=in-situ-observations.uh-inar-data.smear-data.Hyytiala_2_flux&b=a.NEE&c=a.CO2
/en/viewer/?g=builtin(finland_administrative)&a=inverse-modelling.cif-flexpart-co2&b=a.monthly%253A%253AOptimized_CO2_flux
```

IDs are resolved through actual catalog child/item links, not filenames or directory paths. The root ID is omitted. Missing or ambiguous IDs are errors. Encode literal dots, percent signs and parentheses inside an ID or variable before joining segments (for example `flux.mean` becomes `flux%2Emean` in the query value, then `flux%252Emean` in a serialized URL); an unescaped `name(` prefix always denotes a geometry definition. A feature with no layer entries loads its source settings without implicitly adding a variable. The old absolute `node`/`collection`/`variable` viewer queries are replaced; catalog `node` bookmarks also use dot-separated IDs.

The demo registers its builtin geometries at startup in `apps/web/src/viewer/builtin-geometries.ts`: `finland_administrative` is Finland's administrative area from `public/country-borders.geojson`, titled in the page locale. The Data menu's **HIKET data viewer** opens `/viewer/` without layers. The viewer stays mounted when all layers are removed, and its Add layer panel's catalog link switches to the connected STAC Browser tab (opening it if needed); modified clicks keep normal link behavior. A tab that leaves the STAC Browser or viewer page gives up that role, so the other page never replaces what it shows next; a new tab opens instead.

The demo uses separate paired tabs for the browser and viewer, retaining each page's mounted state. The browser's first/default **Variables** tab uses `FeatureSourceControl` with `embedded` and an `actions` slot for **View data**. Embedded mode renders source details directly, with variables expanded and without a Source selector, back button, or load-status/refresh controls; warnings and errors remain visible. Standalone use still supports `inline` and `v-model:expanded`. The web app owns the acknowledged `BroadcastChannel` handoff and background favicon dot; neither is required by the reusable viewer package. Adding appends missing variables without replacing existing layers or remounting charts, and the dot clears when that tab gains focus. Navigation between pages uses the browser's tab controls.

## Time And Data

Supports time-chunked CSV Items and regular geographic NetCDF4 rasters via `@observatory/data/ndarray`. Parsed CSV documents are shared across inspection, range changes, variable selection and retries within a source session. Sampling/quality changes rebuild arrays while retaining parsed documents. Missing samples are NaN; failed assets remain explicit errors. Metadata descriptions and raw quality codes are not executable scientific rules.

CSV sampling supports fixed-duration intervals and calendar years (`CSVSampling.calendarStep: 'P1Y'`). Recognized time columns containing four-digit year labels use `timestampFormat: 'yyyy'` and nominal January 1 UTC coordinates, never a fixed 365-day approximation. Missing years remain NaN; duplicate, invalid and off-grid timestamps are rejected. The inspected annual asset uses its actual CSV year coverage in the session, with a prominent inference/coverage warning. Published STAC and measurement units are unchanged; annual labels do not establish whether values are sums, means or rates. Explicit `P1Y` metadata also supports ISO timestamps on January 1 UTC boundaries. Sampling settings expose fixed-duration and calendar-year modes.

Source warnings, sampling blockers and failed assets are visible in the viewer's notice area without opening Layers, with a link to the host's STAC Browser when supplied. Undetermined sampling blocks loading with an explicit error instead of leaving an unexplained empty chart.

For a recognized time column containing strictly consecutive, valid `YYYY-MM-DD` dates, a missing cadence can be recovered as one day with a visible emergency session warning. At least two dates are required; irregular, duplicate, reversed or invalid dates do not trigger this inference, and declared temporal steps are not overridden. ISO date-only labels decode at midnight, using the configured timezone offset or the existing warned UTC default. Leap days and empty measurement cells are preserved; source STAC and units remain unchanged.

Warnings are captured when opening the viewer or adding sources/variables. An addition starts a new batch containing only the affected sources, including a newly selected variable from an existing source. Each batch collects initial loading diagnostics and then freezes; later raster dates, chart ranges, layer visibility, reordering, and lazy metadata changes do not reopen or update it. The X button dismisses the batch until another addition. Current runtime errors remain in Layers, and metadata details remain available in the STAC Browser.

The warning panel uses `MapOverlayLayout`'s `map-overlay` slot, outside its measured layout items. It floats over the map without reserving space, changing map padding, or shrinking charts. Its height is capped, long messages scroll within the panel, and the close button remains accessible. Slot content must position itself within the map workspace; `map-status` remains the separate central loading-indicator slot.

Calendar-year CSV series render as columns from zero, matching the national carbon balance chart's blue-negative/red-positive convention (multiple annual series retain their individual layer colors). Subannual series remain lines. In a view with timed rasters, clicking a column or using Enter/Space selects that raster year without changing the chart range; arrow keys and Home/End navigate available years. Years without raster coverage are marked unavailable. The selected column is outlined and stays aligned with the map-time marker. Dragging across columns still zooms the shared chart range.

All charts share a half-open Unix-millisecond range and cursor. Each chart's title chevron collapses its body without losing plot or selection state. Dragging a chart selection zooms every chart; the reset icon restores total data bounds. The collapsible timeline initially selects the full range of all available CSV assets, extending to the union as features finish preparing unless the user has narrowed the range. Its two handles update the chart view immediately; network loading is debounced by 100ms.

The timeline starts expanded on desktop (minimum width 56.501rem) and collapsed on smaller screens. This is an initial default; resizing does not override a user's open/closed choice.

The expanded Time title shares the Through field's row. Date fields fit their numeric text with small side padding, immediately above the map icon; close or edge-clamped fields stack without overlapping. The selected raster timestamp stays on one line, including its UTC clock, with the axis dates one text line below it. Chart-only mode removes the map-icon and raster-label space, while raster-only mode removes the chart-date rows.

Dates appear directly above the chart range handles as editable text, accepting ISO `YYYY-MM-DD` or numeric dates in locale order, with calendar-date validation and no calendar popup. Their blur halos follow the text glyphs, not the input rectangles. Each handle contains the same column-chart icon as the STAC Browser. Close handles stagger their date labels to avoid overlap. The displayed Through date is inclusive; internal range ends are exclusive. Valid dates outside the data bounds are clamped rather than rejected. Displayed times use UTC; missing source timezone metadata produces a UTC-assumption warning in the source preview. CSV downloads retain ISO timestamps for machine readability.

Mixed chart/raster and raster-only views use the same Time control. Its shared axis spans visible chart and raster coverage, or raster coverage alone when there are no charts. Chart range handles and a draggable map-icon tick control independent selections; filled triangle buttons step between availability dots from the shown time, skipping unavailable years or gaps between subannual assets and stopping at coverage endpoints; quick repeated steps accumulate before frames load. Annual markers use nominal January 1, not a midyear CF coordinate, also when annual rasters are mixed with finer ones and the selected date lies outside the finer rasters' range (the label then shows just the year); monthly, daily and finer markers retain the displayed frame's actual CF timestamp (the finest temporal resolution when several rasters are selected). Subdaily labels include the UTC clock time, and axis labels adapt to the displayed time span. The tick, icon and drag thumb share the same position, including the first and last years; the timestamp shifts inward towards the axis endpoints to keep its text visible. Each chart shows a matching dashed vertical line and map icon, separately from its hover cursor. Outside a chart's current range, the line is hidden while the map icon, arrow and date remain at the corresponding edge. Annual dragging snaps to the nearest available year; other dragging snaps to usable asset coverage. The tick, icon, date and chart markers follow the requested time at once, snapped to the nearest availability dot of the covering assets, while frames load and draw in the background; once loaded they show the displayed frame's time, and the ringed dots show which frame each layer currently displays. Selecting a frame does not fetch a chart time series.

Raster availability dots use annual nominal dates and inspected subannual coordinates, with asset starts marking otherwise uninspected coverage. Each raster layer draws its dots in its Layers-list color at its own vertical offset (painted in Layers order, first on top), and the frame each layer currently displays is ringed, since it may not lie under the map-time cursor, and a layer without coverage at the selected time shows no message. `TimeRangeTimeline.mapTimeLayers` supplies these per-layer points (`mapTimes` remains as a single uncolored lane). Inspected times stay cached; the timeline never opens all files just to draw dots. On each resize, consecutive dots whose successive x distances are strictly less than 2 CSS pixels merge into rounded pills. A single SVG path draws all dots and pills, avoiding one DOM element per timestamp and preserving wider gaps. Clicking a dot or anywhere along a pill selects the available date nearest the click without changing the chart range; equal-distance ties choose the earlier date. Keyboard navigation remains available through the map-time slider and previous/next controls.

Without visible chart data, `TimeRangeTimeline` uses its compact raster-only mode: From/Through date fields, chart handles/icons and the chart-range fill are absent. The map handle, availability dots/pills and previous/next controls remain. Hiding and restoring chart layers switches modes without discarding the chart range or raster selection. The generic viewer no longer has a separate year selector, datetime field or per-file slider; the thematic national-balance view retains its own `YearTimeline`. Without time-dependent raster data, only the chart range is shown. The `raster-time` slot remains available with `{ bounds, range }` for host additions. `TimeRangeTimeline` supports `showChartRange` (default `true`), a `mapTime` model, `mapBounds`, `mapTimeLabel`, step-disabled props and `step-map-time` events; `TimeSeriesChart.mapTime` supplies the independent plot marker.

### NetCDF4 Rasters

Collections with NetCDF data assets can be previewed and opened directly, without fabricating or publishing Items. The viewer adapter preserves the original raw Collection and inherited metadata. CIF-FLEXPART (`cif-flexpart-co2`) has a targeted STAC-only emergency fix: its single `Optimized_CO2_flux` array entry becomes a name-keyed `cube:variables` object, with dimensions from its declared `lat`, `lon` and `time` axes. Units and description remain unchanged. The catalog shows a runtime diff and makes no NetCDF requests for this fix. Other malformed declarations continue to use the general recovery below.

CIF-FLEXPART's year-keyed files are confirmed yearly partitions containing monthly samples. They form one `monthly::Optimized_CO2_flux` selection covering all years, without an asset selector. A second emergency runtime diff fills missing asset coverage from the year keys, using January 1 through the end of each calendar year; valid explicit coverage is retained. This dataset-specific rule also supplies month-start availability values and `P1M` cadence in each asset's temporal cube dimension. All 72 monthly dots for 2019-2024 are available immediately, without opening the files. Calendar months, including leap years, are used rather than fixed-day intervals. Native timestamps replace these availability values when the relevant file is opened lazily; data is not aggregated. Existing year-specific selections resolve to this complete monthly series. Neither repair changes the published STAC.

Rendering still opens the selected NetCDF asset to read coordinates and values. When native geographic axis attributes are absent, explicit geographic STAC dimension axes can identify them; conflicting native attributes and projected STAC axes are not overridden. Time bounds discovered during this lazy load update the viewer's time controls.

Hover the default map to inspect the topmost finite raster cell: the tooltip shows its variable, asset, value and unit. Touch inspection uses the same 550 ms hold and 8 px movement tolerance as overlay dragging. Keep holding and move to sample cells without panning or scrolling the page; release or cancel to hide and restore navigation. Quick drags and multi-touch retain normal map navigation. Touch readouts sit on the opposite side of the usable map region from the finger. Values come from native chunks, not colors, with projection-aware cell lookup and one cached chunk per probe. Stale reads are discarded on pointer, frame and layer changes; missing cells are skipped. `CatalogMap.locale` controls numeric formatting and is supplied by `MapDataViewer`.

Unit labels in variable choices, raster legends/tooltips and chart headings/axes/legends/cursor readouts use Unicode superscripts and explicit divisors, for example `mol m-2 year-1` becomes `mol / (m² year)`. This is display formatting only: raw STAC, runtime diffs, native attributes, CSV exports and chart scale identities remain unchanged. Unrecognized notation is preserved.

Numerical values and counts use SI-style groups of three digits separated by a thin non-breaking space (U+202F), with locale-specific decimal markers. The shared `createNumberFormatter` and `formatNumber` exports also serve the demo's catalog and thematic views. Calendar dates, literal identifiers, numeric input values, SVG geometry, JSON and CSV serialization keep their original representations.

The source inspector reads inherited `cube:variables`, asset templates and asset overrides. Missing, empty or malformed maps (including the legacy array form) trigger a **session-only emergency metadata fix** from NetCDF headers, except for the STAC-only case above. Published `stac.raw` is immutable. Warnings appear in the catalog and viewer in normal and debug modes, and in the console. Fix details include a unified JSON diff for each inspected asset, extension declaration, dimensions and actual units. These diffs document temporary runtime changes, not recommendations to edit or publish STAC. Only inspected files are covered by the fix; other assets are verified on access. Valid advertised variable maps are used without eager file inspection. The source's `rewrittenAssets` contains the effective asset overlays.

Explicit but invalid asset date ranges are inspected before calculating available years. Coverage is recovered from native CF time bounds when available, otherwise from time coordinates, retaining valid catalog endpoints. This uses the same visible session-only emergency fix and runtime diff, never a filename-based calendar guess. In particular, the published JSBACH 2018 annual asset has a malformed `end_datetime`; its native bounds restore that year without changing the remote catalog or calculating an annual series.

The current JSBACH `YYYY-hourly` / `YYYY-yearly` asset keys are explicitly grouped by a compatibility rule. Users choose HOUR or YEAR before adding variables; IDs such as `hourly::CO2_flux_net` and `yearly::CO2_flux_net` stay distinct in layers, additions and share URLs. Apart from CIF-FLEXPART's monthly grouping above, other asset keys remain separate selectable sources. The aggregation/asset selector is shown only when multiple groups exist. Annual units are read from the annual file, never copied from hourly Collection metadata.

A nominal January 1 selection in a yearly group selects its single native annual frame even when its integration bounds start later that day (as in JSBACH). This keeps the raster and color legend visible on initial load and when stepping between years, without changing native timestamps or bounds. The first such selection per asset is reported as a visible session-only metadata fix (banner, console and STAC Browser diff), like other legacy repairs; providers should instead declare matching coverage or explicit `obs:origin` / `obs:integration`. Explicit temporal origins, instantaneous integration and nonzero timezone offsets retain timestamp-based selection; subannual groups and non-nominal instants still respect native integration bounds.

For `jsbach-himmeli-co2-flux`, an emergency session rewrite fills unopened hourly files' availability from declared asset coverage and the first hourly file's verified regular one-hour cadence and timestamp offset. This includes leap days and makes the full timeline available without opening every file. The runtime Datacube excerpt records `PT1H` and coordinate extents. Missing frames in unopened files remain unverified; opening a file replaces inferred availability with native coordinates. Published STAC, numerical data and units are unchanged.

Hourly JSBACH `CO2_flux_net` uses a stable default color maximum of `0.00001` when native units are `mol(CO2) m-2(grid box) s-1`. The first winter frame's 98th percentile is not representative of seasonal hourly magnitudes. This is a display limit, not a data conversion or bound: larger magnitudes use the legend's clipping colors. Manual scale changes persist across frames. Annual scaling and other datasets retain their existing defaults.

One NetCDF worker per feature owns HDF5 handles and jax-backed native chunks. `openNetCDF` exposes each variable's original chunk shape; the demo's `[1, 150, 180]` is retained, not rechunked into arbitrary time blocks. Coordinate vectors are read for indexing, but raster values are decoded only by requested hyperslabs. Contiguous storage uses a documented fallback of one time cell and at most 256 cells per spatial axis.

HTTP access uses bounded 256 KiB range blocks (a transport cache, distinct from logical NetCDF chunks), with at most 16 MiB cached per open file, three file handles and 32 MiB of decoded jax chunks per worker. One oversized native chunk can exceed the decoded budget. An initial GET is cancelled after obtaining Content-Length because some hosts allow GET but not HEAD through CORS. Subsequent reads require matching HTTP 206 responses; a server ignoring Range is an error, not a whole-file fallback. Hosts must permit GET/Range and expose Content-Length. Disposing a source terminates its worker and rejects pending requests.

OpenLayers source tiles match native spatial chunks, including padded partial edge tiles. North-up orientation supports ascending/descending coordinates and transposed axes. Native colored tiles and reprojected tiles are cached across pans and zooms; eight recent frame/scale layer variants are retained (or enough for the active layers). Invalid values are transparent; finite cells are opaque. The Oklab blue-grey-red ramp and cyan/amber clipping caps follow the national-carbon-balance view. Annual `mol m-2 year-1` uses its fixed +/-15 scale. Other variables use an initial first-chunk absolute 98th percentile (1 if empty), fixed across frames and editable in the legend; this is not a global data statistic.

Raster inputs currently require regular, square geographic latitude/longitude cells, with optional Gregorian time and singleton additional axes. Non-square, projected-input, curvilinear, grouped HDF5 datasets, and non-Gregorian calendars are explicit limitations, not silently relabelled data. Geographic input rasters can be reprojected to the configured map CRS for display. NetCDF3 is not NetCDF4/HDF5. No Finland-area annual series, masks, spatial reductions or unit conversions are calculated automatically. The thematic data pipeline remains unchanged and can migrate separately.

### STAC Aggregation Recommendation

Prefer separate **hourly and annual Collections**, with stable variable/asset keys and one Item per useful coverage partition (for example a year). Put actual coverage in `start_datetime` / `end_datetime` and use a meaningful nominal `datetime` where possible. Add `derived_from` links from annual Items to hourly inputs only when the provenance is confirmed. This is an organizational recommendation, not a STAC requirement.

Describe file coordinates using asset-level Datacube dimensions and variables: `PT1H` for hourly coordinate spacing, and `P1Y` for a multi-year sequence of annual coordinates. A singleton annual coordinate does not establish a step. Coordinate extent is not the full aggregation interval. Preserve actual units and document the aggregation method, using CF `cell_methods` where present; YEAR alone does not prove a sum or mean. The inspected annual JSBACH file says `time: sum`, with `mol m-2 year-1`; the hourly file uses `mol(CO2) m-2(grid box) s-1`. Review those source unit strings before publication.

Keeping both aggregations as titled data assets in one Item is also valid when their shared footprint and coverage make that useful, but each needs its own cube metadata. Asset-only metadata is less discoverable through standard Item search. Do not use `alternate` to imply that differently aggregated values are interchangeable representations.

References: [Datacube 2.2 fields](https://github.com/stac-extensions/datacube/blob/v2.2.0/README.md#fields), [STAC 1.1 asset best practices](https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#common-use-cases-of-additional-fields-for-assets), [datetime guidance](https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#datetime-selection), [derived_from](https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#using-relation-types). Datacube 2.2's prose uses variable `type`; its released schema validates `variable_type` and requires `dimensions`. Generated advice includes the documented `type` and schema-valid dimensions rather than treating the prose/schema discrepancy as a new standard.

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
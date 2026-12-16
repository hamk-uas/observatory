# observatory

A TypeScript monorepo for working with [STAC](https://stacspec.org/) (SpatioTemporal Asset Catalog) data, and the **Observatory lab** web app that presents it.

## Packages

- **[`@observatory/data`](packages/data)** — pure STAC document objects plus a separate lazy data hierarchy that can walk catalogs, collections, and items; catalog registrations and built-in catalogs; n-dimensional arrays, Zarr, computation, opt-in `dlm-js` trend fitting (`@observatory/data/dlm`), uncertainty and units; reading and documenting the [embedded metadata](docs/embedded-metadata.md) of Zarr, netCDF and TIFF assets.
- **[`@observatory/map-viewer`](packages/map-viewer)** — reusable Vue map viewer, synchronized charts, timeline and responsive overlay layout.
- **[`@observatory/explorer`](packages/explorer)** — the STAC Browser and Data viewer pages, catalog registration, catalog–viewer tab pairing, layer URLs, explorer texts (en/fi/sv), site helpers and optional Finland boundaries.
- **[`@observatory/blur-halo`](packages/blur-halo)** — backdrop blur and dark halo that follow rendered text and shapes.
- **[`@observatory/lab`](apps/lab)** — the Observatory lab: this README as its home page, a Best practices page, API docs for all packages, a STAC Browser and a Data viewer.

## Requirements

- Node.js `>= 22`
- [pnpm](https://pnpm.io/)

## Getting started

```sh
git submodule update --init --recursive
pnpm install
pnpm build
```

## Scripts

Run from the repository root:

| Script           | Description                                     |
| ---------------- | ----------------------------------------------- |
| `pnpm build`     | Build the data, blur-halo and map-viewer packages. |
| `pnpm run docs`  | Generate the API docs of all packages into `apps/lab/public/api` (TypeDoc). |
| `pnpm build:lab` | Build the packages, the API docs and the lab into `apps/lab/dist`. |
| `pnpm dev`       | Start the lab dev server (Vite).                |
| `pnpm typecheck` | Type-check without emitting.                    |
| `pnpm test`      | Build and run the offline package and lab regression tests. |

The `@observatory/data` package also exposes `pnpm --filter @observatory/data test:live`, which runs integration tests against live public STAC APIs and therefore requires network access.

## Usage

```ts
import { buildDataFrom, DataCatalog } from '@observatory/data';

const component = await buildDataFrom('https://example.com/catalog.json');

if (component instanceof DataCatalog) {
  for (const child of component.childNodes) {
    // Child links are lazy: the network request happens on first get().
    const resolved = await child.get();
    console.log(resolved.id, resolved.type);
  }
}
```

### Catalog registrations and built-in catalogs

Apps and scripts can browse any number of STAC catalogs side by side. A `CatalogRegistration` names a catalog under a short key; its `source` is the absolute HTTP(S) URL of a root STAC document (a static catalog or a STAC API landing page) or, for a built-in catalog that is constructed rather than published as STAC (such as TESSERA), `builtin(<name>)`. Built-in catalogs that are published STAC are registered by their root URL (`builtinCatalogSource`), so links name the catalog itself; older `builtin(<name>)` links to them still open and are rewritten to the URL. Registrations round-trip through URL query parameters `stac.<key>=<source>`, so a shared STAC Browser or Data viewer link carries its catalogs:

```ts
import { createCatalogRoot, readCatalogRegistrations, writeCatalogRegistrations } from '@observatory/data';

const registrations = readCatalogRegistrations(new URLSearchParams('stac.eopf=https://stac.core.eopf.eodc.eu/&stac.tessera=builtin(tessera)'));
const root = createCatalogRoot(registrations);           // a virtual catalog whose children are the registered catalogs, keyed
const eopf = await root.childNodes.find(node => node.pathId === 'eopf')!.get();
writeCatalogRegistrations(registrations);                // { 'stac.eopf': 'https://stac.core.eopf.eodc.eu/', 'stac.tessera': 'builtin(tessera)' }
```

`builtinCatalogs()` lists the quick picks: Earth Genome, the EOPF Sentinel Zarr Samples Service, a constructed **TESSERA** embeddings catalog and the HIKET catalog (`defaultBuiltinCatalogs`); an app offers its own list in its data context (`createDataContext({ catalogs })`), and the catalog functions take that context. The lab adds two sample catalogs published by the pipelines in [hamk-uas/cards-zarr-optim](https://github.com/hamk-uas/cards-zarr-optim): **Arctic TROPOMI CH4 Level 3** and **NASA Blue Marble: Next Generation**. Each STAC is generated with its Zarr store and published next to it on Azure Blob Storage as a root Collection of its own; registering it does not make the lab its root. The TESSERA catalog (`createTesseraCatalog`) has no published STAC: it lists the dataset versions and UTM-zone groups of the public Zarr store on Source Cooperative through S3 `ListObjectsV2`, and describes each zone as an Item with Datacube `cube:dimensions`/`cube:variables` read from the Zarr metadata. A STAC API landing page without `child` links lists its `/collections` (following `next` pages) as children. `createCatalogPathResolver` finds a node by its keyed path (for example `['eopf', 'sentinel-2-l2a', '<item id>']`), loading only the documents on the way.

What an app configures about loading is one immutable **data context** (`createDataContext`), passed to the loaders (`buildDataFrom(href, { context })`) and kept by every loaded component, so its children load the same way; there are no global registries, and several contexts can coexist in one page. Asset hrefs go through `resolveAssetHref(href, { context })`. `s3://bucket/key` hrefs resolve to AWS HTTPS endpoints, inferring the region from bucket names such as `us-west-2.opendata.source.coop` and using path-style URLs for dotted buckets; `resolveS3Href(href, endpoint)` targets other S3-compatible endpoints. Deployments add their own access routes and corrections (CORS proxies, a data lake's endpoint) as the context's `hrefResolvers`, and verified session-only repairs of published STAC documents as its `rewriters`; both run before the built-in rules. The context's `mirrors` fetch STAC documents from another URL (for example a development server's copy of a static catalog) while they keep their published hrefs; the STAC Browser then shows **Open local JSON** next to **Open JSON** for each mirrored document (`mirroredSTACHref`). STAC extension and Zarr convention schemas are fetched only from allowlisted hosts (`SCHEMA_HOST_ALLOWLIST`); `schemaHosts: 'any'` lifts the allowlist for apps that browse arbitrary catalogs, such as the lab. Each context keeps the schemas it fetched to itself.

### N-dimensional array data

`@observatory/data/ndarray` loads NetCDF3 (classic and 64-bit-offset) and NetCDF4 (HDF5), including gzip-compressed files, as labelled arrays whose buffers are jax-js `np.Array`s on the wasm device. Decoding uses [netcdfjs](https://github.com/cheminfo/netcdfjs) and [h5wasm](https://github.com/usnistgov/h5wasm); CF `_FillValue`/`missing_value` become `NaN` and `scale_factor`/`add_offset` are applied. `openNetCDF` reads bounded chunks on demand. Uncompressed NetCDF4 can use HTTP range reads in a worker; `.nc.gz` requires a complete download and decompression first, so large compressed assets need sufficient browser memory. Dispose datasets when done to free wasm memory.

```ts
import { resolveAssetHref } from '@observatory/data';
import { gridGeometry, loadNetCDF, selectDisplayVariable } from '@observatory/data/ndarray';

const dataset = await loadNetCDF(resolveAssetHref(asset.href, { context }));  // the app's data context
try {
  const flux = selectDisplayVariable(dataset)!;            // e.g. CO2_flux_net, dims [time, lat, lon]
  const { extent, flipY } = gridGeometry(flux);             // cell-edge extent in coordinate units
  const values = await flux.toTypedArray();                 // row-major Float32Array with NaN fill
} finally {
  dataset.dispose();
}
```

The data viewer reads Zarr v3 rasters through `@observatory/data/zarr`, sharing the [zarrita](https://github.com/manzt/zarrita.js) store/cache/codecs used by the basemap (patched for shard indexes at the start, see [patches/README.md](patches/README.md), and registering `zstddec`, `lpcodec` via `lpcodec-wasm`, and `jpeg` on demand). Grids are georeferenced by the [`spatial:`](https://github.com/zarr-conventions/spatial) and [`proj:`](https://github.com/zarr-conventions/geo-proj) Zarr conventions (`readZarrGrid`, affine north-up transforms in any EPSG projection) or by one-dimensional geographic coordinates; `multiscales` pyramids become overviews whose map rendering and hover/pin inspection sample the level appropriate for the map's zoom, while computations that fix or reduce a spatial grid (`mask`, spatial `sum`/`mean`/`weighted-sum`/`weighted-mean`, `area`, and `multiply` against a non-matching grid) require an explicit multiscale level choice (`level=`, `leftLevel=`, `rightLevel=`) with no default. Variable discovery needs consolidated metadata or STAC variable names (Datacube `cube:variables` or `bands`); dimensions come from `dimension_names` or `_ARRAY_DIMENSIONS`. A single extra dimension of up to 1024 entries (bands, embedding channels) is split into one raster per channel, named `name[dim=index]`, whose reads decode only that plane. Time comes from CF units, from companion CF bounds (`time_bnds`, including 64-bit nanoseconds) or, for unitless increasing integers, from calendar years; the latter two are reported as session-only Zarr metadata repairs. Small storage chunks (such as 32 × 32 inner chunks of a shard) are read in windows of at least 256 × 256 cells whose byte ranges share a few requests (`readZarrRegion`). Range requests are scheduled by size: chunks of megabytes get parallel requests of their own, and small neighbouring chunks of a shard are fetched together, up to 2 MiB per request, also across time steps when a computed series reads them. Missing labels and unsupported grids fail explicitly. Non-square geographic cells are displayed with nearest-neighbour resampling to square pixels; probes retain native values. Conversion of Zarr into `NdDataset`/`NdDataArray` remains separate from this viewer adapter.

The viewer skips a raster layer whose tiles in the current view would decode more than 512 MiB of storage chunks (`rasterReadBudget`), for example a whole 10 m UTM zone without coarser overviews, and shows **Zoom in to load** for it; the map's zoom range itself does not depend on the data.

Ambiguous time axes are rejected, not silently deduplicated or remapped: for example, a store with more date rows than measurement frames, or with repeated dates whose data differ, needs a provider-side repair before it can be displayed safely.

Session-only metadata repairs use `MetadataRewriteSession` from `@observatory/data/metadata`. Rules supply an identifier, reason, match predicate and transformation, not warnings or hand-written diffs. The runner clones JSON metadata and automatically generates the emergency warning, exact JSON diff, collected notice and console log for every actual change; no-op rules produce no notices. Lazy raster/Zarr repairs use the same session's `apply` operation, with streamed notices where appropriate. A failed transformation or notice recipient throws without releasing the changed metadata. The existing emergency-fix UI consumes these records, including records retained in cached raster metadata.

Catalog-specific repairs belong to the deployment that needs them, never built in: STAC `rewriters` and asset `hrefResolvers` in its data context, and raster source adapters in its map-viewer context (`createViewerContext({ sourceAdapters })`, `@observatory/map-viewer`) for raster metadata, selections and display defaults. See the [map-viewer documentation](packages/map-viewer/README.md#raster-source-adapters).

Remote assets must allow browser CORS requests (see [Serving data to web applications](#serving-data-to-web-applications-guidance-for-data-hosts)). A server that omits `Access-Control-Allow-Origin` cannot be read from web pages; the viewer and the STAC Browser name the URL and the likely cause ("the server is unreachable or does not allow access from web pages (CORS)") rather than bypassing the browser policy.

NetCDF range access first makes normal, cacheable requests. If the initial length request or a range read fails at the network level, it is retried once bypassing the HTTP cache (`cache: 'reload'` for the fetch, `Cache-Control: no-cache` for the synchronous range XHR), and a second failure names the asset and the likely cause. This recovers from a browser-cached copy without CORS headers, which a server can leave behind when it adds `Access-Control-Allow-Origin` only to requests that carry an `Origin` and sends no `Vary: Origin` on GET/206 responses: any earlier Origin-less request for the same URL (a direct link, an image, a no-cors fetch, possibly from another origin, since some browsers such as the VS Code integrated browser share the HTTP cache across origins) is cached without CORS headers and then served to later CORS requests. Sending `Access-Control-Allow-Origin: *` unconditionally at the server would remove the cause; see [Serving data to web applications](#serving-data-to-web-applications-guidance-for-data-hosts).

The map viewer reads tiled, single-band, north-up GeoTIFF/COG rasters in EPSG:3067 or EPSG:4326 using HTTP byte ranges and their internal resolution pyramids. It does not download full COGs. Rendering and map inspection sample the overview level appropriate for the map resolution. Header-derived band/dimension metadata is reported as a session-only rewrite. Unsupported grids, masks and multi-band files fail explicitly.

Zenodo file download links (`https://zenodo.org/records/ID/files/NAME?download=1`) lack CORS headers, so viewer asset requests are rewritten to the CORS-enabled API endpoint `https://zenodo.org/api/records/ID/files/NAME/content` (the `download` parameter is dropped; other queries are kept). Only `zenodo.org` record file links are rewritten. Unlike a silent access route such as a CORS proxy, this is a genuine correction of the STAC, so each affected viewer session shows a visible "Emergency STAC link fix" warning naming both links. The published STAC and its displayed links are unchanged; the asset `href` should be replaced at the source, after which the warning disappears.

A Collection whose `item_assets` describe a shared raster asset also offers its variables in the Variables tab; the Item rasters form one logical layer with one legend and visibility control. The native raster is represented as an aligned grid of Item partitions, not a merged in-memory image. Shared planning and bounded native-window reads in `@observatory/data` preserve Item provenance and allow reads across partition boundaries for future computation adapters. Published Collection and Item documents remain unchanged.

Separately, `loadGeoTIFF` decodes complete single-band GeoTIFFs (via [geotiff.js](https://github.com/geotiffjs/geotiff.js)) into the same shapes, and `createDataArray`/`createDataset` build datasets from typed arrays. `alignGrid`, `co2MassRaster` and `sumMasked` run on jax-js: they re-orient one grid onto another by coordinates (flipping north-up rasters against ascending-latitude NetCDF grids), convert an areal flux (mol m⁻² a⁻¹) to mass per cell (Mt a⁻¹) with a cell-area raster, and reduce a masked grid over its spatial dimensions with NaN treated as 0.

### Out-of-STAC and synthetic data

The data hierarchy is not limited to fetched STAC documents. `DataItemNode.local()` wraps a data file (e.g. a GeoTIFF) as an item with a single `data` asset, `DataItemNode.synthetic()` wraps a computed product, and `DataCatalog.local()` groups such items; `addItemNode()` appends items to any catalog or collection. Each node reports its `origin` (`'stac' | 'local' | 'synthetic'`), and local/synthetic nodes cache their array data behind `data()` until `disposeData()`.

## Observatory lab

The [`apps/lab`](apps/lab) app has five parts: the home page, this README rendered as HTML (raw HTML disabled, GitHub heading anchors, links to repository files opening on GitHub); **Best practices**, [`docs/best-practices.md`](docs/best-practices.md) rendered the same way except that list items whose text starts with a section number (`1.`, `2.1.`, …) have no bullet, so the page is edited as Markdown. Both pages have a section panel built from the document's headings (to level 3, without the leading title), on the left on wide screens and collapsible above the text on narrow ones; **API docs**, the TypeDoc reference of all packages in one site (`pnpm run docs`, generated into `apps/lab/public/api/` and not committed); the **STAC Browser**; and the **Data viewer**. The browser and viewer pages come from [`@observatory/explorer`](packages/explorer). The lab has no default catalog: the STAC Browser's root lists the catalogs registered in the page URL (`stac.<key>=<source>`), with a field for any STAC catalog or API URL and quick picks of the built-in catalogs (under **Sample catalogs**), and its share button copies the link with the registrations. It fetches the schemas of any STAC extension or Zarr convention a catalog declares (a data context with `schemaHosts: 'any'`), offers map zoom levels down to sub-metre pixels (`viewer.maxZoom: 22`), and offers the explorer's Finland boundaries, CO₂ unit preset and display presets in its viewer context (`apps/lab/src/main.ts`, installed with `createExplorer`). The lab is available in English, Finnish and Swedish (`/fi/…`, `/sv/…`); the README, Best practices and API docs are English. Routes are loaded on demand, so the home page does not initialize STAC validation.

The build emits localized entry points at `/`, `/en/`, `/fi/`, and `/sv/`, plus a static `index.html` for every in-app route (`/fi/viewer/`, `/sv/catalog/`, …; `@observatory/explorer/vite` `staticPages`), so history-mode URLs (no `#`) deep-link on static hosting without server rewrites. The app selects its language from the current pathname, so those URLs share the same JavaScript application code.

```sh
pnpm dev            # start the lab dev server at http://localhost:5173
pnpm build:lab      # produce a production build in apps/lab/dist
```

#### Builtin administrative boundaries
The explorer package bundles the National Land Survey of Finland's **Division into administrative areas (vector), 1:10 000, 2025** under **CC BY 4.0**, from the supplied Paituli shapefiles. Existing `builtin(finland_administrative)` links now use `SuomenValtakunta_2025_10k`. `builtin(finland_mainland)` is that boundary minus the Åland region, derived in the browser by polygon difference (`polygon-clipping`, loaded only when needed); use it as **Mainland Finland** for national totals that exclude Åland. Add layer also offers the 19 regions (*maakunnat*, Swedish *landskap*) from `SuomenMaakuntajako_2025_10k`, with selections saved as `builtin(finland_regions,01)` (Uusimaa), for example. Region selection can be changed in layer information in edit mode. Source Finnish/Swedish names and stable two-character `NATCODE` identifiers are retained. English mainland region names come from the `region` column in the PREBAS NBE workbook; the app adds **Åland** and **Finland**. The boundary generator preserves these translations as `nameEn` in both manifests, with separate English-name provenance rather than attributing them to NLS. Loaded GeoJSON properties expose `name:en`, `name:fi`, and `name:sv` alongside unchanged NLS attributes; selectors and map labels follow the UI language.
The checked-in [binary assets](packages/explorer/src/finland/boundaries-2025/) are gzip-compressed EWKB in EPSG:3067, decoded with OpenLayers and reprojected to WGS84 only when selected. All 20 files total 3,066,141 bytes; Finland alone is 236,753 bytes. Region selection downloads only its own file. The conversion preserves every coordinate and ring without simplification or rounding, validates a WKB round trip, and records source/output checksums and vertex counts in [the manifest](packages/explorer/src/finland/boundaries-2025/metadata.json). Apps bundle the files as assets resolved relative to the module (`new URL(…, import.meta.url)`), so they need no copies in their public folders.
To regenerate, place both shapefiles and their `.dbf`, `.shx`, and `.prj` companions in the repository's `temp` directory and run `pnpm --filter @observatory/explorer boundaries:build`. Alternatively pass an input directory after the command. Source shapefiles are not needed for normal builds or offline regression tests. `shapefile` is a development-only conversion dependency; there is no new runtime dependency.
Metadata is based on the supplied `tietotuoteseloste_kuntajako_2025_10k.pdf` and the [NLS product description](https://www.maanmittauslaitos.fi/en/maps-and-spatial-data/datasets-and-interfaces/product-descriptions/division-administrative-areas-vector), with licensing from [NLS's open-data terms](https://www.maanmittauslaitos.fi/en/opendata-licence-cc40). The areas describe **1 January 2025**, derive from cadastral boundaries, and include water: the product contains no coastline or land/water separation. Regions omit enclaves according to the product specification. These boundaries replace the earlier Finland geometry, so masks and computed national totals may change. Attribution and license links are available in layer information and computation provenance. The loader handles both ordinary binary `.wkb.gz` responses and hosts that set `Content-Encoding: gzip`, where Fetch has already decompressed the body.

Computation, caching and data-loader performance work, with baseline measurements and progress, is tracked in [docs/performance-plan.md](docs/performance-plan.md). [docs/stac-conventions.md](docs/stac-conventions.md) sets out the STAC conventions for Observatory STAC providers and dashboards (supported versions, field help and translations, warnings and hints, the Observatory variable extension, ICOS mapping, and the primary and navigation catalogs). [docs/semantics-extension-plan.md](docs/semantics-extension-plan.md) plans a separate STAC extension proposal for annotating variables, bands and table columns with vocabulary concepts.

### UI motion

When introducing or changing UI features, assess animations, transitions, and programmatic scrolling with `prefers-reduced-motion` enabled. Add targeted reduced-motion behavior where needed, preserving interaction and loading feedback. Avoid universal animation or transition duration overrides; reduced-motion behavior should be deliberate for each affected component.

### Map overlay layout

The implementation now lives in [`packages/map-viewer`](packages/map-viewer/README.md). The generic `/viewer/` route (`@observatory/explorer`) supplies navigation, locale, root-relative STAC ID resolution and the asset URL resolver. Both viewers share the layout engine, mobile chart preview, map-control styling and attribution measurement.

Viewer URLs use compact feature/layer aliases, for example `/en/viewer/?stac.tessera=builtin(tessera)&a=tessera.v1%252E1-dclimate.utm35&b=a.data%3A%3Aembeddings%5Bband%3D0%5D` (feature `a` is the zone Item under the registered catalog `tessera`, layer `b` its first embedding channel). Dots separate real IDs, not directory names; dots within IDs are percent-encoded. In an app with a single configured catalog the root is implicit. `center=<longitude>,<latitude>&zoom=<level>` sets the initial map view instead of fitting the data. Layer query order drives geometry/series drawing and chart order. Standalone region-of-interest geometry layers use app-registered builtins, for example `&g=builtin(finland_administrative)`. The **Data viewer** navigation link opens an empty viewer; its Layers plus button adds builtins, links to the STAC catalog, and creates binary geometry masks, elementwise products, spatial sum reductions, raster cell areas and unit conversions. Compute definitions are a lazy chunked graph stored in the URL, for example `&h=mask(b,g)&c=area(h)&i=multiply(h,c)&j=sum(i)` for raster input `b`. Cell areas use the WGS84 ellipsoid in square metres, preserve geometry masks, shrink non-spatial dimensions to length 1 for broadcasting, and ignore source missing values. Summation removes spatial dimensions and retains time as a chart; it does not regrid or implicitly apply area weights. Unit conversions define `1 from-unit = to-value to-unit` with exact symbolic input-unit matching; the demo registers an editable CO₂ mol/year to Mt/year preset. Matching explicit CF definitions share charts across features. The draggable Layers control lives at the top of the outer-right map-control region, including on mobile. See the package's Compute layers, Ordered Layers and Demo URLs sections for embedding, escaping and raster-adapter integration.

Each layer's circled **i** opens source rights and STAC links: ordinary layers show their source's full rights declarations straight away (no separate summary repeating the license), while computed layers show all original sources and their computation. Rights fields carry the titles and descriptions of the schemas their document declares (link relations such as `cite-as` keep their names). Rights declared on an Item's STAC Collection (for example the SMEAR stations' CC-BY-4.0 license and INAR/UH providers) are cited under the Item as **Collection: <title>** and count for the no-license notice; every STAC source (Item, its Collection and Collection members) has a **View in STAC catalog** link besides its source document, built from catalog paths rather than URLs; the Collection is read through the Item's `collection` link once per session (reusing Collections already loaded while resolving the catalog path). The generic viewer's pen, in the site header beside share, enables editing; shared views start in viewing mode and empty views start editable. The Layers header contains **Add layer** while editing; computed titles carry inline calculator icons, also shown with layer-type icons in computation input lists. Saving input, operation, name or unit-override changes updates the URL while preserving layer IDs and downstream references. Edit-mode visibility persists (`hidden=b,d`); viewing-mode visibility is temporary and resets to saved settings when editing starts. Layer information offers **Keep listed in viewing mode even when hidden** (`listed=b,d`) for optional layers in shared views and **Hide bounding box / geometry** (`noOutline=b,d`) for source and computed layers without hiding their data. **Custom view with user-defined computation** occupies a fixed top-left layout slot: results are user-supplied computations, not published data products or service-endorsed results. Its title is a transparent map control; expanded panels retain blurred backgrounds and rise above other map elements. Source rights still apply; the view does not grant permission to publish derived data. Missing rights metadata is explicit, not treated as permission. Computed raster and reduction cursors use source nominal dates without changing native timestamps or integration bounds. Masked-variable hover labels preserve their source identities, and geometry-selected cell-edge boxes propagate through masks, products and spatial reductions without raster-value downloads.

Map geometries, bounding boxes and points are labeled in the Data Viewer. The selected outline and label use the map controls' bright green. Identical geometries share one label, using the topmost visible layer with labels enabled. **Hide map label** in Layer information persists as `noLabels=b,d`, independently of hiding an outline or the data. Raster color-scale limits changed from their defaults in edit mode persist as `colorMin=d:0` and `colorMax=d:15000` (layer alias and finite number); outside edit mode legend limits can still be adjusted for the session and reset to the saved scale. Labels remain above rasters; nearby labels are decluttered as the map zooms.

The shared `@observatory/data/units` library parses and calculates symbolic unit products, quotients and integer powers, combining repeated factors and cancelling numerator/denominator powers. It supports CF notation, superscripts, grouped expressions and qualified symbols; `mol mol / m2 / m2` displays as `mol² / m⁴`. It does not convert units or rescale values. Computed-layer unit overrides change metadata only, propagate downstream, and persist in the URL's `units` map.

Expanded map attribution is in normal layout flow: opening it enlarges its overlay item and, as needed, its row or column and map-fit padding. One panel uses the thematic description's surface style, with credits wrapping around the circled information button. The button stays in a corner without its halo: centered top/bottom docks use the right corner, and centered left/right docks use the top corner. Other docks use the corresponding corner. Wrapped text is measured to keep long credits inside the panel. Collapsing restores the icon-sized footprint and halo. The thematic description remains a floating disclosure.

Controls can declare an optional reactive `OverlayItem.minWidth` CSS length. The layout applies it to the control wrapper and propagates the largest minimum to its top/bottom alignment group, allowing groups and their controls to wrap instead of squeezing below usable widths. Minimums are capped to the available width on small screens. The thematic selector declares its existing desktop (26.5rem) and compact (23.5rem) widths through this general API.

ROI auto-fit uses a minimum-size guard: if both ROI width and height are below 50% of the corresponding map dimensions, the effective fit rectangle expands proportionally until one reaches 50%. Its center is preserved where possible and shifted inward at map edges. This changes only map-fit padding, not overlay layout; an ROI with only one dimension below 50% is unchanged.

[`MapOverlayLayout.vue`](packages/map-viewer/src/viewer/MapOverlayLayout.vue) owns UI overlay placement, independently of map geometry and raster layers. Add an `OverlayItem` to its `items` prop and supply a named slot matching the item's stable `id`. Controls (the default kind) use only the border regions `top`, `left`, `right`, and `bottom`; items with `kind: 'chart'` use `charts` (left of the ROI) or `charts-right` (right of the ROI), independently or together. Each item specifies an `alignment` (`start`, `center`, `end`); `grow` lets a control use available row width. Pointer/touch drop targets and keyboard navigation expose only regions permitted for the item's kind, and invalid drops leave placement unchanged. Invalid initial regions fall back to `top` for controls or `charts` for charts. The invisible ROI is never a docking target. No control-specific screen coordinates or collision offsets are needed. The Data viewer (`MapDataViewer`) and the HIKET thematic pages (in the `hiket-viz` repository) use it.

Charts also accept the `below` destination: drag to the strip at the map's lower edge or into the below-map chart stack, then drag back to either chart overlay lane. Keyboard region cycling includes Below map. Explicit below-map choices survive viewport changes; automatic narrow-screen stacking preserves the chosen desktop destination instead of replacing it. Individual charts can remain overlaid while others are below. Below-map charts form a centered ordered stack; neighbor insertion controls their order rather than start/center/end alignment.

Controls can determine their own maximum dimensions through optional `OverlayItem.maxWidth` and `maxHeight` CSS length/percentage strings (including `calc()`), updated reactively with their configuration. Omit a limit to retain the default sizing. Limits apply to the actual flex item, so growth and docking alignment respect its visible size; maximum width is also clamped to the available container width. Time declares `maxWidth: '48rem'` through this API. The engine has no Time-specific sizing rules. These limits do not add clipping or scrolling; controls remain responsible for fitting their content within any height limit.

The top and bottom flex rows wrap controls; the middle row contains left controls, left charts, an invisible ROI, right charts, and right controls. Regions and floating handles are not scroll containers: vertical wheel and touch gestures over controls scroll the whole page. If controls need more height, the workspace grows to fit their measured content and a minimum ROI instead of clipping content or introducing nested scrolling. Decorative halo overflow does not contribute to that minimum. The timeline and thematic carousel retain intentional horizontal scrolling. A `ResizeObserver` measures the ROI and emits OpenLayers-compatible `[top, right, bottom, left]` padding; wire the `padding` event to the map. Content changes inside overlays (such as a streaming chart re-rendering) re-observe the layout elements only when the set of observed elements changed; size changes are reported by the observer itself. External OpenLayers controls such as attribution use a normal overlay slot as their target.

Items with `kind: 'chart'` move below the map only on screens narrower than 1070px, retaining the 48px gradient overlap; on wider screens they stay over the map and their lane scrolls when the window is short. Below-map charts fill the available width up to their own `maxWidth` and remain centered; there is no engine-wide chart width cap. The annual chart declares `maxWidth: '64rem'`. Vue Teleports preserve chart/control instances during relocation. Drag handles reserve no layout space: hovering an item or focusing its handle shows a floating balloon in the browser's top layer, above clipped regions. On touch screens handles remain hidden; holding a control for 550ms enables dragging and reveals only its handle. Moving before activation cancels the hold so normal scrolling and short taps keep working. Inputs retain their native interaction. Keyboard users focus a handle, press Enter or Space to start, use Up/Down for the region and Left/Right (or Home/End) for alignment, then confirm with Enter or Space; Escape cancels. Placements last for the lifetime of the mounted layout, including responsive changes, but are not saved across reloads. The optional `labels` prop localizes move controls and announcements.

Dragging beside another item inserts before or after it, with an insertion line marking the position. This changes order even within the same region and alignment: horizontally in the top/bottom rows (including wrapped rows), vertically in the side columns and chart stacks. It works for controls and multiple charts, including charts stacked below the map on small screens. The destination inherits the neighbor's region and alignment. Order survives responsive changes without remounting item content, but is not saved across reloads. Escape or pointer cancellation leaves the previous order unchanged.

Cross-axis alignment is automatic: all controls align toward their region's outer map edge (top, bottom, left, or right), including when neighboring controls expand. There is no per-item cross-axis setting. The `alignment` field still controls start/center/end placement along a region; chart alignment is unchanged.

## Serving data to web applications: guidance for data hosts

This section is for whoever operates the web server, object storage (S3, Ceph RGW, MinIO, Azure Blob, ...), CDN or proxy that serves data files and STAC documents. It applies to any public data that web applications should read directly in the browser, not only to this viewer. Each point lists what to configure and why it matters.

### 1. Allow cross-origin reads (CORS), preferably unconditionally

Browsers only let a web page from another site read a file if the response says so. For public data, send this header on **every** response for the data and STAC paths, preferably **whether or not the request contains an `Origin` header**:

```http
Access-Control-Allow-Origin: *
```

- **Every** means `GET` and `HEAD`, full (`200`) and partial (`206`) responses, `304 Not Modified`, redirects, and errors (`403`, `404`, `416`, `5xx`). Without it on errors, the browser reports a misleading CORS error instead of the actual status.
- **Unconditional** is preferred because browser caches do not separate responses by `Origin`. If a server adds the header only when `Origin` is present, a request made without one (a plain link, an image, a download, another tool) gets cached without the header. The browser then reuses that copy for a later web-app request and blocks it, until the cache entry expires or the user clears the cache. Clients can recover by retrying without the cache, as this viewer does, so conditional CORS headers, such as those from native object-storage CORS rules, are acceptable (see [Backend notes](#backend-notes)).
- **No `Vary: Origin` is needed** with `*`, because the response no longer depends on the origin. Adding it anyway only makes shared caches store a copy per origin.
- **If access must be restricted** to an allowlist of origins, or uses cookies or credentials (where `*` is not allowed): echo the allowed origin and send `Vary: Origin` on **all** responses for those URLs, including responses to requests without `Origin`. Sending `Vary` on only some responses does not prevent the problem above.

Also expose the response headers that range-reading clients need:

```http
Access-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, ETag, Last-Modified
```

### 2. Answer preflight requests

For some cross-origin requests the browser first sends an automatic `OPTIONS` request (a *preflight*) to ask permission. It does so, for example, when the request carries headers such as `Range` or `Cache-Control`. If the preflight fails, the real request is never sent. Reply with a `2xx` status (not `403` or `405`) and:

```http
Access-Control-Allow-Origin: *
Access-Control-Allow-Methods: GET, HEAD, OPTIONS
Access-Control-Allow-Headers: Range, Cache-Control, If-None-Match, If-Modified-Since
Access-Control-Max-Age: 7200
```

`Access-Control-Max-Age` lets browsers reuse the answer instead of repeating the preflight (browsers cap it, Chromium at 2 hours).

### 3. Support byte-range requests

Large rasters (COG, NetCDF4/HDF5, Zarr shards) are read in pieces, never downloaded whole. For a request with `Range: bytes=START-END`:

- **Partial response:** reply `206 Partial Content` with exactly the requested bytes, `Content-Range: bytes START-END/TOTAL` and a matching `Content-Length`.
- **Advertising support:** send `Accept-Ranges: bytes`, and an accurate `Content-Length` on `HEAD` and full `GET`. Clients use these to learn the file size before reading.
- **Invalid ranges:** reply `416 Range Not Satisfiable` for ranges past the end, not `200` with the whole file.
- **No transparent compression** (`Content-Encoding: gzip`/`br`) for binary data files: byte offsets then refer to the compressed stream and range reads break. Compression is fine for JSON and CSV, which are read whole.

### 4. Make caching predictable, for both changing and final data

Browsers and CDNs keep copies of responses. Without instructions they guess how long a copy stays valid, typically a fraction of the time since `Last-Modified`, which for an older file can be hours or days. A user can then see an outdated mixture of old and new pieces of the same dataset. So always send `Cache-Control`, `ETag` and `Last-Modified`, and pick the cache lifetime by whether the data can still change.

**Data that may still change in place**, for example a Zarr store that receives new time steps into existing chunks or shards, a NetCDF file that is rewritten, or STAC documents:

- **Revalidate before reuse:** send `Cache-Control: no-cache`. Despite its name this allows caching, but makes the client ask the server each time whether its copy is still current. If nothing changed, the answer is a small `304 Not Modified` without the data, so this stays cheap. A short lifetime such as `max-age=300` is an alternative if a few minutes of delay is acceptable.
- **Validators must change with the content:** the `ETag` and `Last-Modified` of an object must change whenever its bytes change. Object stores do this automatically when an object is overwritten; check this for custom servers and proxies.
- **Write each object in one step:** upload a chunk, shard or file as a single replacement (an object-store `PUT`, or write to a temporary name and rename), so readers never receive a half-written object.
- **Write data before metadata:** for Zarr, first write the new or changed chunks and shards, and only then the metadata that makes them visible, such as an enlarged array `shape` in `zarr.json` (or `.zarray`, and `.zmetadata` if consolidated). Update STAC last. A reader that already has the old metadata keeps reading a consistent older view; one that gets the new metadata finds all its chunks in place.
- **CDN:** after an update, purge or invalidate the changed objects, or keep the CDN lifetime as short as the browser lifetime.

**Data that will no longer change**, for example a finished year, a released dataset version, or a DOI-registered file:

- **Cache for a long time:** send `Cache-Control: public, max-age=31536000, immutable`. Clients then reuse their copy without asking the server again.
- **Corrections get a new URL:** this only works if the bytes at that URL truly never change. To correct such data, publish the new version under a new path (for example a version or date in the path) and update the STAC links, rather than overwriting it.

The two cases can coexist in one store: long-lived caching for past chunks that are final, and `no-cache` for the metadata and the chunks still being appended to. This needs per-path rules on the server or CDN.

**Tip: keep archived and live data apart.** Put final, archived data and data that is still being updated in separate buckets, or at least under separate top-level path prefixes, for example `.../archive/` and `.../live/`. Each can then get one cache rule (bucket default, prefix rule or CDN behavior) instead of rules per file. Moving a dataset to the archive becomes a one-time copy to a new URL followed by a STAC link update, and no long-cached archive copy ever needs purging. A Zarr array whose past and current time steps share chunks or shards cannot be split this way. For such stores, close a period by writing it to a separate store, for example one store per year.

### 5. Use stable, direct HTTPS URLs

- **Direct file URLs:** STAC asset `href` values should point at the file itself over HTTPS, not at a landing or download page. Download endpoints often lack CORS headers even when the platform has a CORS-enabled API. Zenodo's `/records/ID/files/NAME?download=1` versus `/api/records/ID/files/NAME/content` is one such case.
- **Redirects:** every hop of a redirect chain also needs the CORS headers, and the final host must support range requests.
- **No `s3://` hrefs** unless a public HTTPS mapping is documented: browsers cannot read `s3://` URLs.
- **Real 404s:** a missing file should return `404`, not `200` with an HTML error page.
- **Correct `Content-Type`:** for example `application/x-netcdf`, `image/tiff; application=geotiff; profile=cloud-optimized`, `text/csv`, `application/json` / `application/geo+json`.

### 6. Prefer file layouts that suit partial reads

- **Cloud-Optimized GeoTIFF:** tiled, with internal overviews.
- **NetCDF4/HDF5:** chunked datasets with moderate chunk sizes.
- **Avoid whole-file compression** such as `.nc.gz` for large rasters: it forces a complete download and decompression before any value can be read. Internal, per-chunk compression is fine.

### Backend notes

- **Object storage:** S3-style bucket CORS rules (Amazon S3, Ceph RGW, MinIO and similar) typically add CORS headers only when the request carries an `Origin` header. This is acceptable: a plain bucket CORS rule allowing `GET` and `HEAD` from any origin is enough, and the caching problem in point 1 is rare and recoverable on the client side. It is not worth adding a proxy for. If a reverse proxy, CDN or gateway is already in front of the storage anyway, it can add the header unconditionally.
- **CDN:** make sure its cache key and stored headers follow the same rule: either always `*`, or `Vary: Origin` honored on all responses.
- **Proxy examples:**
  - nginx: `add_header Access-Control-Allow-Origin "*" always;` (the `always` parameter covers error responses).
  - Apache: `Header always set Access-Control-Allow-Origin "*"`.

### Quick checks

Replace `URL` with a data file URL. Each command that sends an `Origin` header should print `Access-Control-Allow-Origin: *`.

```sh
# Without Origin: ideally the header is still present (point 1; optional with native object-storage CORS rules)
curl -sI "URL" | grep -iE "access-control|vary|cache-control|accept-ranges|content-length"

# Range request from a web page: expect 206, Content-Range and the CORS header
curl -s -o /dev/null -D - -H "Origin: https://example.org" -H "Range: bytes=0-99" "URL"

# Preflight: expect 2xx with the allowed methods and headers
curl -s -o /dev/null -D - -X OPTIONS -H "Origin: https://example.org" \
  -H "Access-Control-Request-Method: GET" -H "Access-Control-Request-Headers: range,cache-control" "URL"

# Missing file: expect 404, still with the CORS header
curl -sI -H "Origin: https://example.org" "URL-that-does-not-exist"
```

## Library contracts

- `component.stac.raw` preserves document fields for inspection. Typed `links` and `assets` expose only structurally checked entries; unresolvable URLs are omitted from navigation and reported as warnings. Missing schema-required fields still reject the document.
- Relative links and assets resolve against the final HTTP response URL, including redirects.
- Both catalogs and collections expose lazy `childNodes` and `itemNodes`. Concurrent `get()` calls share a promise, and failed loads can be retried.
- `properties` retains prototype-based inherited lookup for compatibility. `ownProperties` exposes local metadata; `effectiveProperties` materializes inherited metadata as an enumerable, serializable record. `materializeProperties()` is also available directly.
- Metadata-only consumers can import from `@observatory/data/metadata` without importing Ajv. Validators initialize on the first validation request.

## Maintenance

The Observatory extension source lives in the [schemas/observatory](schemas/observatory)
submodule of
[observatory-stac-extension](https://github.com/sklvarjo/observatory-stac-extension).
Edit [schemas/observatory/schema.json](schemas/observatory/schema.json),
not its generated copy under [packages/data/src/schemas/observatory/schema.json](packages/data/src/schemas/observatory/schema.json).
It is an unreleased, continuously developing schema: its unversioned URL may change
incompatibly without a version bump. Pages deployment follows `main`; the local
submodule remains pinned to the commit recorded by this repository.
Data-package and web dev/build commands synchronize the copy at startup, without
fetching remote schemas or advancing the submodule commit.

After editing the schema during a running dev session, run
`pnpm --filter @observatory/data schemas:generate`; Vite reloads the changed copy.
This command also updates other vendored schemas' translations and the registry.
Paths resolve relative to the scripts, not the working directory. `schemas:check`
verifies submodule/copy consistency, translations and the registry without writes;
CI checks this before building. Initialize a missing checkout with
`git submodule update --init --recursive`.

Commit schema changes in the extension repository, then commit the updated
submodule pointer and generated copy in this repository. Ordinary submodule
initialization uses the pinned commit; `git submodule update --remote schemas/observatory`
explicitly advances to the configured branch. The standalone in-situ schema is
retired; its fields are part of the combined Observatory extension.

STAC core and the supported STAC extensions come from the
[schemas/stac-schema-explorer](schemas/stac-schema-explorer) submodule of
[stac-schema-explorer](https://github.com/hamk-uas/stac-schema-explorer), whose copies
give every field a title and a description and list allowed values as `oneOf` of titled
constants; its tests prove they validate exactly like the published schemas. The same
submodule provides the format and convention schemas of [embedded metadata](docs/embedded-metadata.md)
with their `registry.json` and `crosswalk.json`; they are copied to `embedded/` and
`zarr-conventions/` and load lazily through the generated `lazy-schemas.ts`.
`schemas:generate` ([sync-schemas.mjs](packages/data/scripts/sync-schemas.mjs)) copies the
schemas listed there into `packages/data/src/schemas/` and adds the Finnish and Swedish
translations of STAC core from [schema-i18n.mjs](packages/data/scripts/schema-i18n.mjs);
`schemas:check` fails if a STAC core title or description has no translation. To take
newer documentation, run `git submodule update --remote schemas/stac-schema-explorer`,
then `schemas:generate`, translate any new STAC core texts it lists, and commit the
submodule pointer with the generated copies. When the registry gains a convention, add
its schema (and the schemas it `$ref`s) to the `EMBEDDED` list of `sync-schemas.mjs`;
a schema without `$id` gets its URL as `$id` in the copy.

The same submodule is a pnpm workspace package: `@observatory/data` imports the netCDF and
TIFF metadata readers from `stac-schema-explorer/readers` (see
[embedded metadata](docs/embedded-metadata.md#readers)). Initialize submodules before
`pnpm install`, also in checkouts that pin this repository, such as hiket-viz.

### STAC scan audits

Dataset-specific CF reviews and scan suggestions for a catalog are not part of the Observatory extension. `packages/data/scripts/audit-observatory.mjs --name <catalog>` reviews a local mirror under `temp/<catalog>-stac/` and writes `docs/audits/<catalog>-stac/`: `variable-audit.md` is the human-readable review, `variable-audit.json` retains source occurrences and reviewed CF definitions, and `scan-hints.json` contains validated patch suggestions. They are not public web assets or schema files, and belong with the deployment that publishes the catalog. The browser consumes the compact generated [observatory-variable-hints.json](packages/data/src/observatory-variable-hints.json) through the metadata linter; these reviews currently affect scan hints only.

The browser presents proposed metadata edits as contextual JSON diffs with line
numbers, syntax highlighting, `+`/`-` indicators, and distinct addition/removal
colors and border styles. Conditional alternatives retain their provider-confirmation
warnings. Previews never modify catalog data. Audit exports retain machine-readable
JSON Patch operations; only their browser presentation changes.

To regenerate, prepare the local catalog mirror under `temp/<catalog>-stac/` and the
CF v95 XML at `temp/cf-standard-name-table-v95.xml`, then run:

```sh
node packages/data/scripts/audit-observatory.mjs --name <catalog>
pnpm --filter @observatory/data build
node packages/data/scripts/audit-observatory.mjs --name <catalog> --check-hints
```

The build refreshes the compiled linter before validating the new hints. The final
command writes the patch report and checks schema validity and patch idempotence.
Conditional CF assignments still require provider confirmation. A CF standard name
does not prescribe a provider's column title or description; dataset-specific reviews
are not embedded as conditional rules in the generic extension schema.

`@hamk-uas/jax-js-nonconsuming`, `dlm-js` and `lpcodec-wasm` are installed from vendored tarballs in `packages/data/vendor/`; see the README there for why they are vendored and how to switch to published packages.

Each app's route/locale manifest (`createSiteRoutes` in `@observatory/explorer/site`) drives both routing and static page generation. Runtime public-image links use the deployment base, including repository-subpath hosting. Catalog `node` bookmarks use dot-separated STAC IDs below the root (the registration key comes first when catalogs are registered); literal dots within IDs are percent-encoded before joining. Prefetching is limited to the first 12 children with at most four concurrent loads and does not block rendering the selected node.

The STAC Browser and Data viewer use separate, reusable named tabs, so each retains its own mounted state and scroll position. The catalog uses STAC to describe and link datasets and their files. Users switch with the browser's tab controls; browser policies control whether a new viewer appears as a tab or window. For Items, **Variables** is the first and default detail tab. It embeds source details, variable selection and sampling settings without the Source selector or load-status/refresh controls. Its **View data** action sends the selected variables to the viewer over `BroadcastChannel`, opening it if needed, without navigating away from the catalog. With data already in the live viewer, the action becomes **Add to view** and a separate **Reopen viewer** button switches to that tab without changing its selection. Every catalog link in the viewer (**View in STAC catalog** in layer and chart information, **View details in STAC Browser** in source notices, the Add layer panel's catalog link) switches to the paired catalog tab and shows the node there, opening that tab under its workspace name only when none exists; it never opens a separate, unpaired catalog tab, whose **Reopen viewer** could not switch back. Modified clicks (new tab) still carry the workspace, so such a tab stays connected. If a paired tab answers over the channel but cannot be reached as a window (it was opened without an opener), switching closes the blank tab the lookup created, keeps the workspace instead of starting an empty viewer, marks the other tab's icon and explains where it is. Both use the Open JSON button styling; opening actions have an outward-arrow indicator. Existing viewer tabs are not focused by additions. The viewer confirms the change before the button shows **Added to view**, and switches to edit mode so the added layers can be arranged, computed with or removed right away. Re-adding a feature appends only missing variables, preserving all existing variables, aliases, layer order, and other features. Remove unwanted variables in the viewer itself.

Each pair uses a `workspace` query parameter to hand its channel identity to a newly opened tab, and session storage to keep it across reloads. Each fresh viewer gets a new workspace ID, and the catalog switches its stored pairing, channel, and window name to that ID; it drops any older `workspace` parameter from its own URL, so a reload keeps the new pairing and a copied catalog URL does not join the workspace. A ready/state handshake delivers additions made before the viewer starts, and request IDs suppress duplicate delivery. Closing the viewer clears the browser's remembered features/layers and re-enables **View data**; clicking it starts a fresh viewer containing only the current selection. Reusing a live viewer does not change the ID. Departure messages and closed-window checks detect the closed viewer. Viewer selections are synchronized from live tabs rather than restored from browser storage. The closed viewer's URL remains unchanged, so the browser's **Reopen closed tab** action can restore its feature/layer selection; chart layout is not encoded in the URL. It reconnects to the catalog only if no replacement viewer has been opened. Otherwise it remains in its old workspace and cannot receive the new pair's additions or change its connection state. Missing viewers and blocked popups produce actionable errors. Viewer URLs remain shareable. A green favicon dot marks an unseen addition in an inactive viewer and clears when it gains focus; it does not indicate that all data has finished loading. This uses no notification permission. The cross-tab protocol and notification behavior belong to the web app, not the map-viewer package.

The debug **Scan** also performs the former **Verify CSV columns** inspection on the first CSV asset of each CSV-backed Item, with up to four concurrent inspections. Header discrepancies, sampling/timezone warnings, and inspection failures appear in the scan report under **CSV inspection**. Stopping a scan aborts its inspection requests. This is a sample-asset check, not validation of every CSV asset in an Item.

Explorer and lab tests cover navigation races, retry, disposal, malformed metadata rendering, tab pairing, README rendering and docs path containment. The deployment workflow runs offline tests and typechecks before publishing.

## Deploying the lab to GitHub Pages

The lab is deployed by the [`Deploy the Observatory lab to GitHub Pages`](.github/workflows/deploy-pages.yml) workflow, which builds the packages, the API docs and `apps/lab`, runs the typechecks and tests, and publishes `apps/lab/dist` on every push to `main`.

The Vite `base` is set to `./` (relative) in [apps/lab/vite.config.ts](apps/lab/vite.config.ts) so assets resolve whether Pages serves the site at the domain root (e.g. `https://<name>.pages.github.io/`) or under a `/<repo>/` subpath. No change is needed if you rename the repository.

One-time setup you need to do in GitHub:

1. Push this repository to GitHub with the default branch named `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` (or run the workflow manually from the **Actions** tab via **Run workflow**).

After the workflow finishes, the site URL appears in the workflow run's **deploy** job and under **Settings → Pages**.

## License

Licensed under the [Apache License, Version 2.0](LICENSE). See [NOTICE](NOTICE) for third-party software, schema, and bundled data notices (including the National Land Survey of Finland boundaries, which remain under CC-BY-4.0).

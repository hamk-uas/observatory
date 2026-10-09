# observatory

A TypeScript monorepo for working with [STAC](https://stacspec.org/) (SpatioTemporal Asset Catalog) data.

## Packages

- **[`@observatory/map-viewer`](packages/map-viewer)** - reusable Vue map viewer, synchronized charts, timeline and responsive overlay layout.
- **[`@observatory/data`](packages/data)** — pure STAC document objects plus a separate lazy data hierarchy that can walk catalogs, collections, and items.
- **[`@observatory/web`](apps/web)** — a Vue 3 + Vite web app that currently serves as a demo for HIKET data visualization and may be repurposed in the future.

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
| `pnpm build`     | Build all packages.                             |
| `pnpm build:web` | Build the data package and the current web app. |
| `pnpm dev`       | Start the current web app dev server (Vite).    |
| `pnpm typecheck` | Type-check without emitting.                    |
| `pnpm test`      | Build and run the offline library and web regression tests. |

The `@observatory/data` package also exposes `pnpm --filter @observatory/data test:live`, which runs integration tests against a live remote STAC catalog and therefore requires network access.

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

### N-dimensional array data

`@observatory/data/ndarray` loads NetCDF3 (classic and 64-bit-offset) and NetCDF4 (HDF5), including gzip-compressed files, as labelled arrays whose buffers are jax-js `np.Array`s on the wasm device. Decoding uses [netcdfjs](https://github.com/cheminfo/netcdfjs) and [h5wasm](https://github.com/usnistgov/h5wasm); CF `_FillValue`/`missing_value` become `NaN` and `scale_factor`/`add_offset` are applied. `openNetCDF` reads bounded chunks on demand. Uncompressed NetCDF4 can use HTTP range reads in a worker; `.nc.gz` requires a complete download and decompression first, so large compressed assets need sufficient browser memory. Dispose datasets when done to free wasm memory.

```ts
import { resolveS3Href } from '@observatory/data';
import { gridGeometry, loadNetCDF, selectDisplayVariable } from '@observatory/data/ndarray';

const dataset = await loadNetCDF(resolveS3Href(asset.href, 'https://lake.fmi.fi'));
try {
  const flux = selectDisplayVariable(dataset)!;            // e.g. CO2_flux_net, dims [time, lat, lon]
  const { extent, flipY } = gridGeometry(flux);             // cell-edge extent in coordinate units
  const values = await flux.toTypedArray();                 // row-major Float32Array with NaN fill
} finally {
  dataset.dispose();
}
```

The data viewer reads geographic Zarr v3 rasters through `@observatory/data/zarr`, sharing the [zarrita](https://github.com/manzt/zarrita.js) store/cache/codecs used by the basemap (patched for shard indexes at the start, see [patches/README.md](patches/README.md)). It reads native chunks, handles padded edges and CF packing, and supports one-dimensional geographic/time coordinates and `(time, 2)` time bounds. Variable discovery needs consolidated metadata or STAC variable names; dimensions come from `dimension_names` or `_ARRAY_DIMENSIONS`. Missing labels and unsupported grids fail explicitly. Non-square geographic cells are displayed with nearest-neighbour resampling to square pixels; probes retain native values. Conversion of Zarr into `NdDataset`/`NdDataArray` remains separate from this viewer adapter.

TROPOMI Items use explicit, reported **session-only STAC rewrites**: monthly `{date}` asset URLs become `YYYYMM` from the Item ID, and yearly Zarr bucket-root URLs use the store path published in `alternate.s3.href`. Nonstandard `cube:variables` arrays are rewritten to Datacube name-keyed objects, preserving declared names, units and descriptions and using verified native dimensions. Monthly NetCDF time coverage comes from `datetime_start`/`datetime_stop`. The verified Arctic TROPOMI 2018-2026 Zarr stores also receive a **Zarr-level spatial/proj metadata rewrite**, defining orthogonal uniform latitude/longitude grids and generating cell centers without any spatial-coordinate downloads. Every native mesh cell was verified against this grid. Native `[year, month, day]` chunks are still read and validated to preserve genuine date gaps; yearly stores contain daily samples, not annual averages. Rewrite warnings and diffs are shown in source details; published STAC and data are unchanged.

All four TROPOMI Collections (CH4, CO, NO2 and SIF) also expose their measurement and uncertainty variables directly in the STAC Browser's Variables tab. The existing Collection adapter uses a session-only `item_assets` rewrite to combine the yearly Zarr Items into daily series. Up to four yearly stores are inspected concurrently before native-date timeline availability is published; validated coordinate metadata survives file-session eviction, and measurement chunks load only as needed. Invalid stores produce explicit year-specific diagnostics rather than invented dates. Each TROPOMI layer uses a sequential purple-to-yellow color map with independently editable minimum and maximum bounds from stored display presets. No raster performs on-the-fly color-range sampling. Global footprints are replaced by matching globe icons after the Layers titles in Data Viewer; regional outlines and catalog previews remain unchanged. Other datasets retain their palette and existing fixed presets, with fixed generic defaults when none are stored. The [map-viewer documentation](packages/map-viewer/README.md) lists the grids/defaults and explains why separate yearly Items remain preferable to one Item with yearly assets.

Ambiguous time axes are rejected, not silently deduplicated or remapped. In particular, the inspected NO2 2018 store has 304 date rows but 303 measurement frames, with repeated dates whose corresponding data differ. It needs a provider-side repair before it can be displayed safely.

Session-only metadata repairs use `MetadataRewriteSession` from `@observatory/data/metadata`. Rules supply an identifier, reason, match predicate and transformation, not warnings or hand-written diffs. The runner clones JSON metadata and automatically generates the emergency warning, exact JSON diff, collected notice and console log for every actual change; no-op rules produce no notices. Lazy raster/Zarr repairs use the same session's `apply` operation, with streamed notices where appropriate. A failed transformation or notice recipient throws without releasing the changed metadata. The existing emergency-fix UI consumes these records, including records retained in cached raster metadata.

PREBAS (`ecosystem-modelling.uh-prebas-data`) has narrowly scoped, session-only repairs before STAC validation: the two published Items receive the missing `collection: "uh-prebas-data"` from their verified Collection link, and the Collection's broken parent/root links and relative self link are corrected. The known NBE bounding box is expanded to enclose its existing polygon (east edge 32°); geometry coordinates are not changed. PREBAS repair notices appear above the catalog tabs, including for Collections and Items without previewable data; field-level metadata warnings and console logging are also retained. The repairs match the exact source URLs and known faulty fields, leave published documents and data unchanged, and stop applying once the source fields are corrected. These metadata repairs do not infer workbook semantics. The national-carbon-balance method uses the separate app-provided PREBAS parser described below; arbitrary XLSX catalog assets remain downloads rather than automatically inferred chart sources.

Remote assets must allow browser CORS requests (see [Serving data to web applications](#serving-data-to-web-applications-guidance-for-data-hosts)). The inspected `tropomi-co-l3.data.lit.fmi.fi` monthly gzip endpoint serves the file but omits `Access-Control-Allow-Origin`; its URL rewrite and decoder work, but direct browser loading needs the provider to enable CORS. The viewer reports this fetch failure rather than bypassing the browser policy.

NetCDF range access first makes normal, cacheable requests. If the initial length request or a range read fails at the network level, it is retried once bypassing the HTTP cache (`cache: 'reload'` for the fetch, `Cache-Control: no-cache` for the synchronous range XHR), and a second failure names the asset and the likely cause. This recovers from a browser-cached copy without CORS headers, which `lake.fmi.fi` can leave behind because it adds `Access-Control-Allow-Origin` only to requests that carry an `Origin` and sends no `Vary: Origin` on GET/206 responses: any earlier Origin-less request for the same URL (a direct link, an image, a no-cors fetch, possibly from another origin, since some browsers such as the VS Code integrated browser share the HTTP cache across origins) is cached without CORS headers and then served to later CORS requests. Sending `Access-Control-Allow-Origin: *` unconditionally at the server would remove the cause; see [Serving data to web applications](#serving-data-to-web-applications-guidance-for-data-hosts).

The map viewer reads tiled, single-band, north-up GeoTIFF/COG rasters in EPSG:3067 or EPSG:4326 using HTTP byte ranges and their internal resolution pyramids. It does not download full COGs. Rendering chooses overviews for the map resolution; probes read native-resolution values. Header-derived band/dimension metadata is reported as a session-only rewrite. Unsupported grids, masks and multi-band files fail explicitly.

For the Paituli tree-carbon-stock Items, viewer selection excludes the Roihu `/dataset` duplicate and uses the public Paituli COG. Its units come from Luke's dataset description (`luke_open_puustonhiilivarasto_2017_eng.docx`, next to the COGs): values are carbon in 10 kg C ha-1, 32766 is missing data and 32767 (the GeoTIFF nodata) is non-forestry land or background. The session-only rewrite declares that unit, masks 32766 as missing, and sets a sequential 0–15000 colour scale (0–150 t C/ha). Production asset requests to `nic.funet.fi` or `www.nic.funet.fi` use `https://hiket-paituli-cors-proxy-bkehewd2d6a2h6eq.a02.azurefd.net`, preserving paths and queries. Azure must return `Access-Control-Allow-Origin: https://cautious-sniffle-5wq25pe.pages.github.io` (including the scheme) and `Access-Control-Expose-Headers: Content-Range`, and preserve `Range`/`206` responses. During `pnpm dev`, requests instead use the same-origin `/paituli-data/` Vite proxy, whose upstream is fixed to `https://www.nic.funet.fi`; no public/open proxy is provided.

Zenodo file download links (`https://zenodo.org/records/ID/files/NAME?download=1`) lack CORS headers, so viewer asset requests are rewritten to the CORS-enabled API endpoint `https://zenodo.org/api/records/ID/files/NAME/content` (the `download` parameter is dropped; other queries are kept). Only `zenodo.org` record file links are rewritten. Unlike the permanent Paituli proxy, this is a genuine correction of the STAC, so each affected viewer session shows a visible "Emergency STAC link fix" warning naming both links. The published STAC and its displayed links are unchanged; the asset `href` should be replaced at the source, after which the warning disappears.

The carbon-stock Collection also offers **Tree carbon stock** in its Variables tab. A session-only `item_assets` definition describes the shared public asset; the three Item COGs form one logical layer with one legend and visibility control. The native raster is represented as an aligned grid of Item partitions, not a merged in-memory image. Shared planning and bounded native-window reads in `@observatory/data` preserve Item provenance and allow reads across partition boundaries for future computation adapters. Published Collection and Item documents remain unchanged.

Separately, `loadGeoTIFF` decodes complete single-band GeoTIFFs (via [geotiff.js](https://github.com/geotiffjs/geotiff.js)) into the same shapes, and `createDataArray`/`createDataset` build datasets from typed arrays. `alignGrid`, `co2MassRaster` and `sumMasked` run on jax-js: they re-orient one grid onto another by coordinates (flipping north-up rasters against ascending-latitude NetCDF grids), convert an areal flux (mol m⁻² a⁻¹) to mass per cell (Mt a⁻¹) with a cell-area raster, and reduce a masked grid over its spatial dimensions with NaN treated as 0.

### Out-of-STAC and synthetic data

The data hierarchy is not limited to fetched STAC documents. `DataItemNode.local()` wraps a data file (e.g. a GeoTIFF) as an item with a single `data` asset, `DataItemNode.synthetic()` wraps a computed product, and `DataCatalog.local()` groups such items; `addItemNode()` appends items to any catalog or collection. Each node reports its `origin` (`'stac' | 'local' | 'synthetic'`), and local/synthetic nodes cache their array data behind `data()` until `disposeData()`.

## Demo web app

The [`apps/web`](apps/web) package is a Vue 3 + Vite app that currently acts as a HIKET data-visualization demo built on the monorepo's modules. Routes are loaded on demand so the landing page does not initialize STAC validation. The TROPOMI diagnostic example lives under `src/debug` and shares its loading state across dataset panels. This role may change in the future.

The national carbon balance view uses the same computational graph and lazy native-chunk runtime as the generic viewer: `convert(sum(multiply(mask(flux, region), area(mask(flux, region)))))`. It selects JSBACH-HIMMELI's yearly `CO2_flux_net`, samples the selected built-in administrative geometry at cell centres, weights flux by WGS84 ellipsoidal cell areas, sums spatially and applies the registered CO₂ conversion (`1 mol/year = 4.40095e-11 Mt/year`). The Region control offers Finland (the default) and all 19 maakunnat/regions, using Finnish or Swedish source names. The same areas are clickable on the map: repeated clicks cycle through hit regions in selector order, then Finland, without changing the map extent. A click in a different region selects that region first when the current selection is not among the hits. Selection updates the highlighted boundary, chart title and computational mask together, and remains local to this thematic view like the method/time controls. All 20 compressed boundary assets are loaded for map selection; the generic viewer still loads only its selected builtins. Administrative areas include water. These geometries replace the legacy raster mask, so boundary-cell membership and totals may differ. Missing flux cells are skipped, without interpolating or scaling to compensate for missing coverage. The original unmasked flux remains on the map. Source asset coverage determines available years; reductions retain nominal dates and time bounds. No local mask rasters or synthetic catalog items are loaded, and switching to another method or thematic view cancels the active computation.

The thematic navigation, method selector and Finland-centred map layout are retained. Its chart's ⓘ shows the same layer information as the Data Viewer: the computation behind the totals (or the Random Forest series and PREBAS STAC Item) and the original sources and rights. On the map, only the selected region (or Finland) is labelled, and the map does not rotate (as in the generic Data Viewer). The national view opens with Method expanded, and its bottom controls run Method, Time, Region (then the PREBAS scenario selectors). Comparing methods is the point of the thematic pages, so Method stands out: a larger caption, methods as chips on dark glass with the selected one filled in the accent green (its radio dot stays visible; one-line chips are pills, wrapped ones rounded rectangles; below 40rem they flow at their natural width, and the expanded Method may span a phone's full width, so on a 375px iPhone SE each name stays on one line), and, when collapsed, the chosen method as a filled chip; the expanded Method and Time captions sit close above their content; on shorter windows the taller bottom row leaves less map height, so the chart lane scrolls. On displays up to 900px tall the thematic selector is compact (a 4rem card instead of 7rem, with tighter dots); narrow screens keep their single-line card. Library components provide native tiled raster rendering and probes, an editable legend, shared chart/map time controls, and a streaming chart with zoom/pan, reset, temporal averaging, year selection and CSV download. Data errors have a retry control and metadata warnings remain visible. Its sources (JSBACH-HIMMELI, CIF-FLEXPART, the Random Forest series and the PREBAS Item) are named by catalog path, like the Data Viewer's, and resolved through the shared catalog path resolver, so their information panels link to the catalog. The graph is a fixed thematic definition in [useNationalCarbonBalance.ts](apps/web/src/viewer/useNationalCarbonBalance.ts), rather than an editable URL-defined custom view; it does not publish a derived STAC data product.

The **Random Forest OCO-2 MIP** method charts `predicted_flux` from the STAC Item `data-driven-methods.fmi-ml-fluxes-satellite.rf-mip-yearly-20180501-20251231` (CC-BY-4.0 via its Collection) through the same library chart. It is a ready-made national yearly series: no raster, legend, map time or computation is involved, and only Finland exists. While it is selected the Region control is locked to Finland (one disabled option, with an explanation), the map shows only the Finland outline, and the Time selector shows the series' own period instead of a map year. Selecting the method resets the region to Finland, so returning to JSBACH-HIMMELI starts from Finland as well, and the time range is reset to each method's full period after a switch. The Item declares `predicted_flux` in `MtCO2 / day`, although its yearly values are annual totals (about −60 to −86). The chart therefore labels them `Mt / year`, with a visible session-only metadata-fix warning; the correction applies only while the published unit is exactly `MtCO2 / day`, so it disappears once the source is corrected. Source STAC and values are unchanged. The sign convention is not asserted in the chart text, since the Item does not document it.

Variable charts include the effective source description, including inherited Collection metadata, alongside variable-specific descriptions. The national carbon balance view supplements this with localized thematic context rather than replacing the source text; the Random Forest chart therefore retains the Collection's method description and OCO-2 MIP citation. Graph expressions such as `sum(weighted)`, and descriptions that merely repeat the chart title, are left out of national chart descriptions. Charts whose values are computed in the browser (JSBACH-HIMMELI CO2, CIF-FLEXPART and PREBAS NBE, but not the ready-made Random Forest series) show a prominent, always-visible note above the plot (`TimeSeriesChart`'s `notice` prop): the values are computed on the fly from the source data and are not official statistics or published data products.

The **PREBAS NBE** method reads the three RCP sheets of the [published NBE workbook](https://zenodo.org/records/7850309) and its companion `areas.xlsx`. Both URLs come from the Item's STAC data assets. A narrowly scoped rewrite adds the missing `areas` asset only to the verified PREBAS NBE Item that links to this published NBE workbook; an existing provider-supplied `areas` asset is never overwritten. The rewrite automatically emits the existing emergency warning and JSON diff. The asset list marks the added forest-area workbook **Added by rewrite**; the catalog tree only updates its asset count, without marking the parent Item as an addition. The asset marker comes from additions detected by the rewrite engine, not from manually labeled asset titles. A missing forest-area asset is an error, not a hardcoded download fallback. The data package's `@observatory/data/xlsx` entry exports `parseXlsx(ArrayBuffer)` and abort-aware `readXlsxDocument(href, { signal })`, returning named sheets and typed cell rows without interpreting headers, units or dimensions. XLSX is a ZIP workbook, so this reader downloads it completely rather than pretending to support range/chunk reads. The decoder is imported only when used.

The app's [PREBAS parser](apps/web/src/viewer/prebas.ts) validates sheet names, region IDs, scenarios, statistics, contiguous year columns, units, finite values and complete coverage, then produces native `TemporalSeries` records with annual integration bounds. It retains all seven published statistics (mean and six quantiles); the chart shows the mean for the selected region, RCP and harvest scenario. The **Climate scenario** control defaults to **RCP4.5**, an intermediate pathway, not a probability-ranked forecast. **Harvest scenario** defaults to **BaseHarv**, the 2015–2021 average; **LowHarv** and **MaxHarv** are 0.6 and 1.2 times that baseline, and **NoHarv** means no harvests after 2021. Both controls appear only for PREBAS.

Annual totals are `kg CO2eq/ha × published forest area (1000 ha) / 1e6`, displayed on the shared `Mt / year` chart scale with explicit CO2-equivalent/forest-only descriptions. Forest areas come from the `total area [1000 ha]` column in the `Area_1000ha` sheet of [areas.xlsx](https://zenodo.org/records/7850309/files/areas.xlsx?download=1), in the same Zenodo record as the NBE workbook. Administrative polygon areas are not used. The workbook's `Whole Country` series maps to builtin Finland and uses its own published forest area (21,113 thousand hectares), not a sum reconstructed from regional rounded values. Åland has no PREBAS series: its label is gray, its region option and map selection are disabled, and switching to PREBAS while Åland is selected resets to Finland. Other methods restore its normal label and selection. There is no PREBAS raster or map date; the Time control spans 2015–2050. Workbook downloads occur on first use, successful parsing is cached for the view, and scenario/region changes feed the shared chart worker without re-fetching. Failed or cancelled loads cannot install stale chart sources; Retry reattempts failed loads. Published STAC and workbook cells remain unchanged.

The **CIF-FLEXPART total posterior CO2** method uses `monthly::Optimized_CO2_flux` from `inverse-modelling.cif-flexpart-co2`, retaining its STAC description, "Total posterior flux from CIF-FLEXPART inversion". The map shows the monthly source raster in `gC m-2 hr-1`. For Finland or the selected region, the same lazy mask, cell-area multiplication and spatial-sum graph produces monthly regional rates. A streaming chart transform treats each month-start sample as the mean rate for that calendar month, multiplies by its actual hours (including leap-year February), and converts grams of carbon to megatonnes of CO2 using `44.0095 / 12.0107 / 1e12`. The plot starts at **Native (monthly)**, showing monthly totals in `Mt / month`. Its existing aggregation selector offers **Sum: Yearly**, summing the twelve monthly totals and changing the displayed unit to `Mt / year`; switching back restores the monthly values and units. Partial chart ranges still request full calendar years, so zoom does not change the annual sums. Incomplete years remain missing, with counts and coverage available in hover readouts and CSV downloads; duplicate or non-finite monthly regional samples produce an explicit error. Clicking a monthly bar selects that month on the map. These are viewer-derived estimates, not published aggregated STAC products; source data and metadata remain unchanged.

Dragging CIF-FLEXPART's raster date in the Time control snaps to the nearest available monthly timestamp, including between month-start dates.

The default raster color limits are ±15 `mol / m² / year` for JSBACH and ±0.25 `gC / m² / hr` for CIF-FLEXPART. These are independent display ranges, not physically equivalent scales. Native raster values and legend units are unchanged. These defaults also apply in the Data Viewer; published color ranges and manual legend edits take precedence.

All national carbon balance methods color positive chart values red and negative values blue, matching the raster palette endpoints; zero is neutral grey. This applies to regional results and temporal averages as well. Probe dots and the sign legend use the same colors, without changing values or the coloring of other viewers.

The national carbon balance page logs data and metadata warnings to the browser console instead of showing a warning panel. Load errors and Retry controls remain visible. Rewrite warnings and diffs remain visible in the STAC browser and standalone Data Viewer.

#### Builtin administrative boundaries

The demo bundles the National Land Survey of Finland's **Division into administrative areas (vector), 1:10 000, 2025** under **CC BY 4.0**, from the supplied Paituli shapefiles. Existing `builtin(finland_administrative)` links now use `SuomenValtakunta_2025_10k`. `builtin(finland_mainland)` is that boundary minus the Åland region, derived in the browser by polygon difference (`polygon-clipping`, loaded only when needed); the national carbon balance uses it as **Mainland Finland** for PREBAS NBE and Random Forest OCO-2 MIP, whose national totals exclude Åland (verified from the PREBAS areas workbook and with the Random Forest data producer). Add layer also offers the 19 regions (*maakunnat*, Swedish *landskap*) from `SuomenMaakuntajako_2025_10k`, with selections saved as `builtin(finland_regions,01)` (Uusimaa), for example. Region selection can be changed in layer information in edit mode. Source Finnish/Swedish names and stable two-character `NATCODE` identifiers are retained. English mainland region names come from the `region` column in the PREBAS NBE workbook; the app adds **Åland** and **Finland**. The boundary generator preserves these translations as `nameEn` in both manifests, with separate English-name provenance rather than attributing them to NLS. Loaded GeoJSON properties expose `name:en`, `name:fi`, and `name:sv` alongside unchanged NLS attributes; selectors and map labels follow the UI language.

The checked-in [binary assets and metadata](apps/web/public/data/boundaries-2025/) are gzip-compressed EWKB in EPSG:3067, decoded with OpenLayers and reprojected to WGS84 only when selected. All 20 files total 3,066,141 bytes; Finland alone is 236,753 bytes. Region selection downloads only its own file. The conversion preserves every coordinate and ring without simplification or rounding, validates a WKB round trip, and records source/output checksums and vertex counts in [the manifest](apps/web/src/viewer/boundaries-2025.json).

To regenerate, place both shapefiles and their `.dbf`, `.shx`, and `.prj` companions in the repository's `temp` directory and run `pnpm --filter @observatory/web boundaries:build`. Alternatively pass an input directory after the command. Source shapefiles are not needed for normal builds or offline regression tests. `shapefile` is a development-only conversion dependency; there is no new runtime dependency.

Metadata is based on the supplied `tietotuoteseloste_kuntajako_2025_10k.pdf` and the [NLS product description](https://www.maanmittauslaitos.fi/en/maps-and-spatial-data/datasets-and-interfaces/product-descriptions/division-administrative-areas-vector), with licensing from [NLS's open-data terms](https://www.maanmittauslaitos.fi/en/opendata-licence-cc40). The areas describe **1 January 2025**, derive from cadastral boundaries, and include water: the product contains no coastline or land/water separation. Regions omit enclaves according to the product specification. These boundaries replace the earlier Finland geometry, so masks and computed national totals may change. Attribution and license links are available in layer information and computation provenance. The loader handles both ordinary binary `.wkb.gz` responses and hosts that set `Content-Encoding: gzip`, where Fetch has already decompressed the body.

The build emits localized entry points at `/`, `/en/`, `/fi/`, and `/sv/`, plus a static `index.html` for every in-app route (e.g. `/fi/data/peatland-forests/`), so history-mode URLs (no `#`) deep-link on static hosting without server rewrites. The app selects its language from the current pathname, so those URLs share the same JavaScript application code.

The home page displays the thematic data grid and Data Viewer link buttons for **INAR CO2 flux** (Hyytiälä and Värriö NEE), **TROPOMI L3 NO2**, **Tree carbon stock**, and **JSBACH-HIMMELI CO2 Åland** (a custom view with annual Åland totals computed from the JSBACH-HIMMELI flux grid: mask by the built-in Åland region, cell areas, product, spatial sum and mol → Mt conversion, with the intermediate layers hidden). These links preserve the configured layer selections and variable escaping, use the current deployment and locale route base, and do not embed a localhost hostname or workspace ID. The former `/data/` landing route redirects to home. The header's Data button toggles the data navigation menu on desktop and mobile without navigating. The brand link returns to home.

```sh
pnpm dev            # start the dev server at http://localhost:5173
pnpm build:web      # produce a production build in apps/web/dist
```

Computation, caching and data-loader performance work, with baseline measurements and progress, is tracked in [docs/performance-plan.md](docs/performance-plan.md).

### UI motion

When introducing or changing UI features, assess animations, transitions, and programmatic scrolling with `prefers-reduced-motion` enabled. Add targeted reduced-motion behavior where needed, preserving interaction and loading feedback. Avoid universal animation or transition duration overrides; reduced-motion behavior should be deliberate for each affected component.

### Map overlay layout

The implementation now lives in [`packages/map-viewer`](packages/map-viewer/README.md). Existing web imports below are compatibility re-exports. The generic `/viewer/` route supplies navigation, locale, root-relative STAC ID resolution and the demo asset URL resolver. Both viewers share the layout engine, mobile chart preview, map-control styling and attribution measurement.

Viewer URLs use compact feature/layer aliases, for example `/en/viewer/?a=in-situ-observations.uh-inar-data.smear-data.Hyytiala_2_flux&b=a.NEE&c=a.CO2`. The root catalog is implicit; dots separate real IDs, not directory names. Layer query order drives geometry/series drawing and chart order. Standalone region-of-interest geometry layers use app-registered builtins, for example `&g=builtin(finland_administrative)`. The Data menu's **HIKET data viewer** opens an empty viewer; its Layers plus button adds builtins, links to the STAC catalog, and creates binary geometry masks, elementwise products, spatial sum reductions, raster cell areas and unit conversions. Compute definitions are a lazy chunked graph stored in the URL, for example `&h=mask(b,g)&c=area(h)&i=multiply(h,c)&j=sum(i)` for raster input `b`. Cell areas use the WGS84 ellipsoid in square metres, preserve geometry masks, shrink non-spatial dimensions to length 1 for broadcasting, and ignore source missing values. Summation removes spatial dimensions and retains time as a chart; it does not regrid or implicitly apply area weights. Unit conversions define `1 from-unit = to-value to-unit` with exact symbolic input-unit matching; the demo registers an editable CO₂ mol/year to Mt/year preset. Matching explicit CF definitions share charts across features. The draggable Layers control lives at the top of the outer-right map-control region, including on mobile. See the package's Compute layers, Ordered Layers and Demo URLs sections for embedding, escaping and raster-adapter integration.

Each layer's circled **i** opens source rights and STAC links: ordinary layers show their source's full rights declarations straight away (no separate summary repeating the license), while computed layers show all original sources and their computation. Rights declared on an Item's STAC Collection (for example the SMEAR stations' CC-BY-4.0 license and INAR/UH providers) are cited under the Item as **Collection: <title>** and count for the no-license notice; every STAC source (Item, its Collection and Collection members) has a **View in STAC catalog** link besides its source document, built from catalog paths rather than URLs; the Collection is read through the Item's `collection` link once per session (reusing Collections already loaded while resolving the catalog path). The generic viewer's pen, in the site header beside share, enables editing; shared views start in viewing mode and empty views start editable. The Layers header contains **Add layer** while editing; computed titles carry inline calculator icons, also shown with layer-type icons in computation input lists. Saving input, operation, name or unit-override changes updates the URL while preserving layer IDs and downstream references. Edit-mode visibility persists (`hidden=b,d`); viewing-mode visibility is temporary and resets to saved settings when editing starts. Layer information offers **Keep listed in viewing mode even when hidden** (`listed=b,d`) for optional layers in shared views and **Hide bounding box / geometry** (`noOutline=b,d`) for source and computed layers without hiding their data. **Custom view with user-defined computation** occupies a fixed top-left layout slot: results are user-supplied computations, not published data products or service-endorsed results. Its title is a transparent map control; expanded panels retain blurred backgrounds and rise above other map elements. Source rights still apply; the view does not grant permission to publish derived data. Missing rights metadata is explicit, not treated as permission. Computed raster and reduction cursors use source nominal dates without changing native timestamps or integration bounds. Masked-variable hover labels preserve their source identities, and geometry-selected cell-edge boxes propagate through masks, products and spatial reductions without raster-value downloads.

Map geometries, bounding boxes and points are labeled in the Data Viewer; the national-carbon-balance map labels its administrative regions and shows the Finland country label only while Finland is selected. The selected outline and label use the map controls' bright green. Identical geometries share one label, using the topmost visible layer with labels enabled. **Hide map label** in Layer information persists as `noLabels=b,d`, independently of hiding an outline or the data. Raster color-scale limits changed from their defaults in edit mode persist as `colorMin=d:0` and `colorMax=d:15000` (layer alias and finite number); outside edit mode legend limits can still be adjusted for the session and reset to the saved scale. Labels remain above rasters; nearby labels are decluttered as the map zooms.

The shared `@observatory/data/units` library parses and calculates symbolic unit products, quotients and integer powers, combining repeated factors and cancelling numerator/denominator powers. It supports CF notation, superscripts, grouped expressions and qualified symbols; `mol mol / m2 / m2` displays as `mol² / m⁴`. It does not convert units or rescale values. Computed-layer unit overrides change metadata only, propagate downstream, and persist in the URL's `units` map.

Expanded map attribution is in normal layout flow: opening it enlarges its overlay item and, as needed, its row or column and map-fit padding. One panel uses the thematic description's surface style, with credits wrapping around the circled information button. The button stays in a corner without its halo: centered top/bottom docks use the right corner, and centered left/right docks use the top corner. Other docks use the corresponding corner. Wrapped text is measured to keep long credits inside the panel. Collapsing restores the icon-sized footprint and halo. The thematic description remains a floating disclosure.

Controls can declare an optional reactive `OverlayItem.minWidth` CSS length. The layout applies it to the control wrapper and propagates the largest minimum to its top/bottom alignment group, allowing groups and their controls to wrap instead of squeezing below usable widths. Minimums are capped to the available width on small screens. The thematic selector declares its existing desktop (26.5rem) and compact (23.5rem) widths through this general API.

ROI auto-fit uses a minimum-size guard: if both ROI width and height are below 50% of the corresponding map dimensions, the effective fit rectangle expands proportionally until one reaches 50%. Its center is preserved where possible and shifted inward at map edges. This changes only map-fit padding, not overlay layout; an ROI with only one dimension below 50% is unchanged.

[`MapOverlayLayout.vue`](packages/map-viewer/src/viewer/MapOverlayLayout.vue) owns UI overlay placement, independently of map geometry and raster layers. Add an `OverlayItem` to its `items` prop and supply a named slot matching the item's stable `id`. Controls (the default kind) use only the border regions `top`, `left`, `right`, and `bottom`; items with `kind: 'chart'` use `charts` (left of the ROI) or `charts-right` (right of the ROI), independently or together. Each item specifies an `alignment` (`start`, `center`, `end`); `grow` lets a control use available row width. Pointer/touch drop targets and keyboard navigation expose only regions permitted for the item's kind, and invalid drops leave placement unchanged. Invalid initial regions fall back to `top` for controls or `charts` for charts. The invisible ROI is never a docking target. No control-specific screen coordinates or collision offsets are needed. The current integration is in [`DataViewerView.vue`](apps/web/src/views/DataViewerView.vue).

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

### Demo STAC Scan Audit

Dataset-specific CF reviews and scan suggestions belong to this demo, not the
Observatory extension. The reports live in [apps/web/audits/stac](apps/web/audits/stac):
[variable-audit.md](apps/web/audits/stac/variable-audit.md) is the human-readable review,
[variable-audit.json](apps/web/audits/stac/variable-audit.json) retains source occurrences
and reviewed CF definitions, and [scan-hints.json](apps/web/audits/stac/scan-hints.json)
contains validated patch suggestions. They are not public web assets or schema files.
The browser consumes the compact generated
[observatory-variable-hints.json](packages/data/src/observatory-variable-hints.json)
through the metadata linter; these reviews currently affect scan hints only.

The browser presents proposed metadata edits as contextual JSON diffs with line
numbers, syntax highlighting, `+`/`-` indicators, and distinct addition/removal
colors and border styles. Conditional alternatives retain their provider-confirmation
warnings. Previews never modify catalog data. Audit exports retain machine-readable
JSON Patch operations; only their browser presentation changes.

To regenerate, prepare the local catalog mirror under `temp/hiket-stac/` and the
CF v95 XML at `temp/cf-standard-name-table-v95.xml`, then run:

```sh
node packages/data/scripts/audit-observatory.mjs
pnpm --filter @observatory/data build
node packages/data/scripts/audit-observatory.mjs --check-hints
```

The build refreshes the compiled linter before validating the new hints. The final
command writes the patch report and checks schema validity and patch idempotence.
Conditional CF assignments still require provider confirmation. A CF standard name
does not prescribe a provider's column title or description; dataset-specific reviews
are not embedded as conditional rules in the generic extension schema.

`@hamk-uas/jax-js-nonconsuming` is installed from a vendored tarball in `packages/data/vendor/`; see the README there for why the GitHub tag cannot be installed directly on Windows yet and how to switch back.

The shared web route/locale manifest drives both routing and static page generation. Runtime public-image links use the deployment base, including repository-subpath hosting. Catalog `node` bookmarks use dot-separated STAC IDs below the default root; literal dots within IDs are percent-encoded before joining. Prefetching is limited to the first 12 children with at most four concurrent loads and does not block rendering the selected node.

The HIKET data catalog and generic Data viewer use separate, reusable named tabs, so each retains its own mounted state and scroll position. The catalog uses STAC to describe and link datasets and their files. Users switch with the browser's tab controls; browser policies control whether a new viewer appears as a tab or window. For Items, **Variables** is the first and default detail tab. It embeds source details, variable selection and sampling settings without the Source selector or load-status/refresh controls. Its **View data** action sends the selected variables to the viewer over `BroadcastChannel`, opening it if needed, without navigating away from the catalog. With data already in the live viewer, the action becomes **Add to view** and a separate **Reopen viewer** button switches to that tab without changing its selection. Every catalog link in the viewer (**View in STAC catalog** in layer and chart information, **View details in STAC Browser** in source notices, the Add layer panel's catalog link) switches to the paired catalog tab and shows the node there, opening that tab under its workspace name only when none exists; it never opens a separate, unpaired catalog tab, whose **Reopen viewer** could not switch back. Modified clicks (new tab) still carry the workspace, so such a tab stays connected. If a paired tab answers over the channel but cannot be reached as a window (it was opened without an opener), switching closes the blank tab the lookup created, keeps the workspace instead of starting an empty viewer, marks the other tab's icon and explains where it is. Both use the Open JSON button styling; opening actions have an outward-arrow indicator. Existing viewer tabs are not focused by additions. The viewer confirms the change before the button shows **Added to view**, and switches to edit mode so the added layers can be arranged, computed with or removed right away. Re-adding a feature appends only missing variables, preserving all existing variables, aliases, layer order, and other features. Remove unwanted variables in the viewer itself.

Each pair uses a `workspace` query parameter to hand its channel identity to a newly opened tab, and session storage to keep it across reloads. Each fresh viewer gets a new workspace ID, and the catalog switches its stored pairing, channel, and window name to that ID; it drops any older `workspace` parameter from its own URL, so a reload keeps the new pairing and a copied catalog URL does not join the workspace. A ready/state handshake delivers additions made before the viewer starts, and request IDs suppress duplicate delivery. Closing the viewer clears the browser's remembered features/layers and re-enables **View data**; clicking it starts a fresh viewer containing only the current selection. Reusing a live viewer does not change the ID. Departure messages and closed-window checks detect the closed viewer. Viewer selections are synchronized from live tabs rather than restored from browser storage. The closed viewer's URL remains unchanged, so the browser's **Reopen closed tab** action can restore its feature/layer selection; chart layout is not encoded in the URL. It reconnects to the catalog only if no replacement viewer has been opened. Otherwise it remains in its old workspace and cannot receive the new pair's additions or change its connection state. Missing viewers and blocked popups produce actionable errors. Viewer URLs remain shareable. A green favicon dot marks an unseen addition in an inactive viewer and clears when it gains focus; it does not indicate that all data has finished loading. This uses no notification permission. The cross-tab protocol and notification behavior belong to the web app, not the map-viewer package.

The debug **Scan** also performs the former **Verify CSV columns** inspection on the first CSV asset of each CSV-backed Item, with up to four concurrent inspections. Header discrepancies, sampling/timezone warnings, and inspection failures appear in the scan report under **CSV inspection**. Stopping a scan aborts its inspection requests. This is a sample-asset check, not validation of every CSV asset in an Item.

Web tests cover navigation races, retry, disposal, malformed metadata rendering, deployment URLs, partner labels, and docs path containment. The deployment workflow runs offline tests and typechecks before publishing.

## Deploying the demo to GitHub Pages

The current web demo is deployed by the [`Deploy demo to GitHub Pages`](.github/workflows/deploy-pages.yml) workflow, which builds `apps/web` and publishes `apps/web/dist` on every push to `main`.

The Vite `base` is set to `./` (relative) in [apps/web/vite.config.ts](apps/web/vite.config.ts) so assets resolve whether Pages serves the site at the domain root (e.g. `https://<name>.pages.github.io/`) or under a `/<repo>/` subpath. No change is needed if you rename the repository.

One-time setup you need to do in GitHub:

1. Push this repository to GitHub with the default branch named `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` (or run the workflow manually from the **Actions** tab via **Run workflow**).

After the workflow finishes, the site URL appears in the workflow run's **deploy** job and under **Settings → Pages**.

## Deploying the demo to Azure Static Web Apps

The [`Deploy demo to Azure Static Web Apps`](.github/workflows/deploy-azure.yml) workflow builds the web demo once on every push to `main` (with `VITE_DEPLOYMENT=azure`, which hides the debug catalog entry), runs the typechecks and tests, and uploads `apps/web/dist` to each Static Web App whose deployment token is set as a repository secret:

| Secret | Target |
|---|---|
| `AZURE_STATIC_WEB_APPS_API_TOKEN` | Original Static Web App (to be retired) |
| `AZURE_STATIC_WEB_APPS_API_TOKEN_POST_DEMO` | Secondary (post-demo) Static Web App |

A deploy step is skipped while its secret is missing, so retiring a target only requires deleting its secret (and the Static Web App); the other deployment continues unaffected.

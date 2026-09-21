# STAC conventions for Observatory STAC providers and dashboards

In the following, "dashboard" shall refer to any individual Observatory web app including its STAC browser and data viewer services.

Field help and content translations follow separate policies:
* **Core field help**: field titles and descriptions come from the vendored STAC core schema for the document's version, with local Finnish/Swedish `x-i18n` annotations and fallback to the original English. JSON field names are never translated.
* **Extension field help**: only schemas declared in the document's `stac_extensions` and successfully resolved supply field titles and descriptions. Resolution uses pinned vendored copies first, then fetches other declared extensions or versions from allowlisted hosts once per session (see below). Extension help stays in its upstream language; Observatory does not translate extension schemas or invent missing titles/descriptions. Fields without a schema title retain their raw key.
* Values: natural-language content (titles, descriptions, Classification class `title`s) is translated by whoever owns the text, in both the primary and the navigation STAC (see [below](#two-catalogs-primary-and-navigation)), using the Language extension: one document per language linked with `rel: "alternate"` + `hreflang`. Identifiers (`id`, asset keys, class `name`, variable names) are never translated. No inline translation fields are used.

The following STAC standards shall be supported by the dashboard:
* v1.0.0 (vendored)
* v1.1.0 (vendored)

Pre-release STAC versions (`1.0.0-beta.*`, `1.0.0-rc.*`, `1.1.0-beta.*`) are not supported. Schemas are vendored under `packages/data/src/schemas/` (`stacspec/`, `stac-extensions/`, `geojson/`, `proj/`) and registered through `pnpm --filter @observatory/data run schemas:generate`.

The following standard STAC extensions shall be supported by the dashboard. The latest release of each is vendored as a pinned, offline copy; any other extension or version a document declares is fetched once per session from an allowlisted schema host (`schemas.stacspec.org`, `stac-extensions.github.io`, `geojson.org`, `proj.org`, `cs-si.github.io` — `SCHEMA_HOST_ALLOWLIST` in `packages/data/src/schema-registry.ts`) and then treated exactly like a vendored one. Extension schemas are shown in their original English; only STAC core carries Finnish/Swedish field titles. Every field defined by an extension is listed; **recommended fields are in bold**. Example values are taken from the EOPF item `S2C_MSIL1C_20260916T140821_N0512_R053_T26WNE_20260916T160936` where available; other examples are illustrative.

* [CF](https://github.com/stac-extensions/cf) [v1.0.0](https://stac-extensions.github.io/cf/v1.0.0/schema.json)
  * Bands, `cube:variables` and Item Asset Definitions (in Feature `properties`/`assets`, Collection `item_assets`/`summaries`):
    * **`"cf:standard_name"`**: [CF standard name](https://cfconventions.org/Data/cf-standard-names/current/build/cf-standard-name-table.html) of the variable, for example `"surface_temperature"`
    * `"cf:cell_methods"`: array of per-dimension methods aligned with the variable's `dimensions`, `null` where no method applies, for example `["mean", null, null]` for a temporal mean over `["time", "lat", "lon"]`. The schema accepts only the array form; the extension README also shows a plain CF string (`"lat: lon: standard_deviation"`) for methods that span several axes, but that form fails validation and must not be used.
* [Classification](https://github.com/stac-extensions/classification) [v2.0.0](https://stac-extensions.github.io/classification/v2.0.0/schema.json)
  * Bands and Assets (Feature `assets`, Collection `assets`/`item_assets`/`summaries`), also `raster:bands` and `mlm:output`:
    * **`"classification:classes"`**: array of Class Objects with `value`, `name`, `title`, `description`, `color_hint` (6-digit RGB hex without `#`), `nodata`, `percentage`, `count`
    * `"classification:bitfields"`: array of Bit Field Objects with `offset`, `length`, `classes`, `roles`, `name`, `description`
* [Datacube](https://github.com/stac-extensions/datacube) [v2.3.0](https://stac-extensions.github.io/datacube/v2.3.0/schema.json)
  * Feature `properties`/`assets`, Collection top level, `assets`, `item_assets`:
    * **`"cube:dimensions"`**: object of Dimension Objects keyed by dimension name; each has `type` (`spatial`, `temporal`, `geometry`, `bands` or other), plus per type `axis` (`x`, `y`, `z`), `extent`, `values`, `step`, `unit`, `reference_system` (EPSG code, WKT2 or PROJJSON), `description`, `dimensions`, `bbox`, `geometry_types`, `axes`
    * **`"cube:variables"`**: object of Variable Objects keyed by variable name; each has `dimensions`, `type` (`data` or `auxiliary`), `description`, `extent`, `values`, `unit`, `nodata`, `data_type`
* [EO](https://github.com/stac-extensions/eo) [v2.0.0](https://stac-extensions.github.io/eo/v2.0.0/schema.json) 🛰️
  * Feature `properties`/`assets`, Collection `item_assets`/`summaries`:
    * **`"eo:cloud_cover"`**: cloud cover percentage 0–100, for example `96.0017307101425`
    * `"eo:snow_cover"`: snow/ice cover percentage 0–100, for example `2.97215936074635`
  * Band Objects (`bands` in Feature/Collection assets and `item_assets`):
    * **`"eo:common_name"`**: common band name, for example `"blue"`
    * `"eo:center_wavelength"`: center wavelength in micrometres, for example `0.49`
    * `"eo:full_width_half_max"`: FWHM in micrometres, for example `0.098`
    * `"eo:solar_illumination"`: solar illumination in W/m²/µm
* [File Info](https://github.com/stac-extensions/file) [v2.1.0](https://stac-extensions.github.io/file/v2.1.0/schema.json)
  * Assets and Links (Feature `assets`/`links`, Collection `assets`/`item_assets`/`links`, Catalog `links`):
    * **`"file:size"`**: file size in bytes, for example `1572864`
    * **`"file:checksum"`**: multihash-encoded checksum, for example `"90e40210163700a8a6501eccd00b6d3b44ddaed619..."`
    * `"file:byte_order"`: `"big-endian"` or `"little-endian"`
    * `"file:header_size"`: header size in bytes
    * `"file:values"`: array of Mapping Objects (`values`, `summary`) describing pixel values
    * `"file:local_path"`: relative file path
* [Grid](https://github.com/stac-extensions/grid) [v1.1.0](https://stac-extensions.github.io/grid/v1.1.0/schema.json) 🛰️
  * Feature `properties`:
    * **`"grid:code"`**: grid cell identifier prefixed by grid system, for example `"MGRS-26WNE"`
* [Language (I18N)](https://github.com/stac-extensions/language) [v1.0.0](https://stac-extensions.github.io/language/v1.0.0/schema.json)
  * Catalog/Collection top level, Feature `properties`, Collection `summaries`:
    * **`"language"`**: Language Object of the current document: `code` (BCP 47, for example `"en"`), `name`, `alternate`, `dir` (`"ltr"` or `"rtl"`)
    * **`"languages"`**: array of Language Objects available for the document
  * Links and Assets:
    * **`"hreflang"`**: BCP 47 language code of the target, for example `"fi"`
* [MGRS](https://github.com/stac-extensions/mgrs) [v1.0.0](https://stac-extensions.github.io/mgrs/v1.0.0/schema.json) 🛰️
  * Feature `properties`/`assets`, Collection `assets`/`item_assets`:
    * `"mgrs:utm_zone"`: UTM zone number, for example `26`
    * `"mgrs:latitude_band"`: latitude band letter, for example `"W"`
    * `"mgrs:grid_square"`: 100 km grid square identifier, for example `"NE"`
* [Processing](https://github.com/stac-extensions/processing) [v1.2.0](https://stac-extensions.github.io/processing/v1.2.0/schema.json) 🛰️
  * Feature `properties`/`assets`, Collection top level, `assets`, `item_assets`, `summaries`; `providers` may use role `"processor"`:
    * **`"processing:level"`**: processing level, for example `"L1C"`
    * **`"processing:version"`**: processing baseline/version, for example `"05.12"`
    * **`"processing:datetime"`**: processing timestamp, for example `"2026-09-16T16:09:36Z"` (not present in the EOPF example)
    * `"processing:lineage"`: lineage description, for example `"systematic"`
    * `"processing:facility"`: processing facility, for example `"ESA"`
    * `"processing:software"`: object mapping software name to version, for example `{"EOPF-CPM": "2.7.0"}`
    * `"processing:expression"`: object with `format` and `expression` describing how the asset was derived
* [Product](https://github.com/stac-extensions/product) [v1.0.0](https://stac-extensions.github.io/product/v1.0.0/schema.json) 🛰️ (the EOPF service currently uses v0.1.0)
  * Feature `properties`/`assets`, Collection top level, `assets`, `item_assets`, `summaries`:
    * **`"product:type"`**: product type identifier, for example `"S02MSIL1C"`
    * `"product:timeliness"`: ISO 8601 duration between acquisition and publication, for example `"PT3H"`
    * `"product:timeliness_category"`: timeliness category, for example `"NRT"`
    * `"product:acquisition_type"`: `"strip"`, `"frame"`, `"stripmap"`, `"scan"`, `"stare"`, or similar
* [Projection](https://github.com/stac-extensions/projection) [v2.0.0](https://stac-extensions.github.io/projection/v2.0.0/schema.json) 🛰️
  * Feature `properties`/`assets`, Collection `assets`/`item_assets`:
    * **`"proj:code"`**: authority code, for example `"EPSG:32626"`
    * **`"proj:bbox"`**: bounding box in the projected CRS, for example `[499980, 7890240, 609780, 8000040]`
    * **`"proj:shape"`**: `[rows, columns]` of the raster, for example `[10980, 10980]`
    * **`"proj:transform"`**: affine transform (6 or 9 numbers), for example `[10, 0, 499980, 0, -10, 8000040, 0, 0, 1]`
    * `"proj:wkt2"`: CRS as WKT2 string
    * `"proj:projjson"`: CRS as [PROJJSON](https://proj.org/specifications/projjson.html) object (validated against the vendored PROJJSON v0.7 schema)
    * `"proj:geometry"`: GeoJSON geometry in the projected CRS
    * `"proj:centroid"`: object with `lat` and `lon` of the centroid in WGS 84
* [Raster](https://github.com/stac-extensions/raster) [v2.0.0](https://stac-extensions.github.io/raster/v2.0.0/schema.json) 🛰️
  * Bands and Assets (Feature `assets`, Collection `assets`/`item_assets`/`summaries`):
    * **`"raster:scale"`**: multiplier to convert stored values to physical values, for example `0.0001`
    * **`"raster:offset"`**: offset to add after scaling, for example `-0.1`
    * `"raster:spatial_resolution"`: average spatial resolution in metres, for example `60`
    * `"raster:bits_per_sample"`: actual number of bits per sample
    * `"raster:sampling"`: `"area"` or `"point"`
    * `"raster:histogram"`: object with `count`, `min`, `max`, `buckets`
* [Satellite](https://github.com/stac-extensions/sat) [v1.2.0](https://stac-extensions.github.io/sat/v1.2.0/schema.json) 🛰️ (the EOPF service currently uses v1.0.0)
  * Feature `properties`/`assets`, Collection `assets`/`item_assets`:
    * **`"sat:orbit_state"`**: `"ascending"`, `"descending"`, `"geostationary"` or `"crossing"`, for example `"descending"`
    * **`"sat:relative_orbit"`**: relative orbit number, for example `53`
    * `"sat:absolute_orbit"`: absolute orbit number, for example `10605`
    * `"sat:platform_international_designator"`: COSPAR ID, for example `"2015-028A"`
    * `"sat:anx_datetime"`: ascending node crossing timestamp
    * `"sat:orbit_cycle"`: orbit cycle number
    * `"sat:orbit_state_vectors"`: object of orbit state vectors keyed by timestamp
    * `"sat:acquisition_station"`: ground station identifier
* [Scientific Citation](https://github.com/stac-extensions/scientific) [v1.0.0](https://stac-extensions.github.io/scientific/v1.0.0/schema.json) 🛰️
  * Feature `properties`/`assets`, Collection top level:
    * **`"sci:doi"`**: DOI of the data, for example `"10.5270/S2_-742ikth"`
    * **`"sci:citation"`**: recommended citation string
    * `"sci:publications"`: array of Publication Objects with `doi` and `citation`
  * Links: relation type `"cite-as"` pointing to the DOI
* [Timestamps](https://github.com/stac-extensions/timestamps) [v1.1.0](https://stac-extensions.github.io/timestamps/v1.1.0/schema.json) 🛰️
  * Feature `properties`/`assets`/`links`, Collection top level, `assets`, `item_assets`, `links`, Catalog top level and `links`:
    * **`"published"`**: publication timestamp, for example `"2026-09-16T20:21:46.995235Z"`
    * `"expires"`: timestamp after which the data should be considered outdated
    * `"unpublished"`: timestamp when the data was removed
* [Versioning Indicators](https://github.com/stac-extensions/version) [v1.2.0](https://stac-extensions.github.io/version/v1.2.0/schema.json) 🛰️
  * Catalog/Collection top level, Feature `properties`/`assets`, Collection `assets`/`item_assets`:
    * **`"version"`**: version string, for example `"05.12"`
    * **`"deprecated"`**: `true` if superseded, for example `false`
    * `"experimental"`: `true` if the entity is experimental
  * Links: relation types `"latest-version"`, `"predecessor-version"`, `"successor-version"`
* [View Geometry](https://github.com/stac-extensions/view) [v1.1.0](https://stac-extensions.github.io/view/v1.1.0/schema.json) 🛰️ (the EOPF service currently uses v1.0.0)
  * Feature `properties`/`assets`, Collection `item_assets`/`summaries`:
    * **`"view:sun_azimuth"`**: sun azimuth in degrees, for example `189.470454722749`
    * **`"view:sun_elevation"`**: sun elevation in degrees, for example `69.3490907765017`
    * `"view:off_nadir"`: off-nadir viewing angle in degrees
    * `"view:incidence_angle"`: incidence angle in degrees
    * `"view:azimuth"`: viewing azimuth in degrees
    * `"view:moon_azimuth"`: moon azimuth in degrees
    * `"view:moon_elevation"`: moon elevation in degrees
* [Zarr](https://github.com/stac-extensions/zarr) [v1.1.0](https://stac-extensions.github.io/zarr/v1.1.0/schema.json)
  * Assets (Feature `assets`, Collection `assets`):
    * **`"zarr:zarr_format"`**: `2` or `3`
    * **`"zarr:node_type"`**: `"array"` or `"group"`
    * `"zarr:consolidated"`: `true` if consolidated metadata is available

🛰️Supported in [ESA EOPF Sentinel Zarr Samples Service STAC API](https://stac.browser.user.eopf.eodc.eu/collections/sentinel-2-l1c-zarr3). The EOPF service also uses the non-standard [EOPF extension](https://cs-si.github.io/eopf-stac-extension/v1.2.0/schema.json) (`eopf:datatake_id`, `eopf:datastrip_id`, `eopf:instrument_mode`); it is not vendored but its host is allowlisted, so EOPF Items resolve completely at runtime (verified: the sample Item loads with zero warnings and zero non-standard fields, including Sat v1.0.0, View v1.0.0 and Product v0.1.0, which differ from the vendored versions).

The following STAC extensions were considered but shall not be supported:
* [CEOS-ARD](https://github.com/stac-extensions/ceos-ard) [v0.2.0](https://stac-extensions.github.io/ceos-ard/v0.2.0/schema.json) - Would require STAC Items and Collections to strictly fall under optical/radar sensor types and Level 2 product families (such as surface temperature). CEOS ARD or its STAC extension currently have no support for higher-level derived data products (such as leaf area index and greenhouse gas concentrations) that are the main focus of the Observatory services. Read more: [Consultation Paper and Concept Note, The Future of CEOS-ARD, Version 1.0, October 2025](https://ceos.org/ard/files/Future%20of%20CEOS-ARD%20Concept%20Note.pdf).

## Hard-coded field interpretation in the dashboard

Catalog and Collection previews include the footprints of their directly linked Items and child documents, in addition to their own spatial metadata. Direct children load progressively through the browser's shared loader, including those beyond the initial prefetch limit; the map does not recursively crawl the catalog tree. A catalog without its own extent can therefore still show its features. Clicking a child footprint toggles selection of all children with the same rendered geometry; clicking a different footprint replaces the selection. Selected children are highlighted on the map and in Contents, which opens and scrolls to the first selected entry (clearing any text filter). The Contents buttons still open the documents; map selection does not navigate or add keyboard stops.

Spatial preview update (2026-09-21): the browser now interprets location metadata for compact maps on documents and assets. It prefers GeoJSON `geometry`, then `bbox` or Collection `extent.spatial.bbox` (individual extents instead of the overall envelope when supplied). Projection geometry/bounds, raster shape plus affine transform, centroids, and spatial Datacube dimension extents are also supported for recognized CRSs (WGS 84, Web Mercator, ETRS-TM35FIN and WGS 84 UTM zones); an asset can inherit its Item's projection code. Unknown CRSs are not guessed, and malformed locations are skipped without blocking metadata browsing. Locations wholly inside `[19, 59, 32, 70.2]` share a Finland-wide view; others fit their own footprint. Blue Marble tiles load only for visible previews and share a session-local, bounded download cache with the thematic viewer. This adds spatial-field interpretation to the earlier schema-driven browser audit below; field labels and validation remain schema-driven.

Audit of `packages/data` and `apps/web` (2026-09-17). The STAC browser itself is schema-driven: it only interprets STAC core structure (`type`, `stac_version`, `id`, `title`/`properties.title`, `description`, `links[].rel` ∈ `child`/`item`/`icon`, `links[].title`, `assets[].href`/`roles`/`title`, `roles` containing `"data"`). Every other field is labelled from the schemas that govern the document, and only those: STAC core for the document's `stac_version` and the field's place in the document (top level, `properties`, asset), plus the extensions the document declares in `stac_extensions` whose schema could be resolved — from the vendored copies or by a one-time fetch from an allowlisted host. A field defined by none of them — an undeclared extension, an unprefixed custom key — is rendered under its raw key with a "non-standard" marker and counted in the metadata panel, so the browser doubles as a conformance check of the catalog. When a vendored extension defines a field of that name, the marker also names it ("defined by File Info Extension v2.1.0, not declared in `stac_extensions`") with a link to the schema, which is the usual fix; the match is by field name only, the value is not validated against the undeclared schema. A declared extension whose schema cannot be resolved (host not allowlisted, unreachable, or invalid) produces a schema warning on `/stac_extensions/<i>` and its fields are flagged too, with that warning as the explanation. No extension field is interpreted by name in code. The vendored schemas are byte-identical to upstream apart from `$id` normalisation and the `x-i18n` translation annotations (verified with `temp/diff-vendored-schemas.mjs`).

The data viewer, however, encodes HIKET-specific conventions in code. Each has a standard STAC counterpart, so **no Observatory STAC extension is needed**. The counterparts are split between two catalogs with different owners; the table below says which one each field lives in. New extensions to vendor are marked ⬇️.

### Two catalogs: primary and navigation

* The **primary STAC** is the data-side tree. For HIKET its root is `https://lake.fmi.fi/hiket-stac/`, run by the *provider*; below it nest any number of *producer STACs* (one per model, instrument or research group), each maintained by its producer. It describes the data: what the files contain (`cube:*`, `unit`, `cf:*`, `classification:*`), where and when (`proj:*`, asset `start_datetime`/`end_datetime`, `storage:*`), how it was produced (`processing:*`, `providers`), how it is versioned, how it is published and cited (`sci:*`, links to the METAX dataset record), and what it is called — `title`, `description` and class `title`s are the producer's words about their data and belong here, in as many languages as the producer supplies. Test for a field: would a client with different goals than this dashboard still need it? If yes, it belongs here. What does *not* belong here is representation: `renders`, colour scales, the choice of default variable, and text that only makes sense in the context of a particular dashboard view.
* The **navigation STAC** is generated by the Observatory from its own configuration — which primary Collections/Items appear at which node, how they are shown, with what additional text — and published as a plain STAC Catalog. Everything that encodes an Observatory choice lives here: node structure (thematics), default visualisations (`renders`), the derived products the dashboard computes, and the natural-language content that exists only because of the representation: node titles, chart descriptions that help the user read the data in its thematic context, and captions for derived products. Its leaves are Observatory-owned **view Collections**, one per dashboard dataset, whose `item`/`child` links point into the primary STAC (cross-catalog links are ordinary STAC) and whose own Items are the derived products. The browser and the validator consume it like any other STAC, and another observatory can present the same primary data differently without touching it.

A view Collection does not restate the dataset's own title and description; the dashboard shows the producer's wording from the linked primary Collection/Item and adds the Observatory's contextual text next to it.

The viewer never guesses: it starts from a view Collection, reads `renders.default`, follows the `item` links to the primary Items and takes every physical fact (variable, unit, grid, time coverage) from those.

| # | Hard-coded today (code) | What it stands in for | Catalog | Proposed standard field(s) |
|---|---|---|---|---|
| 1 | Asset key pattern `` `${year}-yearly` `` selects the yearly NetCDF of the JSBACH-HIMMELI item (`apps/web/src/viewer/useCarbonBalanceGrid.ts`) | Temporal coverage and temporal resolution of an asset | primary | Core common metadata `start_datetime`/`end_datetime` on the asset (already present) to pick the year; Datacube `cube:dimensions.time.step` on the asset (`"P1Y"` yearly, `"PT1H"` hourly) to pick the resolution. Asset keys become opaque to code. Prerequisite: the viewer must validate both timestamps as RFC 3339 and skip (and report) assets that fail, and the catalog must be repaired first — `2018-yearly` currently has `end_datetime: "2015-18-31T23:59:59Z"`, which would silently drop 2018 once selection is date-based. |
| 2 | `s3://` asset hrefs are rewritten to `https://lake.fmi.fi/...` with a hard-coded endpoint (`resolveS3Href` in `packages/data/src/asset-href.ts`, `s3Endpoint` in `apps/web/src/viewer/local-catalog.ts`) | Where the S3 bucket is reachable over HTTPS | primary | ⬇️ [Storage](https://github.com/stac-extensions/storage) [v2.0.0](https://stac-extensions.github.io/storage/v2.0.0/schema.json): `storage:schemes` on the Item `properties` (or Collection), for example `{"lake": {"type": "custom-s3", "platform": "https://lake.fmi.fi", "bucket": "hiket-data"}}`, and `storage:refs: ["lake"]` on each asset. Alternatively publish `https://` hrefs directly and keep `s3://` under [Alternate Assets](https://github.com/stac-extensions/alternate-assets) [v1.2.0](https://stac-extensions.github.io/alternate-assets/v1.2.0/schema.json) `alternate.s3.href`. |
| 3 | File loader chosen by code path (NetCDF for the flux item, GeoTIFF for local rasters) | Asset media type | primary | Core asset `type` (already `"application/netcdf"` on HIKET assets; use `"image/tiff; application=geotiff"` for GeoTIFF). The viewer should dispatch on `type`. |
| 4 | Displayed variable = first 2-D floating-point variable in the file; `units`/`long_name` read from NetCDF attributes (`selectDisplayVariable` in `packages/data/src/ndarray/grid.ts`) | Which variables the file holds, their unit and description | primary | Datacube `cube:variables` on the asset (yearly and hourly assets differ in unit and cell methods, so the Collection-level entry only documents the common shape), keyed by variable name, with `dimensions`, `unit`, `description`, `type: "data"`; CF `cf:standard_name` and `cf:cell_methods` inside the Variable Object. The variable is a **mole** flux, not a mass flux expressed as carbon: `cf:standard_name: "surface_upward_mole_flux_of_carbon_dioxide"` (canonical unit `mol m-2 s-1`, positive = emission to the atmosphere; CF allows any physically equivalent unit). Yearly assets: `unit: "mol m-2 a-1"`, `cf:cell_methods: ["mean", null, null]`; hourly assets: `unit: "mol m-2 s-1"`. *Which* variable to draw is not a property of the data and is chosen by the navigation STAC (#7); the viewer converts from the declared `unit` (`a-1` → `s-1` × 1/31 556 952) instead of assuming mol/m²/a, which `co2MassRaster` and `fluxColorMax` do today. |
| 5 | Horizontal axes guessed from dimension names `lon`/`lat`, `longitude`/`latitude`, `x`/`y`; CRS assumed `EPSG:4326`; extent `[14, 58, 32, 73]` and 0.1° step hard-coded for local rasters (`gridGeometry`, `jsbachExtent`) | Grid georeference | primary | Datacube `cube:dimensions` with `type: "spatial"`, `axis: "x"`/`"y"`, `extent`, `step`, `reference_system` (already present on the HIKET Collection); Projection `proj:code`, `proj:bbox`, `proj:shape`, `proj:transform` on the asset. |
| 6 | Local rasters `pixel-area.tif`, `mask-finland.tif`, `mask-maakunta.tif` are shipped with the web app and wrapped in synthetic in-memory STAC Items with `units`/`long_name` set in code (`apps/web/src/viewer/local-catalog.ts`) | Auxiliary datasets combined with the flux | primary | Publish them as real Items (for example under a `grid` Collection in HIKET STAC; if the provider declines, the Observatory hosts them as its own primary STAC — they are data, not presentation). Cell area: `cube:variables` with `unit: "m2"`, `cf:standard_name: "cell_area"`. Finland mask: **no** `cf:standard_name` — `land_binary_mask` means land vs. water, not national territory — but Classification `classification:classes` on the asset, `[{"value": 0, "name": "outside", "title": "Outside Finland"}, {"value": 1, "name": "finland", "title": "Finland"}]`, with `unit: "1"` and a `description` stating the source of the border. Region mask: `classification:classes` with one class per maakunta code (`value` = code, `name` = ASCII slug, `title` = official name) and `0` as `nodata: true`. The flux Item does not need to link them; the derived-product Item (#8) declares which grids it uses. |
| 7 | Colour scale limits (`fluxColorMax` mol/m²/a), diverging colormap anchors and clip colours in `apps/web/src/viewer/colormap.ts` | Default visualisation of a dataset | navigation | ⬇️ [Render](https://github.com/stac-extensions/render) [v2.0.0](https://stac-extensions.github.io/render/v2.0.0/schema.json) `renders` on the **view Collection** (Render's scope includes Collections; its own Collection example lists item asset keys), exactly one render object keyed `"default"`, for example `{"default": {"assets": ["2015-yearly", …, "2026-yearly"], "expression": "CO2_flux_net", "rescale": [[-15, 15]], "colormap_name": "rdbu_r", "nodata": "nan", "title": "Net CO2 flux"}}`. `assets` lists the linked primary Items' asset keys of the resolution to show; the viewer chooses among them by the assets' `start_datetime`/`end_datetime` (#1), never by parsing the key. `expression` is a bare variable name selecting that variable of the NetCDF assets; if absent, the asset's `cube:variables` must hold exactly one `type: "data"` variable, and zero or several is an error, never "the first one". `rescale` is in the drawn variable's declared `unit` and is **one range for all listed assets**, so every year shares the same colour scale (per-year `statistics` in the primary STAC may inform the choice but must not drive the map scale). Fields not covered by Render (Oklab anchors, clip colours) stay dashboard theme, not STAC. |
| 8 | Derived annual series: unit `"Mt a-1"`, formula "flux × cell area × molar mass of CO₂ summed over the Finland mask", inputs listed in a custom `observatory:inputs` property (`apps/web/src/viewer/useAnnualCO2Series.ts`) | A product the dashboard computes, and its lineage | navigation | An Item of the view Collection. Inputs are `links` with core `rel: "derived_from"` to the primary flux Item and the grid Items; each link's `roles` says how the input is used — `"cell-area"`, `"region-mask"` — which is fine here because link roles are free-form and the catalog is Observatory-owned. The viewer resolves inputs by role, not by id or href. Lineage via Processing `processing:expression` (`{"format": "…", "expression": "…"}`), `processing:lineage`, `processing:software`; `processing:expression` documents the computation for humans and validators, the viewer does not evaluate it. The result's `cube:variables` entry declares `unit: "Mt a-1"`. Drop `observatory:inputs`. |
| 9 | Chart title/description come from UI i18n messages (`messages.chart.*`), overridable by prop | Human-readable wording of the displayed dataset | both | Two kinds of text. *What the data is*: core `title`/`description` of the primary Collection/Item, written and translated by the producer or expanded from the METAX record when the STAC is published (see [METAX expansion](#metax-expansion)) — the dashboard displays these as the dataset's name and description and never rewrites them. *How to read it here*: the chart caption and thematic interpretation are core `title`/`description` of the view Collection and of the derived-product Item in the navigation STAC, written and translated by the Observatory. |
| 10 | TROPOMI debug view matches Item hrefs with regex `/ch4-\d{4}/ch4-\d{4}.json` and reads `asset.properties.datetime` (`apps/web/src/debug/useTropomiDebug.ts`) | Temporal coverage of Items/assets | primary | Core `datetime` or `start_datetime`/`end_datetime` on Items and assets; drop the href pattern. |

Issues in the current HIKET STAC (`https://lake.fmi.fi/hiket-stac/`) found during the audit, to fix as part of the migration:
* Collection `jsbach-himmeli-co2` declares Datacube **v2.2.0** (fetched at runtime; v2.3.0 is the vendored copy) and encodes `cube:variables` as an **array** — the extension requires an object keyed by variable name (`{"CO2_flux_net": {"dimensions": ["time", "lat", "lon"], "type": "data", "cf:standard_name": "surface_upward_mole_flux_of_carbon_dioxide", "description": "…"}}`; `unit` and `cf:cell_methods` go on the assets, see #4). Validation now reports `/cube:variables: must be object`.
* Asset `2018-yearly` has `end_datetime: "2015-18-31T23:59:59Z"` (invalid month, wrong year); must be `"2018-12-31T23:59:59Z"`. Add RFC 3339 validation of every asset timestamp to the publishing step.
* Collection uses `contacts` without declaring the [Contacts](https://github.com/stac-extensions/contacts) extension (v0.1.1, pre-1.0; declaring it would make it resolve at runtime); either declare it or move the names to `providers`.
* Item `jsbach-himmeli-co2-flux` carries an unprefixed custom property `dataset: "co2"`. STAC core does not forbid this, but its extension guidance is to prefix custom fields; the HIKET provider policy is to use standard fields where they exist — here Product `product:type` — or drop the field. The Item has no `stac_extensions` array, which is valid as long as it uses no extension fields; once `cube:*`, `storage:*` or `product:*` are added, every used extension must be listed there. Its `datetime` is the publication time rather than the data coverage — set `datetime: null` with `start_datetime: "2015-01-01T00:00:00Z"` and `end_datetime` equal to the end of the last available asset (currently `"2026-12-31T23:59:59Z"`), both required as RFC 3339 strings (`null` is not allowed in either), and move the publication time to Timestamps `published`. The open-ended interval belongs only in the Collection's `extent.temporal`.
* Root catalog `title` has a leading space and non-UTF-8 characters appear in `description`/`contacts` (`???`).
* Luke Paituli Collections carry a top-level `crs` array. That is an OGC API – Features collection field, not STAC; the browser flags it as non-standard. Drop it from the static copies (the CRS belongs in Projection fields on Items/assets).

Running the browser's rule over the live documents today flags exactly: `contacts` on the JSBACH-HIMMELI Collection (Contacts undeclared) plus a `/cube:variables: must be object` warning from the runtime-fetched Datacube v2.2.0 schema, `properties.dataset` on the flux Item plus `/assets/2018-yearly/end_datetime: must match format "date-time"`, and `crs` on the Luke Collection.

Translations of values: nothing in the code interprets translated values yet. Translation follows ownership of the text and uses the same mechanism in both catalogs — the Language extension: a document is published once per language (`collection.json`, `collection.fi.json`, `collection.sv.json`, …), carries `language` and `languages`, and links its siblings with `rel: "alternate"` + `hreflang`. The browser follows the `alternate` link matching the UI locale and falls back to the document it loaded, so a producer STAC that offers only one language still works and is simply shown in that language.

An `alternate` is a complete copy of the document (STAC has no inline multilingual strings), so on a static S3 catalog every translated node costs one extra file per language. Only metadata multiplies, never data files, and a HIKET Item is on the order of 8 kB, so the byte cost is small; the real costs are consistency and generator complexity. To keep both in check:
* Publish alternates only for documents that contain translated natural language: Catalog nodes, Collections and derived-product Items. Ordinary data Items carry a name and a date, not prose; they stay single-language and the browser falls back. Items are what grows over time, so this removes the multiplication from the bulk of the catalog.
* Collections with a METAX record get their alternates generated, not written. The Metax API sends no CORS headers the web app could use, so the dashboard never calls it; the primary STAC owner's publishing step expands the record into the Collection (see [METAX expansion](#metax-expansion)) and writes one Collection document per language METAX holds.
* Alternates are generator output. A hand-maintained producer STAC keeps one language; producers who want translations run the generator or rely on METAX.
* Each language tree is self-consistent (`catalog.fi.json` links to `collection.fi.json`), so the browser makes one request per node regardless of language.
* Navigation STAC: the Observatory translates only the representation-context text it owns (node titles, chart descriptions, derived-product captions) into every UI language; its nodes are few and generated, so full alternates are cheap there.
* Identifiers are not translated: `id`, asset keys, `cube:variables` keys and Classification class `name` stay as published.

Fallback, not adopted: if even Collection-level alternates prove too heavy, a minimal Observatory extension with an inline field (`obs:i18n: {"fi": {"title": "…", "description": "…"}}`) is valid STAC and needs one file per node, but no other client would show the translations and it would be the only Observatory extension. Decide only if the duplication becomes a measured problem.

### METAX expansion

Runs in the primary STAC owner's publishing pipeline (server side, so CORS is irrelevant), never in the browser.

* **Trigger**: a Collection asset with role `"metadata"` whose `href` is `https://urn.fi/urn:nbn:fi:att:<uuid>` — the convention HIKET already uses, for example `assets.meta` in `large-scale-inventories/luke/luke_erosion_susceptibility_of_agricultural_areas_at_paituli/collection.json`. The script strips the `https://urn.fi/` prefix and queries `https://metax.fairdata.fi/v3/datasets?persistent_identifier=<urn>&limit=1&format=json`; `results[0]` is the record. The `meta` asset is kept as published.
* **Authority**: METAX is authoritative for publication information. Provider-written values of the mapped fields are replaced, so the two cannot drift; provider text survives only for fields METAX lacks and for datasets without a record. Re-runs compare the record's `record_modified` with the Collection's `updated` and skip unchanged records.
* **Languages**: one Collection document per language key present in `title` (`en`, `fi`, `sv`; `und` is ignored), linked per the Language extension. A field missing in a language falls back to `en`.

| Metax v3 field | STAC Collection field |
|---|---|
| `title.<lang>` | `title` |
| `description.<lang>` | `description` (already CommonMark: METAX text contains Markdown links) |
| `keyword[]`, `theme[].pref_label.<lang>`, `field_of_science[].pref_label.<lang>` | `keywords` |
| `access_rights.license[].url` (`…/license/code/CC-BY-4.0`) | `license` as the SPDX id taken from the code, `"other"` if the code is not an SPDX id |
| `access_rights.license[].custom_url` | link `rel: "license"` |
| `actors[]` with role `creator` and an `organization` | `providers[]` with `roles: ["producer"]` (`"licensor"` added to the first), `name` = `organization.pref_label.<lang>`, `url` = `organization.url` |
| `actors[]` with role `publisher` | `providers[]` with `roles: ["host"]`, last in the list |
| `actors[]` that are persons | not providers; they appear only in `sci:citation` |
| `persistent_identifier`, `issued`, creators, title | link `rel: "cite-as"` with `href: "https://urn.fi/<urn>"`, and Scientific `sci:citation` = "Creators (year). Title. Publisher. URN" |
| `issued` | Timestamps `published` |
| `created` / `modified` | core `created` / `updated` |
| `version` | Versioning `version` |
| `spatial[].geolocations[].bbox`, `temporal[].start_date`/`end_date` | `extent.spatial.bbox` / `extent.temporal.interval` **only if the Collection has none** — the provider's extent computed from the Items is more precise |
| `spatial[].custom_wkt`, `remote_resources[]`, `metadata_owner`, internal ids | not copied (Collections carry no geometry; the data is reached through the Collection's own `items`/`child` links) |


# STAC conventions for Observatory STAC providers and dashboards

In the following, "dashboard" shall refer to any individual Observatory web app including its STAC browser and data viewer services.

Field help and content translations follow separate policies:
* **Core field help**: field titles and descriptions come from the vendored STAC core schema for the document's version, with local Finnish/Swedish `x-i18n` annotations and fallback to the original English. JSON field names are never translated.
* **Extension field help**: only schemas declared in the document's `stac_extensions` and successfully resolved supply field titles and descriptions. Resolution uses pinned vendored copies first, then fetches other declared extensions or versions from allowlisted hosts once per session (see below). The vendored copies come from [stac-schema-explorer](https://github.com/hamk-uas/stac-schema-explorer), which adds titles and descriptions taken from the extensions' READMEs where the published schemas have none; extension help stays in English. Fetched schemas supply only what they publish, and fields without a schema title retain their raw key.
* **Nested field help**: keys inside field values (`extent.spatial.bbox`, provider and link objects, Datacube dimensions and variables, Raster bands, …) get titles and descriptions from the same schemas, through `items` for arrays (table columns). Asset objects under `assets` and `item_assets` use asset field help, `summaries` keys the help of the Item property they summarize. Names chosen by the author (asset keys, dimension and variable names) stay raw. Prefixed fields that an extension places inside another extension's objects (CF fields in Datacube variables) use their own extension's help. When a schema offers alternatives (`anyOf`/`oneOf`), those that contradict the value's fixed fields are skipped, so a temporal dimension's `type` is described as a temporal one. The map viewer's rights lists use the same titles; link relations (`license`, `cite-as`) keep their names.
* **Field names**: the STAC Browser's Metadata tab has **Show field names** (`fieldNames=true` in the URL), which adds each JSON key under its title for STAC authors, also in the Assets tab.
* **Embedded metadata**: an asset's STAC fields are listed under **STAC asset fields**; the metadata stored in its data (Zarr, netCDF, TIFF) is read on request into a separate panel, documented by format and convention schemas and compared with the STAC fields that carry the same information. See [embedded-metadata.md](embedded-metadata.md), which also recommends how to divide and duplicate metadata between STAC and data.
* Values: natural-language content (titles, descriptions, Classification class `title`s) is translated by whoever owns the text, in both the primary and the navigation STAC (see [below](#two-catalogs-primary-and-navigation)), using the Language extension: one document per language linked with `rel: "alternate"` + `hreflang`. Identifiers (`id`, asset keys, class `name`, variable names) are never translated. No inline translation fields are used.

The following STAC standards shall be supported by the dashboard:
* v1.0.0 (vendored)
* v1.1.0 (vendored)

Pre-release STAC versions (`1.0.0-beta.*`, `1.0.0-rc.*`, `1.1.0-beta.*`) are not supported. Schemas are vendored under `packages/data/src/schemas/` (`stacspec/`, `stac-extensions/`, `geojson/`, `proj/`), copied from the documented schemas of the `schemas/stac-schema-explorer` submodule and registered through `pnpm --filter @observatory/data run schemas:generate`. Those copies list allowed values as `oneOf` of titled constants instead of `enum` and validate exactly like the published schemas; validation messages report a failed value list as one "allowed values" message.

In the field lists below, ✅ marks a field group or extension that the public [surveyed production catalog](https://lake.fmi.fi/hiket-stac/catalog.json) uses today; the checkmark links to a document in the surveyed catalog that uses most of that group's fields. The census was taken on 2026-09-22 with `temp/mirror-<catalog>-stac.mjs`, which mirrors the whole tree into `temp/<catalog>-stac/` (541 documents: 11 Catalogs, 75 Collections, 455 Items; 534 at STAC 1.1.0, the 7 top-level Catalogs at 1.0.0) and writes the per-field usage counts to `temp/<catalog>-stac-report.txt`. Rerun it to refresh the marks.

## STAC core and Common Metadata fields

The [STAC 1.1.0 core specification](https://github.com/radiantearth/stac-spec/tree/v1.1.0) defines the following fields; **required fields are in bold**. Where 1.0.0 differs it is noted. Field help in the browser comes from the vendored core schema of the document's `stac_version`, in the UI language where a translation exists.

* [Catalog](https://github.com/radiantearth/stac-spec/blob/v1.1.0/catalog-spec/catalog-spec.md) [✅](https://lake.fmi.fi/hiket-stac/catalog.json)
  * Top level: **`"type"`** (`"Catalog"`), **`"stac_version"`**, `"stac_extensions"`, **`"id"`**, `"title"`, **`"description"`**, **`"links"`**. All in use except `stac_extensions`.
  * Relation types: `self`, `root`, `parent`, `child`, `item`. Catalogs in the surveyed catalog use all but `item`.
* [Collection](https://github.com/radiantearth/stac-spec/blob/v1.1.0/collection-spec/collection-spec.md) [✅](https://lake.fmi.fi/hiket-stac/inverse-modelling/fmi/cif-flexpart-co2/collection.json)
  * Top level: **`"type"`** (`"Collection"`), **`"stac_version"`**, `"stac_extensions"`, **`"id"`**, `"title"`, **`"description"`**, `"keywords"`, **`"license"`**, `"providers"`, **`"extent"`**, `"summaries"`, **`"links"`**, `"assets"`, `"item_assets"` (1.0.0: `item_assets` was the separate Item Assets extension). In use: everything except `summaries` and `item_assets`.
  * Extent Object [✅](https://lake.fmi.fi/hiket-stac/inverse-modelling/fmi/cif-flexpart-co2/collection.json): **`"spatial"`**.**`"bbox"`** (array of 4- or 6-element bboxes, first = overall) and **`"temporal"`**.**`"interval"`** (array of `[start, end]` RFC 3339 pairs, `null` = open). All 75 Collections carry both.
  * Summaries: per field either a Range Object (**`"minimum"`**, **`"maximum"`**), a set of values, or a JSON Schema. Not in use.
  * Collection Asset Object: same fields as the Item Asset Object below [✅](https://lake.fmi.fi/hiket-stac/inverse-modelling/fmi/cif-flexpart-co2/collection.json) (`href`, `type`, `roles`; `title` on the Luke `metadata` assets).
  * Relation types: `self`, `root`, `parent`, `child`, `item`, `license`, `derived_from`. In use: `root`, `parent`, `child`, `item`, `license` (plus `cite-as` from Scientific and STAC API `items`/OGC `queryables`/`sortables` on the Luke Paituli copies).
* [Item](https://github.com/radiantearth/stac-spec/blob/v1.1.0/item-spec/item-spec.md) [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/icos_GOwPEBSoe3ncW1KBId2Y2997/icos_GOwPEBSoe3ncW1KBId2Y2997.json)
  * Top level: **`"type"`** (`"Feature"`), **`"stac_version"`**, `"stac_extensions"`, **`"id"`**, **`"geometry"`** (GeoJSON or `null`), `"bbox"` (required when `geometry` is not `null`), **`"properties"`**, **`"links"`**, **`"assets"`**, `"collection"` (required when a `collection` link exists). All in use.
  * Properties: **`"datetime"`** (RFC 3339 or `null`; `null` requires `start_datetime` and `end_datetime`) plus any Common Metadata and extension fields. The ICOS Items use `datetime: null` with a range; most others use a single `datetime`.
  * Relation types: `self`, `root`, `parent`, `collection`, `derived_from`. In use: `root`, `parent`, `collection` (plus IANA `via` and `describedby` on the GTK Items). `derived_from` is not used; the navigation STAC will use it (see #8 below).
* [Link Object](https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/links.md) [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/luke/muu_01_229/muu_01_229.json): **`"href"`**, **`"rel"`**, `"type"`, `"title"`, `"method"`, `"headers"`, `"body"` (1.0.0: no `method`/`headers`/`body`). In use: `href`, `rel`, `type`, `title`.
* [Asset Object](https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/assets.md) [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/luke/muu_01_229/muu_01_229.json): **`"href"`**, `"title"`, `"description"`, `"type"` (media type), `"roles"` plus any Common Metadata and extension fields. All five in use; roles in use are `data`, `metadata`, `documentation` (`thumbnail`, `overview` are the other reserved ones). Media types in use: `application/netcdf`, `text/csv`, `application/vnd+zarr` (should be `application/vnd.zarr; version=2` or `version=3`, as in the [STAC Zarr best practices](https://github.com/radiantearth/stac-best-practices/blob/main/best-practices-zarr.md#media-type)), `application/zip`, `application/json`, `application/geopackage+sqlite3`, `image/tiff; application=geotiff`, and the non-registered `application/html` (should be `text/html`).
* [Common Metadata](https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/common-metadata.md) — usable in Item `properties`, Item and Collection Assets, Collection and Catalog top level (where noted), Bands, Links and Providers:
  * Basics [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/luke/muu_01_229/muu_01_229.json): `"title"`, `"description"` (CommonMark), `"keywords"`, `"roles"` (1.0.0: only `title`/`description`). All in use — `title`/`description`/`keywords` in Item `properties` and on Collections, `roles` on assets and providers.
  * Date and Time [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/icos_GOwPEBSoe3ncW1KBId2Y2997/icos_GOwPEBSoe3ncW1KBId2Y2997.json): `"datetime"`, `"created"`, `"updated"` (refer to the metadata at top level / in `properties`, to the data on Assets and Links); Date and Time Range `"start_datetime"` + `"end_datetime"` (always both; inclusive, RFC 3339). In use: `datetime`, `start_datetime`/`end_datetime` in `properties` (ICOS, ML fluxes, Luke) and on Assets ([JSBACH-HIMMELI flux Item](https://lake.fmi.fi/hiket-stac/ecosystem-modelling/fmi/jsbach-himmeli/co2-flux/jsbach-himmeli-co2.json)); `created`/`updated` unused.
  * Licensing [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/luke/lu_16/collection.json): `"license"` as SPDX identifier, SPDX expression or `"other"` (`"proprietary"`/`"various"` deprecated), with a `license` link when not an SPDX id. All Collections carry `license` (`CC-BY-4.0`), 63 add a `license` link.
  * Provider [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/collection.json): `"providers"` array of Provider Objects with **`"name"`**, `"description"`, `"roles"` (`licensor`, `producer`, `processor`, `host` — host last, at most one), `"url"`. In use on all Collections and in the ICOS Item `properties`; all four roles occur; `url` only on the Luke Paituli copies; `description` unused.
  * Instrument: `"platform"`, `"instruments"`, `"constellation"`, `"mission"`, `"gsd"`. Not in use (the TROPOMI Items would carry `platform: "sentinel-5p"`, `instruments: ["tropomi"]`).
  * Bands (1.1.0 only): `"bands"` array of Band Objects with `"name"`, `"description"` and any Data Values or extension fields (successor of `eo:bands`/`raster:bands`). Not in use.
  * Data Values (1.1.0 only; on Assets, Bands and in `properties`): `"nodata"` (number, `"nan"`, `"inf"`, `"-inf"`), `"data_type"` (`int8` … `uint64`, `float16/32/64`, `cint16/32`, `cfloat32/64`, `other`), `"statistics"` (`minimum`, `maximum`, `mean`, `stddev`, `count`, `valid_percent`), `"unit"` (UCUM or UDUNITS-2). Not in use in core positions; `unit` appears only inside Datacube `cube:variables` and Table `table:columns` objects, which are those extensions' own fields.

The following standard STAC extensions shall be supported by the dashboard. The latest release of each is vendored as a pinned, offline copy; any other extension or version a document declares is fetched once per session from an allowlisted schema host (`schemas.stacspec.org`, `stac-extensions.github.io`, `geojson.org`, `proj.org`, `cs-si.github.io` — `SCHEMA_HOST_ALLOWLIST` in `packages/data/src/schema-registry.ts`) and then treated exactly like a vendored one. Extension schemas are shown in their original English; only STAC core carries Finnish/Swedish field titles. Every field defined by an extension is listed; **recommended fields are in bold**. Example values are taken from the EOPF item `S2C_MSIL1C_20260916T140821_N0512_R053_T26WNE_20260916T160936` where available; other examples are illustrative.

* [CF](https://github.com/stac-extensions/cf) [v1.0.0](https://stac-extensions.github.io/cf/v1.0.0/schema.json)
  * Bands, `cube:variables` and Item Asset Definitions (in Feature `properties`/`assets`, Collection `item_assets`/`summaries`):
    * **`"cf:standard_name"`**: [CF standard name](https://cfconventions.org/Data/cf-standard-names/current/build/cf-standard-name-table.html) of the variable, for example `"surface_temperature"`
    * `"cf:cell_methods"`: array of per-dimension methods aligned with the variable's `dimensions`, `null` where no method applies, for example `["mean", null, null]` for a temporal mean over `["time", "lat", "lon"]`. The schema accepts only the array form; the extension README also shows a plain CF string (`"lat: lon: standard_deviation"`) for methods that span several axes, but that form fails validation and must not be used.
* [Classification](https://github.com/stac-extensions/classification) [v2.0.0](https://stac-extensions.github.io/classification/v2.0.0/schema.json)
  * Bands and Assets (Feature `assets`, Collection `assets`/`item_assets`/`summaries`), also `raster:bands` and `mlm:output`:
    * **`"classification:classes"`**: array of Class Objects with `value`, `name`, `title`, `description`, `color_hint` (6-digit RGB hex without `#`), `nodata`, `percentage`, `count`
    * `"classification:bitfields"`: array of Bit Field Objects with `offset`, `length`, `classes`, `roles`, `name`, `description`
* [Datacube](https://github.com/stac-extensions/datacube) [v2.3.0](https://stac-extensions.github.io/datacube/v2.3.0/schema.json) [✅](https://lake.fmi.fi/hiket-stac/ecosystem-modelling/fmi/jsbach-himmeli/collection.json) (the surveyed catalog declares v2.2.0 on 6 Collections; uses `cube:dimensions` `type`/`axis`/`extent`/`step` and `cube:variables` `unit`/`description` — in the invalid array form, see the issues below)
  * Feature `properties`/`assets`, Collection top level, `assets`, `item_assets`, `summaries` (alternative placements; partial definitions and summaries have different schema requirements, see the audit below):
    * **`"cube:dimensions"`**: object of Dimension Objects keyed by dimension name; each has `type` (`spatial`, `temporal`, `geometry`, `bands` or other), plus per type `axis` (`x`, `y`, `z`), `extent`, `values`, `step`, `unit`, `reference_system` (EPSG code, WKT2 or PROJJSON), `description`, `dimensions`, `bbox`, `geometry_types`, `axes`
    * `"cube:variables"`: optional object of Variable Objects keyed by variable name; each has required `dimensions`, plus `description`, `extent`, `values`, `unit`, and (v2.3.0) `nodata`, `data_type`. Both v2.2.0 and v2.3.0 READMEs describe required `type` (`data` or `auxiliary`), but their schemas instead validate optional `variable_type`; do not silently rename these fields.
* [EO](https://github.com/stac-extensions/eo) [v2.0.0](https://stac-extensions.github.io/eo/v2.0.0/schema.json) 🛰️
  * Feature `properties`/`assets`, Collection `item_assets`/`summaries`:
    * **`"eo:cloud_cover"`**: cloud cover percentage 0–100, for example `96.0017307101425`
    * `"eo:snow_cover"`: snow/ice cover percentage 0–100, for example `2.97215936074635`
  * Band Objects (`bands` in Feature/Collection assets and `item_assets`):
    * **`"eo:common_name"`**: common band name, for example `"blue"`
    * `"eo:center_wavelength"`: center wavelength in micrometres, for example `0.49`
    * `"eo:full_width_half_max"`: FWHM in micrometres, for example `0.098`
    * `"eo:solar_illumination"`: solar illumination in W/m²/µm
* [File Info](https://github.com/stac-extensions/file) [v2.1.0](https://stac-extensions.github.io/file/v2.1.0/schema.json) [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/icos_GOwPEBSoe3ncW1KBId2Y2997/icos_GOwPEBSoe3ncW1KBId2Y2997.json) (18 ICOS Items: `file:size`, `file:checksum`, `file:local_path`; two Luke Items use `file:size` without declaring the extension)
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
* [Projection](https://github.com/stac-extensions/projection) [v2.0.0](https://stac-extensions.github.io/projection/v2.0.0/schema.json) 🛰️ [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/luke/muu_01_229/muu_01_229.json) (3 GTK Items: `proj:code`, `proj:bbox`)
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
* [Scientific Citation](https://github.com/stac-extensions/scientific) [v1.0.0](https://stac-extensions.github.io/scientific/v1.0.0/schema.json) 🛰️ [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/collection.json) (5 Collections: `sci:doi`, `sci:publications`, `cite-as` links; `sci:citation` unused)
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
* [Table](https://github.com/stac-extensions/table) [v1.2.0](https://stac-extensions.github.io/table/v1.2.0/schema.json) [✅](https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/icos_GOwPEBSoe3ncW1KBId2Y2997/icos_GOwPEBSoe3ncW1KBId2Y2997.json) — not vendored (maturity: Proposal); the surveyed catalog declares it on 20 Items (ICOS, ML fluxes) and 2 Collections (Luke LU_15, SMEAR), so it resolves at runtime from the allowlisted host. Vendor it if the tabular datasets stay.
  * Feature `properties`, Collection top level:
    * **`"table:columns"`**: array of Column Objects with **`name`**, `description`, `type`, for example `{"name": "14c", "type": "float32", "description": "Δ14C"}` (the surveyed catalog also puts a `unit` in each column, which Table does not define — the ICOS values are column labels, not units)
    * `"table:primary_geometry"`: name of the geometry column
    * `"table:row_count"`: number of rows
  * Assets:
    * `"table:storage_options"`: object of fsspec keywords for opening the dataset
    * `"table:columns"` (the surveyed catalog uses this on the CSV assets of the ML-flux Items)
  * Collection top level:
    * `"table:tables"`: object of Table Objects (**`name`**, `description`) keyed by table name

🛰️Supported in [ESA EOPF Sentinel Zarr Samples Service STAC API](https://stac.browser.user.eopf.eodc.eu/collections/sentinel-2-l1c-zarr3). The EOPF service also uses the non-standard [EOPF extension](https://cs-si.github.io/eopf-stac-extension/v1.2.0/schema.json) (`eopf:datatake_id`, `eopf:datastrip_id`, `eopf:instrument_mode`); it is not vendored but its host is allowlisted, so EOPF Items resolve completely at runtime (verified: the sample Item loads with zero warnings and zero non-standard fields, including Sat v1.0.0, View v1.0.0 and Product v0.1.0, which differ from the vendored versions).

The following STAC extensions were considered but shall not be supported:
* [CEOS-ARD](https://github.com/stac-extensions/ceos-ard) [v0.2.0](https://stac-extensions.github.io/ceos-ard/v0.2.0/schema.json) - Would require STAC Items and Collections to strictly fall under optical/radar sensor types and Level 2 product families (such as surface temperature). CEOS ARD or its STAC extension currently have no support for higher-level derived data products (such as leaf area index and greenhouse gas concentrations) that are the main focus of the Observatory services. Read more: [Consultation Paper and Concept Note, The Future of CEOS-ARD, Version 1.0, October 2025](https://ceos.org/ard/files/Future%20of%20CEOS-ARD%20Concept%20Note.pdf).

## Warnings, recommendations and hints in the browser

The browser renders descriptions (including nested asset, variable and table-column descriptions), schema help and recommendation text with [markdown-it](https://github.com/markdown-it/markdown-it) in CommonMark mode. Full descriptions support emphasis, links, lists, headings, block quotes, images and fenced code; contents previews use plain text extracted from Markdown so navigation buttons do not contain interactive links. Relative description links and images resolve against the source STAC document. Raw HTML is escaped; links are limited to HTTP(S)/email and images to HTTP(S), with external links isolated from the opener. Identifiers and other ordinary string values remain literal, and fields with schema warnings retain their raw values. Rendering does not modify the source JSON.

The browser's debug mode is the conformance check for STAC catalog builders. Open a dashboard's debug catalog entry, if it provides one, or add `debug=true` to the catalog URL query. Normal browsing hides Scan, warnings, hints and non-standard-field badges while retaining metadata values, safe rendering and load errors. Debug mode is preserved during catalog navigation; leaving it stops an active scan and clears its report. Three kinds of feedback appear in debug mode on a document's Metadata and Assets tabs and in the recursive scan, all produced by `@observatory/data` (`packages/data/src/validation.ts` and `packages/data/src/stac-lint.ts`, exported from `@observatory/data/metadata`):

* **Schema warnings** — Ajv errors from the core schema of the document's `stac_version` plus every declared extension that could be resolved (vendored or fetched from an allowlisted host). Shown per field with the JSON Pointer; a document with missing required core structure is not shown at all.
* **Warnings** (`⚠`) — fields not recognised by the resolved schemas ("orphans"), with suggested standard counterparts or extension declarations. Rule codes `non-standard-field`, `legacy-field`, `undeclared-extension`. Custom properties are allowed by STAC; this badge alone does not establish invalidity.
* **Hints** (`💡`) — interoperability checks and optional improvements. Some also identify malformed metadata; hints are not an assurance that the document is valid. They never change the source data or how a value is rendered.

Recommendations prefer STAC core / Common Metadata, then an applicable published extension (linked to readable documentation for the pinned release). Where multiple semantically appropriate options remain, prefer the field choices of the [ESA EOPF Sentinel Zarr STAC](https://stac.browser.user.eopf.eodc.eu/collections/sentinel-2-l1c-zarr3), then a documented custom extension if no equivalent exists. A [live EOPF sample](https://stac.core.eopf.eodc.eu/collections/sentinel-2-l1c-zarr3/items?limit=1), checked on 2026-09-22, uses `product:type: "S02MSIL1C"`, `processing:level: "L1C"`, `processing:version: "05.13"`, `platform: "sentinel-2a"`, `instruments: ["msi"]`, `grid:code: "MGRS-26WME"`, `providers`, and both nominal `datetime` and interval fields. EOPF is a precedent, not proof that a provider's field has the same meaning; extension maturity and applicability must be checked. Messages are English; UI labels are translated.

Suggestions include documentation links for the standards and conventions they reference, including CF, Datacube, RFC 3339, GeoJSON, SPDX, media types and multihashes. Extension links open version-pinned README sections, not raw JSON schemas; the schema URIs used in `stac_extensions` and declaration advice remain unchanged. Tests cover reference links across all rule families and curated field recommendations.

These are review suggestions, not automatic renames. Check meaning, units, value shape, placement and extension version before changing metadata. Preserve information without an equivalent. Field recognition is a schema-derived name lookup, not a complete implementation of JSON Schema placement semantics. The linter reviews top-level, Item-property and asset keys plus selected nested structures; it does not exhaustively classify every nested extension field. Ajv validation remains separate, and unresolved schemas limit both checks.

How an orphan field is resolved, in order:
1. Curated table (`FIELD_RECOMMENDATIONS` in `stac-lint.ts`) keyed by field name, optionally restricted to a scope (top level / `properties` / asset) — see below.
2. A vendored extension defines a field of that name → `undeclared-extension`, with a candidate schema URI and a request to check placement, values and version. A recognised declaration on the official extension host whose schema has not loaded suppresses duplicate orphan advice; the live validator reports unavailable schemas. A resolved declaration does not suppress an unrecognised name merely because its prefix matches.
3. A known extension prefix (`auth`, `storage`, `table`, `render`, `xarray`, `eopf`, `sar`, `pc`, `label`, `mlm`) or unprefixed extension key (`alternate`, `contacts`) → a candidate extension link, not proof that an arbitrary field with that prefix exists.
4. Unknown prefix → publish a JSON Schema for the prefix at a stable https URL and declare it, or use a standard field.
5. Unprefixed → additional properties are permitted, but prefer a standard equivalent or namespace custom names to avoid collisions.

Curated recommendations for the orphans found in a surveyed production catalog (2026-09-22 census; `temp/lint-<catalog>-stac.mjs` runs the rules over the mirror and writes `temp/<catalog>-stac-lint.txt`):

| Orphan field (where) | Occurrences | Recommended replacement |
|---|---|---|
| `dataset` (Item properties) | 427 | Constituent/thematic labels (`co2`, `ch4`, etc.) → `keywords`; measured-variable metadata → `cube:variables` with units/CF metadata. `product:type` only for an actual product class, not an arbitrary dataset identifier |
| `crs` (Collection) | 58 | API-supported output CRSs are not necessarily native data CRSs. Preserve API capabilities at the API; use Projection `proj:code`/`proj:wkt2`/`proj:projjson` only for verified native Item/asset CRSs, summarised in `summaries` |
| `alternate` (asset) | 36 | Declare Alternate Assets v1.2.0 |
| `storage:platform` (asset) | 36 | Storage v1 field → Storage v2.0.0 `storage:schemes` on the Item + `storage:refs` on the asset (`legacy-field`) |
| `storage:endpoint_url` (asset) | 36 | Defined by no release → `storage:schemes.<name>.platform` |
| `in_situ:station_altitude` (Item properties) | 18 | Preserve separately using the [combined Observatory extension](#icos-metadata-and-the-observatory-in-situ-schema). ICOS defines station elevation above sea level in metres; confirm the precise vertical datum. The example in the surveyed catalog has station altitude 565, height 12 and geometry z 577; this does not establish that z is valid ellipsoidal height |
| `in_situ:sensor_height_above_ground` | 18 | Use the [combined Observatory extension](#icos-metadata-and-the-observatory-in-situ-schema) only for a verified ground reference; otherwise preserve ICOS sampling height as `in_situ:sampling_height`. Neither quantity is GeoJSON ellipsoidal height |
| `contacts` (Collection) | 17 | Preserve dataset creator attribution, other source roles, affiliations and contact details in Contacts; declare Contacts v0.1.1. Creator credit does not imply enquiry or field-measurement responsibility, and email addresses are optional. Use `providers` separately for verified responsibilities |
| `file:size` without declaration | 9 assets in 2 Items | Declare File Info v2.1.0 |
| `access_restriction` (Collection) | 3 | Authentication `auth:schemes` (+ `auth:refs` on assets) and `license` + `license` link |
| `gtk:purpose` | 3 | Fold into `description` |
| `gtk:use_limitation` | 3 | Preserve fitness-for-use and scale limitations in `description`; only actual legal licence terms belong in `license` |
| `gtk:access_constraints` | 3 | `license` + `license` link, or `auth:schemes` for technical access |
| `zenodo:checksum` (asset) | 9 assets in 2 Items | File Info `file:checksum` as multihash (MD5 = `d50110` + 32 hex digits; `0xd5` is encoded as the unsigned varint `d5 01`) |

`table:columns` is **not an orphan** in this snapshot: all 22 documents using it (20 Items and 2 Collections) declare Table v1.2.0. [Common Metadata Data Values](https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/common-metadata.md#data-values) explicitly apply to Table columns, so preserve `unit`, `nodata`, `data_type` and `statistics`. The Table schema allows additional column properties. The removed `table-column-extra-field` rule incorrectly advised moving units into prose. A label such as a measurement description is not itself a unit: retain the actual unit in `unit`, put explanatory text in `description`, and document genuinely custom column metadata such as `temporal_extent`.

The table also covers common renamings met in other catalogs so the tool is useful beyond the surveyed catalog: `units`→`unit`, `long_name`→`description`, `standard_name`→`cf:standard_name`, `nodata_value`/`_FillValue`→`nodata`, `dtype`→`data_type`, `epsg`/`proj:epsg`→`proj:code`, `eo:bands`/`raster:bands`→`bands`, `doi`→`sci:doi`, `citation`→`sci:citation`, `provider`/`creator`/`publisher`/`institution`/`contact`→`providers`, `satellite`→`platform`, `sensor`/`instrument`→`instruments`, `resolution`→`gsd`, `cloud_cover`→`eo:cloud_cover`, `processing_level`/`level`→`processing:level`, `baseline`→`processing:version`, `product_type`→`product:type`, `tile`/`mgrs_tile`→`grid:code`, `orbit_direction`→`sat:orbit_state`, `sun_azimuth`→`view:sun_azimuth`, `variables`→`cube:variables`, `columns`→`table:columns`, `tags`/`themes`→`keywords`, `name`/`label`→`title`, `abstract`/`summary`→`description`, `url`/`homepage`→`links` (`about`/`via`/`describedby`), `thumbnail`→asset role `thumbnail`, `checksum`/`md5`/`sha256`→`file:checksum`, `size`/`file_size`→`file:size`, `format`/`mime_type`→asset `type`, `role`→`roles`, `created_at`/`modified`→`created`/`updated`, `date`/`timestamp`→`datetime`, `start_date`/`end_date`→`start_datetime`/`end_datetime`, `licence`/`rights`/`copyright`→`license`.

The alias list above is conditional: `resolution`/`pixel_size` mean `gsd` only for nominal sensor ground sample distance in metres, not arbitrary grid spacing; derived raster resolution may use `raster:spatial_resolution`, while CRS-unit spacing belongs in `proj:transform` or Datacube dimensions. `size` means `file:size` only for a byte count, `format` means asset `type` only for a media type, and `date` means `datetime` only for observation time. Preserve personal contacts using Contacts, and copyright notices in descriptive metadata rather than treating every notice as an SPDX licence. Declaring an older valid extension is not a demand to migrate it.

For attribution aliases such as `creator`, `author`, `publisher` and `contact`, the `providers` shorthand above is not a mechanical rename: retain personal attribution and affiliations in Contacts, including source roles. Use provider roles only when the corresponding responsibilities are verified; neither an affiliation nor the order of actors establishes a licensor, and a publisher is not necessarily the data host.

The browser's Metadata Links section displays all relations except the explicitly suppressed navigation relations `self`, `root`, `parent`, `child`, `item` and `collection`. Unknown relations are displayed verbatim without inventing semantics. This display suppression does not exclude any links from schema validation or scan diagnostics. The scan checks link metadata but follows only catalog `child` and `item` links, not external citation, licence or documentation targets. A `cite-as` link alone needs no extension declaration: core STAC recommends IANA relations, and [RFC 8574](https://www.rfc-editor.org/rfc/rfc8574.html#section-4) defines `cite-as`.

Hint rules (`STAC_LINT_RULES`), with the offline census count from the surveyed production catalog in brackets (schema warnings are not included):

| Code | Checks | Recommends |
|---|---|---|
| `extension-uri-invalid` [424] | malformed URI or the placeholder `"https://github.io"` known from the surveyed catalog | applicable extension schema URIs; a `.json` suffix is not required, and fetching/validation determines schema availability |
| `asset-type-missing` [414] | asset without `type` | add the media type (`application/netcdf`, `image/tiff; application=geotiff`, `text/csv`, `application/vnd.zarr; version=3`, `text/html`, …) |
| `asset-href-scheme` [188] | asset href that is not http(s) (`s3://`) | https href + Alternate Assets `alternate.s3.href`, or Storage v2.0.0 `storage:schemes`/`storage:refs` so clients derive the endpoint |
| `api-link-relation` [174] | `items`, `search`, `queryables`, `sortables`, OGC `http://www.opengis.net/def/rel/ogc/…` relations in a static document | link Items with `rel: "item"`; keep API links only where the endpoint is meant to be used |
| `media-type-nonstandard` [18] | selected legacy or uncommon spellings (`application/html`, `image/tif`, `application/geojson`, etc.) | interoperable spelling (`text/html`, `image/tiff`, etc.); a TIFF is not necessarily a GeoTIFF, and this is not an IANA registration check |
| `stac-version-outdated` [7] | `stac_version` 1.0.x | 1.1.0 (adds `bands`, `keywords`, `roles`, data values, core `item_assets`) |
| `timestamp-without-offset` [6] | timestamps without a time zone in Datacube ISO 8601 temporal extents/values and RFC 3339 asset ranges (core-validated paths are left to the schema warning) | establish the source timezone and convert to UTC; append `Z` only if already known to be UTC. Datacube advice is semantic, not a JSON Schema format error; date-only values and custom temporal dimensions are not treated as RFC 3339 errors |
| `datacube-variables-array` [6] | `cube:variables` as an array, including assets and Item Asset Definitions | object keyed by unique variable names; preserve metadata, derive `dimensions` from actual data axes (empty for scalars), and explain the README `type` versus schema `variable_type` discrepancy; declare CF separately for `cf:standard_name` |
| `extension-newer-release` [6] | a declared `stac-extensions.github.io` extension older than the vendored release (Datacube v2.2.0 → v2.3.0) | upgrade optionally after checking the changelog and consumer compatibility |
| `root-link-mismatch` [4] | `root` link outside the ancestor chain/self; the surveyed catalog includes missing `<producer>/fmi/catalog.json` targets | check the publishing STAC root; cross-catalog navigation can legitimately lead outside the current chain. This rule neither fetches the target nor proves invalidity |
| `parent-link-missing` [4] / `root-link-missing` [1] | a non-root document without `parent`, or any document without `root` | add the link |
| `text-encoding` [4] | leading/trailing whitespace or UTF-8 mojibake (`â€™`, `Ã¤`, `???`) in `title`/`description` | trim; write UTF-8 |
| `item-datetime-vs-asset-range` [3] | Item with a nominal `datetime` while its assets carry ranges; this is allowed | consider Item-level coverage for discovery; retain a meaningful nominal datetime or use null if none exists. `published` is only for actual publication time |
| `license-deprecated` [0] | `"proprietary"` / `"various"` | SPDX id or `"other"` + `license` link |
| `providers-host-order` [0] | more than one `host`, or `host` not last | one host, listed last |
| `file-checksum-not-multihash` [0] | hex byte encoding, canonical algorithm/length varints and payload length; known MD5/SHA digest lengths | multihash encoding (does not read the asset or verify the digest, nor exhaustively validate all algorithm codes) |
| `link-type-mismatch` [0] | STAC-structure link (`child`/`item`/`parent`/`root`/`collection`/`self`) with a `type` other than `application/json` / `application/geo+json` | the STAC media type |

Rules from the [STAC Zarr best practices](https://github.com/radiantearth/stac-best-practices/blob/main/best-practices-zarr.md), added after the census (no counts). Non-standard Zarr spellings (`application/vnd+zarr`, `application/zarr`, `application/x-zarr`) are reported as `media-type-nonstandard`:

| Code | Checks | Recommends |
|---|---|---|
| `zarr-media-type` | `application/vnd.zarr` without a `version` parameter | `application/vnd.zarr; version=3` (or `version=2`, taken from `zarr:zarr_format` when present); a multiscales group can add `; profile=multiscales` |
| `zarr-store-link` | an Item or Collection with Zarr assets but no `rel: "store"` link | a `store` link to the store root (for a virtual store, its entry point) |
| `zarr-asset-array` | a Zarr asset with `zarr:node_type: "array"` | point the asset at the group, and describe its arrays with `cube:variables` or `bands` |

`display-config-in-stac` (a warning) reports `viewer:*` display fields anywhere in a document, including `cube:variables`, `cube:dimensions` and `bands` entries. Colour scales and display ranges are viewer configuration: shared presets give defaults for quantities identified by `cf:standard_name` and `unit`, each observatory registers its own, and a view saves its changes ([map viewer: variable display presets](../packages/map-viewer/README.md#variable-display-presets)).

Positional rules (`root-link-mismatch`, `parent-link-missing`) receive the document's ancestor chain from the browser tree; standalone `lintSTACDocument` skips them when no positional context is given. Findings are cached by loaded component **and tree position** (`getLintFindings` in `packages/explorer/src/catalog/display-fields.ts`): field-level findings appear under the field, asset-level ones on the asset card, and remaining findings under **Recommendations** on Metadata, next to the Schema warnings / Non-standard fields / Hints counters.

**Recursive scan.** The **Scan** tab follows reachable `child` and `item` links below the selected node (the whole reachable catalog tree when the root is selected), deduplicating URLs and avoiding ancestor cycles. It uses the shared loader, including session-cached documents, and reports rules (documents/occurrences, warnings first), failed child/item loads, and expandable document findings with JSON Pointers and links to the node/raw JSON. It does **not** crawl API `items` pagination, assets, or `root`/`parent` targets; the external Paituli API contents are outside this scan. The browser itself does list a Collection's `items` link (STAC API, any host): the first page loads with the Collection, **Load more items** appends the next page via the `next` link, and an item ID in a `node=`/viewer path that is not on a loaded page is fetched from `<items>/<id>`. Dangling `root` targets can trigger positional hints but are not fetched or counted as load failures. Reload the page for a fresh network scan.

Stopping abandons the report and traversal, not shared in-flight fetches; restarting reuses loaded documents. Text search and scanning cancel independently. Opening a result preserves the report. No partial report is retained after stopping. A failed child prevents discovery of its descendants, so reported totals describe successfully loaded reachable documents, not a guarantee that every remotely published document was checked.

**Verification, 2026-09-22.** Live browser scan: **541 documents scanned, 538 with findings**, including **489 schema warnings across 433 documents**; no child/item load failures. Offline lint-only scan (`node temp/lint-<catalog>-stac.mjs`): **536/541** with findings; it does not fetch extension schemas or run Ajv. Do not equate these two totals. Browser testing covered full scan, stop/restart, subtree scan, report navigation, JSON Pointer recommendations for JSBACH/ICOS/TROPOMI, and widths 1440/390/320 with no page overflow or JavaScript page errors. The existing view tests cover failed child loads and warning ordering; data tests cover valid Table units, nominal datetimes, timezone qualification, multihashes, extensionless schema URLs and unknown fields under resolved prefixes.

Correctness references: [Common Metadata](https://github.com/radiantearth/stac-spec/blob/v1.1.0/commons/common-metadata.md), [GeoJSON position semantics](https://www.rfc-editor.org/rfc/rfc7946#section-3.1.1), [Table v1.2.0 schema](https://stac-extensions.github.io/table/v1.2.0/schema.json), [Storage v2.0.0](https://github.com/stac-extensions/storage/tree/v2.0.0), [CF v1.0.0](https://github.com/stac-extensions/cf/tree/v1.0.0), and [multihash encoding](https://github.com/multiformats/multihash) / [algorithm codes](https://github.com/multiformats/multicodec/blob/master/table.csv). These checks improve recommendations but are not full semantic certification of the source catalog.

### Datacube schema audit

The [v2.2.0 schema](https://stac-extensions.github.io/datacube/v2.2.0/schema.json) and [v2.3.0 schema](https://stac-extensions.github.io/datacube/v2.3.0/schema.json) accept alternative placements, not a cumulative list of required containers. An Item can satisfy the extension in `properties` or at least one asset. A Collection can satisfy it at top level, in at least one asset, in at least one `item_assets` definition, or in `summaries`. Ordinary assets do not need Datacube fields. Partial Item Asset Definitions need either `cube:dimensions` or `cube:variables`; the summaries branch checks their presence, not their inner values. One valid placement can satisfy the schema even when another placement contains malformed metadata.

On a failed extension validation, the diagnostic formatter checks the actual Datacube-bearing locations against definitions from the declared release. It distinguishes horizontal/vertical raster, vector, temporal and additional dimensions, and reports actionable pointers for variables, axes, extents, bounding boxes and spatial reference systems. It does not tell a Collection to become an Item, require every alternative container, or describe ordinary NetCDF assets as forbidden. Independent core and extension failures remain visible. Specialized diagnostics cover v2.2.0 and v2.3.0; other releases use the generic formatter. These are explanations of failed validation, not stricter replacement schemas or a demand to repair every alternative location.

Both releases' [Variable Object documentation](https://github.com/stac-extensions/datacube/blob/v2.3.0/README.md#variable-object) requires `type`, while the JSON Schemas require only `dimensions` and validate optional `variable_type`. Advice makes that upstream discrepancy explicit; upgrading alone does not resolve it. Dimension references, axis order, name collisions, units, calendar semantics and actual data consistency are not certified by the schema. Never infer them from an array's position or invent a `dimensions` list just to clear warnings.

The [Temporal Dimension documentation](https://github.com/stac-extensions/datacube/blob/v2.3.0/README.md#temporal-dimension-object) specifies ISO 8601 Gregorian/UTC values, including dates; its schema checks strings/null, not timestamp formats. Numeric or custom temporal reference systems can use an [Additional Dimension](https://github.com/stac-extensions/datacube/blob/v2.3.0/README.md#additional-dimension-object). Suggestions therefore distinguish UTC interoperability advice from STAC core's RFC 3339 validation.

For other extensions, union warnings explain alternatives, `oneOf` distinguishes zero matches from multiple matches, and exclusion warnings no longer simply say `must NOT be valid`. Direct alternative-branch requirements are labelled conditional. This conservative fallback retains errors rather than guessing which `$ref` branch the author intended; it is not a full semantic interpreter for arbitrary extension schemas.

Regression tests cover placements, valid sibling alternatives, summaries, partial definitions, all dimension families, escaped JSON Pointers, simultaneous errors, and unrelated extension failures. The full-tree counts above predate this diagnostic audit and should not be treated as current totals.

## Observatory variable metadata extension

### Shared UTC time-series contract

Raster and table time handling is shared by the backend-free
[`@observatory/data/temporal`](packages/data/src/temporal.ts) entry point.
The development extension's
[UTC time-series specification](schemas/observatory/README.md#utc-time-series-development)
defines provider metadata, examples, interval semantics, aggregation and limits.

* Use Datacube `cube:dimensions` for actual cadence, coordinate extent and exact
  timestamps; use `step: null` for irregular observations. CF `cf:cell_methods`
  describes the variable statistic. Native CF time `bounds` supplies coordinate
  cells, which are integration support only for variables whose semantics use
  those cells. CF point variables may share bounded coordinates.
  STAC core's inclusive coverage is not a sample integration interval.
* Observatory adds only the missing temporal-dimension fields: `obs:origin`,
  `obs:nominal_step`, `obs:alignment_tolerance`, `obs:timestamp_column`,
  `obs:timestamp_format`, `obs:timezone_offset`, `obs:integration`. The schema source is in the existing
  submodule; it must be published separately before remote providers adopt it.
  `"obs:integration": "instantaneous"` explicitly identifies non-integrated
  observations, unlike omission (unspecified). It can override a dimension
  default on `cube:variables` or `table:columns`; CF point also overrides interval
  defaults. It conflicts with this variable's integration intervals or non-point
  cell methods, not with shared native coordinate cells, and suppresses legacy annual bars,
  including for year-only CSV labels. See the extension's
  [instantaneous example](schemas/observatory/README.md#explicitly-instantaneous-measurements).
* Seconds through years, including integer month/year multiples, use one
  UTC-normalized origin with a declared fixed-offset calendar (`obs:timezone_offset`,
  integer minutes east of UTC; default zero). Timezone-free year/month/compact/ISO
  labels use that offset; explicit timestamp offsets still identify their own
  instants. Month origins have days 1-28 in the declared calendar; annual origins
  cannot be February 29 in it. No solar time, machine-local timezone or DST rules
  are inferred.
  Milliseconds are supported, weeks and microseconds are not. Keep exact
  acquisition times alongside approximate sampling metadata, never overwrite them.
* Computational intervals are half-open `[start,end)` with explicit offsets or
  per-sample bounds. Calendar stepping, not fixed 365-day/30-day approximations,
  defines bins. Native NetCDF bounds are decoded to the same UTC intervals as CSV
  bounds. Overlapping observations are retained; the aggregation reducer requires
  ordered non-overlapping input/output bins. Metadata disagreements are errors.
* `aggregateTime` supports sample mean/sum, duration-weighted interval means,
  interval totals and rate integration for scalar or raster buffers.
  `aggregateTimeArray` preserves labelled spatial dimensions, spatial CF methods
  and sufficient statistics for later aggregation. Derived arrays retain sample/
  duration weights and coverage; dropping statistics or splitting derived bins
  is an error. These are browser/Node APIs, not an
  automatic viewer resampling policy or an aggregation UI.
* Interval bars, including the demo annual chart, use actual calendar bounds,
  without decorative gaps. Missing samples are still missing. The legacy annual
  chart flag continues to mean whole-calendar-year bars. Existing catalog-specific repairs
  remain visible compatibility paths, not generalized scientific metadata.
  Overlapping observations use line rendering. Chunk loading uses integration
  support envelopes rather than only sample-coordinate ranges. Generic raster
  assets are not grouped merely because their cadences match.
* UTC here uses the Unix-millisecond axis. Leap years work; **leap-second
  timestamps and SI-second-exact integration across leap seconds are not yet
  supported**. Unsupported calendars/time scales fail explicitly. A leap-aware
  representation is a separate future addition, not something JavaScript `Date`
  or a fixed duration can correctly approximate.

Generic CSV settings now accept ISO single-unit steps, an explicit origin, the
provider's fixed offset (including for year/month labels) and non-uniform sampling.
Dataset-specific missing-timezone assumptions still issue
warnings; the shared parser never reads machine-local time. No provider catalogs
are automatically rewritten.

The unreleased Observatory development schema is maintained in the
[schemas/observatory](schemas/observatory) Git submodule.
The source schema and specification are
[schemas/observatory/schema.json](schemas/observatory/schema.json) and
[schemas/observatory/README.md](schemas/observatory/README.md).
`pnpm --filter @observatory/data schemas:generate` synchronizes the source to
[packages/data/src/schemas/observatory/schema.json](packages/data/src/schemas/observatory/schema.json)
and regenerates the registry; do not edit the generated copy. Dev/build commands
synchronize at startup. During a running dev session, rerun generation after schema
edits; Vite reloads the copy. `schemas:check` rejects drift without writing files.
Initialize checkouts with `git submodule update --init --recursive`; builds use the
pinned local commit and never update the remote branch automatically.
Its identity is `https://sklvarjo.github.io/observatory-stac-extension/schema.json`.
This mutable development URL follows Pages deployments from `main`, not a versioned
release. Confirm deployment before adoption and retain a commit-pinned snapshot
for reproducible validation. Breaking changes may occur without version bumps.
The extension README covers Pages enablement, wildcard CORS verification and the
future immutable-release process. No new fetch host is allowlisted.

The extension defines `obs:role`, `obs:related`, `obs:categories` and
`obs:temporal_extent` on `table:columns`, adds Table placement for `cf:standard_name`
and the released CF `cf:cell_methods` shape, and incorporates all four in-situ
properties documented below. The standalone in-situ schema has been removed.
Table v1.2.0 and CF v1.0.0 retain their
own meanings. Standard deviation is a cell method, not a standard-name modifier;
quality and processing flags are not interchangeable. Coverage preserves date-only
precision. Existing `temporal_extent` column metadata can migrate to the namespaced
field; unknown coverage is omitted.

[packages/data/scripts/audit-observatory.mjs](packages/data/scripts/audit-observatory.mjs) parses the requested CF v95 XML with
`fast-xml-parser`, checks proposed names/canonical units, and generates a bounded
browser hint subset plus complete Markdown/JSON inventories; with `--name <catalog>`
they are written to `docs/audits/<catalog>-stac/`. These dataset-specific reports belong
with the deployment that publishes the catalog, not in this repository, and currently
support scan hints only, not the generic extension schema.
It synchronizes the vendored schema from the submodule first so validation uses local
edits; it does not export a schema or Pages bundle alongside the reports.
The 541-document mirror contains 151 distinct variable metadata
signatures; the reviewed subset uses 23 CF entries. It covers table columns and
cube variables, not data-file values. Ambiguous names/signs/references and incompatible
units remain explicit review cases. Notable cases are molar versus mass flux,
area-integrated ML estimates, and the TROPOMI NO2 value/uncertainty P/E unit difference.

Scan rules `variable-metadata` and `variable-metadata-invalid` provide literal JSON
Patch additions/declarations, conditional CF candidates, and semantic checks for
references, category uniqueness, paired confidence bounds and temporal ordering.
They preserve other fields and do not edit the catalog. The reviewed hints are
guarded by exact source names/titles/descriptions and units, distinguish concentration
spread from flux uncertainty, and keep SMEAR gapfill codes as processing metadata.
Applying unconditional additions and rescanning does not repeat the same patches.

## ICOS metadata and the Observatory in situ schema

The combined Observatory extension above owns these fields. There is no separate
in-situ schema or declaration; the following retains their source rationale.

A STAC Item is a GeoJSON **Feature**. A **field** is a general term for a named JSON member; **Item properties** specifically means the members inside the Feature's `properties` object. Station elevation and sampling height here are metadata properties, not necessarily variables or columns in the attached measurement file.

Some properties of the ICOS-derived Items in a surveyed production catalog originate in ICOS Carbon Portal metadata. They cannot be directly expressed with equivalent fields in the existing STAC schemas reviewed here. CF supplies quantity semantics but no mapping from a standard name to arbitrary sibling Item properties. Datacube + CF can describe actual data coordinates or variables, but must not be used to invent variables merely to hold station attributes. Projection describes native-CRS geometry, not independent station and inlet heights. Instruments and Altimetry do not supply these two properties. This is a finding about the reviewed releases, not a claim that no future or external extension can cover them.

These properties are defined by the combined [Observatory schema](schemas/observatory/schema.json), an **unreleased Observatory-owned development schema**, not an official ICOS or community STAC extension. The focused `in_situ` namespace preserves the surveyed catalog's existing keys and describes scientific acquisition metadata independently of this dashboard. Column relationships use the separate `obs` namespace within the same extension.

### Finding ICOS definitions

ICOS publishes its formal metadata model as the [cpmeta OWL ontology](https://github.com/ICOS-Carbon-Portal/meta/blob/master/src/main/resources/owl/cpmeta.owl), rather than as a STAC extension. The [metadata-service documentation](https://github.com/ICOS-Carbon-Portal/meta#advanced-metadata-access-with-sparql) identifies that ontology as the formal model. No standalone JSON Schema for the downloaded object representation was found in the documentation and source reviewed on 2026-09-22; the JSON export is defined by the public source model and serializers. OWL semantics are not a substitute for validating the shape of a JSON document.

To trace a field:

1. Open the [ICOS source object](https://meta.icos-cp.eu/objects/l2gkPZETUHMARu5etINGB2iH). Its metadata JSON has acquisition `samplingHeight: 12.0` and station `location.alt: 565.0`. This object is superseded; retain its identity for provenance rather than silently substituting its latest version.
2. Fetch JSON or RDF from that same URL using HTTP content negotiation, as described in [metadata access](https://github.com/ICOS-Carbon-Portal/meta#accessing-the-metadata). RDF uses explicit predicate URIs; resolve them to find the ontology definition. RDF can refer to other resources instead of expanding everything into one JSON object.
3. Consult [DataObject.scala](https://github.com/ICOS-Carbon-Portal/meta/blob/master/core/src/main/scala/data/DataObject.scala) for `DataAcquisition` and the object model, [GeoFeatures.scala](https://github.com/ICOS-Carbon-Portal/meta/blob/master/core/src/main/scala/data/GeoFeatures.scala) for `Position`, and [JsonSupport.scala](https://github.com/ICOS-Carbon-Portal/meta/blob/master/core/src/main/scala/data/JsonSupport.scala) for JSON serialization. The JSON member names are not necessarily the RDF predicate names.
4. Check the RDF-to-object mapping where needed: [CpmetaFetcher.scala](https://github.com/ICOS-Carbon-Portal/meta/blob/master/src/main/scala/services/upload/CpmetaFetcher.scala), `getStationLocation`, reads `cpmeta:hasElevation` into `Position.alt`. The [upload documentation](https://github.com/ICOS-Carbon-Portal/meta#registering-the-metadata-package) also explains sampling-height units and inlet meaning; its upload JSON is a different representation from the downloaded expanded metadata.
5. For further exploration, use the [SPARQL client](https://meta.icos-cp.eu/sparqlclient/) with `SELECT ?predicate ?value WHERE { <RESOURCE_URI> ?predicate ?value }`, replacing `RESOURCE_URI` with the object, station or ontology-property URI. Preserve ICOS's canonical `http://meta.icos-cp.eu/ontologies/cpmeta/` identifiers in RDF queries even though their browser pages are served over HTTPS.

For example, in PowerShell use `curl.exe` (not the PowerShell `curl` alias):

```powershell
curl.exe -H "Accept: application/json" "https://meta.icos-cp.eu/objects/l2gkPZETUHMARu5etINGB2iH"
curl.exe -H "Accept: text/turtle" "https://meta.icos-cp.eu/objects/l2gkPZETUHMARu5etINGB2iH"
curl.exe -H "Accept: text/turtle" "https://meta.icos-cp.eu/ontologies/cpmeta/"
```

### Field definitions and mapping

All `in_situ:*` fields belong in **Item `properties` only**. Schema descriptions and the extension specification retain the ICOS definitions, source links and limits of the mapping. Units are fixed to metres, so values must be JSON numbers, not strings such as `"12 m"`. Omit missing values rather than using null or a sentinel. In-situ fields are optional in the combined extension, which can be used solely for column metadata; unrelated STAC and extension properties remain allowed, while unknown `in_situ:*` keys are rejected.

| Observatory property | ICOS source and definition | Mapping constraints |
|---|---|---|
| `in_situ:station_altitude` | `specificInfo.acquisition.station.location.alt`; [cpmeta:hasElevation](https://meta.icos-cp.eu/ontologies/cpmeta/hasElevation): "Elevation above sea level in meters" | Preserve station elevation, including negative elevations. This definition does not identify the precise vertical datum or prove that the station reference point is ground level. |
| `in_situ:sensor_height_above_ground` | Candidate source: `specificInfo.acquisition.samplingHeight`; [cpmeta:hasSamplingHeight](https://meta.icos-cp.eu/ontologies/cpmeta/hasSamplingHeight). ICOS's upload documentation defines sampling height in metres, such as gas-collection inlet height. | Observatory defines this existing key more narrowly: non-negative vertical distance above **local ground** to the sensor or sampling inlet. Confirm that reference before mapping. For ICOS gas sampling it denotes the inlet, not necessarily the analyser. The ground constraint is ours, not an explicit ICOS ontology assertion. |
| `in_situ:sampling_height` | Same ICOS `samplingHeight` source and sampling/inlet meaning, in metres | Use when the source's reference surface has not been verified. Preserves the source quantity without asserting an above-ground reference. Prefer one height field for a given quantity; do not duplicate it merely to satisfy validation. |
| `in_situ:station_altitude_vertical_datum` | Observatory companion metadata, not an ICOS JSON field | Optional verified datum/vertical CRS identifier, preferably an authoritative URI; requires `station_altitude`. Omit when unknown. Do not invent a datum from "above sea level". |

The [CF vocabulary](https://cfconventions.org/Data/cf-standard-names/current/build/cf-standard-name-table.html) offers conditional correspondences: `height` means vertical distance above the surface; `ground_level_altitude` means the upper boundary of solid Earth above the geoid. The latter is the candidate for verified ground elevation, not `surface_altitude`, whose lower-atmosphere boundary may change during flooding. These are not unconditional equivalences to ICOS metadata. A ground-fixed height must retain its ground reference even when water covers it. This schema does not add `cf:standard_name` beside the flat fields: doing so would not bind the annotation to either value.

For the supplied ICOS record, the conservative **extension fragment** is:

```json
{
  "stac_extensions": ["https://sklvarjo.github.io/observatory-stac-extension/schema.json"],
  "properties": {
    "in_situ:station_altitude": 565.0,
    "in_situ:sampling_height": 12.0
  }
}
```

This declaration opts into mutable development metadata, not a released compatibility contract. Confirm deployment and retain the source commit when adopting it. Merge the fragment into a complete Item, preserving its core properties and other declarations. After ground-reference verification, `in_situ:sensor_height_above_ground: 12.0` can replace `in_situ:sampling_height`. Keep a core `via` link to the exact ICOS metadata object. Neither `565` nor `565 + 12` is thereby established as WGS 84 ellipsoidal height. Do not copy either into GeoJSON z or overwrite a sensor location with a station location. JSON Schema validates shape and numeric constraints; it cannot verify source provenance, datum, ground reference or scientific equivalence.

### Publication and validation

The browser bundles the combined schema as a downloadable asset and links it from the station-altitude and above-ground-height Metadata hints and scan findings. This is an inspection link, not a stable extension declaration URL; production asset filenames may change between builds.

The combined development schema is pinned in the vendored registry for offline validation. Its unversioned identity does not imply release stability or prove remote availability. The regression test in [packages/data/test/build-stac-from.unit.test.mjs](packages/data/test/build-stac-from.unit.test.mjs) checks the retained ICOS constraints against this combined schema:

```powershell
node --test --test-name-pattern="Observatory combined" packages/data/test/build-stac-from.unit.test.mjs
```

During development, edit and publish the root schema without version bumps. When ready for a compatibility commitment, follow the extension README's release checklist: create an immutable versioned copy with its own matching identity/declaration constant and opt providers into it explicitly. Keep the root schema available for ongoing development. Serve schemas with browser-accessible CORS headers. The vendored schema works without adding a fetch host; unvendored future versions require the browser's schema-loader allowlist to explicitly permit the chosen host. Remote Items in the surveyed production catalog still need to declare the extension: adding it locally alone does not clear their current warnings. ICOS's OWL URI must not be placed in `stac_extensions` as though it were a STAC JSON Schema.

## Hard-coded field interpretation in the dashboard


Catalog and Collection previews include the footprints of their directly linked Items and child documents, in addition to their own spatial metadata. Direct children load progressively through the browser's shared loader, including those beyond the initial prefetch limit; the map does not recursively crawl the catalog tree. A catalog without its own extent can therefore still show its features. Clicking a child footprint toggles selection of all children with the same rendered geometry; clicking a different footprint replaces the selection. Selected children are highlighted on the map and in Contents, which opens and scrolls to the first selected entry (clearing any text filter). The Contents buttons still open the documents; map selection does not navigate or add keyboard stops.

Spatial preview update (2026-09-21): the browser now interprets location metadata for compact maps on documents and assets. It prefers GeoJSON `geometry`, then `bbox` or Collection `extent.spatial.bbox` (individual extents instead of the overall envelope when supplied). Projection geometry/bounds, raster shape plus affine transform, centroids, and spatial Datacube dimension extents are also supported for recognized CRSs (WGS 84, Web Mercator, ETRS-TM35FIN and WGS 84 UTM zones); an asset can inherit its Item's projection code. Unknown CRSs are not guessed, and malformed locations are skipped without blocking metadata browsing. Locations wholly inside `[19, 59, 32, 70.2]` share a Finland-wide view; others fit their own footprint. Blue Marble tiles load only for visible previews and share a session-local, bounded download cache with the thematic viewer. This adds spatial-field interpretation to the earlier schema-driven browser audit below; field labels and validation remain schema-driven.

The 2026-09-17 schema-driven browser audit predates the spatial previews and recommendation rules. Field labels still come from STAC core/Common Metadata for the declared version and registered declared extensions. Unrecognised fields retain their raw keys and the "non-standard" marker; custom properties may nevertheless be valid. The new linter interprets selected field names and values to provide conditional advice, separately from labels and Ajv validation. Unavailable declarations produce schema warnings on `/stac_extensions/<i>`; recognised but unloaded extensions suppress duplicate orphan recommendations, not the underlying raw-field marker. A candidate extension is a name match, not value validation against an undeclared schema. The vendored schemas are unchanged by this work; their existing `$id` normalisation and `x-i18n` annotations remain.

The data viewer, however, encodes catalog-specific conventions in code. The conventions in the table below have standard STAC counterparts. Sampling origins, nominal alignment and integration offsets additionally use the Observatory temporal fields described above. This does not cover the ICOS station/acquisition properties requiring the [Observatory in situ schema](#icos-metadata-and-the-observatory-in-situ-schema). The counterparts are split between two catalogs with different owners; the table below says which one each field lives in. New extensions to vendor are marked ⬇️.

### Two catalogs: primary and navigation

* The **primary STAC** is the data-side tree. In the surveyed production catalog, its root is `https://lake.fmi.fi/hiket-stac/`, run by the *provider*; below it nest any number of *producer STACs* (one per model, instrument or research group), each maintained by its producer. It describes the data: what the files contain (`cube:*`, `unit`, `cf:*`, `classification:*`), where and when (`proj:*`, asset `start_datetime`/`end_datetime`, `storage:*`), how it was produced (`processing:*`, `providers`), how it is versioned, how it is published and cited (`sci:*`, links to the METAX dataset record), and what it is called — `title`, `description` and class `title`s are the producer's words about their data and belong here, in as many languages as the producer supplies. Test for a field: would a client with different goals than this dashboard still need it? If yes, it belongs here. What does *not* belong here is representation: `renders`, colour scales, the choice of default variable, and text that only makes sense in the context of a particular dashboard view.
* The **navigation STAC** is generated by the Observatory from its own configuration — which primary Collections/Items appear at which node, how they are shown, with what additional text — and published as a plain STAC Catalog. Everything that encodes an Observatory choice lives here: node structure (thematics), default visualisations (`renders`), the derived products the dashboard computes, and the natural-language content that exists only because of the representation: node titles, chart descriptions that help the user read the data in its thematic context, and captions for derived products. Its leaves are Observatory-owned **view Collections**, one per dashboard dataset, whose `item`/`child` links point into the primary STAC (cross-catalog links are ordinary STAC) and whose own Items are the derived products. The browser and the validator consume it like any other STAC, and another observatory can present the same primary data differently without touching it.

A view Collection does not restate the dataset's own title and description; the dashboard shows the producer's wording from the linked primary Collection/Item and adds the Observatory's contextual text next to it.

The viewer never guesses: it starts from a view Collection, reads `renders.default`, follows the `item` links to the primary Items and takes every physical fact (variable, unit, grid, time coverage) from those.

The generic data viewer also supports URL-defined user computations, independently of this proposed navigation STAC. Cell-area layers use the WGS84 ellipsoid and collapse non-spatial dimensions to length 1 for broadcasting. Unit-conversion layers define an explicit `1 from-unit = to-value to-unit` equivalence and require the complete input unit to match symbolically; they do not infer physical conversions from STAC metadata. The demo's registered CO₂ preset is `1 mol / year = 4.40095e-11 Mt / year` (44.0095 g/mol), applicable after area weighting and spatial summation. Its source and full equivalence are stored in the URL; source rights remain visible, and these user computations do not publish or modify STAC products.

The national-carbon-balance thematic view now uses that same runtime with a fixed graph in `src/viewer/useNationalCarbonBalance.ts` of the dashboard repository: Finland geometry mask, WGS84 area, multiplication, spatial sum, and the shared CO₂ conversion preset. It no longer creates synthetic catalog products or reads the bundled Finland/region mask rasters. Geometry sampling uses cell centres, so results can differ from the legacy raster mask at boundary cells. Library map, legend, time-range and chart components replace the bespoke rendering and annual-chart paths; chart/map years come from the selected source's coverage rather than the static demo timeline. The proposed navigation STAC below remains future work.

| # | Hard-coded today (code) | What it stands in for | Catalog | Proposed standard field(s) |
|---|---|---|---|---|
| 1 | The national graph selects `yearly::CO2_flux_net`; shared raster adapters choose assets by validated coverage, with reported session-only JSBACH metadata repairs | Temporal coverage and temporal resolution of an asset | primary | Core `start_datetime`/`end_datetime` and Datacube `cube:dimensions.time.step` (`"P1Y"` yearly, `"PT1H"` hourly). Repair malformed published dates so the viewer no longer needs compatibility rewrites. |
| 2 | `s3://` asset hrefs are rewritten to `https://lake.fmi.fi/...` by `packages/explorer/src/viewer/asset-href.ts` | Where the S3 bucket is reachable over HTTPS | primary | ⬇️ [Storage](https://github.com/stac-extensions/storage) [v2.0.0](https://stac-extensions.github.io/storage/v2.0.0/schema.json): `storage:schemes` on the Item or Collection and `storage:refs` on assets. Alternatively publish HTTPS hrefs and retain S3 under [Alternate Assets](https://github.com/stac-extensions/alternate-assets) `alternate.s3.href`. |
| 3 | Shared feature-source adapters dispatch among NetCDF, Zarr, GeoTIFF and tabular formats; the national graph no longer chooses a separate file loader | Asset media type | primary | Core asset `type`, such as `"application/netcdf"` or `"image/tiff; application=geotiff"`, should identify the supported format without filename fallbacks. |
| 4 | The national graph explicitly selects `CO2_flux_net`; adapters propagate units and descriptions, and the conversion validates the complete input unit | Which variables the file holds, their unit and description | primary | Asset-level Datacube `cube:variables`, including `dimensions`, `unit`, `description`, `type`, `cf:standard_name` and `cf:cell_methods`. This is a **mole** flux of CO₂, not a mass flux expressed as carbon. Yearly and hourly units and cell methods must be declared separately; variable selection belongs to the navigation view (#7). |
| 5 | Shared raster adapters resolve native coordinates and CRS; the graph derives WGS84 cell areas from those coordinates rather than a fixed grid extent | Grid georeference | primary | Datacube spatial dimensions and Projection `proj:code`, `proj:bbox`, `proj:shape`, `proj:transform` on assets. Unsupported grids should fail explicitly. |
| 6 | NLS 2025 1:10 000 administrative boundaries are registered in `packages/explorer/src/finland/geometries.ts`: `builtin(finland_administrative)` and `builtin(finland_regions,NATCODE)`, served as per-feature gzip-compressed WKB with source, license and attribution metadata | Auxiliary geometry combined with the flux | primary | Publish the boundaries as primary Items with the 2025-01-01 reference date, CC BY 4.0 terms, source names/codes and geometry semantics. The dataset includes water and is not a land/water mask; do not label it `land_binary_mask`. Derived lineage should identify the selected region and version, not the retired local raster masks. |
| 7 | Shared `useLayerViewer` and `raster-tiles` apply stored presets or fixed defaults, including ±15 for annual mol/m²/year, with an editable library legend | Default visualisation of a dataset | navigation | ⬇️ [Render](https://github.com/stac-extensions/render) [v2.0.0](https://stac-extensions.github.io/render/v2.0.0/schema.json) `renders` on the view Collection, with `assets`, `expression: "CO2_flux_net"`, `rescale: [[-15, 15]]`, colormap and title. One scale should cover all years. Oklab anchors and clipping colours remain dashboard theme. |
| 8 | `nationalCarbonBalanceLayers` defines mask → area weighting → spatial sum → explicit mol/year-to-Mt/year conversion; no synthetic Item is published | A computation the dashboard performs, and its lineage | navigation | A future view Item could document inputs using `rel: "derived_from"` and roles, plus Processing `processing:expression`, `processing:lineage` and `processing:software`. Such metadata must distinguish a computation definition from a published derived data product and preserve source rights. |
| 9 | Chart title/description come from UI i18n messages (`messages.chart.*`), overridable by prop | Human-readable wording of the displayed dataset | both | Two kinds of text. *What the data is*: core `title`/`description` of the primary Collection/Item, written and translated by the producer or expanded from the METAX record when the STAC is published (see [METAX expansion](#metax-expansion)) — the dashboard displays these as the dataset's name and description and never rewrites them. *How to read it here*: the chart caption and thematic interpretation are core `title`/`description` of the view Collection and of the derived-product Item in the navigation STAC, written and translated by the Observatory. |
| 10 | The `hiket:tropomi` raster adapter (`src/rewrites/tropomi.ts` in the dashboard repository) recognises yearly and monthly Items by the ID pattern `<product>-YYYY[-MM]`, takes yearly coverage from the ID year and replaces the published 1 May `datetime` with dates read from native Zarr `date` chunks | Temporal coverage of Items/assets | primary | Core `start_datetime`/`end_datetime` on Items and assets (the calendar year for a yearly Zarr partition of daily data) and Datacube `cube:dimensions.time` with `step: "P1D"`; drop the ID-pattern inference. |

Issues in the surveyed production catalog (`https://lake.fmi.fi/hiket-stac/`) found during the audit and the 2026-09-22 census (`temp/<catalog>-stac-report.txt`), to fix as part of the migration:
* All 6 Datacube Collections (JSBACH-HIMMELI, CIF-FLEXPART, …) declare Datacube **v2.2.0** (fetched at runtime; v2.3.0 is the vendored copy) and encode `cube:variables` as an **array** — the extension requires an object keyed by variable name (`{"CO2_flux_net": {"dimensions": ["time", "lat", "lon"], "type": "data", "cf:standard_name": "surface_upward_mole_flux_of_carbon_dioxide", "description": "…"}}`; `unit` and `cf:cell_methods` go on the assets, see #4). Validation now reports `/cube:variables: must be object`. Their temporal `cube:dimensions` extents also lack the `Z` suffix (`"2015-01-01T00:00:00"`), which is not RFC 3339.
* All 424 TROPOMI L3 Items (CH4, CO, NO2, SIF) declare `"stac_extensions": ["https://github.io"]`, a placeholder that resolves to no schema. The declaration receives a schema warning; core fields remain recognised. Replace it with the real schema URIs of the extensions actually used, or drop it.
* The 36 TROPOMI Zarr assets carry `storage:platform` (a Storage **v1.0.0** field) and `storage:endpoint_url` (defined by no Storage release) without declaring the extension, plus an undeclared Alternate Assets `alternate.s3` object. Migrate to Storage v2.0.0 `storage:schemes`/`storage:refs` (see #2) and declare Alternate Assets, and add Zarr `zarr:zarr_format`/`zarr:node_type` on the assets.
* Items of the FMI producer STACs (JSBACH-HIMMELI, CIF-FLEXPART, ML fluxes) point `rel: "root"` at `../../catalog.json`, which resolves to `<producer>/fmi/catalog.json` — a file that does not exist (HTTP 404). The `root` link must reach an existing Catalog (the surveyed catalog's root or the producer's own).
* The ICOS Collection lists itself as `rel: "root"` (`./collection.json`) and has no `parent` link, so it is detached from the surveyed catalog's tree when navigated from its Items.
* 427 Items carry the unprefixed custom property `dataset` (`"ch4"`, `"co"`, `"no2"`, `"sif"`, `"co2"`); see the flux Item below. Other unprefixed or unregistered custom fields: Collection `access_restriction` (3 Luke Collections), `gtk:purpose`/`gtk:use_limitation`/`gtk:access_constraints` (3 GTK Collections), `in_situ:station_altitude`/`in_situ:sensor_height_above_ground` (18 ICOS Items), `zenodo:checksum` (Luke Items; use File `file:checksum` as a multihash instead, `md5:` prefixes are not multihash). Prefixed fields need a published schema to stop being flagged; the surveyed catalog's provider policy is to prefer standard fields.
* Asset `2018-yearly` has `end_datetime: "2015-18-31T23:59:59Z"` (invalid month, wrong year); must be `"2018-12-31T23:59:59Z"`. Add RFC 3339 validation of every asset timestamp to the publishing step.
* 17 Collections use `contacts` without declaring the [Contacts](https://github.com/stac-extensions/contacts/blob/v0.1.1/README.md#contact-object) extension (v0.1.1, Proposal). Declare it to preserve creator roles, affiliations and contact details, even without email addresses. Use `providers` separately for verified responsibilities; do not automatically convert `creator` to `producer` or replace people with their organisation.
* Item `jsbach-himmeli-co2-flux` carries `dataset: "co2"`: preserve it as a constituent keyword or measured-variable metadata, not automatically as `product:type`. Declare each extension actually used. Its single `datetime` does not explain the multi-year asset coverage: confirm its meaning with the producer, then add a verified Item-level `start_datetime`/`end_datetime` pair where appropriate. Retain a meaningful nominal datetime, or set it to null if no nominal time exists. Only move an actual publication timestamp to `published`. Item range endpoints must be non-null RFC 3339 strings; an open-ended interval belongs in Collection `extent.temporal`.
* Root catalog `title` has a leading space and non-UTF-8 characters appear in `description`/`contacts` (`???`).
* The 58 Luke Paituli Collections carry a top-level `crs` array, an OGC API - Features field. It may describe coordinate systems supported by the linked API, not the native CRS of any asset. Preserve API capability metadata at the API; use Projection fields only for the verified native CRS of Items/assets, and summarise those values at Collection level.

Running the browser's rule over the documents audited on 2026-09-17 flagged exactly: `contacts` on the JSBACH-HIMMELI Collection (Contacts undeclared) plus a `/cube:variables: must be object` warning from the runtime-fetched Datacube v2.2.0 schema, `properties.dataset` on the flux Item plus `/assets/2018-yearly/end_datetime: must match format "date-time"`, and `crs` on the Luke Collection.

Translations of values: nothing in the code interprets translated values yet. Translation follows ownership of the text and uses the same mechanism in both catalogs — the Language extension: a document is published once per language (`collection.json`, `collection.fi.json`, `collection.sv.json`, …), carries `language` and `languages`, and links its siblings with `rel: "alternate"` + `hreflang`. The browser follows the `alternate` link matching the UI locale and falls back to the document it loaded, so a producer STAC that offers only one language still works and is simply shown in that language.

An `alternate` is a complete copy of the document (STAC has no inline multilingual strings), so on a static S3 catalog every translated node costs one extra file per language. Only metadata multiplies, never data files, and an Item in the surveyed production catalog is on the order of 8 kB, so the byte cost is small; the real costs are consistency and generator complexity. To keep both in check:
* Publish alternates only for documents that contain translated natural language: Catalog nodes, Collections and derived-product Items. Ordinary data Items carry a name and a date, not prose; they stay single-language and the browser falls back. Items are what grows over time, so this removes the multiplication from the bulk of the catalog.
* Collections with a METAX record get their alternates generated, not written. The Metax API sends no CORS headers the web app could use, so the dashboard never calls it; the primary STAC owner's publishing step expands the record into the Collection (see [METAX expansion](#metax-expansion)) and writes one Collection document per language METAX holds.
* Alternates are generator output. A hand-maintained producer STAC keeps one language; producers who want translations run the generator or rely on METAX.
* Each language tree is self-consistent (`catalog.fi.json` links to `collection.fi.json`), so the browser makes one request per node regardless of language.
* Navigation STAC: the Observatory translates only the representation-context text it owns (node titles, chart descriptions, derived-product captions) into every UI language; its nodes are few and generated, so full alternates are cheap there.
* Identifiers are not translated: `id`, asset keys, `cube:variables` keys and Classification class `name` stay as published.

Fallback, not adopted: if even Collection-level alternates prove too heavy, a minimal Observatory extension with an inline field (`obs:i18n: {"fi": {"title": "…", "description": "…"}}`) is valid STAC and needs one file per node, but no other client would show the translations and it would be the only Observatory extension. Decide only if the duplication becomes a measured problem.

### METAX expansion

Runs in the primary STAC owner's publishing pipeline (server side, so CORS is irrelevant), never in the browser.

For METAX person actors with `roles: ["creator"]`, the meaning is **dataset publication attribution**, not necessarily a list of enquiry contacts or the people who measured each plot. Contacts is the structured container; the source roles express each person's relationship to the resource. Preserve names and affiliations without inferring additional responsibilities. A recommended `sci:citation` (with the Scientific Citation extension declared) complements this structured attribution rather than replacing it. In the maintainer browser, retain the technical field name `contacts`, especially while its extension is undeclared; the hint explains the attribution meaning without relabelling unvalidated metadata.

The [LU_30 Collection](https://lake.fmi.fi/hiket-stac/in-situ-observations/luke/lu_30/collection.json) provides a verified example: all eight `contacts` entries match the person creators, roles and English affiliations in the [METAX record](https://metax.fairdata.fi/v3/datasets?persistent_identifier=urn:nbn:fi:fd-bd072211-e142-3e89-a643-4bd14eb13d97&format=json), checked on 2026-09-22. Adding `https://stac-extensions.github.io/contacts/v0.1.1/schema.json` to its declarations passes that extension's structural validation without changing the contacts. Contacts permits `roles: ["creator"]` and does not require email addresses. No custom schema is needed. This verifies the metadata match, not an intermediate transfer through Paituli. Retain the existing `cite-as` link and add a `via` link to the exact METAX source record when it is used for conversion.

* **Trigger**: a Collection asset with role `"metadata"` whose `href` is `https://urn.fi/urn:nbn:fi:att:<uuid>` — the convention the surveyed production catalog already uses, for example `assets.meta` in `large-scale-inventories/luke/luke_erosion_susceptibility_of_agricultural_areas_at_paituli/collection.json`. The script strips the `https://urn.fi/` prefix and queries `https://metax.fairdata.fi/v3/datasets?persistent_identifier=<urn>&limit=1&format=json`; `results[0]` is the record. The `meta` asset is kept as published.
* **Authority**: METAX is authoritative for publication information. Provider-written values of the mapped fields are replaced, so the two cannot drift; provider text survives only for fields METAX lacks and for datasets without a record. Re-runs compare the record's `record_modified` with the Collection's `updated` and skip unchanged records.
* **Languages**: one Collection document per language key present in `title` (`en`, `fi`, `sv`; `und` is ignored), linked per the Language extension. A field missing in a language falls back to `en`.

| Metax v3 field | STAC Collection field |
|---|---|
| `title.<lang>` | `title` |
| `description.<lang>` | `description` (already CommonMark: METAX text contains Markdown links) |
| `keyword[]`, `theme[].pref_label.<lang>`, `field_of_science[].pref_label.<lang>` | `keywords` |
| `access_rights.license[].url` (`…/license/code/CC-BY-4.0`) | `license` as the SPDX id taken from the code, `"other"` if the code is not an SPDX id |
| `access_rights.license[].custom_url` | link `rel: "license"` |
| `actors[]` that are persons | Contacts `contacts[]`: `name` = `person.name`, preserve source `roles` (including `creator`), `organization` = affiliation's `pref_label.<lang>` when present. Retain available identifiers and contact details using the extension's corresponding fields. Declare Contacts v0.1.1; citation text supplements, not replaces, structured attribution |
| `actors[]` that are organisations without a person | Contacts `contacts[]`: `name` = `organization.pref_label.<lang>`, preserve source roles. Do not duplicate the organisation name in the affiliation field |
| `actors[]` with role `creator` or `publisher` | Retain those roles in Contacts. Add `providers[]` only for independently verified `producer`, `processor`, `licensor` or `host` responsibilities. Affiliation does not prove production or licensing; publisher does not imply storage host. At most one verified host, last in the provider list |
| `persistent_identifier`, `issued`, creators, title | link `rel: "cite-as"` with `href: "https://urn.fi/<urn>"`, and Scientific `sci:citation` = "Creators (year). Title. Publisher. URN" |
| `issued` | Timestamps `published` |
| `created` / `modified` | core `created` / `updated` |
| `version` | Versioning `version` |
| `spatial[].geolocations[].bbox`, `temporal[].start_date`/`end_date` | `extent.spatial.bbox` / `extent.temporal.interval` **only if the Collection has none** — the provider's extent computed from the Items is more precise |
| `spatial[].custom_wkt`, `remote_resources[]`, `metadata_owner`, internal ids | not copied (Collections carry no geometry; the data is reached through the Collection's own `items`/`child` links) |

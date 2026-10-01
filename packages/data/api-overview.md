# @observatory/data at a glance

This package exposes the normalized STAC data model, the schema metadata helpers used by the UI, and the validation utilities that turn raw STAC JSON into typed objects. The [`@observatory/data/ndarray`](modules/ndarray.html) subpath adds N-dimensional array loading and lazy, time-chunked CSV cubes backed by jax-js-nonconsuming wasm buffers.

## Lazy Feature Data

`listFeatureVariables(feature)` discovers variables without fetching data. Collection-level
`table:columns`, `cube:variables`, `cube:dimensions` and `item_assets` defaults flow to Items
loaded through `DataCollection.itemNodes`. Item values override defaults; asset definitions
and asset-local metadata override feature defaults. Loading an Item directly does not fetch
its collection automatically: navigate through the collection or supply reviewed metadata.
Raw STAC documents and extension declarations are never rewritten by this inheritance.

`createCSVFeatureCube(feature, options)` creates a lazy session. Its `sources` are sorted,
non-overlapping, half-open time chunks; monthly chunks can have different sample counts.
Sampling period and timestamp column/format are explicit decoder settings. Missing timezones
default to UTC with a warning through `onWarning` (or `console.warn` when no callback is supplied).
The caller must confirm that asset coverage
starts at the intended sampling-grid origin, or supply an `interval` override. `assetEnd`
distinguishes inclusive sample coverage from an exclusive interval boundary. With inclusive
coverage, a month ending at 23:59:59 includes the last half-hour slot, not a sample at 23:59:59.

`createCSVFeatureCube` is `planCSVFeatureCube` followed by `createCSVCube`. The plan resolves chunk
hrefs, coverage and variables from metadata only and is structured-cloneable, so a main thread can
plan with the array-backend-free `@observatory/data/csv` entry (which also provides
`readCSVDocument` and `listFeatureVariables`) and a worker can own the jax-js cube.

```ts
import type { DataFeature } from '@observatory/data';
import { resolveS3Href } from '@observatory/data';
import {
	createCSVFeatureCube,
	type CSVFeatureCubeOptions,
	type LoadedDataChunk,
} from '@observatory/data/ndarray';

async function readSeries(
	feature: DataFeature,
	names: readonly string[],
	reviewedOptions: CSVFeatureCubeOptions,
	onChunk: (chunk: LoadedDataChunk) => Promise<void>,
	signal?: AbortSignal,
) {
	const cube = createCSVFeatureCube(feature, {
		...reviewedOptions,
		resolveHref: href => resolveS3Href(href, 'https://lake.fmi.fi'),
	});
	try {
		for await (const event of cube.stream({ variables: names, signal })) {
			if (event.status === 'error') throw event.error;
			await onChunk(event.chunk);
		}
	} finally {
		cube.dispose();
	}
}
```

For a verified half-hourly compact timestamp source, settings can be
`{ startColumn: 'TIMESTAMP_START', endColumn: 'TIMESTAMP_END', timestampFormat: 'yyyyMMddHHmm',
periodMilliseconds: 1800000 }`. The missing offset assumes UTC and emits a warning. Supply
`timezoneOffsetMinutes: 0` for confirmed UTC. Fixed offsets are minutes east of UTC; local
timestamps with DST ambiguities need normalization or a different decoder. Explicit offsets
in ISO timestamps take precedence; offset-free ISO timestamps use the configured offset or UTC.
Offset-free asset coverage also assumes UTC with a warning.

`readCSVDocument(href, options)` exposes a parsed header and rows for column inspection. Pass
an inspected document via the feature cube's `documents` map (asset key to document), or supply
`loadDocument` to share parsed documents across cube configurations. A custom document loader
owns its cache and cancellation policy; clear it when the feature session ends. Array creation
remains lazy even when the document has already been inspected.

### Loading And Ownership

- `readChunk(id, names, signal?)` returns the selected arrays and explicitly linked companions.
	`chunk.measurements.get(name).related` keeps each companion's relationship metadata alongside
	its array. Links come from `obs:related` or reviewed `variables` overrides, never suffix guesses.
	Category meanings remain in the cube's variable metadata; quality filtering is not automatic.
- Concurrent readers share one fetch/parse per source and one jax array per requested variable.
	Other numeric columns are not uploaded. The CSV parser handles quoted fields; invalid row widths,
	duplicate headers/timestamps, off-grid samples and invalid numeric values are explicit errors.
- Regular time slots absent from a CSV, empty numeric cells and declared `nodata`/`_FillValue`
	values become `NaN`. A row with no timestamp cannot be placed; it is skipped and counted in
	`missing_timestamp_rows`. Blank or absent quality values become `NaN` too, not a valid flag.
- `stream` yields complete chunks in completion order for incremental chart updates. Range filters
	select overlapping chunks; they do not crop arrays. Sort by `source.start` or time coordinates
	when joining results. Asset failures yield explicit error events and are retryable; they must
	not be confused with missing samples. There is no row-by-row streaming within a file yet.
- Each chunk has a `time` coordinate in Unix milliseconds. CSV variables have shape `[time]`:
	point-location spatial dimensions are collapsed, and geometry stays on the source feature.
	Missing entire asset intervals remain manifest gaps; no nonexistent files are synthesized.
- Returned arrays are borrowed from the cube. Do not dispose them individually. Use
	`releaseChunk(id)` after all consumers release their references to evict a completed month;
	in-flight eviction is rejected and the next access deliberately reloads it. Session caches
	otherwise persist until `dispose()`, which aborts work and releases arrays and parsed data.
- Cancelling a caller stops that caller's wait/iteration. A chunk still downloading is aborted once
	no caller wants it; a request issued in the same task (for example a replacement time range)
	keeps it alive. Completed chunks stay cached. Dispose the session to cancel all work.
	`stream` refills freed slots as chunks complete rather than when the consumer pulls. Default
	concurrency is unlimited: every chunk in range is requested at once and the fetch implementation
	queues them. On HTTP/2 hosts this splits bandwidth across all months, so pass a bound when the
	first months must appear quickly on slow links. Adapters that perform additional requests while
	materializing variables must bound those requests themselves.
- CSV limits default to 32 MiB per file and one million samples per chunk. Override deliberately.
	The parser currently runs on the calling thread and supports numeric variables on regular,
	fixed-duration Gregorian time grids. Categorical strings, irregular grids and calendar-month
	periods require further adapters. Missing data roles, headers or coverage produce errors.

### Metadata And Viewer

The `sampling-metadata` STAC scan rule recommends Datacube temporal `extent` and ISO-duration
`step` (`PT30M` for confirmed half-hourly data), with explicit timestamp encoding, timezone and
interval-label semantics. This is a conditional recommendation, not a fabricated Observatory
field. Decoder options remain explicit; metadata descriptions are not executable configuration.

The downloaded January Hyytiälä CSV has `TIMESTAMP_START`, `TIMESTAMP_END`, `NEE` and `NEE_QC`,
among other fields; its headers differ from the collection's advertised column set. The engine
does not silently alias them. Use reviewed variable overrides until the provider metadata matches
the file. A mechanical check loaded 1,488 samples and shared NEE/NEE_QC arrays from one read;
it does not establish the timezone or the scientific meaning of the quality codes.

`LazyDataCube` and `ChunkDecoder` are format-independent temporal chunk APIs. The spatial NetCDF
session described below returns the same labelled arrays while retaining native chunk shapes.
Existing eager NetCDF/GeoTIFF loaders remain available. Zarr has a store layer (below) but no labelled-array session yet.
The demo's `/viewer/` route plans each CSV feature on the main
thread and streams it in a module worker (`@observatory/map-viewer` series engine), which keeps
the jax-js cube and renders SVG chart markup as months arrive, in the
same draggable overlay layout as the national carbon-balance view. The STAC Browser offers
inherited-variable checkboxes and an explicit CSV-column verification action. Verification
and loading share parsed data. Direct viewer links reload collection metadata when linked.

The generic viewer now lives in the reusable `@observatory/map-viewer` package; the demo route
is a thin navigation/locale adapter. It supports CSV charts and NetCDF4 rasters; Zarr is not connected.
Charts share their current range and cursor. The collapsible dual-handle timeline spans all asset
coverage and updates the view live; keyboard dates use locale formatting and calendar validation.
Sampling settings, inclusive/exclusive coverage and explicit quality-column associations are
editable. When a Datacube step is absent, the UI can propose the first row's start/end interval
with a warning; every decoded row must agree. Without a usable interval it requires user input.
The default range is the first three months. Date ranges, variable selections and retries share
the active cube; changing sampling/quality settings rebuilds arrays but reuses parsed documents.
Leaving the viewer disposes arrays and releases its document cache. Quality codes remain raw:
no quality filtering or scientific interpretation is silently applied. CSV downloads contain
loaded samples, not an assertion that the selected period is complete.

### Zarr stores

`@observatory/data/zarr` opens Zarr v3 stores over HTTP with [zarrita](https://github.com/manzt/zarrita.js); it has
no jax dependency, so renderers can use it directly. `openZarrStore(url, options)` reads the root `zarr.json` once and
uses its consolidated metadata, so opening groups and arrays needs no further requests; Zarr v2 metadata is not
probed. `group(path)` and `array(path)` are cached per store, so concurrent readers share one array and its shard
index cache. `array.getChunk(coords)` reads one native chunk (the inner chunk of a sharded array) as `{ data, shape,
stride }`; chunks missing from a shard come back filled with the array's `fill_value`.

Each store has a bounded byte cache (default 96 responses, 24 MiB; `cache: false` disables it) that shares concurrent
downloads of the same object or range and does not keep failures. Shared downloads ignore the callers' abort signals.
`options.fetch` replaces the fetch implementation, e.g. for signed URLs.

Sharded arrays whose index is at the start of the shard (`index_location: "start"`) are read with ordinary range
requests, which Azure Blob Storage needs because it ignores suffix ranges; this relies on the workspace's zarrita patch
(`patches/README.md`). zstd chunks of fixed-size data types are decoded with zstddec, which is much smaller than
zarrita's default numcodecs build; other cases, and encoding, fall back to the numcodecs codec.

`readZarrMultiscales(store, path?)` reads a pyramid described by the
[zarr-conventions](https://github.com/zarr-conventions) `multiscales`, `proj` and `spatial` attributes and returns
`proj:code`, `spatial:dimensions` and each level's group path, `spatial:transform` and `spatial:shape`, from coarsest
to finest. A lazy `openZarr` session returning labelled jax arrays, like `openNetCDF` below, can build on this layer.

### Lazy NetCDF4

`openNetCDF(source, options)` opens a NetCDF4/HDF5 session without materializing raster variables.
`variables` exposes names, dimensions, shapes, attributes and native `chunks`; `coords` contains
coordinate vectors. `readChunk(name, chunkIndices, signal?)` reads an aligned hyperslab, returns
`{ origin, data }`, maps CF fill values to NaN, and applies packing. `data` is a labelled jax-backed
array owned by the caller: dispose it after use. Partial edge chunks retain their actual shape.
Native HDF5 chunk dimensions are preserved; contiguous files use one time cell and up to 256
cells on other axes. Ambiguous dimension identities are rejected by the lazy reader.

With `rangeRequests: true`, URL access runs in a browser worker using a bounded HTTP byte cache.
It cancels an initial GET after reading Content-Length, then requires exact HTTP 206 block reads.
There is no silent whole-file fallback. Disposing closes the HDF5 handle and unlinks its file;
the viewer terminates the worker to cancel synchronous range reads. Without this option, a URL
or supplied bytes use an in-memory file, suitable for Node with injected `h5wasm/node` and
`scratchDir`. The existing `loadNetCDF` remains the eager API.

The generic viewer caches jax chunks in its worker and draws chunk-aligned OpenLayers tiles,
retaining reprojected tiles while panning/zooming. It inspects NetCDF metadata only when STAC's
effective variable map is unusable, exposes a session-only asset metadata rewrite with visible
warnings and JSON diffs, and never changes the published raw STAC. HOUR/YEAR selections are
separate. No automatic spatial reduction or annual Finland-area series is performed.

## Functions

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="functions/index.buildDataFrom.html"><code>buildDataFrom</code></a></dt><dd style="margin:0;">Loads a STAC document and wraps it in the lazy data hierarchy used by the web app.</dd>
	<dt style="margin:0;"><a href="functions/index.buildSTACFrom.html"><code>buildSTACFrom</code></a></dt><dd style="margin:0;">Fetches a STAC Catalog, Collection, or Feature and returns the matching normalized subclass.</dd>
	<dt style="margin:0;"><a href="functions/index.getSTACComponentFieldSchemaInfo.html"><code>getSTACComponentFieldSchemaInfo</code></a></dt><dd style="margin:0;">Looks up title and description metadata for a specific STAC field on a component type.</dd>
	<dt style="margin:0;"><a href="functions/index.getSTACComponentSchemaInfo.html"><code>getSTACComponentSchemaInfo</code></a></dt><dd style="margin:0;">Looks up title and description metadata for a whole STAC component schema.</dd>
	<dt style="margin:0;"><a href="functions/index.getSTACFieldSchemaInfo.html"><code>getSTACFieldSchemaInfo</code></a></dt><dd style="margin:0;">Looks up title and description metadata for a version-wide STAC field.</dd>
	<dt style="margin:0;"><a href="functions/index.isSTACAsset.html"><code>isSTACAsset</code></a></dt><dd style="margin:0;">Narrows unknown values to valid STAC asset objects.</dd>
	<dt style="margin:0;"><a href="functions/index.isSTACLink.html"><code>isSTACLink</code></a></dt><dd style="margin:0;">Narrows unknown values to valid STAC link objects.</dd>
	<dt style="margin:0;"><a href="functions/index.materializeProperties.html"><code>materializeProperties</code></a></dt><dd style="margin:0;">Flattens inherited property objects into a plain serializable record.</dd>
	<dt style="margin:0;"><a href="functions/index.resolveS3Href.html"><code>resolveS3Href</code></a></dt><dd style="margin:0;">Rewrites an <code>s3://bucket/key</code> asset href to a path-style HTTPS URL on a given endpoint.</dd>
	<dt style="margin:0;"><a href="functions/index.resolveSTACHref.html"><code>resolveSTACHref</code></a></dt><dd style="margin:0;">Resolves a possibly relative STAC href against a base document URL.</dd>
	<dt style="margin:0;"><a href="functions/index.validateLoadedSTACDocument.html"><code>validateLoadedSTACDocument</code></a></dt><dd style="margin:0;">Validates loaded STAC JSON and returns non-fatal warnings for recoverable issues.</dd>
</dl>

## Classes

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="classes/index.DataAsset.html"><code>DataAsset</code></a></dt><dd style="margin:0;">A loaded data asset with metadata inherited from its parent feature.</dd>
	<dt style="margin:0;"><a href="classes/index.DataCatalog.html"><code>DataCatalog</code></a></dt><dd style="margin:0;">A loaded top-level STAC catalog with lazy child navigation.</dd>
	<dt style="margin:0;"><a href="classes/index.DataCatalogLike.html"><code>DataCatalogLike</code></a></dt><dd style="margin:0;">Shared base wrapper for loaded catalogs and collections.</dd>
	<dt style="margin:0;"><a href="classes/index.DataChildNode.html"><code>DataChildNode</code></a></dt><dd style="margin:0;">Lazy navigation node for a single STAC child link.</dd>
	<dt style="margin:0;"><a href="classes/index.DataCollection.html"><code>DataCollection</code></a></dt><dd style="margin:0;">A loaded STAC collection with lazy child and item navigation.</dd>
	<dt style="margin:0;"><a href="classes/index.DataComponent.html"><code>DataComponent</code></a></dt><dd style="margin:0;">Base wrapper for loaded data hierarchy nodes.</dd>
	<dt style="margin:0;"><a href="classes/index.DataFeature.html"><code>DataFeature</code></a></dt><dd style="margin:0;">A loaded STAC feature with inherited metadata and filtered data assets.</dd>
	<dt style="margin:0;"><a href="classes/index.DataItemNode.html"><code>DataItemNode</code></a></dt><dd style="margin:0;">Lazy navigation node for a single STAC item link; <code>local()</code>/<code>synthetic()</code> wrap out-of-STAC files and computed products with cached array data.</dd>
	<dt style="margin:0;"><a href="classes/index.STACCatalog.html"><code>STACCatalog</code></a></dt><dd style="margin:0;">A top-level STAC Catalog that groups collections or other catalogs.</dd>
	<dt style="margin:0;"><a href="classes/index.STACCatalogLike.html"><code>STACCatalogLike</code></a></dt><dd style="margin:0;">Abstract base for STAC components that carry a links array.</dd>
	<dt style="margin:0;"><a href="classes/index.STACCollection.html"><code>STACCollection</code></a></dt><dd style="margin:0;">A pure STAC Collection, typically grouping related features under shared metadata.</dd>
	<dt style="margin:0;"><a href="classes/index.STACComponent.html"><code>STACComponent</code></a></dt><dd style="margin:0;">Abstract base class shared by all STAC component types.</dd>
	<dt style="margin:0;"><a href="classes/index.STACFeature.html"><code>STACFeature</code></a></dt><dd style="margin:0;">A pure STAC Feature representing a single spatio-temporal asset.</dd>
</dl>

## Interfaces

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="interfaces/index.STACAsset.html"><code>STACAsset</code></a></dt><dd style="margin:0;">A raw STAC asset object from a Feature's assets dictionary.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACChildComponentRef.html"><code>STACChildComponentRef</code></a></dt><dd style="margin:0;">A STAC link whose rel is exactly child.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACItemComponentRef.html"><code>STACItemComponentRef</code></a></dt><dd style="margin:0;">A STAC link whose rel is exactly item.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACLink.html"><code>STACLink</code></a></dt><dd style="margin:0;">A generic STAC link object as defined by the spec.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACSchemaInfo.html"><code>STACSchemaInfo</code></a></dt><dd style="margin:0;">Title and description metadata extracted from the vendored schemas.</dd>
	<dt style="margin:0;"><a href="interfaces/index.STACValidationWarning.html"><code>STACValidationWarning</code></a></dt><dd style="margin:0;">A non-fatal schema mismatch recorded while loading a STAC document.</dd>
</dl>

## Type Aliases

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="types/index.STACComponentType.html"><code>STACComponentType</code></a></dt><dd style="margin:0;">The three top-level entity types defined by the STAC specification.</dd>
</dl>

## N-dimensional arrays (`@observatory/data/ndarray`)

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;"><a href="functions/ndarray.loadNetCDF.html"><code>loadNetCDF</code></a></dt><dd style="margin:0;">Decodes a NetCDF4 (HDF5) file from bytes or a URL into an <code>NdDataset</code> of labelled arrays.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.loadGeoTIFF.html"><code>loadGeoTIFF</code></a></dt><dd style="margin:0;">Decodes a single-band GeoTIFF into an <code>NdDataset</code> with cell-centre coordinates.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.createDataArray.html"><code>createDataArray</code></a></dt><dd style="margin:0;">Uploads a typed array to the backend as a labelled array; <code>createDataset</code> groups arrays.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.alignGrid.html"><code>alignGrid</code></a></dt><dd style="margin:0;">Re-orients one grid to broadcast against another by comparing coordinates.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.co2MassRaster.html"><code>co2MassRaster</code></a></dt><dd style="margin:0;">Converts an areal CO2 flux to mass per cell (Mt a-1) using a cell-area grid.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.sumMasked.html"><code>sumMasked</code></a></dt><dd style="margin:0;">Multiplies by a mask and sums over its dimensions, treating NaN as 0.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.gridGeometry.html"><code>gridGeometry</code></a></dt><dd style="margin:0;">Derives the cell-edge extent and row order of a 2-D array from its coordinate variables.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.selectDisplayVariable.html"><code>selectDisplayVariable</code></a></dt><dd style="margin:0;">Picks the first variable with exactly two non-trivial dimensions.</dd>
	<dt style="margin:0;"><a href="functions/ndarray.ensureArrayBackend.html"><code>ensureArrayBackend</code></a></dt><dd style="margin:0;">Initialises the jax-js wasm device once.</dd>
	<dt style="margin:0;"><a href="interfaces/ndarray.NdDataset.html"><code>NdDataset</code></a></dt><dd style="margin:0;">In-memory collection of variables sharing dimensions and coordinates.</dd>
	<dt style="margin:0;"><a href="interfaces/ndarray.NdDataArray.html"><code>NdDataArray</code></a></dt><dd style="margin:0;">Labelled array (dims, coords, attrs) whose values live in a backend buffer.</dd>
</dl>
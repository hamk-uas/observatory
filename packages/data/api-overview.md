# @observatory/data at a glance

This package exposes the normalized STAC data model, the schema metadata helpers used by the UI, and the validation utilities that turn raw STAC JSON into typed objects. The {@link ndarray | @observatory/data/ndarray} subpath adds N-dimensional array loading and lazy, time-chunked CSV cubes backed by jax-js-nonconsuming wasm buffers.

## Data contexts

What an application configures about loading is one immutable {@link index.DataContext}, created with
{@link index.createDataContext} and passed to the loaders; there are no global registries. A context holds asset href
resolvers (access routes such as a data lake's S3 endpoint or a CORS proxy, and verified corrections), STAC document
mirrors (for example a development server's local copies), verified session-only STAC repairs, the built-in catalogs
offered by name, and a schema registry with the origins runtime extension schemas may be fetched from.

```ts
import { buildDataFrom, createDataContext, defaultBuiltinCatalogs, resolveAssetHref, resolveS3Href } from '@observatory/data';

const context = createDataContext({
    hrefResolvers: [href => href.startsWith('s3://') ? resolveS3Href(href, 'https://lake.example.org') : undefined],
    mirrors: [href => import.meta.env.DEV && href.startsWith('https://example.org/stac/') ? href.replace('https://example.org', '') : undefined],
    rewriters: [(document, href) => /* verified repairs of known published defects */ undefined],
    schemaHosts: 'any',
    catalogs: [...defaultBuiltinCatalogs, { name: 'local', title: 'Local catalog', href: 'https://example.org/stac/catalog.json' }],
});
const root = await buildDataFrom('https://example.org/stac/catalog.json', { context });
const url = resolveAssetHref('s3://bucket/data.nc', { context });
```

Loaded components keep their context (`component.context`): child and item links, STAC API pages and Collections
load with it, and field descriptions use its schema registry, which fetched extension schemas only this context
sees. Loaders called without a context use {@link index.defaultDataContext}: the built-in rules, the default schema
host allowlist and {@link index.defaultBuiltinCatalogs}. Several contexts coexist in one page without affecting each
other.

## Computation graphs

`@observatory/data/computation` adds a backend-free, browser/worker/Node.js temporal
computation runtime. A `ComputationGraph` is serializable data: source nodes refer to
registered adapters, variable nodes select source variables, and temporal-mean nodes
reference other variable-producing nodes. Node IDs describe dependencies, not executable
JavaScript. Duplicate IDs, missing dependencies and cycles are rejected.

```ts
import {
    ComputationRuntime, createMemoryComputationSource,
    type ComputationGraph, type TemporalSeries,
} from '@observatory/data/computation';

async function monthlyView(observations: TemporalSeries, signal: AbortSignal) {
    const runtime = new ComputationRuntime({ maxCacheBytes: 64 * 1024 * 1024 });
    runtime.setSource('station', createMemoryComputationSource(new Map([['flux', observations]])));
    const graph: ComputationGraph = {
        nodes: [
            { id: 'source', kind: 'source', source: 'station' },
            { id: 'flux', kind: 'variable', input: 'source', variable: 'flux' },
            { id: 'monthly', kind: 'temporal-mean', input: 'flux',
                sampling: { origin: Date.UTC(1970, 0, 1), step: 'P1M' }, partial: 'allow' },
        ],
        output: 'monthly',
    };
    try {
        return await runtime.evaluate(graph, {
            range: [Date.UTC(2020, 0, 15), Date.UTC(2020, 1, 15)], signal,
            onProgress: ({ completed, total, status }) => console.log(completed, total, status),
        });
    } finally { runtime.dispose(); }
}
```

Requests are half-open time windows. Temporal means expand demand to **whole output
bins**, even when only part of a bin is visible, and request the corresponding input
support. Only requested output bins are computed; overlapping windows, equivalent
graphs and multiple consumers share cached bins and in-flight work. Cached identities
include the source, variable, upstream operation, origin, step, fixed UTC offset and
partial-coverage policy, not chart styling or graph-local node IDs.

The runtime defaults to a 64 MiB / 4096-entry LRU cache of result buffers. Source
adapter storage and results retained by consumers are outside that cache budget.
`invalidateSource(id, variables?)` invalidates dependent results and cancels obsolete
work; call it whenever a source's data or metadata changes. `setSource` replaces and
invalidates a source, and `removeSource` releases it. Cancelling one request does not
cancel work another consumer still needs; the last cancelled consumer releases its
pending work. Errors propagate and failed results are not cached. Cancellation is
cooperative between reads and bins, not within a synchronous numerical kernel.
Scheduling uses an approximately 8 ms work budget, with intermediate progress updates
at most every 50 ms, rather than one timer per fixed number of bins. This avoids
accumulating browsers' minimum timer delays on densely sampled histories.

Adapters implement `read(variable, range, signal)`, returning all intersecting support,
not just timestamps inside the window. They must preserve time semantics and metadata
even for empty results, and coordinate invalidation with snapshot changes. Adapters can
perform lazy I/O; `createMemoryComputationSource` indexes already-loaded observations.
Buffers are borrowed and must not be mutated. `width` supports scalar series (`1`) or
fixed-width, time-major raster cells; the first runtime evaluates time regions only,
not spatial tiles.

Means preserve units, non-temporal CF cell methods, explicit integration bounds,
coverage, counts and sufficient statistics. Reaggregating a graph result therefore
does not take an unweighted mean of means. Derived bins cannot be split without
original observations. Partial interval coverage defaults to missing values;
`partial: 'allow'` returns the available-data mean alongside coverage. Point means
are sample-weighted and have undefined duration coverage.
Counts represent contributions: an original interval split across bins may contribute
to more than one bin.

The shared charts are the first consumer. Arithmetic, spatial reductions, a
computed-layer editor and evaluation of STAC `processing:expression` are not included
in this first graph implementation.

## Lazy Feature Data

### Spatial raster partitions

The root `@observatory/data` entry exports `planRasterMosaic`, `rasterWindowParts`
and `readRasterMosaicWindow`. They provide backend-free native-grid planning and
bounded reads for a single raster split across STAC Items. An Item is a spatial
superchunk: its `RasterPartition` retains Item/asset identity, href, coverage,
projection, upper-left edge, signed resolution, shape and native chunk shape.
The plan assigns `[row, column]` offsets on a common grid. It rejects incompatible
CRSs/resolutions, unaligned origins and overlapping cells at the same time.
Different epochs may occupy the same cells; gaps remain missing, not zero.

`rasterWindowParts(plan, instant, { origin, shape })` routes a half-open global
window to intersecting Item-local windows. `readRasterMosaicWindow` uses an injected
native chunk reader (returning `Float32Array` or `Float64Array` chunk values) and
returns a row-major `Float64Array`; it handles seams and
partial edge chunks, preserves `NaN`, validates chunk shapes, and checks cancellation
between chunk reads. Output is limited to 32 MiB per request; larger computations
must request smaller windows. No overview resampling or full-raster allocation is
performed. Plans are serializable data suitable for future spatial computation
adapters; the current computation graph still evaluates temporal regions only.

### Feature metadata and time chunks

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
import { resolveAssetHref } from '@observatory/data';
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
		resolveHref: href => resolveAssetHref(href, { context: feature.context }),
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

### Spatial Mean Statistics

For blockwise spatial means, `spatialMeanStatistics(array, axes, weights?)` from
`@observatory/data/ndarray` returns owned `sums` and `weights` arrays with the selected
dimensions removed. Without weights, the denominator counts non-missing cells; with
broadcastable weights, it sums weights only where the value-weight product is not missing.
Combine both statistics across spatial blocks before dividing, and leave zero-denominator
slices missing. Dispose both returned arrays. For cell-area weighting, use square-metre
weights from the grid: the numerator has input units multiplied by m² and dividing by
the valid-cell area restores input units.

An optional fourth argument, `inputFactors`, fuses broadcastable input masks/products
into the statistics kernel without materializing their raster values. These factors
affect the numerator and missing-cell selection, not the denominator's weights.
The JIT-compiled program is reused by reduction axes and input shape, and computes
both additive statistics together.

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
	The parser runs on the calling thread and supports numeric variables on UTC/fixed-offset calendar grids
	or explicitly irregular timestamps. Categorical measurement strings require another adapter.
	Missing data roles, headers or coverage produce errors.

### Shared UTC Sampling And Aggregation

{@link temporal | @observatory/data/temporal} is backend-free and works in
Node.js, browser main threads and workers. Its time axis keeps exact Unix-millisecond
timestamps, optional nominal coordinates and half-open integration bounds separate.

- `TimeSampling` has an `origin` (Unix milliseconds), ISO `step`, optional
  `timezoneOffsetMinutes` (fixed minutes east of UTC, -840 through 840) and
  `toleranceMilliseconds`. Seconds through years and integer multiples, including
  months, are supported; milliseconds use fractional seconds. Month origins require
  day 1-28 in that calendar; yearly origins cannot be February 29 in that calendar.
  Weeks are unsupported.
- `parseUTC` requires RFC 3339 with a known offset and at most millisecond precision.
  It rejects impossible dates and leap-second timestamps rather than normalizing them.
- `sampleTime`/`sampleIndex`/`floorSampleIndex` use calendar arithmetic for months and
  years in the declared fixed-offset calendar, retaining the origin's phase even
  before the origin. Days/hours are elapsed durations, never machine-local
  timezone or DST.
- `createTimeAxis` retains observations alongside a nominal grid; explicit
  tolerances must be less than half a step and no two observations can occupy one
  nominal slot. Integration can be sample/nominal-relative calendar offsets or
  explicit bounds. `cellBounds` retains native coordinate cells separately;
  `cellMethod: 'point'` keeps a variable instantaneous even on bounded coordinates.
  Overlapping observations are accepted; aggregation enforces its own partition
  requirement.
- `integration: 'instantaneous'` explicitly declares non-integrated samples and
  is preserved on time axes and decoded coordinates. It is distinct from omitted,
  unknown integration semantics and cannot coexist with integration bounds.
  CSV sampling options accept the same value; STAC declares it as
  `"obs:integration": "instantaneous"` on a variable/Table column, or as a
  temporal-dimension default. Even yearly
  shorthand samples then remain point/line data, not annual integration bars.
- `regularTimeAxis` builds calendar bins; `alignTimeAxes` returns matching nominal
  or integration-cell indices, with `-1` for unmatched coordinates.
- `aggregateTime` accepts scalar values or time-major raster buffers (`width` =
  cells per timestamp). Interval means are duration-weighted; sums treat inputs as
  totals; integrals treat inputs as rates per second. Points support sample means
  and sums only. Missing values are `NaN`; incomplete interval coverage defaults to
  `NaN` unless `partial: 'allow'` is selected. Results always include counts and
  coverage fractions (coverage is `NaN` for points), plus `aggregation` sufficient
  statistics. Reaggregation requires `sourceAggregation: first.aggregation`;
  derived axes reject attempts to silently drop the statistics. Methods and
  weights are preserved, and derived bins cannot be split without raw observations.
- Splitting totals needs `splitTotals: 'proportional'`, explicitly assuming uniform
  within-cell distribution. No interpolation, quality filtering or unit conversion
  is implied. The ndarray adapter `aggregateTimeArray` preserves spatial dimension
  order, non-temporal CF cell methods and per-variable sufficient statistics.
  Initial rate integration requires an explicit output unit; later reaggregation
  sums the accumulated integrals rather than multiplying by seconds again.

```ts
import { aggregateTime, parseUTC, regularTimeAxis } from '@observatory/data/temporal';

const origin = parseUTC('2020-01-01T00:00:00Z');
const monthly = regularTimeAxis({ origin, step: 'P1M' }, 12);
const yearly = regularTimeAxis({ origin, step: 'P1Y' }, 1);
const result = aggregateTime(new Float64Array(12).fill(1), monthly, yearly, {
  method: 'integral',
});
// result.values[0] === 366 * 86400; coverage[0] === 1.
```

CSV options now accept `step`, `origin`, `timezoneOffsetMinutes`, `integration`, `boundsColumns`,
`toleranceMilliseconds` and `irregular: true`. `calendarStep` and
`periodMilliseconds` remain compatible aliases. `yyyy`/`yyyy-MM` labels expand
to the grid phase, not necessarily midnight. Irregular rows remain irregular;
uniform gaps are still padded with `NaN`. Per-row bounds must actually exist:
use offsets to define integration cells for unobserved uniform slots.
Do not configure an interval-end column or bounds columns for explicitly
instantaneous observations. Point-sample mean/sum aggregation works normally;
rate integration still fails without an explicit integration model.
Decoded coordinates publish `sampling_step` from any supported input alias;
month/year grids additionally expose `sampling_calendar_step`, never a fictitious
`sampling_period_ms: 0`. Positive provider alignment tolerance requires
`obs:nominal_step` with actual Datacube `step: null`.

CSV variables can override dimension integration defaults using their metadata.
`DataChunkSource.start/end` remain coordinate/index bounds; optional `coverage`
is a support envelope used for loading. `coverage: null` means not yet known
(for example per-row bounds) and causes conservative loading rather than skipped
data. A sample's timestamp can lie outside the requested range while its
integration support still intersects it.

Providers set `obs:timezone_offset` on the Datacube temporal dimension to supply
`timezoneOffsetMinutes` for both label decoding and calendar stepping.
Timezone-free compact/year/month/ISO labels and CSV bounds use that offset.
Embedded timestamp offsets remain authoritative and are never applied twice.
STAC coverage and native CF coordinate decoding are unaffected. For example:

```ts
const localMonths = regularTimeAxis({
  origin: parseUTC('2020-01-01T00:00:00+02:00'),
  step: 'P1M',
  timezoneOffsetMinutes: 120,
}, 3);
// UTC values: Dec 31 22:00, Jan 31 22:00, Feb 29 22:00.
```

`offsetTime(instant, offsets, timezoneOffsetMinutes)` uses the same calendar.
`createTimeAxis` inherits it from sampling or accepts `timezoneOffsetMinutes`
directly for irregular samples with integration offsets; conflicting declarations
are errors. Decoded coordinates and derived axes retain the offset as calendar
context, but their numeric instants and bounds remain UTC-normalized.

`readTemporalMetadata` reads Datacube dimension defaults;
`readVariableTemporalMetadata` resolves per-variable overrides and CF methods,
with CF point overriding inherited interval defaults. These use the Observatory additions
documented in the [development extension](https://sklvarjo.github.io/observatory-stac-extension/).
The viewer consumes these fields; caller-supplied decoder settings remain explicit
for library users. NetCDF loaders retain native CF cells as UTC milliseconds on
the coordinate's `cellBounds`, including correctly sliced lazy chunks. Each
variable's coordinate additionally has effective `bounds` only when integration
semantics establish them. Dataset-level coordinates remain shared cell geometry.
Raster frames expose the selected variable's effective `timeAxis`; an asset's
`timeAxis` describes coordinate cells, not every variable's integration.

**Time-scale limitation:** this is Gregorian fixed-offset calendar arithmetic on Unix time, not a
leap-aware SI-second clock. Leap days work; `:60`, microseconds, non-Gregorian
calendars and CF leap-aware calendars are explicitly rejected. Integrations across
leap seconds are not SI-second-exact. No leap smear or unknown local timezone is
silently introduced.

### Metadata And Viewer

The `sampling-metadata` STAC scan rule recommends Datacube temporal `extent` and ISO-duration
`step` (`PT30M` for confirmed half-hourly data), with explicit timestamp encoding, timezone and
interval-label semantics. Free-text descriptions are not executable configuration;
machine-readable Observatory temporal fields can now supply those missing semantics.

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

Each store has a bounded byte cache (default 48 responses, 12 MiB; `cache: false` disables it) that shares concurrent
downloads of the same object or range and does not keep failures. Shared downloads ignore the callers' abort signals.
`options.fetch` replaces the fetch implementation, e.g. for signed URLs. `options.signal` aborts every request of the
store, including the metadata reads while opening, so a session can cancel its store when it is closed. If decoding a
chunk or shard index fails (or a cached shard index causes a truncated/HTTP 416 range read), the store evicts that
object from its byte and shard-index caches, refreshes the browser's HTTP cache entry for it (`cache: 'reload'`, then
`cache: 'no-store'`), and retries the chunk once; `200 OK` responses to `Range` requests refresh stale `If-Range`
entries or slice servers that ignore `Range`.

Byte-range reads (inner chunks of shards) are scheduled per store, so that both a few large and many small chunks load
well (`options.ranges`). At most `maxRequests` (6) range requests are in flight. Further ranges wait, and when a
request can start it takes the oldest waiting range together with the waiting ranges of the same object around it,
while they lie within `maxGap` (32 KiB) of each other and the request stays within `maxBytes` (2 MiB). Chunks of
megabytes therefore keep their own parallel requests, because one connection delivers only so many bytes per second,
and small neighbouring chunks, whose cost is per request, share one. Nothing is delayed to wait for neighbours:
requests start in the microtask after they are made, so chunks requested together (`Promise.all` of `getChunk` calls,
`readZarrRegion`) are merged from the start. A merged request is aborted only when every range in it has been
abandoned. `store.shards(path)` returns the shard shape of a sharded array (`undefined` otherwise), with which a
reader can plan which chunks to request together.

Sharded arrays whose index is at the start of the shard (`index_location: "start"`) are read with ordinary range
requests, which Azure Blob Storage needs because it ignores suffix ranges; this relies on the workspace's zarrita patch
(`patches/README.md`). zstd chunks of fixed-size data types are decoded with zstddec, which is much smaller than
zarrita's default numcodecs build; other cases, and encoding, fall back to the numcodecs codec.

Lossy image chunks use the non-standard `jpeg` codec of the Blue Marble stores (array to bytes, decode only; the writer
configures `quality` and `subsampling`). It expects uint8 chunks with 1 or 3 channels, in image order (rows, columns,
channels), so a `[band, y, x]` array puts a `transpose` codec with `order: [1, 2, 0]` before it. Browsers decode the
JPEGs natively (`createImageBitmap` plus a canvas readback, unconverted and without premultiplication, also in workers),
which needs no extra library. Node has no native decoder: open the store with `openZarrStore(url, { jpegDecoder })` to
supply one, e.g. jpeg-js; other stores keep decoding natively. Codec failures surface as zarrita's `CodecPipelineError`,
whose `cause` carries the message.

`readZarrMultiscales(store, path?)` reads a pyramid described by the
[zarr-conventions](https://github.com/zarr-conventions) `multiscales`, `proj` and `spatial` attributes and returns
`proj:code`, `spatial:dimensions` and each level's group path, `spatial:transform` and `spatial:shape`, from coarsest
to finest. A lazy `openZarr` session returning labelled jax arrays, like `openNetCDF` below, can build on this layer.

### Lazy NetCDF4

`openNetCDF(source, options)` opens a NetCDF4/HDF5 session without materializing raster variables.
`variables` exposes names, dimensions, shapes, attributes and native `chunks`; `coords` contains
coordinate vectors. `readChunk(name, chunkIndices, signal?)` reads an aligned hyperslab, returns
`{ origin, data }`, maps CF fill values to NaN, and applies packing. `data` is a labelled jax-backed
array owned by the caller: dispose it after use. `readChunkValues(name, chunkIndices, signal?)`
reads the same hyperslab as `{ origin, shape, values }` with a caller-owned typed array,
without copying through the jax-js backend; use it when the values are rendered, transferred or
passed to another worker rather than computed on directly. Unpacked float32 and 8/16-bit integer
variables (without `scale_factor`/`add_offset`) are returned as `Float32Array`, which represents
them exactly and halves memory and transfer size; packed and other variables are returned as
`Float64Array`, with scaling computed in float64. `readChunk` keeps float64 backend arrays.
`cfValueType(raw, attrs)` and `decodeCFValues(raw, attrs, owned?)` expose the same rule for other
readers (Zarr and COG tiles in the map viewer use it). Partial edge chunks retain their actual shape.
Native HDF5 chunk dimensions are preserved; contiguous files use one time cell and up to 256
cells on other axes. Ambiguous dimension identities are rejected by the lazy reader.

With `rangeRequests: true`, URL access runs in a browser worker using a bounded HTTP byte cache.
The virtual file's reads copy whole cached block segments into the HDF5 library's memory instead
of Emscripten's default per-byte callback.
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
	<dt style="margin:0;">{@link index.buildDataFrom}</dt><dd style="margin:0;">Loads a STAC document and wraps it in the lazy data hierarchy used by the web app.</dd>
	<dt style="margin:0;">{@link index.builtinCatalogs}</dt><dd style="margin:0;">Lists the built-in catalogs a data context offers for quick registration.</dd>
	<dt style="margin:0;">{@link index.builtinCatalogSource}</dt><dd style="margin:0;">The registration source of a built-in catalog: its root STAC URL when published, else <code>builtin(&lt;name&gt;)</code>.</dd>
	<dt style="margin:0;">{@link index.buildSTACFrom}</dt><dd style="margin:0;">Fetches a STAC Catalog, Collection, or Feature and returns the matching normalized subclass.</dd>
	<dt style="margin:0;">{@link index.createDataContext}</dt><dd style="margin:0;">Creates an immutable loading configuration: href resolvers, STAC mirrors, STAC repairs, built-in catalogs and the hosts runtime extension schemas may be fetched from (or <code>'any'</code>).</dd>
	<dt style="margin:0;">{@link index.createCatalogPathResolver}</dt><dd style="margin:0;">Resolves a catalog path of IDs (registration key first) to its component, loading only the documents on the way.</dd>
	<dt style="margin:0;">{@link index.createCatalogRoot}</dt><dd style="margin:0;">Builds a virtual root catalog whose keyed children are the registered catalogs.</dd>
	<dt style="margin:0;">{@link index.createTesseraCatalog}</dt><dd style="margin:0;">Constructs the TESSERA embeddings catalog from the public Zarr store listing.</dd>
	<dt style="margin:0;">{@link index.getSTACComponentFieldSchemaInfo}</dt><dd style="margin:0;">Looks up title and description metadata for a specific STAC field on a component type.</dd>
	<dt style="margin:0;">{@link index.getSTACComponentSchemaInfo}</dt><dd style="margin:0;">Looks up title and description metadata for a whole STAC component schema.</dd>
	<dt style="margin:0;">{@link index.getSTACFieldSchemaInfo}</dt><dd style="margin:0;">Looks up title and description metadata for a version-wide STAC field.</dd>
	<dt style="margin:0;">{@link index.isSTACAsset}</dt><dd style="margin:0;">Narrows unknown values to valid STAC asset objects.</dd>
	<dt style="margin:0;">{@link index.isSTACLink}</dt><dd style="margin:0;">Narrows unknown values to valid STAC link objects.</dd>
	<dt style="margin:0;">{@link index.materializeProperties}</dt><dd style="margin:0;">Flattens inherited property objects into a plain serializable record.</dd>
	<dt style="margin:0;">{@link index.readCatalogRegistrations}</dt><dd style="margin:0;">Reads catalog registrations from <code>stac.&lt;key&gt;=&lt;source&gt;</code> URL query parameters; <code>writeCatalogRegistrations</code> writes them.</dd>
	<dt style="margin:0;">{@link index.mirroredSTACHref}</dt><dd style="margin:0;">The URL a data context's mirror fetches a STAC document from, if any (for "open local copy" links).</dd>
	<dt style="margin:0;">{@link index.resolveAssetHref}</dt><dd style="margin:0;">Maps an asset href to the URL to request: the data context's resolvers, then <code>s3://</code> and Zenodo rules.</dd>
	<dt style="margin:0;">{@link index.resolveS3Href}</dt><dd style="margin:0;">Rewrites an <code>s3://bucket/key</code> asset href to an HTTPS URL on AWS (region inferred from the bucket name) or a given S3-compatible endpoint.</dd>
	<dt style="margin:0;">{@link index.resolveSTACHref}</dt><dd style="margin:0;">Resolves a possibly relative STAC href against a base document URL.</dd>
	<dt style="margin:0;">{@link index.validateLoadedSTACDocument}</dt><dd style="margin:0;">Validates loaded STAC JSON and returns non-fatal warnings for recoverable issues.</dd>
</dl>

## Classes

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link index.DataAsset}</dt><dd style="margin:0;">A loaded data asset with metadata inherited from its parent feature.</dd>
	<dt style="margin:0;">{@link index.DataCatalog}</dt><dd style="margin:0;">A loaded top-level STAC catalog with lazy child navigation.</dd>
	<dt style="margin:0;">{@link index.DataCatalogLike}</dt><dd style="margin:0;">Shared base wrapper for loaded catalogs and collections.</dd>
	<dt style="margin:0;">{@link index.DataChildNode}</dt><dd style="margin:0;">Lazy navigation node for a single STAC child link.</dd>
	<dt style="margin:0;">{@link index.DataCollection}</dt><dd style="margin:0;">A loaded STAC collection with lazy child and item navigation.</dd>
	<dt style="margin:0;">{@link index.DataComponent}</dt><dd style="margin:0;">Base wrapper for loaded data hierarchy nodes.</dd>
	<dt style="margin:0;">{@link index.DataFeature}</dt><dd style="margin:0;">A loaded STAC feature with inherited metadata and filtered data assets.</dd>
	<dt style="margin:0;">{@link index.DataItemNode}</dt><dd style="margin:0;">Lazy navigation node for a single STAC item link; <code>local()</code>/<code>synthetic()</code> wrap out-of-STAC files and computed products with cached array data.</dd>
	<dt style="margin:0;">{@link index.STACCatalog}</dt><dd style="margin:0;">A top-level STAC Catalog that groups collections or other catalogs.</dd>
	<dt style="margin:0;">{@link index.STACCatalogLike}</dt><dd style="margin:0;">Abstract base for STAC components that carry a links array.</dd>
	<dt style="margin:0;">{@link index.STACCollection}</dt><dd style="margin:0;">A pure STAC Collection, typically grouping related features under shared metadata.</dd>
	<dt style="margin:0;">{@link index.STACComponent}</dt><dd style="margin:0;">Abstract base class shared by all STAC component types.</dd>
	<dt style="margin:0;">{@link index.STACFeature}</dt><dd style="margin:0;">A pure STAC Feature representing a single spatio-temporal asset.</dd>
</dl>

## Interfaces

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link index.STACAsset}</dt><dd style="margin:0;">A raw STAC asset object from a Feature's assets dictionary.</dd>
	<dt style="margin:0;">{@link index.STACChildComponentRef}</dt><dd style="margin:0;">A STAC link whose rel is exactly child.</dd>
	<dt style="margin:0;">{@link index.STACItemComponentRef}</dt><dd style="margin:0;">A STAC link whose rel is exactly item.</dd>
	<dt style="margin:0;">{@link index.STACLink}</dt><dd style="margin:0;">A generic STAC link object as defined by the spec.</dd>
	<dt style="margin:0;">{@link index.STACSchemaInfo}</dt><dd style="margin:0;">Title and description metadata extracted from the vendored schemas.</dd>
	<dt style="margin:0;">{@link index.STACValidationWarning}</dt><dd style="margin:0;">A non-fatal schema mismatch recorded while loading a STAC document.</dd>
</dl>

## Type Aliases

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link index.STACComponentType}</dt><dd style="margin:0;">The three top-level entity types defined by the STAC specification.</dd>
</dl>

## N-dimensional arrays (`@observatory/data/ndarray`)

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link ndarray.loadNetCDF}</dt><dd style="margin:0;">Decodes a NetCDF4 (HDF5) file from bytes or a URL into an <code>NdDataset</code> of labelled arrays.</dd>
	<dt style="margin:0;">{@link ndarray.loadGeoTIFF}</dt><dd style="margin:0;">Decodes a single-band GeoTIFF into an <code>NdDataset</code> with cell-centre coordinates.</dd>
	<dt style="margin:0;">{@link ndarray.createDataArray}</dt><dd style="margin:0;">Uploads a typed array to the backend as a labelled array; <code>createDataset</code> groups arrays.</dd>
	<dt style="margin:0;">{@link ndarray.alignGrid}</dt><dd style="margin:0;">Re-orients one grid to broadcast against another by comparing coordinates.</dd>
	<dt style="margin:0;">{@link ndarray.co2MassRaster}</dt><dd style="margin:0;">Converts an areal CO2 flux to mass per cell (Mt a-1) using ellipsoidal cell areas (WGS 84 by default) derived from the flux's grid.</dd>
	<dt style="margin:0;">{@link ndarray.sumMasked}</dt><dd style="margin:0;">Multiplies by a mask and sums over its dimensions, treating NaN as 0.</dd>
	<dt style="margin:0;">{@link ndarray.gridGeometry}</dt><dd style="margin:0;">Derives the cell-edge extent and row order of a 2-D array from its coordinate variables; irregular coordinates are rejected with the same rule as <code>regularAxisStep</code> in <code>@observatory/data/utils</code> (a thousandth of a step, or float32 rounding of the value).</dd>
	<dt style="margin:0;">{@link ndarray.selectDisplayVariable}</dt><dd style="margin:0;">Picks the first variable with exactly two non-trivial dimensions.</dd>
	<dt style="margin:0;">{@link ndarray.ensureArrayBackend}</dt><dd style="margin:0;">Initialises the jax-js wasm device once.</dd>
	<dt style="margin:0;">{@link ndarray.NdDataset}</dt><dd style="margin:0;">In-memory collection of variables sharing dimensions and coordinates.</dd>
	<dt style="margin:0;">{@link ndarray.NdDataArray}</dt><dd style="margin:0;">Labelled array (dims, coords, attrs) whose values live in a backend buffer.</dd>
</dl>

## DLM time-series trend fitting (`@observatory/data/dlm`)

The opt-in {@link dlm | @observatory/data/dlm} subpath wraps official `dlm-js` (`dlmMLE`, `dlmFit`, `dlmForecast`,
`stuffIntegerTimestamps` in `dtype: 'f64'`) on the shared `jax-js-nonconsuming` WASM backend to fit univariate 1D
state-space trend models on a {@link computation.TemporalSeries} without pulling `dlm-js` into applications that do not
import it.

```ts
import { extractDlmComponent, fitDlmModel, fitLinearTrend } from '@observatory/data/dlm';

const model = await fitDlmModel(observations, {
    range: [Date.UTC(2020, 0, 1), Date.UTC(2025, 0, 1)],
    harmonics: 2, // tied harmonic process std by default; period derived from CF calendar unless periodDays is set
    arOrder: 1,   // AR(1) fitted jointly by autodiff MLE (or fixed via fixedArCoefficients)
    obsNoise: 'auto',
    signal,
});
const level = await extractDlmComponent(model, { component: 'level', forecastDays: 365, signal });
const slope = await extractDlmComponent(model, { component: 'slope', signal }); // in `<unit> / year`
const linear = await fitLinearTrend(observations, { obsNoise: 'auto', forecastDays: 365, signal });
```

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link dlm.fitDlmTrend}</dt><dd style="margin:0;">Fits a state-space Dynamic Linear Model (<code>order: 1</code>, configurable trigonometric seasonal harmonics with CF-calendar period, configurable <code>AR(p)</code>, process-noise grouping, and optional fixed/transferred parameters) and extracts the requested component and optional forecast.</dd>
	<dt style="margin:0;">{@link dlm.fitDlmModel}</dt><dd style="margin:0;">Estimates DLM parameters via official <code>dlm-js</code> (<code>stuffIntegerTimestamps</code> + <code>dlmMLE</code> + <code>dlmFit</code> in <code>dtype: 'f64'</code>) and propagates systematic-in-time uncertainty slots via an exact Bryson-Frazier smoother, returning a reusable {@link dlm.DlmModelFit}.</dd>
	<dt style="margin:0;">{@link dlm.warmupDlmKernels}</dt><dd style="margin:0;">Initializes the shared WASM runtime ahead of time inside background workers while upstream inputs load.</dd>
	<dt style="margin:0;">{@link dlm.extractDlmComponent}</dt><dd style="margin:0;">Extracts <code>'level'</code>, <code>'slope'</code> (<code>&lt;unit&gt; / year</code>), <code>'level+seasonal'</code> or <code>'seasonal'</code> and optional <code>dlmForecast</code> steps from a {@link dlm.DlmModelFit}.</dd>
	<dt style="margin:0;">{@link dlm.fitLinearTrend}</dt><dd style="margin:0;">Fits a 1st-order polynomial DLM with zero process noise (<code>order: 1</code>, <code>processStd: [0, 0]</code>) and optional <code>dlmForecast</code> continuation, expanding omitted cadence frames/gaps with <code>NaN</code> smoother query slots and returning the smoothed trend level with its 1-sigma {@link uncertainty.UncertaintyState}.</dd>
	<dt style="margin:0;">{@link dlm.DlmTrendOptions}</dt><dd style="margin:0;">Combined structural, observation-noise, grouping, fixed/transferred parameter, CF period override (<code>periodDays</code>), component and forecast options for {@link dlm.fitDlmTrend}.</dd>
	<dt style="margin:0;">{@link dlm.DlmTrendFitSummary}</dt><dd style="margin:0;">Fitted DLM diagnostics: <code>nobs</code>, CF <code>calendar</code>, <code>periodDays</code>, <code>seasonLength</code>, fitted <code>processStd</code> vector, <code>arCoefficients</code>, MLE iterations, deviance, RMSE and forecast step count.</dd>
	<dt style="margin:0;">{@link dlm.DlmObsNoiseMode}</dt><dd style="margin:0;">Observation-noise selection: <code>'auto'</code>, <code>'input'</code>, <code>'residuals'</code> (maximum likelihood) or <code>'fixed'</code> (scalar <code>fixedObsStd</code>).</dd>
</dl>
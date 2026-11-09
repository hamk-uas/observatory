# Computation, caching and loader performance plan

Status tracker for improving computational-graph ordering, caching, data loading and interactivity in the map viewer and thematic views. Update the checkboxes, the progress log and the measurement table as work lands.

## Goals

- **Responsive interaction:** map pan/zoom, chart pan/zoom, map-time changes and region/method switches must not block the main thread for more than 50 ms.
- **Reuse instead of recompute:** results already computed for a region, time span or grid stay available across chart range changes and graph rebuilds while memory allows.
- **Bounded, generous memory:** caches use large, explicit, device-profiled budgets, with one global accounting instead of independent per-component limits.
- **Unchanged results:** cell-centre masks, missing-value semantics, float64 compensated sums, provenance and cache invalidation on asset/metadata changes are preserved. Performance changes need equality tests against the existing implementation.

## Assumptions

Users are policy makers and research or technical staff with modern devices, so memory budgets can be generous, though some users ran out of memory with the first budgets, which were then halved (2026-10-08). Budgets are still explicit, because WebAssembly memory never shrinks after growth and mobile browsers terminate tabs instead of failing allocations.

| Budget (total across workers) | Desktop / laptop (default) | Modern phone / tablet |
|---|---:|---:|
| Decoded raster chunks | 256 MiB | 96 MiB |
| HTTP range blocks | 128 MiB | 48 MiB |
| Static grid products (masks, cell areas, weights) | 64 MiB | 24 MiB |
| Reduction results (tiny, expensive) | 32 MiB | 16 MiB |
| Computed display tiles | 128 MiB | 32 MiB |
| Chart-worker graph results | 128 MiB | 32 MiB |
| OpenLayers raster layers × tiles | 16 × 256 | 6 × 128 |
| Concurrent chunk requests | 8 | 4 |
| Prefetching (adjacent times, pan margins, other zones) | On | On, nearest neighbours only |

Profile selection: `navigator.deviceMemory` where available (Chromium caps it at 8), coarse pointer and user-agent mobile hints, conservative mobile profile on iOS (no `deviceMemory`). A per-operation transient limit applies independently of cache budgets: a single chunk whose decoded and expanded working set exceeds 128 MiB (desktop) or 48 MiB (mobile) is read in windows or rejected with an explicit error rather than risking a tab crash. Caches trim to a floor when the page is hidden.

## Baseline measurements

Dev server (`pnpm dev`), desktop Chromium, national carbon balance, JSBACH-HIMMELI annual totals, 2026-10-08. Main-thread JS heap only; worker and WebAssembly memory are not included.

| Scenario | Baseline | Target | Latest |
|---|---:|---:|---:|
| First load to chart ready | 9.2 s | — (network-bound) | |
| Region switch (new or previously visited) | 4.1–4.2 s | < 1.5 s new, < 0.5 s revisit | JSBACH desktop: new ≈ 0.11 s (2e), revisit ≈ 0.09 s; 4× CPU throttle: new 1.5–1.7 s (2d, hidden tab), revisit 0.25–0.41 s on a visible page (4d) |
| Main-thread blocking per region switch | ≈ 3.3 s, worst task 277 ms | no task > 50 ms | desktop revisit: no task > 50 ms; 4× throttle revisit: worst 175–221 ms (Vue update ≈ 130 ms, halos ≈ 45 ms, layout) |
| CPU in `mapGeometryKey` per region switch | 2.25 s of 5.2 s sampled | ≈ 0 | not in profile (1a) |
| Raster graph CPU per region switch | < 0.3 s | — | new region: 12 kernels, 4–6 ms (2e; ≈ 15 ms after 2a); polygon tests no longer in profile (2d); revisit: 0 reads, 0 kernels |
| Chart wheel zoom inside computed coverage | (recomputed whole range) | no recomputation | 20 ms desktop, 120 ms throttled; 0 reads, 0 kernels (1b) |
| Hourly map-time step (computed mask layer, desktop) | cached frame ≈ 150 ms with two 70–90 ms tasks; new frame: reprojection CPU 205–521 ms, ≈ 92 shader compiles | no task > 50 ms | cached ≈ 81 ms, no long tasks; new frame: reprojection CPU 76–85 ms, 0 compiles (4b) |
| Hourly JSBACH Finland total (Data Viewer, I/O-bound streaming) | ≈ 110 chunk reads/s, main thread 91 % busy (per-chunk viewer re-render) | — | ≈ 174–186 reads/s, main thread ≈ 29 % busy, no long tasks (L4 pool, run copies, unchanged-metadata skip, window 8, 2e, overlay re-observe fix) |
| Switch to PREBAS (cold) | 4.2 s, long tasks 274 + 152 ms | no task > 50 ms | |
| Retained main heap after GC (vs home page) | ≈ 105 MiB | budgeted | |
| Transient main heap peak before GC | ≈ 700 MiB | < 300 MiB | |

### Measurement protocol

Use the shared browser page and Playwright snippets (long tasks via `PerformanceObserver({ type: 'longtask' })`, CPU via CDP `Profiler`, heap via CDP `HeapProfiler.collectGarbage` and `performance.memory`). Wait for `.series-chart` without `aria-busy="true"`. Region selection: `select[aria-label="Region"]`, opened through `.region-disclosure .selector-toggle`. Repeat with 4× CPU throttling and a mobile viewport for the phone profile.

Time region switches in the page with a `MutationObserver` that records the first moment after the selection when the chart is not busy and shows the expected sample count (12 for JSBACH, 72 for CIF). The baseline and 1a "region switch" figures were measured from the Playwright side and include a fixed 200 ms wait plus polling, so they overstate the in-page time by roughly 0.5 s; later figures use the in-page method (before 1c: JSBACH ≈ 0.28–0.39 s per region, Finland 0.83 s, revisits no faster).

Development builds expose repeatable scenarios as `window.__observatoryPerf` (`src/dev/perf-scenarios.ts` in the downstream site these measurements use, excluded from production builds): `regionSwitch(codes)` and `chartZoom(steps)` return elapsed time, long tasks, source reads, kernel count and time, and cache hits. They wait on DOM mutations and timers rather than animation frames, because hidden tabs (such as an automated shared page) throttle animation frames to about one per second. For the phone profile, apply CDP `Emulation.setCPUThrottlingRate` (4×) around the calls:

```js
await __observatoryPerf.regionSwitch(['05', '06', '05', 'FI']);
await __observatoryPerf.chartZoom();
```

## Findings

### Interaction and map

1. **Map records reparse all boundary geometry on every record change.** `CatalogMap` recomputes `shapes`: each record is validated, parsed, antimeridian-adjusted (twice, through `isGlobalSpatialRecord`) and keyed with `JSON.stringify(writeGeometryObject(...))`. The 20 builtin boundaries have about 380,000 vertices. A region switch only changes labels/selection flags but repeats all of this, which dominates the measured switch time.
2. **Computed raster layers have no overviews.** Zoomed-out maps request native tiles. One displayed time step computes the whole native chunk, including all time steps stored in that chunk.
3. **One OpenLayers tile layer per map time step**, up to 8 cached layers × 128 canvases; abandoned time steps keep computing because requests cannot be cancelled individually.

### Graph ordering and caching

4. **Graph rebuild discards everything.** Any layer change (for example a region switch) disposes the `SpatialComputation`, including masks, cell areas and regional totals, so revisiting a region recomputes.
5. **One mixed 32 MiB LRU** holds main-thread copies of source chunks (already cached in the raster worker), streaming intermediates, static grid products and tiny reduction results. Large streaming entries can evict small expensive ones. Masks use `Float64Array` (8× the needed size).
6. **Chart range changes reset computed series.** Every pointer-move/wheel range change closes and recomputes the computed chart source over the whole range instead of computing only newly exposed spans.
7. **Strictly sequential reduction order:** assets → time chunks → tiles row-major, one chunk in flight with a forced macrotask yield per tile. The raster worker's concurrency is unused.
8. **No empty-tile skipping:** reductions read every source chunk even when the region mask excludes the whole tile.
9. **Materialised mask → area → multiply → sum chain** with repeated typed-array copies and jax-js round trips per chunk: roughly 6–10× the chunk size transiently.
10. **Main-thread compute:** mask rasterisation, broadcast expansions, jax-js kernels and tile colouring run on the main thread. One abort signal per graph; the raster worker queue has no priority or cancellation.
11. **Fixed per-component budgets** (32 MiB main LRU, 32 MiB decoded + 16 MiB HTTP per file × 3 files per raster worker, one raster worker per feature, 64 MiB chart-worker cache) multiply with the number of features and are not device-aware.

### Data loaders

12. **NetCDF4 range reads are synchronous.** The h5wasm virtual file uses synchronous `XMLHttpRequest` for 256 KiB blocks (inside the raster worker, so not on the main thread). While h5wasm reads, the worker cannot serve other requests: the advertised four concurrent requests only overlap asynchronous work (COG, Zarr, opening), not HDF5 chunk reads.
13. **Byte-by-byte lazy-file reads.** Emscripten's lazy file calls the JS `contents.get(index)` callback once per byte copied into the HDF5 library.
14. **Pointless jax-js round trip in the raster worker.** `readChunk` widens the h5wasm slice to `Float64Array`, wraps it as a jax-js array, copies it back out (`toTypedArray`), copies again (`Float64Array.from`), and the worker copies once more before transfer. jax-js is initialised in every raster worker only for this.
15. **Always float64.** Float32 source data is widened at decode time, doubling cache, transfer and wasm memory for every later step.
16. **XLSX parsing on the main thread.** PREBAS workbooks are unzipped and parsed in the page (part of the 274 ms + 152 ms long tasks when switching to PREBAS; exact split to be measured after finding 1 is fixed).
17. **Asynchronous already:** COG (geotiff.js in the worker), Zarr (zarrita), CSV (chart worker), boundary WKB (DecompressionStream; decode is small).

### UI rendering

18. **Vue update cost dominates throttled region switches once computation is cached.** With 4× CPU throttling, a revisit (0 reads, 0 kernels) still takes 0.84–1.0 s with one 600–700 ms task: about 630 ms of Vue `flushJobs` (keyed child patching of chart and overlay content), forced layout from `getBoundingClientRect` in overlay measurement, blur-halo rendering and number formatting. On desktop the same task is ≈ 70 ms.
19. **Streaming reductions re-rendered the viewer per chunk.** Each emitted part replaced the computed-layer metadata object, so an hourly reduction (≈ 100 parts/s) re-rendered charts and overlays and forced layout continuously (main thread 91 % busy). `readBlock` also copied element by element with per-element index arithmetic (≈ 3.6 ms per 150 × 180 chunk). Both are fixed; see the progress log.
20. **Long native-resolution series are unbounded.** The chart's initial range is the full time bounds, so an hourly reduction over 12 years requests ≈ 105,000 chunks (≈ 22 GB decoded) — about 10 minutes even at the improved rate. Decision: keep the full range, but load exact samples spread over it first and then fill gaps in time order (4a, done); the full fill still takes as long.
21. **Map-time steps were dominated by UI and reprojection, not computation.** Every catalogue raster has one time step per native chunk (JSBACH hourly and yearly, CIF-FLEXPART monthly, TROPOMI daily), and scrubbing computes only the final frame (one read per 20-position scrub), so computation was already per slice and latest-wins. Each hourly step instead re-sorted ≈ 105k availability points and regrouped the timeline dots (two 70–90 ms tasks per step, fixed), and every newly shown frame was reprojected by OpenLayers onto ≈ 23 target tiles, each compiling and linking two WebGL programs (≈ 92 shader compiles per frame), reading pixels back and reading the source canvas (fixed with a program cache patch and 512 px target tiles).
22. **Aggregated charts of streaming computed series showed misleading partial means, and range restarts could fail.** During the spread preview, a monthly or yearly bar was the mean of whatever few hours had loaded, drawn like a complete bar (counts only in hover/CSV). Coverage also grew only by each part's own support, so gaps between point samples never counted as final. Restarting a computed request (range or aggregation change) could fail the new request with "signal is aborted without reason": fused reductions observed the aborted request's signal inside shared cache entries keyed by the graph signal, so new requests joined entries that then rejected. All three fixed (4a).

### jax-js-nonconsuming memory model

- The wasm backend keeps array data in its own `WebAssembly.Memory`. `np.array(typedArray)` allocates and **copies in** (`malloc` + `set`); `data()`/`dataSync()` **copy out** (`slice`). External JS buffers cannot be adopted zero-copy: wasm code can only address its own linear memory.
- The achievable minimum is **one copy in and one copy out per chunk**. The current path makes roughly 8–10 copies across the raster worker and the main thread.
- Possible library additions in our fork (`@hamk-uas/jax-js-nonconsuming`): allocate an uninitialised array and expose a short-lived writable view into its slot, so decoders and CF unpacking write directly into wasm memory; and a short-lived read-only view for consumers such as tile colouring or summation. Views must be used synchronously because `memory.grow` detaches non-shared buffers.
- `jit` is available and can fuse elementwise chains and reductions into one kernel, avoiding intermediate allocations.
- With cross-origin isolation (COOP/COEP), the backend uses shared memory and a worker pool, which would also make buffers shareable between workers. This requires every cross-origin resource (data hosts, basemap) to be CORS/CORP compatible and is not possible with plain GitHub Pages headers; evaluate later.

## Plan

Status legend: `[ ]` not started, `[~]` in progress, `[x]` done.

### Phase 0 — Measurement

- [x] Record baseline measurements and the protocol above.
- [x] Development counters in the spatial graph: `computationStats()` / `resetComputationStats()` report display/grid/reduction hits, misses and retries, entries and bytes, source chunk reads and bytes, and array-kernel count and time; exposed in development as `window.__observatoryComputationStats` (excluded from production builds).
- [~] Repeatable scripted scenarios: `window.__observatoryPerf.regionSwitch`, `.chartZoom`, `.mapTimeSteps` and `.mapTimeScrub` in development builds, run at normal speed and with 4× CPU throttling. Map steps wait until the map has stayed idle for 300 ms (frame preparation and tile loading are separate busy phases) and report when it was last busy. Map zoom-out and cold load scenarios remain.

### Phase 1 — Highest-value fixes

- [x] **1a Map geometry reuse.** Parsed GeoJSON footprints are memoised per record object (invalidated when the record's `geometry` object or top-level coordinates are replaced; record geometry is treated as immutable), and geometry keys use a cached two-stream FNV hash of XY coordinate bits plus ring/part structure instead of GeoJSON serialisation. A first attempt that fingerprinted nested coordinates on every call cost ≈ 0.85 s per switch and was replaced.
- [x] **1b Keep computed series across chart range changes.** `SpatialComputation.series` emits whole native time chunks; `useLayerViewer` keeps coverage per computed layer, ignores ranges inside it, and after 150 ms without range changes cancels the in-flight range job and computes only uncovered spans. Graph/layer/transform changes and errors still reset.
- [x] **1c Tiered graph caches.** `BlockCache` tiers: graph-local display buffers (256 MiB per graph), page-wide grid products (`Uint8Array` masks with empty/full/partial summaries and masked cell areas, 128 MiB) and reductions (64 MiB). Keys are structural (operation, parameters, geometry definition + registration revision, input asset URL/variable), not layer ids. Shared in-flight work started by a disposed graph is retried for other graphs. Main-thread copies of worker-cached source chunks remain in the graph-local tier for now (removed with the compute worker in 3a).
- [x] **1d Skip unselected blocks.** Masked blocks outside the selection return missing values without reading source data; fully selected blocks skip masking; products with an all-missing left operand skip the right operand; all-missing reductions skip jax-js.
- [x] **1e Bounded reduction concurrency** with ordered emission: eight native time chunks in flight ahead of the consumer, eight concurrent tile reductions per graph (raised from four once the worker pool existed), deterministic row-major accumulation.

### Phase L — Loader improvements

- [x] **L1 Remove the raster worker's jax-js round trip.** `LazyNetCDF.readChunkValues` (NetCDF4 and classic) returns CF-unpacked `Float64Array` hyperslabs; the raster worker uses it, so jax-js is no longer initialised there and each chunk avoids a backend copy-in, a copy-out and one extra JS copy. The jax-backed `readChunk` API is unchanged.
- [x] **L2 Native dtype end to end.** Unpacked float32 and 8/16-bit integer sources stay `Float32Array` from the HDF5 hyperslab (decoded in place, no copy), Zarr and unscaled COG tiles through the worker cache, transfer and the graph's source-chunk cache; `decodeCFValues`/`cfValueType` in the data package hold the rule. Blocks, weights, products and sums stay float64 (values are promoted where they enter jax-js or a block copy), and packed data is scaled in float64, so results are bit-identical. Effect: half the bytes per cached/transferred source chunk (JSBACH 216,000 → 108,000), so the 32 MiB worker cache and the 256 MiB graph display cache hold twice as many chunks. Hourly streaming stayed network-bound (≈ 155 reads/s, within the earlier 144–182 range).
- [x] **L3 Block-copy lazy file reads.** The lazy file's `read` stream operation copies cached 256 KiB block segments with `Uint8Array.set` into the HDF5 heap; `contents.get` remains for other callers.
- [x] **L4 Parallel and cancellable raster I/O.** A lazily started raster worker pool per client (up to 4 workers, 2 on coarse-pointer devices) with chunk-hash routing, so independent chunks of one file decode in parallel while each chunk keeps one cache home; first chunks carry open options. Worker-level priorities and cancellation were measured as unnecessary for now: callers already bound and prioritise their outstanding reads (OpenLayers `TileQueue`: at most 4 map tiles, nearest the centre first, abandoned tiles never start; reductions: at most 8 tile reads per graph), so worker queues stay short. With the hourly Finland total streaming, map-time steps of the visible source raster took 110–135 ms, the same as with the series hidden. Revisit if map-time scrubbing (4b) or several concurrent series show queueing.
- [ ] **L5 Asynchronous HDF5 chunk access (investigation).** Options: HDF5 chunk-index extraction (not exposed by h5wasm 0.10.3) feeding async parallel range reads and worker decompression; JSPI-based async file access where supported; or publishing kerchunk/virtual-Zarr references at data hosts.
- [ ] **L6 XLSX parsing in a worker** if it remains a long task after 1a.
- [ ] **L7 jax-js fork additions:** uninitialised allocation with a writable slot view, and a read-only view, to reach one copy per direction. The [uncertainty plan](uncertainty-propagation-plan.md) (U10) adds derivative questions to put to the fork with this request.

### Phase 2 — Cheaper calculation passes

- [x] **2a Fused weighted reduction:** inputs of the form data × masks × cell areas (any multiplication order) are reduced with a cached per-block weight tile and one jax-js multiply-and-sum per source block, without materialised masked/area/product chunks. Convert operations inside the reduced input, and products of two data layers, use the elementwise path. `jit` was not needed for this step.
- [x] **2b Structural node hashing** for cross-graph reuse (delivered with 1c: computed frame identities describe operation, parameters, geometry revision and input assets instead of layer ids).
- [ ] **2c Zonal multi-output reduction:** when the UI offers a fixed set of regions, compute all regions in one source pass (selected region first, others at idle priority).
- [x] **2d Scanline mask rasterisation** (`mask-raster.ts`): per-row edge buckets, binary-searched crossings corrected with OpenLayers' exact winding predicate. Tests compare every cell with `intersectsCoordinate` on holes, overlapping multipolygons, boundary points, both axis orders, intersected groups, and the published Finland and Lapland boundaries.
- [x] **2e Compiled fused reduction.** Profiling the hourly stream showed jax-js's per-operation dispatch (BigInt `FpHash` of each expression, `simplify`, kernel lookup) dominating the fused reduction's nine operations per block. `weightedSumSpatial` (data package) traces multiply, missing-aware sum and count once with `jit`; 90 randomised cases (multi-step time chunks with broadcast weights, all-missing blocks, 1 × 1 grids) were bit-identical to multiply-then-sum. Per-block kernel time 1.19 → 0.37 ms in the browser; non-float64 inputs keep the two-step path.

### Phase 3 — Off-main-thread spatial graph

- [ ] **3a Compute worker** hosting the spatial graph and jax-js; raster chunks flow worker-to-worker through `MessageChannel`; the page receives tiles and chart samples. **Deferred (measured):** after 2e and the overlay fix, the heaviest workload (hourly Finland total streaming ≈ 175 reads/s) leaves the main thread ≈ 71 % idle with no long tasks; graph work there is ≈ 1 s per 10 s (jax ≈ 0.6 s, block copies, emission), and a new region spends 4–6 ms in kernels. Moving the graph would require serialisable sources, frames and geometry loading for little measurable gain. Revisit for heavier elementwise map layers (4b/4c) or if region switches regress.
- [ ] **3b Tile colouring in the worker** from cached value tiles (legend edits recolour without recomputation). Deferred with 3a.
- [ ] **3c Global budget broker** shared by raster, compute and chart workers.

### Phase 4 — Ordering and progressive results

- [x] **4a Chart:** long native series (estimated > 2048 samples in the requested range) first load 64 exact samples spread over the range, each from a window of about two sample spacings so instantaneous samples are hit, then fill gaps in time order without recomputing preview samples; one-sample chart segments join only at the layer's finest spacing, so preview samples render as dots rather than lines across gaps. Complete periods (decision: hide a period until all of it has loaded): with an aggregation selected, computed requests extend to whole UTC periods, coverage grows with each part from its span start, and the engine shows an aggregated bin of a computed source only once its whole period is covered, so monthly/yearly bars appear as the fill completes each period instead of as means of a few preview hours (finding 22). Pan margins were not added: computed series start from the full time range and zooming or panning inside coverage computes nothing, so margins would only matter after zooming in before a long fill completes.
- [x] **4b Map time** (finding 21). Computation was already per slice (all catalogue rasters have one-step time chunks) and latest-wins (a 20-position scrub reads once), so no time-slice or cancellation change was needed. Fixed instead: availability points are reused across steps (`MapDataViewer` rebuilds them only when assets or loaded native times change and remembers loaded times while frames load; `TimeRangeTimeline` derives dots from the times arrays only and keeps equal axis bounds); the pending map time takes covering points by binary search; reprojected rasters use 512 px target tiles; `patches/ol@10.10.0.patch` caches OpenLayers' reprojection programs per context. Hourly mask map steps: cached frames ≈ 150 ms with two 70–90 ms tasks → ≈ 81 ms with none; newly shown frames' reprojection CPU 205–521 → 76–85 ms, no shader compiles. Prefetching neighbouring steps was not added: a step's remaining time is mostly reprojection on display, which prefetching data would not remove.
- [ ] **4c Display overviews for computed elementwise layers** (display only; reductions stay native).
- [~] **4d UI update cost on region/method switches** (finding 18). Done: blur halos measure all queued halos before any writes (no forced layout per halo); Markdown rendering, unit formatting and computed units are memoised; streamed computed parts no longer republish unchanged metadata (which re-rendered the viewer for every chunk); date formatters are cached per locale (a new `Intl.DateTimeFormat` per timeline label cost ≈ 14 ms per throttled switch); `CatalogMap` measures the map only after element, viewport or visibility changes (`updateSize` on every update forced ≈ 30 ms of layout per throttled switch); clamped descriptions measure in their `ResizeObserver` callback instead of synchronously during the Vue update; `MapOverlayLayout` re-observes its elements after content mutations only when the observed set changed (each streamed chart frame previously re-observed every element and re-measured, ≈ 0.3 s per 10 s of streaming). Closed: cached JSBACH revisits at 4× throttling now take 150–210 ms with a worst task of 107–117 ms (≈ 172 ms of script per switch: Vue's update flush ≈ 80 ms spread over many components, none above ≈ 10 ms, and blur halos ≈ 44 ms, mostly the forced layout the browser needs anyway). Blur halos on chart controls are left as they are (decision); no single remaining component justifies structural re-render changes. The < 50 ms target at 4× throttling is not met.

### Phase 5 — Device-aware budgets

- [ ] **5a Profile selection** and the budget table above, applied through the broker.
- [ ] **5b Chunk working-set guard** with windowed reads or explicit errors.
- [ ] **5c Trim on hide**; optional compute-worker recycling after large jobs to release wasm memory.

## Progress log

| Date | Item | Change | Result |
|---|---|---|---|
| 2026-10-08 | 0 | Baseline measured; plan written. | See baseline table. |
| 2026-10-08 | 1a | Footprint memoisation per record and hashed geometry keys (`packages/map-viewer/src/catalog/spatial.ts`); tests for reuse, structure, `-0`, replacement and OpenLayers mutation; map test now replaces geometry instead of editing nested coordinates. | Region switch 4.1 s → 1.1 s; blocking ≈ 3.3 s → 0.18 s; worst task 277 → 94 ms. 344 map-viewer and 12 spatial tests pass. |
| 2026-10-08 | L1 | `readChunkValues` in lazy NetCDF4/classic readers; raster worker uses it. | 28 NetCDF tests (184 data-package tests) and 344 map-viewer tests pass; live North Karelia totals unchanged (2015: 2.72159, 2024: −4.00487 Mt/year). One warm-cache reload reached the chart in 3.6 s; repeat runs are needed before comparing with the 9.2 s baseline. |
| 2026-10-08 | 1b | Whole-chunk series emission; `addCoverage`/`uncoveredRanges` in `time-range.ts`; incremental, debounced computed-series ranges in `useLayerViewer`. | Coverage and integration tests (zoom inside coverage computes nothing; an aborted job keeps emitted chunks; a later pan computes only `[25, 35]`; no duplicate samples or resets), stable over 4 repeated runs; 346 map-viewer and 234 web tests pass. Live CIF: 72 unique monthly samples before, during and after wheel zoom + drag pan + reset, with no recomputation. |
| 2026-10-08 | 1c, 1d | `BlockCache` tiers and structural keys in `spatial-computation.ts`; `geometryRevision` in `geometry.ts`; empty/full mask, missing-left-operand and all-missing reduction short-circuits. | New tests: only the selected block is read; equivalent graphs with different layer ids reuse masks and reductions (no reads, no polygon tests); geometry re-registration invalidates; cancellation of the starting graph is retried for others. 348 map-viewer and 234 web tests pass. Live JSBACH: revisits 0.13–0.14 s (was 0.28–0.83 s), new regions 0.38–0.41 s; Finland and North Karelia totals unchanged. |
| 2026-10-08 | L3 | Block-copy `read` stream operation for the h5wasm lazy file. | Test covers reads spanning blocks, end-of-file clamping and preserved stream operations; 28 NetCDF tests pass in 8 consecutive runs (one earlier failure coincided with a concurrent package rebuild). Live JSBACH totals unchanged. |
| 2026-10-08 | 0 (counters), 1e | Development counters; windowed, concurrent reduction scheduling with ordered emission. | Out-of-order completion test: same totals, in-order parts, peak 2–4 concurrent reads. Live counters showed the remaining new-region cost was elementwise intermediates (36 kernels, ≈ 100 ms) rather than I/O, so 1e alone did not change JSBACH switch time (≈ 0.38 s). |
| 2026-10-08 | 2a | Fused weighted reduction (`#fusion`, `#weights`, `#fusedReduction`). | Equivalence tests for both multiplication orders and an x-before-y dimension order, one kernel per block; 352 map-viewer and 234 web tests pass; production build excludes the development hook. Live JSBACH new regions 0.19–0.22 s (was 0.38–0.41 s), 12 kernels ≈ 15 ms; North Karelia totals unchanged. |
| 2026-10-08 | 2d | Scanline mask rasterisation replaces per-cell polygon tests. | Exact equality with OpenLayers on synthetic edge cases and published boundaries; 355 map-viewer tests pass. Live JSBACH new regions 0.13–0.17 s (was 0.19–0.22 s); polygon tests no longer in the profile; totals unchanged. |
| 2026-10-08 | 0 (scenarios) | `src/dev/perf-scenarios.ts` in the downstream site these measurements use (`window.__observatoryPerf`), development-only. | Desktop: new 0.16–0.22 s, revisit ≈ 0.11 s, covered chart zoom 20 ms. 4× throttle: new 1.5–1.7 s, revisit 0.84–1.0 s, dominated by a 600–700 ms Vue update (finding 18, item 4d). Production build verified without the scenarios. |
| 2026-10-08 | 4d (partial) | Batched halo measure/write phases (`blur-halo`), memoised `renderMarkdown`, `formatUnit`, `computedUnit`. | Halo test asserts all reads precede writes; 358 map-viewer and 235 web tests pass. 4× throttle revisit 0.84–1.0 s → 0.58–0.75 s; desktop revisit 0.09–0.11 s, worst task 53–62 ms. |
| 2026-10-08 | L4 (pool), 1e (window 8) | Raster worker pool with hash routing and per-worker open options (`netcdf-client.ts`, `netcdf.worker.ts`); contiguous-run `readBlock`; computed metadata republished only on change. | Pool, routing, configuration and disposal tests. Hourly JSBACH Finland total: ≈ 110 → ≈ 182 chunk reads/s, main thread 91 % → ≈ 43 % busy, no long tasks; same-conditions comparison 107 (one worker) vs 144 reads/s (pool). National totals unchanged. |
| 2026-10-08 | 4a (long series) | `spreadInstants` (`time-range.ts`), `SpatialComputation.estimateSamples`, spread preview then ordered fill in `useLayerViewer` (`computedSeriesPreview`); layer-level cadence for one-sample segments in `linePath`. | Tests: spread-first then fill-once for bounded and unbounded samples; sparse one-sample segments render as dots. 361 map-viewer and 235 web tests pass. Live hourly JSBACH Finland total: first sample 4.1 s, 64+ samples spread over 2015–2026 at ≈ 8 s (previously only early January 2015 at that point), then chronological fill. |
| 2026-10-08 | L4 (measured, closed) | No code change: map-time step latency measured on a visible page with and without the hourly series streaming. | Idle 114–181 ms, streaming 108–134 ms (June 2020, outside the fill's range); January 2015 steps (inside it) 132–184 vs 184–381 ms. Callers already bound worker queues, so worker-level priorities were not added. |
| 2026-10-08 | 4d (continued) | Per-locale `Intl.DateTimeFormat` cache; `CatalogMap` sizes the map only after resize/visibility changes; `useClampedText` measures in its `ResizeObserver` callback. | Tests: no `updateSize` on data/padding/readiness updates, one per element or window resize; clamped text performs no layout reads during the update and measures on the observer callback. 363 map-viewer and 235 web tests pass. Same-conditions A/B (visible page, 6 cached JSBACH revisits): desktop ≈ 87 ms both, no long tasks; 4× throttle worst task 185–362 → 175–221 ms, elapsed 291–362 → 253–412 ms (noise). Earlier 4× figures (0.58–1.0 s) were taken in a hidden tab and are not comparable. |
| 2026-10-08 | L2 | `cfValueType`/`decodeCFValues` (data package); NetCDF4 hyperslabs decoded in place; Zarr and COG readers choose the compact type; `RasterValues` in the worker protocol; mosaic and block copies accept either type. | Tests: compact/packed/integer type rules, in-place decoding only for whole-buffer arrays, pages without `SharedArrayBuffer` (a live regression caught before it shipped: the global is undefined without cross-origin isolation), float32 worker replies. 185 data, 364 map-viewer, 235 web tests pass. Live: Finland 56.3695 / 9.79551 and North Karelia 2.72159 / −4.00487 Mt/year unchanged; 108,000 bytes per JSBACH chunk read (was 216,000); TROPOMI (Zarr) and carbon-stock (COG) pages render. Hourly streaming ≈ 155 reads/s, no long tasks, 357 MiB main heap after GC with the display cache full. |
| 2026-10-08 | 2e, 4d (overlay), 3a (deferred) | Jitted `weightedSumSpatial` used by `#fusedReduction`; `MapOverlayLayout` mutation path re-observes only changed element sets. | Tests: bit-identity of fused vs two-step sums (broadcast, multi-step, all-missing), float32 fallback and validation; overlay content mutations neither re-observe nor re-measure, new layout elements are observed. 186 data, 364 map-viewer, 236 web tests pass. Live hourly stream (10 s profiles): kernel time 2048 → 693 ms for ≈ 1.8k blocks, main thread idle 55 % → 71 %, overlay measurement no longer in the profile, ≈ 174–186 reads/s. National totals unchanged; new regions ≈ 110 ms with 12 kernels in 4–6 ms. |
| 2026-10-08 | 4b, 0 (map scenarios) | `mapTimeSteps`/`mapTimeScrub` scenarios; stable availability times (`MapDataViewer`, `TimeRangeTimeline`); binary-searched pending map time; 512 px reprojection target grids (`RasterTileSource.getTileGridForProjection`); OpenLayers program cache (`patches/ol@10.10.0.patch`). | Tests: availability arrays keep identity across map steps; dots are not regrouped when only the selection or equal bounds change; 512 px target grids for EPSG:3067 (unbounded zoom) and other CRSs (OpenLayers' zoom limit), native grid for the source CRS. 186 data, 366 map-viewer, 236 web tests pass. Live (second dev server with its own dependency cache for the patch): shader compiles/links per 10 hourly steps 180/90 → 0; reprojection CPU per newly shown frame 205–521 → 76–85 ms; cached steps ≈ 81 ms without long tasks; patched and unpatched renders pixel-identical, 512 vs 256 px differ in 0.13 % of pixels (one-pixel cell-edge shifts within OpenLayers' tolerance). |
| 2026-10-08 | 4a (complete periods), 4d (closed) | `loaded` spans in the `computed` series message; engine hides aggregated bins of computed sources until their period is covered; progressive coverage from each request span's start; `aggregationPeriodRange` and per-layer steps (`TimeSeriesChart` `aggregationStep` event → `MapDataViewer` → `useLayerViewer`); fused reductions in the shared tier keyed by `AbortSignal.any([request, graph])`. | Tests: incomplete monthly bins hidden until loaded spans cover them; aggregation extends requests to whole periods computing only the missing edges, with final spans reported; fused reductions abandoned by an aborted request are retried by the next request (fails without the fix). 369 map-viewer, 236 web tests pass. Live hourly Finland total with monthly aggregation: no bars from preview hours; all 2015 months shown after ≈ 8.4k reads, fill continuing at ≈ 180 reads/s after the restart (previously the restart failed with "signal is aborted without reason"). Region revisits at 4×: 150–210 ms, worst task 107–117 ms. |
| 2026-10-08 | Memory limits halved | Users ran out of memory. Implemented limits: graph display LRU 256 → 128 MiB, page-wide grid products 128 → 64 MiB, reductions 64 → 32 MiB, raster-worker decoded chunks 32 → 16 MiB, NetCDF range blocks 64 → 32 × 256 KiB per file, chart-worker results 64 → 32 MiB, Zarr and Blue Marble byte caches 96/24 MiB → 48/12 MiB. Planned Phase 5 budgets above halved too. Per-operation input limits (CSV size, raster windows) unchanged. | Worker cache test scaled to the new limit. |

## Next steps

1. **Phase 5** — device-aware budgets.
2. **Phase 0** — map zoom-out and cold-load scenarios.
3. **L5–L7** — asynchronous HDF5 chunk access, XLSX in a worker, jax-js fork view APIs (investigations).

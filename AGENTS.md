# Observatory: repository guide

## Purpose and boundaries

Observatory is HAMK's shared TypeScript data and UI platform and its reference
application, the **Observatory lab**. It is intended for open-source release.
The lab is a playground for new capabilities and arbitrary STAC catalogs,
including catalogs outside this ecosystem, not a HIKET-specific dashboard.

The ecosystem is pre-alpha: APIs are not frozen. Prefer a clear, coordinated
interface change over preserving accidental APIs with compatibility layers.
Update this repository's packages, lab, tests and documentation together.
Dependent Observatories may adopt changes later, through human-initiated,
pinned updates; do not make their simultaneous migration a release prerequisite.

| Repository | Responsibility and interface |
| --- | --- |
| `observatory` | Shared data/runtime, reusable UI, common Observatory visual style, reference lab. |
| `hiket-viz` | FMI-owned HIKET Observatory instance; consumes this repo as a Git submodule. Its open-source status is undecided. |
| `cards-zarr-optim` | Python producers of Zarr stores and adjacent STAC; supplies Arctic CH4 and Blue Marble samples, not UI packages. |
| `observatory-stac-extension` | Authoritative Observatory metadata schema, pinned here at `schemas/observatory`. |
| `stac-schema-explorer` | Standalone schema-analysis UI and documented upstream schemas, pinned here at `schemas/stac-schema-explorer`; also the authored format/convention schemas of embedded metadata with their registry and STAC crosswalk, and the netCDF/TIFF metadata readers (`stac-schema-explorer/readers`, a workspace package here). |
| `stac-semantics` | Separate proposed `sem:` vocabulary-concept extension; not an Observatory display/configuration schema. |

Reusable behavior and visual primitives belong here. Instance logos, catalog
selection, navigation, color/font overrides and domain-specific visualizations
belong in the instance. Dataset-specific access workarounds and verified metadata
repairs normally belong with the deployment, not unconditional library rules.
When crossing into another repository, read its own `AGENTS.md`; filesystem
access alone does not mean its instructions have been loaded.

## Where to work

| Location | Owns |
| --- | --- |
| [packages/data/src](packages/data/src) | STAC validation/metadata, lazy catalog hierarchy, catalog registration, arrays, shared CRS/CF `grid_mapping`/GeoTIFF/WKT parsing and storage/runtime `dtype` metadata (`crs.ts`), CSV/XLSX/NetCDF/Zarr, units, temporal, computation, opt-in `dlm-js` 1D time-series trend fitting (`@observatory/data/dlm`) and punpy-compatible uncertainty primitives (`@observatory/data/uncertainty`); [embedded metadata](docs/embedded-metadata.md) reading and documentation (`@observatory/data/embedded`; netCDF/TIFF readers come from `stac-schema-explorer/readers`). No application UI. |
| [packages/map-viewer/src](packages/map-viewer/src) | Vue/OpenLayers viewer, charts, legends, overlays, rendering, feature-source lifetime and spatial computation. English label defaults, no app-specific locale selection. |
| [packages/explorer/src](packages/explorer/src) | Catalog and viewer pages, URL state, tab pairing, translated labels, site helpers, optional Finland geometries and display/unit presets. |
| [packages/blur-halo/src](packages/blur-halo/src) | Text/shape-following backdrop blur and halo, including Vue integration. |
| [apps/lab/src](apps/lab/src) | Thin reference shell, routes, messages and sample-catalog configuration. |
| [docs](docs) | STAC contracts, design proposals and performance work. Plans are not proof that a capability exists. |
| [patches](patches) | Version-specific OpenLayers and zarrita patches shared by consumers. |

Start with the [root README](README.md), [map-viewer guide](packages/map-viewer/README.md)
and [explorer guide](packages/explorer/README.md), rather than reproducing their
detailed API contracts here. Keep heavy routes and validation initialization lazy.
The lab's home page renders the root README and its Best practices page renders
[docs/best-practices.md](docs/best-practices.md); edit those Markdown files, not
the views. README, Best practices and API pages are English.

## Architectural invariants

- Configuration is explicit and immutable: `createDataContext` ->
  `createViewerContext` -> `createExplorer`, installed with `app.use`. Do not
  reintroduce public module-level mutable registries or import-for-registration
  side effects. Lazy descendants, adapters, schema validation and diagnostics
  must use their originating context; several contexts can coexist.
- STAC document objects and the lazy `DataComponent` hierarchy are distinct.
  Preserve raw fields for inspection, structurally checked navigation, inherited
  metadata, final-response-relative URLs, shared concurrent loads and retryability.
- Embedded metadata (Zarr/netCDF/TIFF metadata read from an asset's data) is never
  mixed with the asset's STAC fields: separate data structures, a separate panel,
  field documentation from format/convention schemas rather than STAC schemas.
  Read only metadata, on request, by range reads in a worker where possible; keep its
  schemas lazily loaded. Identify Zarr conventions by UUID. See
  [embedded-metadata.md](docs/embedded-metadata.md).
- Source repairs are session-only, narrowly matched and reported with provenance
  and diffs. Do not silently rewrite published documents, invent units or infer
  scientific equivalence from a display name.
- Preserve cancellation, reference ownership, disposal and bounded caching.
  Large rasters use native chunks/range reads and workers, not eager full-array
  downloads merely to simplify a UI operation. Zarr range requests are scheduled
  by bytes, never by chunk count or as whole shards: large chunks keep parallel
  requests and small neighbours share one, which needs their reads (including companion uncertainty arrays) to start
  together and sharded inner chunks to route by outer shard so one worker owns each shard's index cache and range batcher
  (see `readGroup` and `shards` in the [map-viewer guide](packages/map-viewer/README.md));
  chunk/shard decode or range mismatches evict the object's byte and shard-index
  caches and retry with browser-cache refresh (`reload` then `no-store`) because
  sparse HTTP caches without `Cache-Control` (and Azure `2009-09-19` ignoring
  `If-Range`) can mix bytes across in-place shard updates.
  NetCDF/wasm datasets need disposal. Safari/WebKit environments without native Explicit Resource Management require `@observatory/data/dispose-polyfill` (`packages/data/src/dispose-polyfill.ts`, kept as a zero-import externalized leaf module) to evaluate before `@hamk-uas/jax-js-nonconsuming`, `dlm-js`, or `h5wasm` in every main-thread entry and Web Worker (`apps/lab/test/safari-dispose.test.mjs` and `@observatory/explorer/tooling/safari-dispose-harness.mjs` verify both production chunk evaluation order and end-to-end website/worker execution with `Symbol.dispose` stripped).
  Reprojected OpenLayers `DataTile` sources must extend `CpuFallbackDataTileSource`
  (`packages/map-viewer/src/viewer/cpu-reproj.ts`) rather than bare `ol/source/DataTile`,
  whose `ol/reproj/DataTile` requires WebGL and fails when GPU/WebGL is disabled.
  The vendored `jax-js-nonconsuming` fork has its own ownership model; do not
  substitute assumptions from upstream jax-js. DLM time-series trend fitting
  (`@observatory/data/dlm` and vendored `packages/data/vendor/dlm-js-*.tgz`) must
  delegate strictly to unmodified official `hamk-uas/dlm-js` algorithms (`dlmMLE`,
  `dlmFit`, `dlmForecast`, `stuffIntegerTimestamps` in `dtype: 'f64'`, verified
  against the MATLAB/Octave DLM reference); do not introduce local algorithm or
  optimizer modifications in Observatory or the vendored `dlm-js` tarball.
- Computation is an explicit graph: spatial sums do not implicitly apply area
  weights, masks do not imply regridding, and conversions require compatible
  declared units. Keep CRS, dimensions/shape, runtime/storage `dtype`, multiscale
  pyramid levels, temporal bounds, missingness, quality and source rights across
  the graph and surface them in layer/computation information.
  Spatial multiscale rasters (Zarr `multiscales` and COG overviews) render and
  inspect at the multiscale level appropriate for the map's zoom, and stay
  multiscale across scale-preserving raster operations (`convert` and matching
  `multiply`); operations whose selection or values must not change with map zoom
  (`mask`, spatial `sum`/`mean`/`weighted-sum`/`weighted-mean` into 1D chart
  series, `area`, and non-matching `multiply`) require an explicit multiscale
  level selection (`level=`, `leftLevel=`, `rightLevel=`) with **no default**.
  Graph execution is incremental per node by structural signature (`SpatialComputation.update`
  and `createSeriesGraphRunner` in `packages/map-viewer/src/viewer/series-graph.ts`):
  adding, removing, hiding or renaming layers must not abort or recompute unaffected
  upstream or sibling nodes, and downstream 1D consumers share their input reduction's
  single progressive producer rather than launching competing streams.
  Uncertainty is propagated jointly from the original error effects (`UncertaintySlot`s keyed by source/variable/component),
  never stage by stage from intermediate standard uncertainties that lose correlation information between data derived
  from the same original data; when reducing or aggregating along an axis whose error correlation is not declared in
  CF/UNC metadata, library functions take an explicit `'independent' | 'correlated'` argument with **no default**, and the
  GUI requires the user to select the assumption explicitly. Prefer CF and CoMet UNC conventions over adding fields to
  `observatory-stac-extension` (which is temporary and slated for retirement). See the
  [uncertainty plan](docs/uncertainty-propagation-plan.md) and [DLM trend plan](docs/dlm-trend-plan.md).
  See [STAC conventions](docs/stac-conventions.md) and [performance work](docs/performance-plan.md).
- Viewer URLs encode catalog registrations, escaped catalog IDs, layers,
  computations and presentation overrides (`noOutline=`, `noLabels=`, `noFit=`,
  `columns=`, `charts=`, `chartOpts=`, `seriesOpts=`, `colorMin`/`colorMax`),
  plus an optional one-shot `edit=true` handoff stripped on arrival so edit mode
  never persists into shared links.
  Viewport-fullscreen viewer surfaces (`TimeSeriesChart`, `LayerInfoPanel`) share a
  LIFO `FullscreenStack` (`@observatory/map-viewer/viewer/fullscreen-stack`) bridged
  to ephemeral `vue-router` `history.state` (`useRouterFullscreenHistory` in
  `explorer`), never query parameters, so Browser Back/Forward and `Escape`/`Minimize`
  unwind nested full-screen states without leaking into share links or losing
  in-fullscreen edits/saves.
  Use the existing query/site helpers; do not concatenate an
  alternative grammar or leak local workspace IDs into share links.
  1D time-series charts group automatically by semantic variable identity
  (`VariableSemanticsResolver` on `ViewerContext`: CF `cf:standard_name` / `standard_name`
  first, then exact variable-level STAC `sem:concepts`), propagated through spatial
  means, unit conversions and trend smoothing, with user legend drag-and-drop
  (including intra-chart drawing-order reordering) persisted canonically via `charts=`,
  chart-level uncertainty/aggregation settings via `chartOpts=` (newly created charts
  seed their `1σ`/`2σ` choice once from the global settings uncertainty format), and
  per-series display/aggregation/temporal-autocorrelation overrides via `seriesOpts=`.
- Source and built package imports can coexist. Preserve the shared
  `Symbol.for` injection keys and test both consuming paths when changing exports.
  Zarr JPEG decoding is selected per store, not through a public global setter.

## Localization

Every added or changed **application-owned UI string** must ship in English,
Finnish and Swedish in the same change: visible text, tooltips, accessible names,
empty/loading states, validation, warnings and statuses all count.

- Map-viewer text belongs in typed groups/defaults in
  [labels.ts](packages/map-viewer/src/labels.ts). Pass labels through component
  props; a `locale` prop formats dates/numbers but does not translate controls.
- Add translations in [viewer-labels.ts](packages/explorer/src/viewer/viewer-labels.ts),
  [time-labels.ts](packages/explorer/src/viewer/time-labels.ts) or
  [i18n.ts](packages/explorer/src/i18n.ts), and lab-specific text in
  [lab i18n.ts](apps/lab/src/i18n.ts). Wire every relevant wrapper and generic view.
  Label groups are whole groups, not recursive partial overrides.
- Preserve placeholder names and literal substitution (`formatLabel`); save
  UTF-8 without corrupting Finnish/Swedish characters. Keep raw identifiers,
  provider metadata, units and diagnostic details distinct from UI prose.
  Localize the application's explanation without falsifying source material.
- Extend [viewer-labels.test.ts](packages/explorer/test/viewer-labels.test.ts)
  for new groups and test prop propagation. Its enumerated groups do not detect
  arbitrary new hardcoded English. Note direct-consumer migration requirements
  without requiring every dependent repository to update immediately.
- STAC field-documentation translations are a separate schema pipeline, not a
  replacement for UI translation; maintain it when schema texts change.

## Common Observatory style guide

This repository owns the shared visual language. Use existing components and
semantic tokens before adding CSS; do not fork shared controls in an instance.

- **Page surfaces:** [explorer/style.css](packages/explorer/src/style.css) is the
  common site token layer: navy chrome (`--navy`), green actions/selection
  (`--green`, `--link`), restrained neutral surfaces, borders and muted text.
  Use `--surface`, `--surface-raised`, `--surface-glass`, `--text`,
  `--text-muted`, `--heading` and warning tokens rather than new literal colors.
  Preserve the coordinated `prefers-color-scheme` and `:root[data-theme='light' | 'dark']`
  light/dark pairs (`SiteSettingsMenu.vue` and `theme.ts` in `explorer`; use
  `useDarkTheme` / `observeDarkTheme` from `map-viewer/viewer/theme` in JS rather than
  bare `matchMedia('(prefers-color-scheme: dark)')`).
- **Typography and spacing:** system sans is the default through `--font-sans`;
  hosts can override it. Use the existing body/UI/small/label size tokens,
  roughly 1.5 line height, and compact, consistent spacing. Use monospace for
  code/identifiers and tabular numerals (`tabular-nums` in proportional sans)
  for aligned numeric readouts. Format displayed numbers and counts with
  `formatNumber`/`createNumberFormatter` (SI thin-space grouping, locale
  decimals), keeping raw values in inputs, identifiers and exports; never
  combine monospace fonts with thin-space thousands grouping (where spaces read
  as code/list separators) — use proportional sans for formatted numbers, or
  omit grouping spaces inside monospace expressions.
  Cards use `--radius-lg`/`--radius-md`, restrained card shadows; navigation and
  pill actions use `--radius-pill`. Dense data controls need not become cards.
- **Map surfaces are different from pages:** white overlay ink and pale-green
  active controls must remain legible over imagery. Reuse
  [map-controls.css](packages/map-viewer/src/components/map-controls.css),
  `MapSelector`, legends, notices, the shared tooltip and BlurHalo. Inline
  borderless editable values over map controls (such as timeline dates and
  raster legend min/max bounds) use `.map-editable-field` (`--control-active`
  highlight color plus a compact `Pencil` indicator). Floating
  panels use `.map-floating-panel.map-control-surface` (tinted glass, normal
  readable text, `.close-button` X) with `data-selector-escape` and
  `data-overlay-drag-ignore` so Escape closes only the panel and drags do not
  move the overlay; mark purely decorative overlays `data-blur-halo="ignore"` and
  custom interactive/scroll boxes `.map-control-hit`. Layer row actions share
  compact icon `.control-button` controls (info, download, remove). Tooltip
  readouts use dark nearly opaque surfaces. Do not apply page-link colors to all
  map controls.
- **Layout and interaction:** use `MapOverlayLayout` and its measured padding,
  hit regions and chart lanes, not competing absolute offsets. Retain mobile
  charts below the map with the 48px preview, scrollable desktop lanes, touch
  panning through control gaps, unclipped floating panels and attribution.
  Respect the viewing-vs-editing mode split described in the
  [map-viewer guide](packages/map-viewer/README.md#ordered-layers): viewing mode
  keeps session-only visibility, layer info and downloads while hiding
  mutating controls and discarding unsaved drafts on exit. Map-authoring
  dialogs (such as custom geometry creation/editing) stay non-modal, preview
  drafts separately without mutating committed layers or dependent computations
  until saved, and restore map interactions cleanly on close or cancel.
  Follow existing chart/time synchronization rather than separate controls.
- **Controls and accessibility:** reuse Lucide icons, semantic buttons/links,
  labelled form controls and the plain close-X pattern. Icon-only actions need
  translated accessible names. Keep visible keyboard focus, Escape/focus return
  for dismissible panels, and non-color cues for selection/warnings.
- **Motion:** small state transitions are appropriate; test animations and
  programmatic scrolling with reduced motion. Provide targeted alternatives
  (steady cues for translational/pulsing feedback, while gentle opacity fades
  for hover/selection highlights may remain), not a universal zero-duration
  override. Check narrow/short screens, light/dark themes and long
  Finnish/Swedish text when changing shared UI.
- [map-viewer/theme.css](packages/map-viewer/src/theme.css) provides low-specificity
  standalone fallbacks. Keep standalone embedding usable without requiring
  explorer, while letting the site theme and intentional instance overrides win.

## Schemas, builds and checks

Use Node >=22 and the pnpm version pinned in [package.json](package.json).
Initialize pinned dependencies with `git submodule update --init --recursive`
before `pnpm install`: `schemas/stac-schema-explorer` is also a workspace package.
`--remote` is an intentional dependency update, not routine setup.

- `pnpm install`; `pnpm build` builds data, blur-halo and map-viewer in order.
  Data's public exports use `dist`; rebuild it before testing consumers of a
  changed API. Explorer exports source and has no separate build.
- `pnpm dev` runs the lab; `pnpm build:lab` also builds TypeDoc and the site.
- Use focused package checks first, for example
  `pnpm --filter @observatory/explorer test` and its `typecheck`.
  Root `pnpm test` and `pnpm typecheck` cover all packages and lab.
  `pnpm --filter @observatory/data test:live` is explicitly network-dependent.
- Author extension changes in `observatory-stac-extension`, not
  `packages/data/src/schemas/observatory/schema.json`. Upstream documented
  schemas, and the format/convention schemas of embedded metadata, come from
  `stac-schema-explorer`. After an intentional pointer update,
  run `pnpm --filter @observatory/data schemas:generate`; commit pointers and
  generated copies/registry together. `schemas:check` checks drift without writes.
  New registry conventions also need their schemas (and `$ref` targets) in the
  `EMBEDDED` list of `sync-schemas.mjs`. See the [maintenance procedure](README.md#maintenance).
- The netCDF/TIFF embedded-metadata readers and `decodeAttributes` (also used by
  the netCDF data loaders) are imported from `stac-schema-explorer/readers`, and tsup
  compiles them into data's `dist`. Change them in `stac-schema-explorer` and take a
  pointer update; keep its `h5wasm`/`netcdfjs`/`geotiff` ranges aligned with data's.
  The format schemas define their node shapes. Zarr's reader is still local.
- Do not hand-edit `dist`, TypeDoc output, schema copies/registry, or regenerated
  boundary binaries. Keep patch versions and workspace overrides coordinated;
  [patches/README.md](patches/README.md) explains why removing them is not cosmetic.

## TODO: known gaps and intended follow-up

- [ ] Align standalone map-viewer fallback tokens with the common site palette,
  or document intentional differences: `theme.css` and explorer `style.css`
  currently define different values for the same semantic names.
- [ ] Bring `NetCDFNotice.vue`'s literal amber/blue warning and diff colors into a
  coherent light/dark semantic token set; do not conflate warning and diff roles.
- [ ] Add reduced-motion treatment for the shared `.utility-button` hover lift;
  the current global style animates/translates it without an alternative.
- [ ] Finish application-owned diagnostic localization. For example,
  `useFeatureViewer.ts` still emits the CSV sampling-period instruction in
  English. Preserve original technical details alongside translated explanations.
- [ ] Reconcile [semantics-extension-plan.md](docs/semantics-extension-plan.md)
  with the now-existing `stac-semantics` proposal; distinguish remaining
  adoption/embedding work from repository creation already done.
- [ ] Embedded-metadata field descriptions (format and convention schemas) are
  English only; STAC core has `x-i18n` translations through `schema-i18n.mjs`,
  these schemas do not yet. The crosswalk notes are English data too.
- [ ] Move spatial tile reduction kernels (`spatial-computation.ts`) into the raster
  worker pool so streaming multi-year reductions do not transfer full decoded spatial
  chunks to the main thread.

## Keep this guide current

Update this file in the same change whenever responsibilities, architecture,
commands, contracts, styling/localization conventions or repository relationships
change, or a newly learned invariant would save future investigation. Link to
detail instead of copying it. Record concrete discrepancies in TODO with their
location; remove or revise entries when resolved. Do not turn transient failures,
commit hashes or unverified suspicions into permanent instructions.

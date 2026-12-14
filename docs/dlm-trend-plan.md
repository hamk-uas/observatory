# Dynamic Linear Model (DLM) 1D time-series trend layers: plan

Observatory integrates [`dlm-js`](https://github.com/hamk-uas/dlm-js) (Kalman filter, RTS smoother, autodiff MLE/MAP and
forecasting on `@hamk-uas/jax-js-nonconsuming`) as an **opt-in univariate 1D time-series computational layer** grounded
in CARDS Deliverable D-3 (*CARDS Tool Design and Trend Analysis*, `CARDS-D3`).

A plan is not proof that every step exists; the status of each step is recorded in [Plan](#plan).

## Architectural boundary: shared platform vs. opt-in plugin

Not every Observatory instance wants interactive state-space trend modelling in its compute panel (for example, FMI's
`hiket-viz` does not enable it), whereas **Observatory lab** (`apps/lab`) and **Carbon Earth Observatory** (`cards-viz`)
do. At the same time, trend layers participate directly in Observatory's validated computation DAG, URL query grammar,
provenance/rights propagation, uncertainty state representation and localized (`en` / `fi` / `sv`) UI.

To satisfy both requirements without forking UI or bundling unused numerical code:

1. **Isolated numerical subpath (`@observatory/data/dlm`):**
   - `packages/data/src/dlm.ts` wraps `dlm-js` (`packages/data/vendor/dlm-js-0.1.0.tgz`) and shares `@observatory/data`'s
     vendored `@hamk-uas/jax-js-nonconsuming` WASM backend (`ensureArrayBackend()`).
   - Both vendored `dlm-js` (`dlmSmo`, `dlmMLE`, `dlmForecast`) and `@observatory/data/dlm` (OLS/WLS estimation,
     systematic-slot Bryson-Frazier smoothing, and component state/covariance contractions) compile module-level
     polymorphic WASM `jit` kernels (`dynamic_axes: { 0: 'T' }` / `{ 0: 'H' }`, `lax.scan` with `{ reverse: true }` on
     backward passes, and 0-D scalar PyTrees for state/parameter constants so `ShapeTracker` never bakes a fixed length
     `T` on cache miss). Varying series lengths and forecast horizons reuse a single compiled WASM program per state
     dimension `m` without retracing or recompiling. Internal trend estimation runs in `float64` (applying a 1-step
     Newton-Raphson reciprocal refinement where `jax-js` WASM lowers division via a `float32` initial reciprocal;
     transcendental ops such as `log`/`exp` retain `jax-js`'s `float32`-grade polynomial approximations).
   - Main `@observatory/data` and `@observatory/map-viewer` entry points never import `@observatory/data/dlm`.
2. **Explicit `ViewerContext` plugin (`seriesPlugins`):**
   - `createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin()] })` (`@observatory/map-viewer/viewer/dlm-plugin`)
     registers 1D time-series operations explicitly per deployment, matching `geometries`, `unitConversions`,
     `displayPresets` and `sourceAdapters`.
   - Viewers without `dlmTimeSeriesPlugin` omit DLM operations from **Add layer** / `ComputeInputs`, emit zero `dlm-js`
     or worker chunks in Vite builds, and report an explicit error if a shared URL contains a disabled operation.
3. **Dedicated lazy Web Worker (`dlm.worker.ts`):**
   - Spawned on first evaluation only. Running `dlmFit` / `dlmMLE` in its own worker keeps both the main UI thread and
     the 60 fps chart-rendering worker (`series.worker.ts`) responsive—essential once multi-year seasonal/AR `dlmMLE`
     (~6 s in D-3 benchmarks) is enabled. Non-worker test environments use an automatic inline fallback with
     `structuredClone` parity.

## Graph integration and inputs

Univariate 1D trend layers accept **any** 1D time-series layer in the viewer DAG:

- **Spatially reduced raster series:** `mean`, `weighted-mean`, `sum`, `weighted-sum` (for example daily gridded
  TROPOMI XCH4 masked to a builtin or user-drawn polygon ROI and reduced with `weighted-mean(..., correlated)`), as well
  as `convert(...)` series. Spatial chunk reductions already cached in `SpatialComputation.shared.reductions` are
  reused without re-fetching Zarr/NetCDF chunks.
- **Tabular 1D `DataLayer` series:** ground-based/station CSV time series (such as TCCON Sodankylä or Porto Velho).
  `SeriesEngine` exposes `read-series` so loaded observations and their uncertainty slots transfer cleanly to the
  plugin, expanding the feature session's loaded range to cover the requested trend interval even when the chart is
  zoomed in.
- **Downstream unit conversion:** `convert(linear-trend(...), ...)` scales both the smoothed trend values and their
  1-sigma uncertainty slots.

### Fixed fit window vs. chart navigation

Panning or zooming a chart is view navigation and does **not** refit a trend model. Each trend operation fits the full
available input series by default, or an optional user-specified ISO `YYYY-MM-DD` UTC interval
(`startDate` inclusive `00:00Z`, `endDate` inclusive through `24:00Z`, matching `TimeRangeTimeline`):

```text
c=linear-trend(b)
d=linear-trend(b,2020-01-01,2024-12-31,residuals).Window%20trend
e=dlm-trend(b)
f=dlm-trend(b,out=slope).Growth%20rate
g=dlm-trend(b,out=level%2Bseasonal,harmonics=1,ar=0,period=365%2E25,forecast=1826,start=2020-01-01,end=2024-12-31)
```

Leading and trailing missing (`NaN`) samples are trimmed so the trend spans actual observations within the window, while
interior `NaN` gaps—and **omitted cadence frames or sampling gaps** (for example `2021-08-04`, which has no frame in the
364-frame Arctic TROPOMI CH4 2021 Zarr store, or omitted months/years on calendar `P1M`/`P1Y` series)—are expanded with
`NaN` query slots (`tryExpandCalendarGrid` / `fillTrendQueryGaps`) before smoothing. The RTS smoother then evaluates
continuous state means and widening 1-sigma uncertainty bounds across every interval without changing `nobs`,
likelihood, or parameter estimates.

### CF calendar and seasonal period (`seasonLength`)

Time coordinates preserve their declared CF `calendar` (`TimeAxis.calendar`, normalized via `normalizeCFCalendar`).
Unless overridden with an explicit `periodDays`, `cfCalendarYearDays` derives the mean solar/calendar year length
automatically from the CF calendar:

| CF `calendar` | Year length (days) | Calendar-monthly (`P1M`) `seasonLength` |
| --- | --- | --- |
| `standard`, `gregorian`, `proleptic_gregorian` (and omitted default) | `365.2425` (`365 + 97/400`) | `12` |
| `julian` | `365.25` | `12` |
| `noleap`, `365_day` | `365` | `12` |
| `all_leap`, `366_day` | `366` | `12` |
| `360_day` | `360` | `12` |
| `none` | `undefined` (requires explicit `periodDays` if `harmonics > 0`) | — |

On annual (`P1Y`) series where `seasonLength <= 2`, default `harmonics` reduces automatically to `0`, while explicit
`harmonics > seasonLength / 2` fails explicitly at the Nyquist limit.

### Shared MLE fit caching across output components

D-3 returns **trend level** ($\mu_t$), **trend slope** ($\beta_t$ in `<unit> / year`), and **trend + seasonal**
($\mu_t + s_t$, with covariance-aware variance $\text{Var}(\mu_t + s_t) = \text{Var}(\mu_t) + \text{Var}(s_t) + 2\text{Cov}(\mu_t, s_t)$),
plus optional $h$-step ahead forecasting (`dlmForecast`). Because each layer in Observatory's DAG represents one 1D
quantity with its own unit and visibility, `@observatory/data/dlm` separates model estimation (`fitDlmModel`) from
state/forecast extraction (`extractDlmComponent`), and `dlm.worker.ts` maintains an 8-entry reference-counted LRU cache
of `Promise<DlmModelFit>` keyed by structural series digest and model parameters. Adding both **DLM trend level** and
**DLM trend slope** layers therefore runs `dlmMLE` only once.

## Uncertainty semantics

In line with [uncertainty-propagation-plan.md](./uncertainty-propagation-plan.md), uncertainty is never silently
invented or discarded:

- **Observation noise selection (`obsNoise: 'auto' | 'input' | 'residuals'`):**
  - `'auto'` (default): uses `'input'` when the input series has `characterisation === 'characterised'`, otherwise
    estimates scalar observation standard deviation from residuals by maximum likelihood (`'residuals'`).
  - `'input'`: uses the input series's declared/selected uncertainty slots (failing explicitly when absent).
  - `'residuals'`: estimates constant observation noise via `dlmMLE` (uniform grids) or diffuse-likelihood REML
    $\hat{s} = \sqrt{\text{RSS}/(n_{\text{obs}}-2)}$ + `dlmFit` (irregular timestamps).
- **Separating independent vs. 100%-correlated-in-time (`systematic`) components:**
  - Passing a constant systematic calibration offset into `dlmFit`'s `obsStd` would falsely shrink it by $1/\sqrt{N}$.
  - Slots with `correlation.time === 'correlated'` are therefore separated and propagated analytically: via exact
    weighted least-squares sensitivities in `fitLinearTrend`, and via an exact two-pass scalar-observation
    Bryson-Frazier RTS smoother (`propagateSystematicSlotDlm`) using the fitted $(G_t, F, W_t, V_t, C_0)$ in
    `fitDlmModel` (preserving constant additive offsets identically on `level` and `level+seasonal`, cancelling them to
    `0` on `slope` and `seasonal`, and propagating time-varying drifts into all states and forecast steps).
  - Independent and undeclared-in-time slots combine into `obsStd` for `dlmFit`; when temporal correlation was
    undeclared (as in spatially reduced satellite series where only spatial correlation was specified), `assumptions.time
    = 'independent'` is recorded on the output slot alongside any upstream `space` assumption so `TimeSeriesChart`
    displays the complete assumption banner in `en` / `fi` / `sv`.
- **Chart presentation:**
  - The smoothed trend level (`smoothed.series(0)`) and its combined 1-sigma standard uncertainty (`smoothedStd.series(0)`
    plus any systematic slots) are returned together on `TemporalSeries` and rendered with `TimeSeriesChart`'s shaded
    band (`±1σ`), error bars, hover readout (`value ± uncertainty`) and `_uncertainty` CSV export.
  - `linear-trend` and `dlm-trend` (`level` and `level+seasonal`) preserve their input series' semantic variable
    identity (`cf:standard_name` / `standard_name` / `sem:concepts` or source layer identity) so smoothed trends overlay
    automatically onto the same chart as their input observations, while `dlm-trend` `slope` (`<unit> / year`) and
    `seasonal` use derived semantic keys (`dlm-slope:…`, `dlm-seasonal:…`). Users can drag legend items between charts
    sharing a unit or split combined series into separate charts (`charts=…` in URL query parameters).

## Plan

Status legend: `[ ]` not started, `[~]` in progress, `[x]` done.

- [x] **D1 Packaging & plugin boundary:** vendored `dlm-js-0.1.0.tgz` sharing `@hamk-uas/jax-js-nonconsuming` WASM,
  `@observatory/data/dlm` subpath, `TimeSeriesComputationPlugin` in `ViewerContext`, lazy `dlm.worker.ts` in
  `dlmTimeSeriesPlugin`, enabled in `apps/lab`.
- [x] **D2 Starter linear trend (`linear-trend`):** 1st-order polynomial DLM with zero process noise
  (`order: 1`, `processStd: [0, 0]`, `dtype: 'f64'`) over both tabular CSV and spatially reduced raster 1D series,
  optional `[startDate, endDate]` bounds, `'auto' | 'input' | 'residuals'` observation noise, analytical
  systematic-in-time propagation, URL query round-trip, and `en` / `fi` / `sv` UI labels.
- [x] **D3 Dynamic Linear Model (`dlm-trend`):** time-varying local linear trend (`order: 1`, level process std fixed
  to `0`, fitted slope process std $\sigma_{\text{trend}}$), trigonometric seasonal harmonics (`harmonics: 0 | 1 | 2`,
  fundamental period derived automatically from the CF `calendar`—`365.2425` d Gregorian, `365.25` d Julian, `365`/`366`/`360` d
  model calendars, `12` steps monthly—with optional `periodDays` override and tied harmonic process-noise groups
  matching D-3's `groups: [0, 1, 2, 2, 2, 2, 3]`), optional `AR(1)` (`arCoefficients` fitted jointly via `dlmMLE`),
  exact Bryson-Frazier propagation of systematic-in-time uncertainty slots, and fitted parameter diagnostics surfaced in
  `LayerInfoPanel` (`en` / `fi` / `sv`).
- [x] **D4 Output component selector & shared MLE cache:** extract `'level'` ($\mu_t$), `'slope'` ($\beta_t \pm \sigma_{\beta,t}$
  in `<unit> / year` via `divideUnits`), `'level+seasonal'` ($\mu_t + s_t$ with full state covariance), or `'seasonal'`
  ($s_t$), sharing one reference-counted `fitDlmModel` entry in `dlm.worker.ts` across sibling layers.
- [x] **D5 Forecasting (`dlmForecast`):** optional integer `forecastDays` horizon appending `dlmForecast` state means
  and monotonically widening uncertainty bands beyond the last observation, extending viewer timeline bounds and
  showing a localized non-physical extrapolation notice on the chart (`en` / `fi` / `sv`).
- [ ] **D6 Priors and transferable parameters (`dlmPrior`):** optional Inverse-Gamma / Normal MAP priors (`dlmPrior`)
  and preset/transferable process-noise parameters (D-3 Fig. 9) to stabilize sparse ROIs and skip multi-second MLE when
  configured.
- [x] **D7 Multi-series semantic chart overlay & legend arrangement:** automatically overlay `linear-trend` and
  `dlm-trend` (`level` and `level+seasonal`) onto the same chart as compatible semantic observation series (CF
  `cf:standard_name` / `standard_name`, STAC `sem:concepts`, and extensible `VariableSemanticsResolver`s), with
  per-legend-item `ⓘ` panels, labeled/combined descriptions under the legend, and drag-and-drop legend arrangement
  persisted in `charts=…` URL parameters (`±2σ` coverage-factor display remains optional future work).
- [ ] **D8 Enable in `cards-viz`:** advance `cards-viz`'s `observatory` submodule and pass
  `seriesPlugins: [dlmTimeSeriesPlugin()]` in `cards-viz/src/main.ts`.

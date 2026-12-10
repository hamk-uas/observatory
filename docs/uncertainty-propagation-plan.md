# Uncertainty propagation in computation graphs: plan

Observatory computes derived results in explicit graphs: the temporal graph of
[computation.ts](../packages/data/src/computation.ts) (variable → temporal mean or sum) and the spatial graph of
[spatial-computation.ts](../packages/map-viewer/src/viewer/spatial-computation.ts) (mask, cell area, multiply, unit
conversion, spatial sums and means). This plan adds the propagation of the uncertainties that data files declare, with
the components a user chooses, and validates the results against [obsarray](https://github.com/comet-toolkit/obsarray)
and [punpy](https://github.com/comet-toolkit/punpy) (CoMet toolkit).

A plan is not proof that a capability exists; the status of each step is recorded in [Plan](#plan).

## Findings that shape the design

Measured with punpy 1.1.0, obsarray 1.1, comet_maths 1.0.10, numpy 2.5.4 and xarray 2026.9.0 (Python 3.14), on
z = x₁ + x₂, y = z − x₁ with independent u(x₁) = u(x₂) = 1, so u(y) = 1 exactly:

| How the chain is run | punpy MC | punpy LPU |
| --- | --- | --- |
| One measurement function, y = (x₁ + x₂) − x₁ | 1.00 | 1 |
| Two stages, passing only z and u(z) to the second | √3 | √3 |
| Two stages, with `corr_between` of z and x₁ (1/√2) given by hand | 1.00 | 1 |
| Two stages, reusing stage 1's Monte Carlo samples (`return_samples`, then `samples=`) | 1.00 | — |
| Same, with fresh samples of x₁ in stage 2 | √3 | — |
| obsarray datasets, one `MeasurementFunction` per stage | √3 | fails¹ |
| Same, with `corr_between` passed to the stage-2 `MeasurementFunction` | 1.00 | fails¹ |

¹ In punpy 1.1.0, `MeasurementFunction` passes `return_samples=` to `LPUPropagation`, which does not accept it, so
`propagate_ds` and `propagate_ds_total` raise `TypeError` with LPU.

- **punpy loses dependencies between stages.** Its correlation support covers correlations that are declared: within a
  variable (`err_corr` per dimension) and between the inputs of one call (`corr_between`). It does not track that an
  intermediate result depends on an input used again later. A stage's output dataset holds `z`, `u_tot_z` and
  `err_corr_tot_z` (z's own correlation along its dimensions), nothing linking z to x₁.
- **Within one function both methods are right**, because the function is a black box of its inputs: Monte Carlo draws
  each input once per sample, so both appearances of x₁ have the same value; LPU differentiates the whole function
  numerically (numdifftools through `comet_maths.calculate_Jacobian`), so ∂y/∂x₁ = 0.
- **Components are selectable.** With x₁ and x₂ each carrying a random `noise` and a systematic `calib` component
  (u = 1 each) and y = x₁ + x₂:

  | punpy call | Output | Result |
  | --- | --- | --- |
  | `propagate_ds` | `u_ran_y`, `u_sys_y` | grouped by correlation class: 1.42 and 1.42 |
  | `propagate_ds_all` | `u_noise_y`, `u_calib_y` and their `err_corr_*_y` | one output per component name: 1.414 each |
  | `propagate_ds_specific(['noise'])` | `u_noise_y` | only the chosen components: 1.414 |
  | `propagate_ds_total` | `u_tot_y`, `err_corr_tot_y` | total: 2 |

  Components are matched by name across inputs (`u_noise_x1` and `u_noise_x2` feed `u_noise_y`), but a shared name is
  not a shared effect: `calib` of x₁ and of x₂ gave √2, not 2.
- **obsarray** lists a variable's components in `unc_comps` (UNC v0.1; `uncertainty_variables` in UNC draft v0.2), each
  with an error-correlation form per dimension. obsarray 1.1 registers the forms `random`, `systematic`,
  `err_corr_matrix` and `ensemble`. Its accessor (`ds.unc[var]`) classifies components (`random_comps`,
  `systematic_comps`, `structured_comps`) and combines them (`random_unc()`, `systematic_unc()`, `structured_unc()`,
  `total_unc()`, error-correlation and covariance matrices).
- **punpy's MC has no seed parameter.** Reproducible reference values need numpy's global generator seeded, or the
  LPU method where it applies.

## Design

### Error effects and components

- A **component** is one uncertainty variable of one data variable, with its standard uncertainty field and its
  error-correlation form along each dimension. The leaves of propagation are **error effects**, identified by
  (source asset, variable, component), never by graph node or layer id, so two layers reading the same variable share
  their effects.
- Distinct variables, assets or components are independent effects unless metadata or configuration declares a shared
  effect (for example one calibration used by two products). A matching component name is a display label for grouping,
  as in punpy, not evidence of a shared effect.
- Components come from UNC metadata, v0.1 (`unc_comps`, `err_corr_<i>_dim/_form/_params/_units`) and draft v0.2
  (`uncertainty_variables`, `error_correlation`), in netCDF and Zarr. The embedded-metadata readers already read these
  attributes and validate them against the bundled UNC schemas (see [embedded-metadata.md](embedded-metadata.md)); the
  data loaders (`loadNetCDF`, `openNetCDF`, Zarr) do not yet pair a variable with its uncertainty variables.
- Uncertainty is never invented, and absent metadata is never read as zero. Any assumption a user adds (for example
  "treat as systematic in space") is shown as an assumption with its provenance, like source repairs.

### How completely a result is characterised

A variable without declared components has **unknown** uncertainty, not an exact value. Every input and every result
carries one of these states:

| State | Meaning | Examples |
| --- | --- | --- |
| **exact** | Declared or defined without error. | Unit conversion factors; constants. |
| **neglected** | Has error, deliberately left out; the plan names each such case. | Cell areas, mask boundary cells (see open questions). |
| **unknown** | No uncertainty declared. | Most catalogue variables today. |
| **characterised** | Uncertainty components declared. | Variables with UNC metadata. |

Propagation combines them. A result is **fully characterised** only if every input it depends on with a non-zero
sensitivity is characterised, exact or neglected. It is **partially characterised** if some are and some are unknown,
and **unknown** if none is characterised. Rules:

- A partially characterised result never shows its propagated uncertainty as the uncertainty: the UI labels it as
  covering only the named inputs and lists the uncharacterised ones. It is a lower bound only if the uncharacterised
  errors are independent of the characterised ones, which the UI may not claim without that assumption.
- The state is propagated per output value, since masking or missing data can remove the dependence on an input for
  some outputs.
- Neglected inputs are listed with the result, like the omitted terms of a first-order product (see below).
- The state and its explanation are application text: English, Finnish and Swedish.

### Linear propagation by gradients

All current operations are linear in the uncertain data, except `multiply` of two data layers (bilinear). For one
output value y, with g = ∂y/∂x over the input cells of one effect and C its error-correlation structure,

  u(y)² = gᵀ · diag(u) · C · diag(u) · g,

never forming C for a whole raster:

- **random** along a dimension: a sum of squares along it (√Σ(g·u)²);
- **systematic** along a dimension: a plain sum along it (Σ g·u, squared at the end);
- **`err_corr_matrix`** or a kernel along a dimension: gᵀ·C·g along that dimension only;
- **separable forms** (for example random in space, systematic in time): applied dimension by dimension.

For outputs y_a and y_b and one effect, Cov(y_a, y_b) = g_aᵀ · diag(u) · C · diag(u) · g_b. Per-output uncertainties need
only the diagonal, but a later reduction over outputs (an annual total of monthly means, a spatial total of map cells)
needs the covariances between them, so they cannot be discarded where outputs share inputs.

**Output-indexed sensitivities.** g must be known per output. A single backward pass with a cotangent of ones computes
Jᵀ·1, the sum of all outputs' gradients: for y = [x, 2x] it returns 3, not [1, 2]. That shortcut is valid only when every
input cell feeds at most one output cell (the Jacobian has disjoint rows). The graph analysis decides this per dimension,
from each operation's structure:

| Operation | Each input cell feeds | Shortcut valid |
| --- | --- | --- |
| Elementwise of equal shapes (mask, convert, multiply without broadcasting) | one output cell | yes |
| `multiply` broadcasting a length-1 dimension | every output cell along that dimension | no |
| Spatial sum or mean | one output per time step | yes |
| Temporal aggregation into bins that contain whole observations | one bin | yes |
| Temporal aggregation of interval observations spanning bins (overlap weights, `splitTotals: 'proportional'`) | every bin it overlaps | no |

Where it is not valid, sensitivities stay indexed by output. They are kept separable where possible: a spatial weight
field times a sparse temporal overlap matrix, which is banded for bins. Separate cotangents are batched per output group
when no structure applies. Before the reductions, operations are chunk-local, so sensitivities and the per-component
sums are accumulated chunk by chunk while streaming, like the values. Missing cells have g = 0 and must never turn
derivatives into NaN.

For the current linear operations, g has a closed form (mask × cell area × conversion factor × overlap weight × the
other factor of a product), so the first implementation uses hand-written rules.

**Products are first order, with the omitted term stated.** A product of two uncertain inputs is propagated to first
order (LPU): u(ab)² ≈ b²u_a² + a²u_b² + 2ab·cov(a, b). For Gaussian errors the exact variance adds u_a²u_b² + cov(a, b)².
That u_a²u_b² term alone holds only for independent inputs; a shared or reused effect adds cov(a, b)². For the same input,
x·x with x centred Gaussian and u(x) = 1, the first-order uncertainty is 0 and the exact one √2. The result reports the
omitted term, computed from the tracked effects' covariance, as a diagnostic beside the first-order value, and flags
results where it is not small relative to it.

### Graph analysis: which effects to track, which to merge

Before computing, analyse the graph of value dependencies. Structure-only inputs are not value dependencies: cell
areas depend on the grid, masks on geometry, coordinates on neither values nor uncertainties. The spatial graph
already separates them as statics.

1. **Merge point of each effect.** The nearest node through which every path from the effect to the output passes
   (its immediate post-dominator). Up to the merge point the effect is tracked separately. From there on, by the chain
   rule (∂y/∂e = ∂y/∂m · ∂m/∂e), its contribution depends only on the merge-point node. In the example above, x₂'s merge
   point is z; x₁ is tracked to y, which gives u(y) = 1.
2. **Folding needs the transformed covariance.** Folding effect e into node m means representing
   Cov_e(m) = A·diag(u)·C·diag(u)·Aᵀ, with A = ∂m/∂e, not e's uncertainty field with its original class. The class
   survives the map A only in these cases, checked per dimension:
   - **systematic** (rank one) stays systematic under any linear map, with the uncertainty field A·u;
   - **random** stays random only where each input cell feeds at most one cell of m along that dimension (the condition
     of the table above). A random interval observation split over two temporal bins makes those bins correlated; calling
     them random would underestimate any later sum over bins;
   - **`err_corr_matrix`**, and random after a non-disjoint map, becomes an explicit correlation matrix A·C·Aᵀ along that
     dimension. That is affordable for short dimensions such as temporal bins, and banded for overlaps.

   When the transformed covariance fits none of these, the effect is not folded: it stays tracked, with output-indexed
   sensitivities, to the output. Folding is an optimisation, so the conservative choice is always to keep tracking.
3. **Pooling by correlation class.** Folded effects share one pooled component only if their sum keeps a representable
   form along the dimensions that remain: random + random stays random (variances add). Systematic components of different
   effects do not: their sum's covariance has a higher rank. They pool only once the dimensions they are correlated along
   are reduced away, or when their uncertainty fields are proportional. Explicit matrices along the same dimension add. A
   class is the correlation form along each remaining dimension, and each reduction removes a dimension from it.

What this means for the current graphs:

- The temporal graph is unary chains, and the national carbon balance chain (flux → mask → × area → spatial sum →
  convert) has no rejoining value paths: every effect merges at its source. Its class is still transformed: spatial sums
  keep it per time step, while temporal aggregation of intervals that span bins turns random-in-time into banded
  correlation. Whether the flux uncertainty is random or systematic in space changes a total over N cells by about √N, so
  it must come from metadata or a visible assumption.
- Paths rejoin today only in `multiply` of two inputs depending on the same source values (case of the first-order
  product above). Future subtraction, division and anomalies make tracking necessary.
- **Anomalies cancel only additive effects.** In x − meanₜ(x), a systematic-in-time effect with errors uₜ·e leaves
  (uₜ − ū)·e, where ū is the mean of uₜ over the same samples and weights. It cancels only when uₜ is constant, an additive
  offset. For uₜ = [1, 2], both anomalies keep an uncertainty of 0.5.
- The analysis is per displayed output; outputs compared with each other are analysed together, so their shared effects
  are kept. Uncertainty cache keys include the set of tracked effects, so the cache cannot reintroduce the loss between
  stages that punpy shows.

### Components the user chooses

Independent components add in variance under linear propagation, so propagating per component loses nothing: the total,
or any subset, is the root sum of squares of the chosen components.

- **Default view:** total, with random, systematic and structured groups (punpy's `propagate_ds` grouping).
- **Expanded view:** components by name (`propagate_ds_all`), switchable on and off (`propagate_ds_specific`).
- Only chosen components are propagated. Unchosen ones are dropped, or pooled into "other" when the total must still
  include them. Chosen components that rejoin are tracked to their merge points; the rest are pooled by class, or per
  name when shown separately.
- Results carry their components, correlation class, characterisation state and coverage, so charts can show uncertainty
  bands and tooltips can show the breakdown. A total over a subset of components is labelled as such, like a partially
  characterised result.

### Backend: hand rules first, jax-js where it pays off

- **Now:** hand-written derivative rules for the linear operations, in plain typed arrays next to the existing kernels,
  matching the temporal graph (plain `Float64Array`s) and the raster workers (which no longer initialise jax-js, item L1
  of the [performance plan](performance-plan.md)).
- **Later, for nonlinear operations** (ratios, logs, model functions): `vjp`/`jvp` of the jitted chunk programs of
  `@hamk-uas/jax-js-nonconsuming`, behind the same per-operation interface. Questions to settle with a prototype before
  asking the fork's maintainers for changes:
  1. derivatives of jitted programs compiled once and reused across chunks of one shape (the fork exports
     `aotLinearize` with pullback and residual types; check whether it already provides this);
  2. a linear transpose, or another way to differentiate linear programs without storing intermediate results;
  3. derivative rules for NaN-masked operations (`where(isnan(x), 0, x)`, missing-aware sums) that never produce NaN;
  4. batching over components (`vmap`, `withBatch`);
  5. cheap initialisation in workers.
  Fold the answers into the existing fork request, performance plan item L7 (writable and read-only views into wasm
  memory, one copy per direction).
- **Monte Carlo** only for small or scalar nonlinear post-processing, with keys derived from (effect, sample) so chunks
  read separately draw the same samples. Not for whole rasters in the browser.

## Validation against obsarray and punpy

The reference values come from obsarray and punpy, run by a Python script; Observatory's tests compare with committed
fixtures, so CI and Node tests need no Python.

- **Generator:** `packages/data/scripts/uncertainty-reference/` with `generate.py` and a `requirements.txt` pinning
  punpy, obsarray and comet_maths. It writes `packages/data/test/fixtures/uncertainty/*.json`: per case, the input
  values, components and error-correlation forms, the graph in Observatory's node vocabulary, the method (LPU or MC with
  its seed and number of draws), the library versions, and the expected values, per-component and total uncertainties
  and, where relevant, error-correlation matrices. A `--check` mode regenerates in memory and reports drift, like
  `schemas:check`.
- **Reference method:** LPU through punpy's array API (`propagate_random`, `propagate_systematic`,
  `propagate_standard`) where possible: deterministic and comparable to a tight tolerance (relative 1e-9 for linear
  cases). `MeasurementFunction` with MC, seeded, where datasets and component selection are under test: tolerance from
  the number of draws, recorded in the fixture.
- **The reference is the correct joint result, not punpy's stage-by-stage result.** For cases where paths rejoin, the
  fixture is one punpy measurement function over the original inputs (or two stages with the stage-1 samples or the
  exact `corr_between`). The stage-by-stage value (√3) is also recorded, and tests assert that Observatory does not
  produce it.
- **NetCDF round trip:** small files written with obsarray (UNC v0.1 now, draft v0.2 when obsarray writes it), read by
  Observatory's loaders, so the reading of components and correlation forms is tested on files the CoMet toolkit
  produces, not on hand-written attributes.

- **Characterisation states have no punpy counterpart:** punpy treats a missing uncertainty as exact. Fixtures with
  unknown inputs assert the state, and that the characterised part equals punpy's result with the unknown inputs set to
  exact.

Two levels of tests:

- **Core:** the propagation core of the data package (see U3), driven by small synthetic graphs. It covers every case,
  including operators the runtime graphs do not have yet (subtraction, anomaly).
- **Runtime:** end to end through the temporal and spatial graphs, only for operators they support. Cases that need
  subtraction or anomalies become runtime tests when step U8 adds those operators; until then they are core tests only.

Cases (core and runtime unless marked):

1. **Reused input:** z = x₁ + x₂, y = z − x₁ → 1; the stage-by-stage √3 must not appear. *Core only until U8.*
2. **Spatial sum and mean with cell areas and a mask:** random in space (√Σ(w·u)²) and systematic in space (Σ w·u), with
   missing cells.
3. **Temporal mean and sum of whole observations:** random and systematic in time, partial coverage and missing samples.
4. **Interval observations spanning bins:** proportional splitting (`splitTotals: 'proportional'`) and overlap-weighted
   means. A random effect becomes correlated between neighbouring bins. A later sum over bins must match punpy's joint
   result, not the value from treating the bins as random.
5. **Shared inputs across outputs:** y = [x, 2x] gives the gradients [1, 2], not Jᵀ·1 = 3 (core). `multiply` broadcasting
   a length-1 time dimension over a series, followed by a temporal sum (runtime).
6. **Separable forms:** random in space, systematic in time, through a spatial and then a temporal sum (national annual
   total).
7. **Anomaly** x − meanₜ(x) with a systematic-in-time effect: constant amplitude cancels to 0; uₜ = [1, 2] leaves 0.5 in
   both anomalies. *Core only until U8.*
8. **Products:** independent inputs, correlated inputs (a shared effect) and the same input (x·x, centred, u = 1: first
   order 0, exact √2), at zero and non-zero means. The first-order value matches punpy LPU. The omitted-term diagnostic
   matches the Gaussian second-order term, checked with seeded punpy MC.
9. **Unit conversion:** exact scaling of values and uncertainties.
10. **Characterisation states:** a product with one unknown input (partially characterised), exact constants, neglected
    cell areas, an output whose mask removes its dependence on the unknown input (fully characterised there).
11. **Component selection:** total, grouped (random, systematic, structured), per name and a chosen subset, against
    `propagate_ds_total`, `propagate_ds`, `propagate_ds_all` and `propagate_ds_specific`; same-named components of
    different variables stay independent; a subset total is labelled as a subset.
12. **`err_corr_matrix` along time** (and `ensemble` once supported): against obsarray's correlation matrices and punpy.
13. **Relative and absolute uncertainties** (`store_unc_percent`, UNC units): same result.
14. **Folding and merge-point analysis** (pure graph tests): tracked effects, folded classes and pooled components per
    node. Systematic folds under any linear map. Random folds only through disjoint maps; through an overlap it becomes
    an explicit matrix or stays tracked. Includes a cache hit that must not drop a tracked effect.

## Plan

Status legend: `[ ]` not started, `[~]` in progress, `[x]` done.

- [x] **U0 Investigation:** punpy and obsarray behaviour between stages, component selection, supported correlation
  forms (findings above).
- [ ] **U1 Reference generator and fixtures** for cases 1–13, with `--check`.
- [~] **U2 Reading components and states:** CF (`ancillary_variables` + `standard_error` modifier, `standard_error_multiplier`), STAC CF (`cf:standard_name` `standard_error`), UNC v0.1 (`unc_comps`, `err_corr_<i>_*`) and UNC draft v0.2 / proposed CF Chapter 10 (`uncertainty_variables`, `coverage_interval`, `coverage_probability`, `coverage_factor`, `uncertainty_representation`, `error_correlation`) discovered in `uncertainty.ts` and paired in Zarr, NetCDF and CSV loaders, plus manual STAC Browser pairing (`standard_error` or separate `random`/`systematic` slots). Remaining: obsarray NetCDF round-trip fixture files.
- [~] **U3 Propagation core** (`@observatory/data/uncertainty`): multi-slot `UncertaintyState` (`UncertaintySlot` with `effectId`, `signedValues`, per-dimension `DimensionCorrelation`), characterisation states (`exact`, `neglected`, `unknown`, `partially_characterised`, `characterised`), linear combinations with shared-effect cancellation, first-order products with shared-effect tracking and Gaussian second-order `omittedProductTerm`, temporal aggregation with interval-splitting correlation matrices, and mandatory explicit correlation arguments (no default when correlation is undeclared).
- [ ] **U4 Graph analysis for the runtime graphs:** value dependence, merge points, per-dimension disjointness of each
  operation, uncertainty cache keys (case 14).
- [x] **U5 Temporal graph:** variable, temporal-mean and temporal-sum nodes in `ComputationRuntime` and `aggregateTime`, including interval observations spanning bins and mandatory `temporalCorrelation` when undeclared.
- [x] **U6 Spatial graph:** mask, area (`neglected`), convert, multiply (with singleton broadcasting and shared-effect tracking) and chunk-streamed spatial reductions (`sum`, `mean`, `weighted-sum`, `weighted-mean`) with mandatory `spatialCorrelation` when undeclared.
- [~] **U7 Component selection** at runtime: grouped (`groupedStandardUncertainties`: random, systematic, structured, total) and multi-slot propagation (`standard_error`, `random`, `systematic`), plus `matrix` correlation along time. Remaining: interactive subset toggle in UI and spatial `err_corr_matrix`.
- [ ] **U8 Subtraction and anomaly operators** in the runtime graphs, a feature in its own right: computation and
  validation, viewer URL encoding through the existing query helpers, layer UI, English, Finnish and Swedish labels.
  Turns cases 1 and 7 into runtime tests.
- [~] **U9 UI:** STAC Browser uncertainty variable picker (auto-detecting CF/UNC metadata and allowing manual `standard_error` or split `random`/`systematic` pairing, persisted in `unc` URL query), mandatory spatial and temporal correlation selectors (`independent` vs `correlated`) in GUI with visible assumption/partial-characterisation notes, shaded uncertainty bands and error bars (`auto` / `band` / `bars` / `hidden`) in `TimeSeriesChart`, `±` hover readouts and `_uncertainty` CSV export, localized in English, Finnish and Swedish. Remaining: per-component toggle in chart legend/info panel.
- [ ] **U10 Nonlinear operations:** jax-js `vjp`/`jvp` prototype for the questions under [Backend](#backend-hand-rules-first-jax-js-where-it-pays-off),
  then the request to the fork together with item L7.

## Open questions

- Which uncertainty components do the catalogs' datasets actually declare (JSBACH-HIMMELI, CIF-FLEXPART, TROPOMI,
  PREBAS)? Where none are declared, is a user-added, visibly labelled assumption acceptable, or is uncertainty simply
  not shown?
- How are shared effects between variables declared: in STAC, in the Observatory extension, or only in instance
  configuration? UNC metadata describes correlation within a variable.
- Is the uncertainty of cell areas and geometry masks (boundary cells) neglected, and stated as neglected?
- Coverage factors and probability distributions (`coverage_interval`, `coverage_probability`, `pdf_shape`): show
  standard uncertainties only, or expanded intervals when declared?

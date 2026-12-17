# @observatory/map-viewer at a glance

Vue 3 map-based scientific data viewer, synchronized worker-rendered SVG time-series charts, shared timeline, ordered
layer management, spatial raster computation graph, and opt-in 1D time-series computation plugins. For detailed UI,
interaction and format contracts, see the [package README](https://github.com/hamk-uas/observatory/blob/main/packages/map-viewer/README.md).

## Embedding `MapDataViewer`

Import the stylesheet once and mount `MapDataViewer` with either a single STAC Item `href` or ordered `features` and
`layers`:

```vue
<script setup lang="ts">
import { ref } from 'vue';
import { MapDataViewer } from '@observatory/map-viewer';
import '@observatory/map-viewer/style.css';

defineProps<{ itemHref: string }>();
const variables = ref(['flux']);
</script>

<template>
  <MapDataViewer :href="itemHref" v-model:variables="variables" locale="en-GB" />
</template>
```

## Viewer contexts

Applications configure the viewer through one immutable {@link index.ViewerContext}, created with
{@link index.createViewerContext} and passed via `MapDataViewer`'s `context` prop or {@link index.provideViewerContext}.
Several contexts can coexist on one page without global state.

```ts
import { createDataContext } from '@observatory/data';
import { createViewerContext } from '@observatory/map-viewer/viewer/context';
import { dlmTimeSeriesPlugin } from '@observatory/map-viewer/viewer/dlm-plugin';

const context = createViewerContext({
  data: createDataContext({ hrefResolvers: [/* ... */] }),
  geometries: {
    region: { title: 'Region', load: () => fetch('/region.geojson').then(r => r.json()) },
  },
  sourceAdapters: [/* dataset-specific raster repairs */],
  displayPresets: [/* default colour scales by CF standard name + unit */],
  unitConversions: [/* editable unit-conversion presets */],
  seriesPlugins: [dlmTimeSeriesPlugin()], // opt-in 1D DLM trend layers
});
```

## Layers and computation graph

A {@link index.ViewerLayer} is a {@link index.DataLayer} (a STAC Item/Collection variable with optional companion
`uncertainty` bindings), a {@link index.GeometryLayer} (`builtin(...)`, `rect(...)`, `polygon(...)`, `multipolygon(...)`,
`geojson(...)`), or a {@link index.ComputeLayer} whose {@link index.ComputeOperation} forms a validated DAG
({@link index.validateLayerGraph}):

- **Spatial raster operations** ({@link viewer/spatial-computation.SpatialComputation}): `mask` (cell-centre polygon
  selection), `multiply` (grid-aligned elementwise product with singleton axis broadcasting), `area` (ellipsoidal cell
  area in `m²`), and chunk-streamed spatial reductions (`sum`, `mean`, `weighted-sum`, `weighted-mean`) with explicit
  `spatialCorrelation` (`'independent' | 'correlated'`) when input uncertainty lacks declared spatial correlation.
- **Unit conversion** (`convert`): exact positive factor scaling on rasters and computed 1D series, propagating standard
  uncertainties.
- **Opt-in 1D time-series plugins** ({@link viewer/series-plugins.TimeSeriesComputationPlugin}): `linear-trend`
  ({@link index.LinearTrendOperation}) and `dlm-trend` ({@link index.DlmTrendOperation}), enabled when the viewer
  context includes {@link viewer/dlm-plugin.dlmTimeSeriesPlugin}. Accept both spatially reduced raster series and
  tabular CSV `DataLayer`s, delegate strictly to unmodified `dlm-js` in a dedicated lazy worker (`dlm.worker.ts`) with
  shared MLE fit caching across output components (`level`, `slope`, `level+seasonal`, `seasonal`), derive seasonal
  periods from CF `calendar` metadata, support fixed/transferred parameters and optional `dlmForecast` horizons, and
  emit the smoothed trajectory with its `1σ` standard uncertainty (`±1σ` or `±2σ` chart display) on a synchronized
  chart. Viewers that omit `dlmTimeSeriesPlugin` hide these operations and bundle zero `dlm-js` code.

## Core composables and helpers (`@observatory/map-viewer`)

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link index.createViewerContext}</dt><dd style="margin:0;">Creates an immutable viewer configuration (data context, builtin geometries, raster source adapters, display/unit presets and 1D series plugins).</dd>
	<dt style="margin:0;">{@link index.createFeatureSource}</dt><dd style="margin:0;">Creates a bounded STAC/CSV/NetCDF/Zarr/COG inspection session bound to a {@link index.ViewerContext}.</dd>
	<dt style="margin:0;">{@link index.useLayerViewer}</dt><dd style="margin:0;">Coordinates multi-feature sessions, raster frames, spatial reductions, 1D series plugins, shared time bounds and map footprints.</dd>
	<dt style="margin:0;">{@link index.useFeatureViewer}</dt><dd style="margin:0;">Manages one STAC Feature's CSV or raster session, sampling configuration and uncertainty companion bindings.</dd>
	<dt style="margin:0;">{@link index.createSeriesClient}</dt><dd style="margin:0;">Main-thread proxy for the chart/series worker (<code>SeriesEngine</code>), supporting streamed observations, temporal aggregation, hover probes, CSV export and <code>readSeries</code>.</dd>
	<dt style="margin:0;">{@link index.validateLayerGraph}</dt><dd style="margin:0;">Validates layer IDs, acyclic dependencies, uncertainty bindings, spatial correlation assumptions and 1D/2D operation input kinds.</dd>
	<dt style="margin:0;">{@link index.parseLinearTrendBounds}</dt><dd style="margin:0;">Validates and converts optional ISO <code>YYYY-MM-DD</code> start/end dates on a {@link index.LinearTrendOperation} into UTC millisecond bounds.</dd>
	<dt style="margin:0;">{@link index.formatValueWithUncertainty}</dt><dd style="margin:0;">Rounds standard uncertainty to 2 significant digits with matching value decimal places (GUM §7.2.6).</dd>
</dl>

## Subpath modules

<dl style="display:grid;grid-template-columns:max-content 1fr;column-gap:1rem;row-gap:0.35rem;align-items:start;">
	<dt style="margin:0;">{@link viewer/dlm-plugin.dlmTimeSeriesPlugin}</dt><dd style="margin:0;">Opt-in <code>dlm-js</code> 1D time-series plugin for <code>createViewerContext({ seriesPlugins })</code>; evaluates linear and state-space DLM trends in a lazy dedicated worker.</dd>
	<dt style="margin:0;">{@link viewer/series-plugins.TimeSeriesComputationPlugin}</dt><dd style="margin:0;">Plugin contract for registering univariate 1D time-series operations on a {@link index.ViewerContext}.</dd>
	<dt style="margin:0;">{@link viewer/variable-semantics.VariableSemanticsResolver}</dt><dd style="margin:0;">Extensible semantic variable matching (CF <code>cf:standard_name</code> / <code>standard_name</code>, STAC <code>sem:concepts</code>, and custom resolvers) for automatic 1D chart grouping and DAG semantic propagation.</dd>
	<dt style="margin:0;">{@link viewer/spatial-computation.SpatialComputation}</dt><dd style="margin:0;">Lazy chunked DAG evaluator for raster masks, ellipsoidal cell areas, products and spatial reductions with uncertainty propagation.</dd>
	<dt style="margin:0;">{@link viewer/source-adapters.RasterSourceAdapter}</dt><dd style="margin:0;">Deployment-scoped hooks for session-only raster metadata repairs, grouping and display defaults.</dd>
	<dt style="margin:0;">{@link viewer/layer-details.buildLayerDetails}</dt><dd style="margin:0;">Collects STAC Item, Collection and geometry provenance/rights across layer dependency graphs.</dd>
	<dt style="margin:0;">{@link viewer/catalog-navigation.catalogNavigationKey}</dt><dd style="margin:0;">Injection key for host-controlled navigation from viewer STAC links to a paired catalog tab.</dd>
	<dt style="margin:0;">{@link viewer/fullscreen-stack.FullscreenStack}</dt><dd style="margin:0;">LIFO coordinator for viewport-fullscreen surfaces (<code>TimeSeriesChart</code>, <code>LayerInfoPanel</code>), allowing router-backed hosts to mirror full-screen state in Session History.</dd>
</dl>

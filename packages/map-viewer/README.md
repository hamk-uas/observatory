# @observatory/map-viewer

Reusable Vue 3 map-based data viewer, controls and responsive overlay layout. The package owns the OpenLayers basemap, uPlot charts, shared time range/cursor, collapsible source and timeline, attribution decoration, and the mobile 48px chart preview. The host owns navigation, locale, labels and storage URL resolution.

## Embed

Build workspace libraries with `pnpm build`. In a Vue application:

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

This is a client-side component. Vue 3.5+ is a peer dependency. The host must allow network access to its STAC/CSV endpoints and the NASA GIBS Blue Marble basemap. HTTP sources need appropriate CORS headers.

Optional props:

- `collectionHref`: collection context when the Item has no collection link.
- `variables`: selected column names; omitted selects the first available measurement, `[]` selects none. Handle `update:variables` or use `v-model:variables`.
- `resolveHref`: asset URL resolver, for example a host-supplied S3-to-HTTPS mapping. The default is identity; no observatory endpoint is hard-coded.
- `locale`: BCP-47 locale for displayed dates, chart axes, cursor readouts and numbers. Default `en`.
- `labels`: partial `ViewerLabels` override for controls and `OverlayLabels` for docking. Defaults are English.
- `source`: optional `FeatureSource` from `createFeatureSource()` for a deliberate catalog-to-viewer inspection handoff. Normally each viewer creates and disposes its own session. Do not share one source between concurrently mounted viewers.

The `back` event delegates catalog navigation to the host. The demo adapter in `apps/web` adds route queries, translated labels and its own URL resolver; none are imported by this package.

## Time And Data

Currently supports time-chunked CSV Items via `@observatory/data/ndarray`. Parsed CSV documents are shared across inspection, range changes, variable selection and retries within a source session. Sampling/quality changes rebuild arrays while retaining parsed documents. Missing samples are NaN; failed assets remain explicit errors. Metadata descriptions and raw quality codes are not executable scientific rules.

All charts share a half-open Unix-millisecond range and cursor. Dragging a chart selection zooms every chart; the reset icon restores total data bounds. The collapsible timeline always spans the minimum start and maximum end of all available CSV assets. Its two handles update the chart view immediately; network loading is debounced by 100ms. The initial range is up to three months.

Date fields accept ISO `YYYY-MM-DD` or numeric dates in locale order, with calendar-date validation and no calendar popup. The displayed Through date is inclusive; internal range ends are exclusive. Valid dates outside the data bounds are clamped rather than rejected. Displayed times use UTC; missing source timezone metadata produces a visible UTC-assumption warning. CSV downloads retain ISO timestamps for machine readability.

The `raster-time` slot receives `{ bounds, range }` and reserves a location for a future raster-time selector. No raster selector, raster adapter or Zarr adapter is implemented here.

## Reuse Parts

The root export also provides `MapOverlayLayout`, `MapSelector`, `CatalogMap`, `TimeRangeTimeline`, `useFeatureViewer`, `mountAttribution`, range/date helpers, and their public types. Vue-aware workspace consumers may import SFC source subpaths to retain lazy component boundaries. Import the package stylesheet once when using the built root export.

`MapOverlayLayout` accepts `OverlayItem` descriptors plus slots named by item ID and emits OpenLayers fit padding. Charts move below the map on compact viewports without remounting; the first chart overlaps the lower map edge by 48px. Controls remain collapsible, draggable and keyboard-dockable. The layout does not introduce nested vertical scrolling. Existing `.site-header` and `.site-footer` elements, when present, participate in its page-height measurements.

Default CSS tokens use low-specificity fallbacks. Host design tokens such as `--surface-raised`, `--surface-glass`, `--text`, `--text-muted`, `--heading`, `--border` and `--link` override them. Fonts inherit from the host.

## Checks

```sh
pnpm --filter @observatory/map-viewer test
pnpm --filter @observatory/map-viewer typecheck
pnpm --filter @observatory/map-viewer build
```
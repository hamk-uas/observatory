<script setup lang="ts">
import 'ol/ol.css';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Attribution from 'ol/control/Attribution';
import GeoJSON from 'ol/format/GeoJSON';
import Map from 'ol/Map';
import { register } from 'ol/proj/proj4';
import { transformExtent } from 'ol/proj';
import ImageLayer from 'ol/layer/Image';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import ImageStatic from 'ol/source/ImageStatic';
import { createBlueMarbleSource } from './blue-marble';
import VectorSource from 'ol/source/Vector';
import Stroke from 'ol/style/Stroke';
import Style from 'ol/style/Style';
import Fill from 'ol/style/Fill';
import View from 'ol/View';
import proj4 from 'proj4';
import { mountBlurHalo, type BlurHalo } from '@observatory/blur-halo';
import { assetHref } from '../site-links';
import type { GridRaster } from '../viewer/useCarbonBalanceGrid';
import './map-controls.css';

const props = defineProps<{ raster?: GridRaster | null; padding?: number[]; fitRaster?: boolean; label?: string }>();

const mapTarget = ref<HTMLDivElement>();
let map: Map | undefined;
let attributionHalo: BlurHalo | undefined;
let resizeObserver: ResizeObserver | undefined;
let fitBorders: (() => void) | undefined;
const rasterLayer = new ImageLayer({ opacity: 1.0 });

function applyRaster(raster: GridRaster | null | undefined) {
  rasterLayer.setSource(raster ? new ImageStatic({
    imageExtent: [...raster.extent],
    interpolate: false,
    projection: raster.projection,
    url: raster.url,
  }) : null);
  if (props.fitRaster) fitBorders?.();
}

watch(() => props.raster, applyRaster, { immediate: true });
watch(() => props.padding, () => fitBorders?.());

proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

onMounted(async () => {
  const borderSource = new VectorSource();
  const view = new View({
    center: props.fitRaster ? [25, 64] : [500000, 7000000],
    projection: props.fitRaster ? 'EPSG:4326' : 'EPSG:3067',
    zoom: 1,
  });

  map = new Map({
    controls: [new Attribution({ collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' })],
    layers: [
      new TileLayer({
        source: createBlueMarbleSource(),
      }),
      rasterLayer,
      new VectorLayer({
        className: 'vector-layer',
        source: borderSource,
        style: new Style({
          //fill: new Fill({ color: 'rgb(121 184 103 / 18%)' }),
          stroke: new Stroke({ color: '#d7f0c7', width: 2 }),
        }),
      }),
    ],
    target: mapTarget.value,
    view,
  });

  const attribution = mapTarget.value?.querySelector<HTMLElement>('.ol-attribution');
  if (attribution) {
    attribution.classList.add('map-control');
    attributionHalo = mountBlurHalo(attribution);
  }

  fitBorders = () => {
    if (props.fitRaster && props.raster) {
      view.fit(transformExtent([...props.raster.extent], props.raster.projection, view.getProjection()), { padding: [24, 24, 24, 24], maxZoom: 14 });
      return;
    }
    const extent = borderSource.getExtent();
    if (extent && borderSource.getFeatures().length) {
      const wide = (mapTarget.value?.clientWidth ?? 0) > 904;
      view.fit(extent, { padding: props.padding ?? (wide ? [24, 24, 160, 24] : [112, 24, 100, 24]) });
    }
  }

  resizeObserver = new ResizeObserver(() => {
    map?.updateSize();
    fitBorders?.();
  });
  if (mapTarget.value) resizeObserver.observe(mapTarget.value);
  fitBorders();

  const response = await fetch(assetHref('country-borders.geojson'));
  if (!response.ok) return;

  const borders = new GeoJSON().readFeatures(await response.json(), {
    dataProjection: 'EPSG:4326',
    featureProjection: view.getProjection(),
  });
  borderSource.addFeatures(borders);
  fitBorders();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  attributionHalo?.destroy();
  map?.setTarget(undefined);
});
</script>

<template>
  <div ref="mapTarget" class="map" :aria-label="label ?? 'Interactive map of Finland'" role="application"></div>
</template>

<style scoped>
.map {
  width: 100%;
  height: 100%;
  min-height: 20rem;
}
.map :deep(.vector-layer) { filter: drop-shadow(0 0 3px rgb(0 0 0 / 50%)); }
.map :deep(.ol-attribution) { right: 0.5rem; bottom: calc(var(--section-peek, 0px) + 0.25rem); max-width: calc(100% - 1rem); padding: 0; background: transparent; }
.map :deep(.ol-attribution button) { width: 1.75rem; height: 1.75rem; margin: 0.25rem; border: 1.5px solid currentColor; border-radius: 50%; background: transparent; color: var(--control-ink); font-family: inherit; font-size: 1rem; font-weight: 600; line-height: 1; cursor: pointer; }
.map :deep(.ol-attribution button:hover), .map :deep(.ol-attribution button:focus) { outline: none; color: var(--control-active); }
.map :deep(.ol-attribution button:focus-visible) { outline: 2px solid var(--control-active); outline-offset: 2px; }
.map :deep(.ol-attribution ul) { max-width: calc(100% - 3rem); padding: 0.25rem 0.5rem; color: var(--control-ink); font-size: 0.75rem; text-shadow: none; white-space: normal; vertical-align: middle; }
.map :deep(.ol-attribution a) { color: var(--control-active); }
</style>
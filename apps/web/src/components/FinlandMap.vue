<script setup lang="ts">
import 'ol/ol.css';
import { onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Attribution from 'ol/control/Attribution';
import GeoJSON from 'ol/format/GeoJSON';
import Map from 'ol/Map';
import { register } from 'ol/proj/proj4';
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
import { observeAttributionLayout } from './attribution-layout';

const props = defineProps<{ raster?: GridRaster | null; padding?: number[]; attributionTarget?: HTMLElement }>();

const mapTarget = ref<HTMLDivElement>();
let map: Map | undefined;
let attributionHalo: BlurHalo | undefined;
let stopAttributionLayout: (() => void) | undefined;
let attributionControl: Attribution | undefined;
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
}

watch(() => props.raster, applyRaster, { immediate: true });
watch(() => props.padding, () => fitBorders?.());
watch(() => props.attributionTarget, target => {
  if (!target || !attributionControl || !map) return;
  attributionControl.setMap(null);
  attributionControl.setTarget(target);
  attributionControl.setMap(map);
});

proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

onMounted(async () => {
  const borderSource = new VectorSource();
  const view = new View({
    center: [500000, 7000000],
    projection: 'EPSG:3067',
    zoom: 1,
  });

  attributionControl = new Attribution({ target: props.attributionTarget, collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' });
  map = new Map({
    controls: [attributionControl],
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

  const attribution = (props.attributionTarget ?? mapTarget.value)?.querySelector<HTMLElement>('.ol-attribution');
  if (attribution) {
    attribution.classList.add('map-control');
    attribution.querySelector('ul')?.setAttribute('data-blur-halo', 'ignore');
    const button = attribution.querySelector('button');
    if (button) attributionHalo = mountBlurHalo(button, { host: attribution });
    stopAttributionLayout = observeAttributionLayout(attribution);
  }

  fitBorders = () => {
    const extent = borderSource.getExtent();
    if (extent && borderSource.getFeatures().length) {
      view.fit(extent, { padding: props.padding ?? [0, 0, 0, 0] });
    }
  }

  resizeObserver = new ResizeObserver(() => {
    map?.updateSize();
    fitBorders?.();
  });
  if (mapTarget.value) resizeObserver.observe(mapTarget.value);

  const response = await fetch(assetHref('country-borders.geojson'));
  if (!response.ok) return;

  const borders = new GeoJSON().readFeatures(await response.json(), {
    dataProjection: 'EPSG:4326',
    featureProjection: 'EPSG:3067',
  });
  borderSource.addFeatures(borders);
  fitBorders();
});

onBeforeUnmount(() => {
  resizeObserver?.disconnect();
  attributionHalo?.destroy();
  stopAttributionLayout?.();
  map?.setTarget(undefined);
});
</script>

<template>
  <div ref="mapTarget" class="map" aria-label="Interactive map of Finland" role="application"></div>
</template>

<style scoped>
.map {
  width: 100%;
  height: 100%;
  min-height: 20rem;
}
.map :deep(.vector-layer) { filter: drop-shadow(0 0 3px rgb(0 0 0 / 50%)); }
</style>
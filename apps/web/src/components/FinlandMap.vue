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
import { mountAttribution } from '@observatory/map-viewer/components/attribution';
import { assetHref } from '../site-links';
import type { GridRaster } from '../viewer/useCarbonBalanceGrid';
import './map-controls.css';

const props = defineProps<{ raster?: GridRaster | null; padding?: number[]; fitRaster?: boolean; label?: string; attributionTarget?: HTMLElement }>();

const mapTarget = ref<HTMLDivElement>();
let map: Map | undefined;
let attributionHalo: ReturnType<typeof mountAttribution> | undefined;
let attributionControl: Attribution | undefined;
function placeAttribution() {
  if (!map || !attributionControl) return;
  attributionHalo?.destroy();
  attributionControl.setMap(null);
  if (props.attributionTarget) attributionControl.setTarget(props.attributionTarget);
  attributionControl.setMap(map);
  const element = (props.attributionTarget ?? mapTarget.value)?.querySelector<HTMLElement>('.ol-attribution');
  if (element) attributionHalo = mountAttribution(element);
}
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
watch(() => props.attributionTarget, placeAttribution, { flush: 'post' });

proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

onMounted(async () => {
  const borderSource = new VectorSource();
  const projection = props.fitRaster ? 'EPSG:4326' : 'EPSG:3067';
  const view = new View({
    center: props.fitRaster ? [25, 64] : [500000, 7000000],
    projection,
    zoom: 1,
  });

  attributionControl = new Attribution({ collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' });
  map = new Map({
    controls: [attributionControl],
    layers: [
      new TileLayer({
        source: createBlueMarbleSource(projection),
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

  placeAttribution();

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
</style>
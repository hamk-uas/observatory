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
import TileWMS from 'ol/source/TileWMS';
import VectorSource from 'ol/source/Vector';
import Feature from 'ol/Feature';
import Point from 'ol/geom/Point';
import CircleStyle from 'ol/style/Circle';
import Stroke from 'ol/style/Stroke';
import Style from 'ol/style/Style';
import Fill from 'ol/style/Fill';
import View from 'ol/View';
import { fromLonLat } from 'ol/proj';
import proj4 from 'proj4';
import { mountBlurHalo, type BlurHalo } from '@observatory/blur-halo';
import { assetHref } from '../site-links';
import type { GridRaster } from '../viewer/useCarbonBalanceGrid';
import './map-controls.css';

export interface MapMarker { id: string; label: string; coordinates: readonly [number, number] }
const props = defineProps<{ raster?: GridRaster | null; padding?: number[]; markers?: readonly MapMarker[]; selectedMarkerId?: string }>();
const emit = defineEmits<{ 'select-marker': [id: string] }>();

const mapTarget = ref<HTMLDivElement>();
let map: Map | undefined;
let attributionHalo: BlurHalo | undefined;
let resizeObserver: ResizeObserver | undefined;
let fitBorders: (() => void) | undefined;
const rasterLayer = new ImageLayer({ opacity: 1.0 });
const markerSource = new VectorSource();
const markerLayer = new VectorLayer({ source: markerSource });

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
function applyMarkers() {
  markerSource.clear();
  for (const marker of props.markers ?? []) {
    const feature = new Feature(new Point(fromLonLat([...marker.coordinates], 'EPSG:3067')));
    feature.setId(marker.id);
    feature.setStyle(new Style({
      image: new CircleStyle({
        radius: marker.id === props.selectedMarkerId ? 8 : 6,
        fill: new Fill({ color: marker.id === props.selectedMarkerId ? '#b2182b' : '#2166ac' }),
        stroke: new Stroke({ color: '#fff', width: 2 }),
      }),
    }));
    markerSource.addFeature(feature);
  }
}
watch(() => [props.markers, props.selectedMarkerId], applyMarkers, { immediate: true });

proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

onMounted(async () => {
  const borderSource = new VectorSource();
  const view = new View({
    center: [500000, 7000000],
    projection: 'EPSG:3067',
    zoom: 1,
  });

  map = new Map({
    controls: [new Attribution({ collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' })],
    layers: [
      new TileLayer({
        source: new TileWMS({
          attributions: 'Blue Marble Next Generation courtesy NASA GIBS/ESDIS/Earth Observatory',
          params: {
            FORMAT: 'image/jpeg',
            LAYERS: 'BlueMarble_NextGeneration',
            TILED: true,
            VERSION: '1.3.0',
          },
          projection: 'EPSG:4326',
          url: 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi',
        }),
      }),
      rasterLayer,
      markerLayer,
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
  map.on('singleclick', event => {
    map?.forEachFeatureAtPixel(event.pixel, feature => {
      const id = feature.getId();
      if (typeof id === 'string') emit('select-marker', id);
      return feature;
    }, { layerFilter: layer => layer === markerLayer });
  });

  const attribution = mapTarget.value?.querySelector<HTMLElement>('.ol-attribution');
  if (attribution) {
    attribution.classList.add('map-control');
    attributionHalo = mountBlurHalo(attribution);
  }

  fitBorders = () => {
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
.map :deep(.ol-attribution) { right: 0.5rem; bottom: calc(var(--section-peek, 0px) + 0.25rem); max-width: calc(100% - 1rem); padding: 0; background: transparent; }
.map :deep(.ol-attribution button) { width: 1.75rem; height: 1.75rem; margin: 0.25rem; border: 1.5px solid currentColor; border-radius: 50%; background: transparent; color: var(--control-ink); font-family: inherit; font-size: 1rem; font-weight: 600; line-height: 1; cursor: pointer; }
.map :deep(.ol-attribution button:hover), .map :deep(.ol-attribution button:focus) { outline: none; color: var(--control-active); }
.map :deep(.ol-attribution button:focus-visible) { outline: 2px solid var(--control-active); outline-offset: 2px; }
.map :deep(.ol-attribution ul) { max-width: calc(100% - 3rem); padding: 0.25rem 0.5rem; color: var(--control-ink); font-size: 0.75rem; text-shadow: none; white-space: normal; vertical-align: middle; }
.map :deep(.ol-attribution a) { color: var(--control-active); }
</style>
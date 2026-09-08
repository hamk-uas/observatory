<script setup lang="ts">
import 'ol/ol.css';
import { onBeforeUnmount, onMounted, ref } from 'vue';
import Attribution from 'ol/control/Attribution';
import GeoJSON from 'ol/format/GeoJSON';
import Map from 'ol/Map';
import { register } from 'ol/proj/proj4';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import TileWMS from 'ol/source/TileWMS';
import VectorSource from 'ol/source/Vector';
import Stroke from 'ol/style/Stroke';
import Style from 'ol/style/Style';
import Fill from 'ol/style/Fill';
import View from 'ol/View';
import proj4 from 'proj4';

const mapTarget = ref<HTMLDivElement>();
let map: Map | undefined;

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
    controls: [new Attribution({ collapsible: false })],
    interactions: [],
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
      new VectorLayer({
        source: borderSource,
        style: new Style({
          fill: new Fill({ color: 'rgb(121 184 103 / 18%)' }),
          stroke: new Stroke({ color: '#d7f0c7', width: 2 }),
        }),
      }),
    ],
    target: mapTarget.value,
    view,
  });

  const response = await fetch(`${import.meta.env.BASE_URL}country-borders.geojson`);
  if (!response.ok) return;

  const borders = new GeoJSON().readFeatures(await response.json(), {
    dataProjection: 'EPSG:4326',
    featureProjection: 'EPSG:3067',
  });
  borderSource.addFeatures(borders);
  const extent = borderSource.getExtent();
  if (extent) view.fit(extent, { padding: [20, 20, 20, 20] });
});

onBeforeUnmount(() => {
  map?.setTarget(undefined);
});
</script>

<template>
  <div ref="mapTarget" class="map" aria-hidden="true"></div>
</template>

<style scoped>
.map {
  width: 100%;
  height: 100%;
  min-height: 20rem;
  pointer-events: none;
}
</style>
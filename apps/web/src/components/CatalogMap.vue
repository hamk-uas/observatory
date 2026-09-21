<script setup lang="ts">
import 'ol/ol.css';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Map from 'ol/Map';
import View from 'ol/View';
import Feature from 'ol/Feature';
import Attribution from 'ol/control/Attribution';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { transformExtent } from 'ol/proj';
import { Circle, Fill, Stroke, Style } from 'ol/style';
import { spatialFrame, spatialGeometries } from '../catalog/spatial';
import { createBlueMarbleSource, finlandTileGrid } from './blue-marble';

const props = defineProps<{ record?: unknown; inherited?: unknown; label: string }>();
const shapes = computed(() => spatialGeometries(props.record, props.inherited));
const target = ref<HTMLDivElement>();
let map: Map | undefined;
let observer: IntersectionObserver | undefined;
let resize: ResizeObserver | undefined;
let visible = false;
let dirty = true;
const vectors = new VectorSource();
const stroke = new Stroke({ color: '#d7f0c7', width: 2 });
const fill = new Fill({ color: 'rgb(121 184 103 / 18%)' });

function update() {
  if (!visible || !target.value || !shapes.value.length) return;
  if (!map) {
    const basemap = createBlueMarbleSource();
    basemap.setTileGridForProjection('EPSG:3067', finlandTileGrid);
    map = new Map({
      target: target.value,
      view: new View({ projection: 'EPSG:4326', constrainResolution: true, maxZoom: 10 }),
      pixelRatio: 1,
      interactions: [],
      controls: [new Attribution({ collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' })],
      layers: [
        new TileLayer({ source: basemap, preload: 0 }),
        new VectorLayer({
          source: vectors,
          className: 'catalog-footprints',
          style: new Style({ stroke, fill, image: new Circle({ radius: 5, stroke, fill: new Fill({ color: '#79b867' }) }) }),
        }),
      ],
    });
  }
  if (!map.getTarget()) map.setTarget(target.value);
  map.updateSize();
  if (!dirty) return;
  const frame = spatialFrame(shapes.value);
  if (map.getView().getProjection().getCode() !== frame.projection) {
    map.setView(new View({ projection: frame.projection, constrainResolution: true, maxZoom: 10,
      resolutions: frame.projection === 'EPSG:3067' ? finlandTileGrid.getResolutions() : undefined }));
  }
  vectors.clear();
  vectors.addFeatures(shapes.value.map(geometry => new Feature(geometry.clone().transform('EPSG:4326', frame.projection))));
  const extent = transformExtent(frame.extent, 'EPSG:4326', frame.projection, 16);
  if (extent.every(Number.isFinite)) map.getView().fit(extent, { padding: [18, 24, 18, 24], maxZoom: 8, nearest: false });
  dirty = false;
}

watch(shapes, () => {
  dirty = true;
  if (!shapes.value.length) map?.setTarget(undefined);
  update();
}, { flush: 'post' });

onMounted(() => {
  if (!target.value) return;
  observer = new IntersectionObserver(entries => {
    visible = entries.some(entry => entry.isIntersecting);
    if (visible) update();
    else map?.setTarget(undefined);
  });
  observer.observe(target.value);
  resize = new ResizeObserver(() => { dirty = true; update(); });
  resize.observe(target.value);
});

onBeforeUnmount(() => {
  observer?.disconnect();
  resize?.disconnect();
  map?.dispose();
});
</script>

<template>
  <div v-show="shapes.length" ref="target" class="catalog-map" role="group" :aria-label="label" />
</template>

<style scoped>
.catalog-map { width: 100%; max-width: 24rem; height: 16rem; min-width: 0; overflow: hidden; border-radius: var(--radius-sm, 4px); background: #020615; }
.catalog-map :deep(.catalog-footprints) { filter: drop-shadow(0 0 3px rgb(0 0 0 / 65%)); }
.catalog-map :deep(.ol-attribution) { max-width: calc(100% - 1rem); background: rgb(2 6 21 / 75%); border-radius: 4px; }
.catalog-map :deep(.ol-attribution button) { color: #d7f0c7; background: transparent; cursor: pointer; }
.catalog-map :deep(.ol-attribution ul) { color: #fff; text-shadow: none; white-space: normal; }
.catalog-map :deep(.ol-attribution a) { color: #d7f0c7; }
</style>
<script setup lang="ts">
import 'ol/ol.css';
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import Map from 'ol/Map';
import View from 'ol/View';
import Feature from 'ol/Feature';
import Attribution from 'ol/control/Attribution';
import { defaults as defaultInteractions } from 'ol/interaction/defaults';
import TileLayer from 'ol/layer/Tile';
import VectorLayer from 'ol/layer/Vector';
import VectorSource from 'ol/source/Vector';
import { transformExtent } from 'ol/proj';
import { Circle, Fill, Stroke, Style } from 'ol/style';
import { mapGeometryKey, spatialFrame, spatialGeometries } from '../catalog/spatial';
import { createBlueMarbleSource, finlandTileGrid } from './blue-marble';
import { mountAttribution } from './attribution';
import './map-controls.css';

const props = defineProps<{ record?: unknown; records?: readonly { key: string; record: unknown }[]; selectedKeys?: readonly string[]; inherited?: unknown; label: string; interactive?: boolean; padding?: number[]; attributionTarget?: HTMLElement }>();
const emit = defineEmits<{ select: [keys: string[]] }>();
function isCollection(record: unknown): boolean {
  return typeof record === 'object' && record !== null && 'type' in record && record.type === 'Collection';
}

const shapes = computed(() => [
  ...spatialGeometries(props.record, props.inherited).map(geometry => ({ geometry, key: undefined as string | undefined, collection: isCollection(props.record) })),
  ...(props.records ?? []).flatMap(entry => spatialGeometries(entry.record).map(geometry => ({ geometry, key: entry.key, collection: isCollection(entry.record) }))),
]);
const target = ref<HTMLDivElement>();
let map: Map | undefined;
let observer: IntersectionObserver | undefined;
let resize: ResizeObserver | undefined;
let visible = false;
let dirty = true;
let attribution: Attribution | undefined;
let attributionHalo: ReturnType<typeof mountAttribution> | undefined;
function placeAttribution() {
  if (!map || !attribution || !props.interactive) return;
  attributionHalo?.destroy();
  attribution.setMap(null);
  if (props.attributionTarget) attribution.setTarget(props.attributionTarget);
  attribution.setMap(map);
  const element = (props.attributionTarget ?? target.value)?.querySelector<HTMLElement>('.ol-attribution');
  if (element) attributionHalo = mountAttribution(element);
}
const vectors = new VectorSource();
const stroke = new Stroke({ color: '#90c8ff', width: 2 });
const fill = new Fill({ color: 'rgb(45 140 240 / 18%)' });
const normalStyle = new Style({ stroke, fill, image: new Circle({ radius: 5, stroke, fill: new Fill({ color: '#2d8cf0' }) }) });
const collectionStroke = new Stroke({ color: '#d7f0c7', width: 2 });
const collectionStyle = new Style({
  stroke: collectionStroke,
  fill: new Fill({ color: 'rgb(121 184 103 / 18%)' }),
  image: new Circle({ radius: 5, stroke: collectionStroke, fill: new Fill({ color: '#79b867' }) }),
});
const selectedStroke = new Stroke({ color: '#ffd600', width: 3 });
const selectedStyle = new Style({
  stroke: selectedStroke,
  fill: new Fill({ color: 'rgb(255 214 0 / 28%)' }),
  image: new Circle({ radius: 7, stroke: selectedStroke, fill: new Fill({ color: '#344018' }) }),
  zIndex: 1,
});

function geometryAtPixel(pixel: number[]): string | undefined {
  return map?.forEachFeatureAtPixel(pixel, feature => feature.get('nodeKey') !== undefined
    ? feature.get('geometryKey') as string : undefined, { hitTolerance: 5 });
}

function update() {
  if (!visible || !target.value || (!shapes.value.length && !props.interactive)) return;
  if (!map) {
    const basemap = createBlueMarbleSource();
    basemap.setTileGridForProjection('EPSG:3067', finlandTileGrid);
    attribution = new Attribution({ collapsible: true, collapsed: true, label: 'i', collapseLabel: 'i' });
    map = new Map({
      target: target.value,
      view: new View({ projection: 'EPSG:4326', center: [25, 65], zoom: 4, constrainResolution: true, maxZoom: 10 }),
      pixelRatio: 1,
      interactions: props.interactive ? defaultInteractions() : [],
      controls: [attribution],
      layers: [
        new TileLayer({ source: basemap, preload: 0 }),
        new VectorLayer({
          source: vectors,
          className: 'catalog-footprints',
          renderOrder: (left, right) => Number(left.get('layerOrder')) - Number(right.get('layerOrder')),
          style: feature => props.selectedKeys?.includes(feature.get('nodeKey')) ? selectedStyle
            : feature.get('collection') ? collectionStyle : normalStyle,
        }),
      ],
    });
    placeAttribution();
    map.on('singleclick', event => {
      const geometryKey = geometryAtPixel(event.pixel);
      if (geometryKey === undefined) return;
      const keys = vectors.getFeatures().filter(feature => feature.get('geometryKey') === geometryKey)
        .map(feature => feature.get('nodeKey') as string | undefined).filter((key): key is string => key !== undefined);
      emit('select', [...new Set(keys)]);
    });
    map.on('pointermove', event => {
      if (target.value) target.value.style.cursor = !event.dragging && geometryAtPixel(event.pixel) !== undefined ? 'pointer' : '';
    });
  }
  if (!map.getTarget()) map.setTarget(target.value);
  map.updateSize();
  if (!dirty) return;
  if (!shapes.value.length) { vectors.clear(); dirty = false; return; }
  const frame = spatialFrame(shapes.value.map(shape => shape.geometry));
  if (map.getView().getProjection().getCode() !== frame.projection) {
    map.setView(new View({ projection: frame.projection, constrainResolution: true, maxZoom: 10,
      resolutions: frame.projection === 'EPSG:3067' ? finlandTileGrid.getResolutions() : undefined }));
  }
  vectors.clear();
  vectors.addFeatures(shapes.value.map((shape, layerOrder) => new Feature({
    geometry: shape.geometry.clone().transform('EPSG:4326', frame.projection),
    nodeKey: shape.key,
    collection: shape.collection,
    layerOrder,
    geometryKey: mapGeometryKey(shape.geometry),
  })));
  target.value.style.cursor = '';
  const extent = transformExtent(frame.extent, 'EPSG:4326', frame.projection, 16);
  if (extent.every(Number.isFinite)) map.getView().fit(extent, { padding: props.padding ?? [18, 24, 18, 24], maxZoom: 8, nearest: false });
  dirty = false;
}

watch(() => props.selectedKeys, () => vectors.changed());
watch(() => props.padding, () => { dirty = true; update(); });
watch(() => props.attributionTarget, placeAttribution, { flush: 'post' });

watch(shapes, () => {
  dirty = true;
  if (!shapes.value.length && !props.interactive) map?.setTarget(undefined);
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
  attributionHalo?.destroy();
  map?.dispose();
});
</script>

<template>
  <div v-show="interactive || shapes.length" ref="target" class="catalog-map" :class="{ 'interactive-map': interactive }" role="group" :aria-label="label" />
</template>

<style scoped>
.catalog-map { width: 100%; max-width: 24rem; height: 16rem; min-width: 0; overflow: hidden; border-radius: var(--radius-sm, 4px); background: #020615; }
.interactive-map { max-width: none; height: 100%; border-radius: 0; }
.catalog-map :deep(.catalog-footprints) { filter: drop-shadow(0 0 3px rgb(0 0 0 / 65%)); }
.catalog-map :deep(.ol-attribution) { max-width: calc(100% - 1rem); background: rgb(2 6 21 / 75%); border-radius: 4px; }
.catalog-map :deep(.ol-attribution button) { color: #d7f0c7; background: transparent; cursor: pointer; }
.catalog-map :deep(.ol-attribution ul) { color: #fff; text-shadow: none; white-space: normal; }
.catalog-map :deep(.ol-attribution a) { color: #d7f0c7; }
</style>
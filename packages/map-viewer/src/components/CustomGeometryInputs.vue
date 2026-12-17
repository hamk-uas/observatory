<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { Info, Plus, X } from '@lucide/vue';
import { formatLabel, type AddLayerLabels } from '../labels';
import type { GeometryLayer } from '../viewer/layers';
import { parseGeometryDefinition } from '../viewer/geometry';
import {
  emptyPolygonParts,
  emptyPolygonVertices,
  emptyRectangleBounds,
  formatCustomGeometryDefinition,
  formatGeoJsonUrlDefinition,
  formatRectDefinition,
  geoJsonDisplayName,
  insertPolygonPointAt,
  isValidLat,
  isValidLon,
  moveValidPolygonPoint,
  multipolygonCoordinates,
  multipolygonPreview,
  parseCoordinate,
  parseGeoJsonPolygons,
  polygonPartsFromRings,
  rectangleBounds,
  rectangleBoundsFromDrag,
  rectanglePreview,
  toRfcOgcPolygons,
  type ActivePolygonTarget,
  type CornerInput,
  type CustomPolygonMode,
  type CustomPolygonPreview,
  type LonLat,
  type MapHoverTarget,
  type PolygonPartDraft,
  type PolygonRings,
  type RectangleBoundsInput,
} from '../viewer/custom-polygon';

const props = defineProps<{
  mode: CustomPolygonMode;
  initialGeometry?: string;
  labels: AddLayerLabels;
  drawnBounds?: readonly [number, number, number, number];
  drawnPoint?: { point: LonLat; seq: number };
  movedPoint?: { index: number; point: LonLat; seq: number };
  clickedEdge?: { edgeIndex: number; seq: number };
  hoverPoint?: LonLat;
  mapHoverTarget?: MapHoverTarget;
}>();

const ready = defineModel<boolean>('ready', { default: false });

const emit = defineEmits<{
  preview: [preview: CustomPolygonPreview];
  'derived-name': [name: string | undefined];
}>();

const id = useId();
const root = ref<HTMLElement>();
const infoButton = ref<HTMLButtonElement>();
const infoOpen = ref(false);

function closeInfo() {
  infoOpen.value = false;
  infoButton.value?.focus();
}

function closeInfoIfOpen(): boolean {
  if (!infoOpen.value) return false;
  closeInfo();
  return true;
}

watch(() => props.mode, mode => {
  if (mode !== 'polygon') infoOpen.value = false;
});

const bounds = ref<RectangleBoundsInput>(emptyRectangleBounds());
const parts = ref<PolygonPartDraft[]>(emptyPolygonParts());
const activeTarget = ref<ActivePolygonTarget>({ partIndex: 0 });
const hoveredVertex = ref<number>();
const addButtonSlot = ref<number>(3);
const submitError = ref('');
const geojsonUrl = ref('');
const geojsonSourceUrl = ref<string>();
const geojsonPolygons = ref<PolygonRings[]>([]);
const geojsonSelfIntersecting = ref(false);
const geojsonLoading = ref(false);
const geojsonError = ref('');

if (props.initialGeometry) {
  const parsed = parseGeometryDefinition(props.initialGeometry);
  if (parsed?.type === 'rect') {
    bounds.value = rectangleBoundsFromDrag(parsed.bounds);
  } else if (parsed?.type === 'polygon') {
    parts.value = polygonPartsFromRings(parsed.polygons);
    addButtonSlot.value = parts.value[0]?.outer.length ?? 3;
  } else if (parsed?.type === 'geojson') {
    geojsonUrl.value = parsed.href;
  }
} else if (props.mode === 'rectangle' && props.drawnBounds) {
  bounds.value = rectangleBoundsFromDrag(props.drawnBounds);
}

async function onGeoJsonFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  geojsonError.value = '';
  geojsonSourceUrl.value = undefined;
  geojsonPolygons.value = [];
  geojsonSelfIntersecting.value = false;
  emit('derived-name', undefined);
  geojsonLoading.value = true;
  try {
    const data: unknown = JSON.parse(await file.text());
    const raw = parseGeoJsonPolygons(data);
    if (!raw.length) throw new Error(props.labels.invalidGeojson);
    const { polygons, selfIntersecting } = toRfcOgcPolygons(raw, 'evenodd');
    if (!polygons.length) throw new Error(props.labels.invalidGeojson);
    geojsonPolygons.value = polygons;
    geojsonSelfIntersecting.value = selfIntersecting;
    emit('derived-name', geoJsonDisplayName(file.name));
  } catch (error) {
    geojsonError.value = error instanceof Error ? error.message : String(error);
  } finally {
    geojsonLoading.value = false;
  }
}

async function loadGeoJsonUrl() {
  const href = geojsonUrl.value.trim();
  if (!href) return;
  geojsonError.value = '';
  geojsonSourceUrl.value = undefined;
  geojsonPolygons.value = [];
  geojsonSelfIntersecting.value = false;
  emit('derived-name', undefined);
  try {
    formatGeoJsonUrlDefinition(href);
  } catch (error) {
    geojsonError.value = error instanceof Error ? error.message : String(error);
    return;
  }
  geojsonLoading.value = true;
  try {
    const response = await fetch(href);
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
    const data: unknown = await response.json();
    const raw = parseGeoJsonPolygons(data);
    if (!raw.length) throw new Error(props.labels.invalidGeojson);
    const { polygons, selfIntersecting } = toRfcOgcPolygons(raw, 'evenodd');
    if (!polygons.length) throw new Error(props.labels.invalidGeojson);
    geojsonPolygons.value = polygons;
    geojsonSelfIntersecting.value = selfIntersecting;
    geojsonSourceUrl.value = href;
    emit('derived-name', geoJsonDisplayName(href));
  } catch (error) {
    geojsonError.value = error instanceof Error ? error.message : String(error);
  } finally {
    geojsonLoading.value = false;
  }
}

watch(() => props.drawnBounds, value => {
  if (props.mode === 'rectangle' && value) bounds.value = rectangleBoundsFromDrag(value);
});

const activeVertices = computed<CornerInput[]>(() => {
  const part = parts.value[activeTarget.value.partIndex];
  if (!part) return [];
  return activeTarget.value.holeIndex === undefined
    ? part.outer
    : (part.holes[activeTarget.value.holeIndex] ?? []);
});

function setActiveVertices(next: CornerInput[]) {
  submitError.value = '';
  const { partIndex, holeIndex } = activeTarget.value;
  parts.value = parts.value.map((part, index) => {
    if (index !== partIndex) return part;
    if (holeIndex === undefined) return { ...part, outer: next };
    return { ...part, holes: part.holes.map((hole, hIndex) => hIndex === holeIndex ? next : hole) };
  });
}

watch(() => props.drawnPoint, entry => {
  if (props.mode === 'polygon' && entry) {
    const { vertices, nextSlot } = insertPolygonPointAt(activeVertices.value, entry.point, addButtonSlot.value);
    setActiveVertices(vertices);
    addButtonSlot.value = nextSlot;
  }
});

watch(() => props.movedPoint, entry => {
  if (props.mode === 'polygon' && entry) {
    setActiveVertices(moveValidPolygonPoint(activeVertices.value, entry.index, entry.point));
  }
});

function validRowIndices(vertices: readonly CornerInput[]): number[] {
  const rows: number[] = [];
  for (let i = 0; i < vertices.length; i++) {
    const v = vertices[i]!;
    const lon = parseCoordinate(v.lon), lat = parseCoordinate(v.lat);
    if (lon !== undefined && lat !== undefined && isValidLon(lon) && isValidLat(lat)) rows.push(i);
  }
  return rows;
}

watch(() => props.clickedEdge, entry => {
  if (props.mode !== 'polygon' || !entry) return;
  const rows = validRowIndices(activeVertices.value);
  const startRow = rows[entry.edgeIndex];
  if (startRow !== undefined) {
    // Move the "+ Add corner" button directly between the two corners of the clicked edge.
    addButtonSlot.value = startRow + 1;
  }
});

const mapHoveredRows = computed<ReadonlySet<number>>(() => {
  const target = props.mapHoverTarget;
  if (props.mode !== 'polygon' || !target) return new Set();
  const rows = validRowIndices(activeVertices.value);
  if (target.kind === 'corner') {
    const row = rows[target.index];
    return row !== undefined ? new Set([row]) : new Set();
  }
  const startRow = rows[target.index];
  const endRow = rows[(target.index + 1) % rows.length];
  const set = new Set<number>();
  if (startRow !== undefined) set.add(startRow);
  if (endRow !== undefined) set.add(endRow);
  return set;
});

const hint = computed(() =>
  props.mode === 'rectangle' ? props.labels.rectangleHint
    : props.mode === 'geojson' ? props.labels.geojsonHint : props.labels.polygonHint);

function selectTarget(partIndex: number, holeIndex?: number) {
  hoveredVertex.value = undefined;
  activeTarget.value = holeIndex === undefined ? { partIndex } : { partIndex, holeIndex };
  const part = parts.value[partIndex];
  const ring = holeIndex === undefined ? part?.outer : part?.holes[holeIndex];
  addButtonSlot.value = ring?.length ?? 3;
}

function addPart() {
  submitError.value = '';
  const nextIndex = parts.value.length;
  parts.value = [...parts.value, { outer: emptyPolygonVertices(3), holes: [] }];
  selectTarget(nextIndex);
}

function addHole() {
  submitError.value = '';
  const partIndex = activeTarget.value.partIndex;
  const part = parts.value[partIndex];
  if (!part) return;
  const holeIndex = part.holes.length;
  parts.value = parts.value.map((entry, index) =>
    index === partIndex ? { ...entry, holes: [...entry.holes, emptyPolygonVertices(3)] } : entry);
  selectTarget(partIndex, holeIndex);
}

function removePart(partIndex: number) {
  if (parts.value.length <= 1) return;
  submitError.value = '';
  parts.value = parts.value.filter((_, index) => index !== partIndex);
  const nextPart = Math.min(activeTarget.value.partIndex, parts.value.length - 1);
  selectTarget(nextPart);
}

function removeHole(partIndex: number, holeIndex: number) {
  submitError.value = '';
  parts.value = parts.value.map((entry, index) =>
    index === partIndex ? { ...entry, holes: entry.holes.filter((_, hIndex) => hIndex !== holeIndex) } : entry);
  selectTarget(partIndex);
}

function onVertexInput(index: number, axis: 'lon' | 'lat', event: Event) {
  const value = (event.target as HTMLInputElement).value;
  setActiveVertices(activeVertices.value.map((vertex, at) => at === index ? { ...vertex, [axis]: value } : vertex));
}

function addVertexAboveButton() {
  const slot = Math.max(0, Math.min(activeVertices.value.length, addButtonSlot.value));
  const next = [...activeVertices.value];
  next.splice(slot, 0, { lon: '', lat: '' });
  setActiveVertices(next);
  addButtonSlot.value = slot + 1;
}

function clearHoveredVertex(index: number) {
  if (hoveredVertex.value === index) hoveredVertex.value = undefined;
}

function removeVertex(index: number) {
  if (activeVertices.value.length <= 3) return;
  if (hoveredVertex.value === index) hoveredVertex.value = undefined;
  else if (hoveredVertex.value !== undefined && hoveredVertex.value > index) hoveredVertex.value -= 1;
  if (addButtonSlot.value > index) addButtonSlot.value -= 1;
  setActiveVertices(activeVertices.value.filter((_, at) => at !== index));
}

// Dragging the "+ Add corner" button moves the button itself between corner rows;
// clicking it inserts a new empty row above it, and clicking the map inserts a corner at its position.
const addDragSlot = ref<number>();
let addDragOrigin: { pointer: number; x: number; y: number; moved: boolean; element: HTMLElement } | undefined;
let suppressNextAddClick = false;

function startAddCornerDrag(event: PointerEvent) {
  if (event.button !== 0) return;
  addDragOrigin = { pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false, element: event.currentTarget as HTMLElement };
  addDragOrigin.element.setPointerCapture?.(event.pointerId);
}

function trackAddCornerDrag(event: PointerEvent) {
  if (!addDragOrigin || event.pointerId !== addDragOrigin.pointer) return;
  if (!addDragOrigin.moved && Math.hypot(event.clientX - addDragOrigin.x, event.clientY - addDragOrigin.y) < 4) return;
  addDragOrigin.moved = true;
  const rows = [...(root.value?.querySelectorAll<HTMLElement>('[data-vertex-row]') ?? [])];
  if (!rows.length) { addDragSlot.value = 0; return; }
  let slot = rows.length;
  for (let i = 0; i < rows.length; i++) {
    const rect = rows[i]!.getBoundingClientRect();
    if (event.clientY < rect.top + rect.height / 2) { slot = i; break; }
  }
  addDragSlot.value = slot;
}

function finishAddCornerDrag(cancel = false) {
  if (!addDragOrigin) return;
  const { moved } = addDragOrigin;
  const slot = addDragSlot.value;
  addDragOrigin = undefined;
  addDragSlot.value = undefined;
  if (moved) {
    suppressNextAddClick = true;
    if (!cancel && slot !== undefined) addButtonSlot.value = slot;
  }
}

function onAddCornerClick() {
  if (suppressNextAddClick) { suppressNextAddClick = false; return; }
  addVertexAboveButton();
}

const preview = computed<CustomPolygonPreview>(() => props.mode === 'rectangle'
  ? rectanglePreview(bounds.value)
  : props.mode === 'geojson'
    ? { mode: 'geojson', points: [], ...(geojsonPolygons.value.length ? { polygons: geojsonPolygons.value } : {}) }
    : multipolygonPreview(
      parts.value,
      activeTarget.value,
      hoveredVertex.value,
      props.hoverPoint,
      addButtonSlot.value < activeVertices.value.length ? addButtonSlot.value : undefined,
    ));
watch(preview, value => emit('preview', value), { immediate: true });

const rectValidBounds = computed(() => props.mode === 'rectangle' ? rectangleBounds(bounds.value) : undefined);
const rawPolygons = computed(() => props.mode === 'polygon' ? multipolygonCoordinates(parts.value) : undefined);
const canAddHole = computed(() => {
  const part = parts.value[activeTarget.value.partIndex];
  return !!part && !!multipolygonCoordinates([{ outer: part.outer, holes: [] }]);
});

const allRingEntries = computed(() => parts.value.flatMap(part => [part.outer, ...part.holes]).flat());
const hasInput = computed(() => props.mode === 'rectangle'
  ? Object.values(bounds.value).some(value => value.trim() !== '')
  : allRingEntries.value.some(entry => entry.lon.trim() !== '' || entry.lat.trim() !== ''));

const allFilled = computed(() => props.mode === 'rectangle'
  ? Object.values(bounds.value).every(value => value.trim() !== '')
  : allRingEntries.value.every(entry => entry.lon.trim() !== '' && entry.lat.trim() !== ''));

const hasInvalidField = computed(() => {
  if (props.mode === 'rectangle') {
    for (const raw of [bounds.value.minLon, bounds.value.maxLon]) {
      if (raw.trim() !== '') {
        const value = parseCoordinate(raw);
        if (value === undefined || !isValidLon(value)) return true;
      }
    }
    for (const raw of [bounds.value.minLat, bounds.value.maxLat]) {
      if (raw.trim() !== '') {
        const value = parseCoordinate(raw);
        if (value === undefined || !isValidLat(value)) return true;
      }
    }
    return false;
  }
  return allRingEntries.value.some(entry => {
    if (entry.lon.trim() !== '') {
      const lon = parseCoordinate(entry.lon);
      if (lon === undefined || !isValidLon(lon)) return true;
    }
    if (entry.lat.trim() !== '') {
      const lat = parseCoordinate(entry.lat);
      if (lat === undefined || !isValidLat(lat)) return true;
    }
    return false;
  });
});

const validationError = computed(() => {
  if (props.mode === 'geojson') return geojsonError.value;
  if (submitError.value) return submitError.value;
  if (!hasInput.value) return '';
  if (hasInvalidField.value) return props.labels.invalidPolygon;
  if (props.mode === 'rectangle' && allFilled.value && !rectValidBounds.value) return props.labels.invalidPolygon;
  if (props.mode === 'polygon' && allFilled.value && !rawPolygons.value) return props.labels.invalidPolygon;
  return '';
});

const canSubmit = computed(() =>
  props.mode === 'rectangle' ? !!rectValidBounds.value
    : props.mode === 'geojson' ? !geojsonLoading.value && geojsonPolygons.value.length > 0
    : !!rawPolygons.value);

watch(canSubmit, value => { ready.value = value; }, { immediate: true });

function buildLayerFields(): Omit<GeometryLayer, 'id' | 'name'> | undefined {
  if (props.mode === 'rectangle') {
    if (!rectValidBounds.value) return undefined;
    return { geometry: formatRectDefinition(rectValidBounds.value) };
  }
  if (props.mode === 'geojson') {
    if (geojsonLoading.value || !geojsonPolygons.value.length) return undefined;
    if (geojsonSourceUrl.value) {
      return { geometry: formatGeoJsonUrlDefinition(geojsonSourceUrl.value) };
    }
    return {
      geometry: formatCustomGeometryDefinition(geojsonPolygons.value),
      ...(geojsonSelfIntersecting.value ? { geojsonNormalized: true } : {}),
    };
  }
  if (!rawPolygons.value) return undefined;
  // Store user-drawn parts/holes as authored so editing resumes from the exact inputs;
  // GeometryLibrary.load converts on demand to RFC+OGC (OpenLayers non-zero winding rule).
  const { polygons } = toRfcOgcPolygons(rawPolygons.value, 'nonzero');
  if (!polygons.length) {
    submitError.value = props.labels.invalidPolygon;
    return undefined;
  }
  return { geometry: formatCustomGeometryDefinition(rawPolygons.value) };
}

onMounted(() => {
  if (props.mode === 'geojson' && geojsonUrl.value) void loadGeoJsonUrl();
});

defineExpose({ closeInfoIfOpen, buildLayerFields });
</script>

<template>
  <div ref="root" class="custom-geometry-inputs">
    <div class="hint-row">
      <p class="hint">{{ hint }}</p>
      <button
        v-if="mode === 'polygon'"
        ref="infoButton"
        class="control-button panel-info"
        type="button"
        :aria-label="labels.polygonInfo"
        :title="labels.polygonInfo"
        :aria-expanded="infoOpen"
        :aria-controls="`${id}-info`"
        @click="infoOpen = !infoOpen"
      >
        <Info :size="16" aria-hidden="true" />
      </button>
    </div>
    <div v-if="mode === 'polygon' && infoOpen" :id="`${id}-info`" class="polygon-info-note" role="note">
      <button class="control-button close-button info-note-close" type="button" :title="labels.close" :aria-label="labels.close" @click="closeInfo">
        <X :size="16" aria-hidden="true" />
      </button>
      <p>{{ labels.polygonSemantics }}</p>
    </div>
    <div v-if="mode === 'rectangle'" class="bounds-grid" role="group" :aria-label="labels.rectangle">
      <label class="bound-field">
        <span>{{ labels.minLongitude }}</span>
        <input v-model="bounds.minLon" type="text" inputmode="decimal" data-bound="minLon" placeholder="−180…180" />
      </label>
      <label class="bound-field">
        <span>{{ labels.maxLongitude }}</span>
        <input v-model="bounds.maxLon" type="text" inputmode="decimal" data-bound="maxLon" placeholder="−180…180" />
      </label>
      <label class="bound-field">
        <span>{{ labels.minLatitude }}</span>
        <input v-model="bounds.minLat" type="text" inputmode="decimal" data-bound="minLat" placeholder="−90…90" />
      </label>
      <label class="bound-field">
        <span>{{ labels.maxLatitude }}</span>
        <input v-model="bounds.maxLat" type="text" inputmode="decimal" data-bound="maxLat" placeholder="−90…90" />
      </label>
    </div>
    <div v-else-if="mode === 'geojson'" class="geojson-inputs">
      <label class="geojson-field">
        <span>{{ labels.geojsonFile }}</span>
        <input type="file" accept=".geojson,.json,application/geo+json,application/json" data-geojson-file @change="onGeoJsonFile" />
      </label>
      <label class="geojson-field">
        <span>{{ labels.geojsonUrl }}</span>
        <span class="url-row">
          <input v-model="geojsonUrl" type="url" data-geojson-url placeholder="https://example.org/area.geojson" @keydown.enter.prevent="loadGeoJsonUrl" />
          <button class="secondary-action" type="button" data-geojson-load :disabled="geojsonLoading || !geojsonUrl.trim()" @click="loadGeoJsonUrl">{{ labels.loadUrl }}</button>
        </span>
      </label>
      <p v-if="geojsonLoading" class="status-text" role="status">{{ labels.loadingGeojson }}</p>
      <p v-else-if="geojsonPolygons.length" class="status-text" role="status">{{ formatLabel(labels.geojsonLoaded, { count: geojsonPolygons.length }) }}</p>
    </div>
    <div v-else class="polygon-vertices">
      <div class="parts-bar">
        <div class="part-tabs" role="tablist" :aria-label="labels.polygon">
          <div
            v-for="(part, partIndex) in parts"
            :key="partIndex"
            class="part-group-pill"
            :class="{ 'is-active': activeTarget.partIndex === partIndex && activeTarget.holeIndex === undefined }"
          >
            <span class="part-pill-head">
              <button
                type="button"
                role="tab"
                :aria-selected="activeTarget.partIndex === partIndex && activeTarget.holeIndex === undefined"
                :data-part-tab="partIndex"
                @click="selectTarget(partIndex)"
              >
                {{ formatLabel(labels.part, { index: partIndex + 1 }) }}
              </button>
              <button
                v-if="parts.length > 1"
                type="button"
                class="pill-remove"
                :data-remove-part="partIndex"
                :title="formatLabel(labels.removePart, { index: partIndex + 1 })"
                :aria-label="formatLabel(labels.removePart, { index: partIndex + 1 })"
                @click="removePart(partIndex)"
              >
                <X :size="13" aria-hidden="true" />
              </button>
            </span>
            <span
              v-for="(_, holeIndex) in part.holes"
              :key="`${partIndex}-hole-${holeIndex}`"
              class="hole-pill"
              :class="{ 'is-active': activeTarget.partIndex === partIndex && activeTarget.holeIndex === holeIndex }"
            >
              <button
                type="button"
                role="tab"
                :aria-selected="activeTarget.partIndex === partIndex && activeTarget.holeIndex === holeIndex"
                :data-hole-tab="`${partIndex}-${holeIndex}`"
                @click="selectTarget(partIndex, holeIndex)"
              >
                {{ formatLabel(labels.hole, { index: holeIndex + 1 }) }}
              </button>
              <button
                type="button"
                class="pill-remove"
                :data-remove-hole="`${partIndex}-${holeIndex}`"
                :title="formatLabel(labels.removeHole, { index: holeIndex + 1 })"
                :aria-label="formatLabel(labels.removeHole, { index: holeIndex + 1 })"
                @click="removeHole(partIndex, holeIndex)"
              >
                <X :size="12" aria-hidden="true" />
              </button>
            </span>
          </div>
        </div>
        <div class="part-actions">
          <button class="secondary-action add-part-button" type="button" @click="addPart">
            <Plus :size="14" aria-hidden="true" />{{ labels.addPart }}
          </button>
          <button class="secondary-action add-hole-button" type="button" :disabled="!canAddHole" @click="addHole">
            <Plus :size="14" aria-hidden="true" />{{ labels.addHole }}
          </button>
        </div>
      </div>
      <div class="vertex-list" role="group" :aria-label="labels.polygon">
        <div class="vertex-row vertex-header" aria-hidden="true">
          <span class="grid-header" />
          <span class="grid-header">{{ labels.longitude }}</span>
          <span class="grid-header">{{ labels.latitude }}</span>
          <span class="grid-header" />
        </div>
        <template v-for="(vertex, index) in activeVertices" :key="index">
          <button
            v-if="addButtonSlot === index"
            class="secondary-action add-corner-button"
            type="button"
            :data-add-slot="addButtonSlot"
            :title="labels.addCornerHint"
            @pointerdown.stop="startAddCornerDrag"
            @pointermove.stop="trackAddCornerDrag"
            @pointerup.stop="finishAddCornerDrag()"
            @pointercancel.stop="finishAddCornerDrag(true)"
            @click="onAddCornerClick"
          >
            <Plus :size="15" aria-hidden="true" />{{ labels.addCorner }}
          </button>
          <div
            class="vertex-row"
            :class="{
              'is-hovered': hoveredVertex === index,
              'is-map-hovered': mapHoveredRows.has(index),
              'is-insert-before': addDragSlot === index,
              'is-insert-after': addDragSlot === activeVertices.length && index === activeVertices.length - 1,
            }"
            :data-vertex-row="index"
            @pointerenter="hoveredVertex = index"
            @pointerleave="clearHoveredVertex(index)"
            @focusin="hoveredVertex = index"
            @focusout="clearHoveredVertex(index)"
          >
            <span class="corner-label">{{ formatLabel(labels.vertex, { index: index + 1 }) }}</span>
            <input
              :id="`${id}-vertex-${index}-lon`"
              :value="vertex.lon"
              type="text"
              inputmode="decimal"
              :data-vertex="`${index}-lon`"
              :aria-label="`${formatLabel(labels.vertex, { index: index + 1 })} ${labels.longitude}`"
              placeholder="−180…180"
              @input="onVertexInput(index, 'lon', $event)"
            />
            <input
              :id="`${id}-vertex-${index}-lat`"
              :value="vertex.lat"
              type="text"
              inputmode="decimal"
              :data-vertex="`${index}-lat`"
              :aria-label="`${formatLabel(labels.vertex, { index: index + 1 })} ${labels.latitude}`"
              placeholder="−90…90"
              @input="onVertexInput(index, 'lat', $event)"
            />
            <button
              v-if="activeVertices.length > 3"
              class="control-button remove-vertex"
              type="button"
              :data-remove-vertex="index"
              :title="formatLabel(labels.removeCorner, { index: index + 1 })"
              :aria-label="formatLabel(labels.removeCorner, { index: index + 1 })"
              @click="removeVertex(index)"
            >
              <X :size="15" aria-hidden="true" />
            </button>
            <span v-else aria-hidden="true" />
          </div>
        </template>
        <button
          v-if="addButtonSlot >= activeVertices.length"
          class="secondary-action add-corner-button"
          type="button"
          :data-add-slot="addButtonSlot"
          :title="labels.addCornerHint"
          @pointerdown.stop="startAddCornerDrag"
          @pointermove.stop="trackAddCornerDrag"
          @pointerup.stop="finishAddCornerDrag()"
          @pointercancel.stop="finishAddCornerDrag(true)"
          @click="onAddCornerClick"
        >
          <Plus :size="15" aria-hidden="true" />{{ labels.addCorner }}
        </button>
      </div>
    </div>
    <p v-if="validationError" class="validation-error" role="alert">{{ validationError }}</p>
  </div>
</template>

<style scoped>
.custom-geometry-inputs { display: grid; gap: 0.65rem; min-width: 0; }
.hint-row { display: flex; align-items: flex-start; justify-content: space-between; gap: 0.35rem; }
.hint { flex: 1; margin: 0; color: var(--text-muted); }
.panel-info { flex: none; width: 1.75rem; height: 1.75rem; margin: -0.2rem -0.2rem 0 0; color: var(--text-muted); }
.panel-info:hover, .panel-info[aria-expanded="true"] { color: var(--accent); }
.polygon-info-note { padding: 0.55rem 0.65rem; border: 1px solid var(--border); border-radius: 6px; background: var(--surface-raised); color: var(--text); font-size: 0.78rem; line-height: 1.45; }
.polygon-info-note p { margin: 0; }
.info-note-close { float: right; width: 1.75rem; height: 1.75rem; margin: -0.25rem -0.25rem 0 0.25rem; }
.bounds-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
.bound-field, .geojson-field { display: grid; gap: 0.25rem; font-weight: 600; }
.bound-field span, .geojson-field > span:first-child { font-size: 0.75rem; color: var(--text-muted); }
.geojson-inputs { display: grid; gap: 0.6rem; }
.url-row { display: grid; grid-template-columns: minmax(0, 1fr) auto; gap: 0.4rem; align-items: center; }
.geojson-field input[type="url"] { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.4rem 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
.geojson-field input[type="file"] { font: inherit; font-weight: 400; max-width: 100%; }
.status-text { margin: 0; color: var(--text-muted); }
.polygon-vertices { display: grid; gap: 0.5rem; }
.parts-bar { display: grid; gap: 0.4rem; }
.part-tabs { display: flex; flex-wrap: wrap; gap: 0.35rem; }
.part-group-pill { display: inline-flex; flex-wrap: wrap; align-items: center; gap: 0.25rem; padding: 0.2rem 0.35rem; border: 1px solid var(--border); border-radius: 999px; background: var(--surface-raised); }
.part-group-pill.is-active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, var(--surface-raised)); }
.part-pill-head { display: inline-flex; align-items: center; }
.part-pill-head > button { border: 0; background: transparent; color: var(--text); font: inherit; font-size: 0.78rem; font-weight: 700; padding: 0.15rem 0.35rem; cursor: pointer; }
.hole-pill { display: inline-flex; align-items: center; border: 1px dashed var(--border); border-radius: 999px; background: var(--surface); padding: 0 0.15rem; }
.hole-pill.is-active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 22%, var(--surface-raised)); }
.hole-pill > button { border: 0; background: transparent; color: var(--text); font: inherit; font-size: 0.7rem; font-weight: 600; padding: 0.1rem 0.3rem; cursor: pointer; }
.pill-remove { display: grid; place-items: center; padding: 0.1rem 0.2rem !important; border: 0; background: transparent; color: var(--text-muted); cursor: pointer; }
.pill-remove:hover { color: var(--text); }
.part-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }
.vertex-list { display: grid; gap: 0.25rem; }
.vertex-row { position: relative; display: grid; grid-template-columns: 4.5rem minmax(0, 1fr) minmax(0, 1fr) 1.75rem; gap: 0.3rem; align-items: center; padding: 0.15rem 0.2rem; border-radius: 4px; }
.vertex-row.is-hovered, .vertex-row.is-map-hovered { background: color-mix(in srgb, var(--accent) 18%, transparent); }
.vertex-row.is-map-hovered { outline: 1px solid var(--accent); }
.vertex-row.is-insert-before::before { content: ''; position: absolute; left: 0.2rem; right: 0.2rem; top: -2px; height: 2px; background: var(--accent); pointer-events: none; }
.vertex-row.is-insert-after::after { content: ''; position: absolute; left: 0.2rem; right: 0.2rem; bottom: -2px; height: 2px; background: var(--accent); pointer-events: none; }
.add-corner-button { cursor: grab; touch-action: none; }
.add-corner-button:active { cursor: grabbing; }
.grid-header { font-size: 0.75rem; font-weight: 700; color: var(--text-muted); }
.corner-label { font-weight: 600; white-space: nowrap; }
.bounds-grid input, .vertex-list input { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.4rem 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-variant-numeric: tabular-nums; }
.remove-vertex { width: 1.75rem; height: 1.75rem; }
.secondary-action { display: inline-flex; align-items: center; justify-content: center; gap: 0.3rem; justify-self: start; min-height: 2rem; padding: 0.25rem 0.6rem; border: 1px dashed var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; }
.secondary-action:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.secondary-action:disabled { opacity: 0.45; cursor: default; }
.validation-error { margin: 0; color: var(--warning-text, var(--text)); font-weight: 600; }
</style>

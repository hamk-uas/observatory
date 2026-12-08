<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { GripVertical, Plus, X } from '@lucide/vue';
import '../theme.css';
import './map-controls.css';
import { formatLabel, type AddLayerLabels } from '../labels';
import type { GeometryLayer } from '../viewer/layers';
import {
  appendPolygonPoint,
  emptyPolygonParts,
  emptyPolygonVertices,
  emptyRectangleBounds,
  finalizeCustomPolygons,
  formatCustomGeometryDefinition,
  formatGeoJsonUrlDefinition,
  formatPolygonDefinition,
  geoJsonDisplayName,
  isValidLat,
  isValidLon,
  multipolygonCoordinates,
  multipolygonPreview,
  parseCoordinate,
  parseGeoJsonPolygons,
  rectangleBoundsFromDrag,
  rectangleCoordinates,
  rectanglePreview,
  reorderVertices,
  type ActivePolygonTarget,
  type CornerInput,
  type CustomPolygonMode,
  type CustomPolygonPreview,
  type LonLat,
  type PolygonPartDraft,
  type PolygonRings,
  type RectangleBoundsInput,
} from '../viewer/custom-polygon';

const props = defineProps<{
  mode: CustomPolygonMode;
  labels: AddLayerLabels;
  drawnBounds?: readonly [number, number, number, number];
  drawnPoint?: { point: LonLat; seq: number };
  hoverPoint?: LonLat;
}>();

const emit = defineEmits<{
  add: [layer: Omit<GeometryLayer, 'id'>];
  close: [];
  preview: [preview: CustomPolygonPreview];
}>();

const id = useId();
const panel = ref<HTMLElement>();
const bounds = ref<RectangleBoundsInput>(emptyRectangleBounds());
const parts = ref<PolygonPartDraft[]>(emptyPolygonParts());
const activeTarget = ref<ActivePolygonTarget>({ partIndex: 0 });
const hoveredVertex = ref<number>();
const submitError = ref('');
const geojsonUrl = ref('');
const geojsonSourceUrl = ref<string>();
const geojsonPolygons = ref<PolygonRings[]>([]);
const geojsonLoading = ref(false);
const geojsonError = ref('');
const defaultName = computed(() =>
  props.mode === 'rectangle' ? props.labels.rectangleName
    : props.mode === 'geojson' ? props.labels.geojsonName : props.labels.polygonName);
const name = ref(defaultName.value);
const nameEdited = ref(false);

watch(defaultName, value => {
  if (!nameEdited.value) name.value = value;
});

async function onGeoJsonFile(event: Event) {
  const file = (event.target as HTMLInputElement).files?.[0];
  if (!file) return;
  geojsonError.value = '';
  geojsonSourceUrl.value = undefined;
  geojsonPolygons.value = [];
  geojsonLoading.value = true;
  try {
    const data: unknown = JSON.parse(await file.text());
    const polygons = parseGeoJsonPolygons(data);
    if (!polygons.length) throw new Error(props.labels.invalidGeojson);
    geojsonPolygons.value = polygons;
    if (!nameEdited.value) {
      const derived = geoJsonDisplayName(file.name);
      if (derived) name.value = derived;
    }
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
    const polygons = parseGeoJsonPolygons(data);
    if (!polygons.length) throw new Error(props.labels.invalidGeojson);
    geojsonPolygons.value = polygons;
    geojsonSourceUrl.value = href;
    if (!nameEdited.value) {
      const derived = geoJsonDisplayName(href);
      if (derived) name.value = derived;
    }
  } catch (error) {
    geojsonError.value = error instanceof Error ? error.message : String(error);
  } finally {
    geojsonLoading.value = false;
  }
}

watch(() => props.drawnBounds, value => {
  if (props.mode === 'rectangle' && value) bounds.value = rectangleBoundsFromDrag(value);
});

watch(() => props.drawnPoint, entry => {
  if (props.mode === 'polygon' && entry) {
    setActiveVertices(appendPolygonPoint(activeVertices.value, entry.point));
  }
});

const title = computed(() =>
  props.mode === 'rectangle' ? props.labels.rectangleTitle
    : props.mode === 'geojson' ? props.labels.geojsonTitle : props.labels.polygonTitle);
const hint = computed(() =>
  props.mode === 'rectangle' ? props.labels.rectangleHint
    : props.mode === 'geojson' ? props.labels.geojsonHint : props.labels.polygonHint);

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

function selectTarget(partIndex: number, holeIndex?: number) {
  hoveredVertex.value = undefined;
  finishDrag(true);
  activeTarget.value = holeIndex === undefined ? { partIndex } : { partIndex, holeIndex };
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

function addVertex() {
  setActiveVertices([...activeVertices.value, { lon: '', lat: '' }]);
}

function clearHoveredVertex(index: number) {
  if (hoveredVertex.value === index) hoveredVertex.value = undefined;
}

function removeVertex(index: number) {
  if (activeVertices.value.length <= 3) return;
  if (hoveredVertex.value === index) hoveredVertex.value = undefined;
  else if (hoveredVertex.value !== undefined && hoveredVertex.value > index) hoveredVertex.value -= 1;
  setActiveVertices(activeVertices.value.filter((_, at) => at !== index));
}

// Drag-to-reorder corners in the active ring (same pointer-capture pattern as ViewerLayers).
const movingVertex = ref<number>();
const targetVertex = ref<number>();
const targetAfter = computed(() =>
  movingVertex.value !== undefined && targetVertex.value !== undefined && movingVertex.value < targetVertex.value);
let dragOrigin: { pointer: number; x: number; y: number; element: HTMLElement } | undefined;

function startDrag(index: number, event: PointerEvent) {
  if (event.button !== 0 || (event.target as Element).closest('input, button.remove-vertex')) return;
  movingVertex.value = index;
  targetVertex.value = index;
  dragOrigin = { pointer: event.pointerId, x: event.clientX, y: event.clientY, element: event.currentTarget as HTMLElement };
  dragOrigin.element.setPointerCapture?.(event.pointerId);
}

function trackDrag(event: PointerEvent) {
  if (!dragOrigin || event.pointerId !== dragOrigin.pointer || Math.hypot(event.clientX - dragOrigin.x, event.clientY - dragOrigin.y) < 4) return;
  const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-vertex-row]');
  if (row && dragOrigin.element.parentElement?.contains(row)) {
    const index = Number(row.dataset.vertexRow);
    if (Number.isInteger(index)) targetVertex.value = index;
  }
}

function finishDrag(cancel = false) {
  if (!cancel && movingVertex.value !== undefined && targetVertex.value !== undefined && movingVertex.value !== targetVertex.value) {
    setActiveVertices(reorderVertices(activeVertices.value, movingVertex.value, targetVertex.value));
    hoveredVertex.value = targetVertex.value;
  }
  movingVertex.value = undefined;
  targetVertex.value = undefined;
  dragOrigin = undefined;
}

function onVertexKeydown(index: number, event: KeyboardEvent) {
  if (event.key === 'Escape' && movingVertex.value !== undefined) {
    event.stopPropagation();
    finishDrag(true);
    return;
  }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  const next = index + (event.key === 'ArrowUp' ? -1 : 1);
  if (next < 0 || next >= activeVertices.value.length) return;
  event.preventDefault();
  setActiveVertices(reorderVertices(activeVertices.value, index, next));
  hoveredVertex.value = next;
}

const preview = computed<CustomPolygonPreview>(() => props.mode === 'rectangle'
  ? rectanglePreview(bounds.value)
  : props.mode === 'geojson'
    ? { mode: 'geojson', points: [], ...(geojsonPolygons.value.length ? { polygons: geojsonPolygons.value } : {}) }
    : multipolygonPreview(parts.value, activeTarget.value, hoveredVertex.value, props.hoverPoint));
watch(preview, value => emit('preview', value), { immediate: true });

const rectCoords = computed(() => props.mode === 'rectangle' ? rectangleCoordinates(bounds.value) : undefined);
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
  if (props.mode === 'rectangle' && allFilled.value && !rectCoords.value) return props.labels.invalidPolygon;
  if (props.mode === 'polygon' && allFilled.value && !rawPolygons.value) return props.labels.invalidPolygon;
  return '';
});

const canAdd = computed(() => !!name.value.trim() && (
  props.mode === 'rectangle' ? !!rectCoords.value
    : props.mode === 'geojson' ? !geojsonLoading.value && geojsonPolygons.value.length > 0
    : !!rawPolygons.value
));

function submit() {
  if (!canAdd.value) return;
  if (props.mode === 'rectangle') {
    if (!rectCoords.value) return;
    emit('add', { geometry: formatPolygonDefinition(rectCoords.value), name: name.value.trim() });
    return;
  }
  if (props.mode === 'geojson') {
    const geometry = geojsonSourceUrl.value
      ? formatGeoJsonUrlDefinition(geojsonSourceUrl.value)
      : formatCustomGeometryDefinition(geojsonPolygons.value);
    emit('add', { geometry, name: name.value.trim() });
    return;
  }
  const normalized = finalizeCustomPolygons(parts.value);
  if (!normalized) {
    submitError.value = props.labels.invalidPolygon;
    return;
  }
  emit('add', { geometry: formatCustomGeometryDefinition(normalized), name: name.value.trim() });
}

onMounted(() => panel.value?.focus({ preventScroll: true }));
</script>

<template>
  <section
    ref="panel"
    class="custom-polygon-dialog map-floating-panel map-control-surface"
    role="dialog"
    :aria-labelledby="`${id}-title`"
    tabindex="-1"
    data-selector-escape
    data-overlay-drag-ignore
    @keydown.esc.stop.prevent="emit('close')"
  >
    <header>
      <h2 :id="`${id}-title`">{{ title }}</h2>
      <button class="control-button close-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="emit('close')">
        <X :size="18" aria-hidden="true" />
      </button>
    </header>
    <p class="hint">{{ hint }}</p>
    <form @submit.prevent="submit">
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
            <template v-for="(part, partIndex) in parts" :key="partIndex">
              <span class="part-pill" :class="{ 'is-active': activeTarget.partIndex === partIndex && activeTarget.holeIndex === undefined }">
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
                class="part-pill is-hole"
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
                  <X :size="13" aria-hidden="true" />
                </button>
              </span>
            </template>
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
            <span class="grid-header" />
            <span class="grid-header">{{ labels.longitude }}</span>
            <span class="grid-header">{{ labels.latitude }}</span>
            <span class="grid-header" />
          </div>
          <div
            v-for="(vertex, index) in activeVertices"
            :key="index"
            class="vertex-row"
            :class="{
              'is-hovered': hoveredVertex === index,
              'is-dragging': movingVertex === index,
              'is-target': movingVertex !== undefined && targetVertex === index && movingVertex !== index,
              'is-target-after': targetVertex === index && targetAfter,
            }"
            :data-vertex-row="index"
            @pointerenter="hoveredVertex = index"
            @pointerleave="clearHoveredVertex(index)"
            @focusin="hoveredVertex = index"
            @focusout="clearHoveredVertex(index)"
            @pointerdown.stop="startDrag(index, $event)"
            @pointermove.stop="trackDrag"
            @pointerup.stop="finishDrag()"
            @pointercancel.stop="finishDrag(true)"
          >
            <button
              class="drag-handle"
              type="button"
              :data-drag-vertex="index"
              :title="formatLabel(labels.reorderCorner, { index: index + 1 })"
              :aria-label="formatLabel(labels.reorderCorner, { index: index + 1 })"
              @keydown="onVertexKeydown(index, $event)"
            >
              <GripVertical :size="14" aria-hidden="true" />
            </button>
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
        </div>
        <button class="secondary-action add-corner-button" type="button" @click="addVertex">
          <Plus :size="15" aria-hidden="true" />{{ labels.addCorner }}
        </button>
      </div>
      <p v-if="validationError" class="validation-error" role="alert">{{ validationError }}</p>
      <label class="name">
        {{ labels.name }}
        <input v-model="name" type="text" required @input="nameEdited = true" />
      </label>
      <div class="actions">
        <button class="cancel-button" type="button" @click="emit('close')">{{ labels.cancel }}</button>
        <button class="add-button" type="submit" :disabled="!canAdd"><Plus :size="16" aria-hidden="true" />{{ labels.add }}</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.custom-polygon-dialog { --control-active: var(--accent); left: auto; right: 0; width: min(22rem, calc(100vw - 1rem)); padding: 0.75rem; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-glass)); cursor: auto; user-select: text; touch-action: auto; }
:global(.overlay-left) .custom-polygon-dialog { left: 0; right: auto; }
.custom-polygon-dialog:focus { outline: none; }
header { display: flex; align-items: center; gap: 0.5rem; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
.panel-close { width: 2rem; height: 2rem; margin: -0.25rem -0.25rem 0 0; }
.hint { margin: 0.5rem 0 0; color: var(--text-muted); }
form { display: grid; gap: 0.75rem; margin-top: 0.75rem; }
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
.part-tabs { display: flex; flex-wrap: wrap; gap: 0.3rem; }
.part-pill { display: inline-flex; align-items: center; border: 1px solid var(--border); border-radius: 999px; background: var(--surface-raised); overflow: hidden; }
.part-pill.is-hole { border-style: dashed; }
.part-pill.is-active { border-color: var(--accent); background: color-mix(in srgb, var(--accent) 18%, var(--surface-raised)); }
.part-pill > button { border: 0; background: transparent; color: var(--text); font: inherit; font-size: 0.75rem; font-weight: 600; padding: 0.2rem 0.55rem; cursor: pointer; }
.part-pill .pill-remove { display: grid; place-items: center; padding: 0.2rem 0.35rem 0.2rem 0.1rem; color: var(--text-muted); }
.part-pill .pill-remove:hover { color: var(--text); }
.part-actions { display: flex; flex-wrap: wrap; gap: 0.4rem; }
.vertex-list { display: grid; gap: 0.25rem; max-height: 14rem; overflow-y: auto; }
.vertex-row { position: relative; display: grid; grid-template-columns: 1.25rem 4.25rem minmax(0, 1fr) minmax(0, 1fr) 1.75rem; gap: 0.3rem; align-items: center; padding: 0.15rem 0.2rem; border-radius: 4px; }
.vertex-row.is-hovered { background: color-mix(in srgb, var(--accent) 16%, transparent); }
.vertex-row.is-dragging { opacity: 0.55; }
.vertex-row.is-target::before { content: ''; position: absolute; left: 0.2rem; right: 0.2rem; top: -2px; height: 2px; background: var(--accent); pointer-events: none; }
.vertex-row.is-target.is-target-after::before { top: auto; bottom: -2px; }
.drag-handle { display: grid; place-items: center; width: 1.25rem; height: 1.75rem; padding: 0; border: 0; border-radius: 3px; background: transparent; color: var(--text-muted); cursor: grab; touch-action: none; }
.drag-handle:active { cursor: grabbing; }
.drag-handle:hover { color: var(--text); }
.grid-header { font-size: 0.75rem; font-weight: 700; color: var(--text-muted); }
.corner-label { font-weight: 600; white-space: nowrap; }
.bounds-grid input, .vertex-list input, .name input { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.4rem 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-variant-numeric: tabular-nums; }
.remove-vertex { width: 1.75rem; height: 1.75rem; }
.secondary-action { display: inline-flex; align-items: center; justify-content: center; gap: 0.3rem; justify-self: start; min-height: 2rem; padding: 0.25rem 0.6rem; border: 1px dashed var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.75rem; font-weight: 600; cursor: pointer; }
.secondary-action:hover:not(:disabled) { border-color: var(--accent); color: var(--accent); }
.secondary-action:disabled { opacity: 0.45; cursor: default; }
.validation-error { margin: 0; color: var(--warning-text, var(--text)); font-weight: 600; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input { font-weight: 400; font-variant-numeric: normal; }
.actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
.cancel-button { min-height: 2.25rem; padding: 0.4rem 0.75rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 600; cursor: pointer; }
.add-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem; min-height: 2.25rem; padding: 0.4rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.add-button:disabled { opacity: 0.45; cursor: default; }
</style>

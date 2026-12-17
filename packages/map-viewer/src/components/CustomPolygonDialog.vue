<script setup lang="ts">
import { computed, onMounted, ref, useId, watch } from 'vue';
import { Check, Plus, X } from '@lucide/vue';
import '../theme.css';
import './map-controls.css';
import type { AddLayerLabels } from '../labels';
import type { GeometryLayer } from '../viewer/layers';
import type { CustomPolygonMode, CustomPolygonPreview, LonLat, MapHoverTarget } from '../viewer/custom-polygon';
import CustomGeometryInputs from './CustomGeometryInputs.vue';

const props = defineProps<{
  mode: CustomPolygonMode;
  initialLayer?: GeometryLayer;
  labels: AddLayerLabels;
  drawnBounds?: readonly [number, number, number, number];
  drawnPoint?: { point: LonLat; seq: number };
  movedPoint?: { index: number; point: LonLat; seq: number };
  clickedEdge?: { edgeIndex: number; seq: number };
  hoverPoint?: LonLat;
  mapHoverTarget?: MapHoverTarget;
}>();

const emit = defineEmits<{
  add: [layer: Omit<GeometryLayer, 'id'>];
  close: [];
  preview: [preview: CustomPolygonPreview];
}>();

const id = useId();
const panel = ref<HTMLElement>();
const geometryInputs = ref<InstanceType<typeof CustomGeometryInputs>>();
const geometryReady = ref(false);

function onDialogEscape() {
  if (geometryInputs.value?.closeInfoIfOpen()) return;
  emit('close');
}

const isEditing = computed(() => !!props.initialLayer);
const defaultName = computed(() =>
  props.mode === 'rectangle' ? props.labels.rectangleName
    : props.mode === 'geojson' ? props.labels.geojsonName : props.labels.polygonName);
const name = ref(props.initialLayer?.name ?? defaultName.value);
const nameEdited = ref(!!props.initialLayer?.name);

watch(defaultName, value => {
  if (!nameEdited.value) name.value = value;
});

function onDerivedName(derived: string | undefined) {
  if (!nameEdited.value && derived) name.value = derived;
}

const title = computed(() => {
  if (isEditing.value) {
    return props.mode === 'rectangle' ? props.labels.editRectangleTitle
      : props.mode === 'geojson' ? props.labels.editGeojsonTitle : props.labels.editPolygonTitle;
  }
  return props.mode === 'rectangle' ? props.labels.rectangleTitle
    : props.mode === 'geojson' ? props.labels.geojsonTitle : props.labels.polygonTitle;
});

const canAdd = computed(() => !!name.value.trim() && geometryReady.value);

function submit() {
  if (!canAdd.value) return;
  const fields = geometryInputs.value?.buildLayerFields();
  if (!fields) return;
  emit('add', { ...fields, name: name.value.trim() });
}

onMounted(() => {
  panel.value?.focus({ preventScroll: true });
});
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
    @keydown.esc.stop.prevent="onDialogEscape"
  >
    <header>
      <h2 :id="`${id}-title`">{{ title }}</h2>
      <button class="control-button close-button panel-close" type="button" :title="labels.close" :aria-label="labels.close" @click="emit('close')">
        <X :size="18" aria-hidden="true" />
      </button>
    </header>
    <form @submit.prevent="submit">
      <CustomGeometryInputs
        ref="geometryInputs"
        v-model:ready="geometryReady"
        :mode="mode"
        :initial-geometry="initialLayer?.geometry"
        :labels="labels"
        :drawn-bounds="drawnBounds"
        :drawn-point="drawnPoint"
        :moved-point="movedPoint"
        :clicked-edge="clickedEdge"
        :hover-point="hoverPoint"
        :map-hover-target="mapHoverTarget"
        @preview="emit('preview', $event)"
        @derived-name="onDerivedName"
      />
      <label class="name">
        {{ labels.name }}
        <input v-model="name" type="text" required @input="nameEdited = true" />
      </label>
      <div class="actions">
        <button class="cancel-button" type="button" @click="emit('close')">{{ labels.cancel }}</button>
        <button class="add-button" type="submit" :disabled="!canAdd"><Check v-if="isEditing" :size="16" aria-hidden="true" /><Plus v-else :size="16" aria-hidden="true" />{{ isEditing ? labels.saveChanges : labels.add }}</button>
      </div>
    </form>
  </section>
</template>

<style scoped>
.custom-polygon-dialog { --control-active: var(--accent); left: auto; right: 0; width: min(22rem, calc(100vw - 1rem)); max-height: var(--map-floating-max-height, calc(100svh - 4.5rem)); overflow-y: auto; overscroll-behavior: contain; scrollbar-width: thin; padding: 0.75rem; color: var(--text); font-size: 0.8125rem; line-height: 1.4; background: color-mix(in srgb, var(--accent) 14%, var(--surface-glass)); cursor: auto; user-select: text; touch-action: auto; }
:global(.overlay-left) .custom-polygon-dialog { left: 0; right: auto; }
.custom-polygon-dialog:focus { outline: none; }
header { display: flex; align-items: center; gap: 0.25rem; }
h2 { flex: 1; margin: 0; font-size: 0.95rem; color: var(--heading); }
.panel-close { width: 2rem; height: 2rem; margin: -0.25rem -0.25rem 0 0; }
form { display: grid; gap: 0.75rem; margin-top: 0.5rem; }
.name { display: grid; gap: 0.3rem; font-weight: 600; }
.name input { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.4rem 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 400; }
.actions { display: flex; justify-content: flex-end; gap: 0.5rem; }
.cancel-button { min-height: 2.25rem; padding: 0.4rem 0.75rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-weight: 600; cursor: pointer; }
.add-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.35rem; min-height: 2.25rem; padding: 0.4rem 0.9rem; border: 0; border-radius: 4px; background: var(--accent); color: var(--surface-raised); font: inherit; font-weight: 700; cursor: pointer; }
.add-button:disabled { opacity: 0.45; cursor: default; }
</style>

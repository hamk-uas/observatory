<script setup lang="ts">
import { computed, onBeforeUnmount, ref } from 'vue';
import { ChartNoAxesColumnIncreasing, Map as MapIcon, X } from '@lucide/vue';
import MapSelector from './MapSelector.vue';
import { groupLayerRows, reorderLayerRows, type LayerRow, type ViewerLayer } from '../viewer/layers';
import { layerColor } from '../viewer/series-data';
import { formatNumber } from '../number-format';

const props = withDefaults(defineProps<{ layers: readonly ViewerLayer[]; rasters?: readonly string[]; pending?: readonly string[]; colors?: Record<string, number>; hidden?: readonly string[]; sources: readonly { id: string; title: string }[]; label: string; removeLabel: string }>(), { hidden: () => [], rasters: () => [], pending: () => [] });
const emit = defineEmits<{ 'update:layers': [layers: ViewerLayer[]]; 'update:hidden': [ids: string[]] }>();
const expanded = ref(window.matchMedia('(min-width: 56.501rem)').matches);
const moving = ref<string>();
const target = ref<string>();
const rows = computed(() => groupLayerRows(props.layers, new Set(props.rasters)));
const targetAfter = computed(() => moving.value !== undefined && target.value !== undefined
  && rows.value.findIndex(row => row.id === moving.value) < rows.value.findIndex(row => row.id === target.value));
const sourceTitle = (row: LayerRow) => props.sources.find(source => source.id === row.featureId)?.title ?? row.featureId;
const theme = window.matchMedia('(prefers-color-scheme: dark)');
const dark = ref(theme.matches);
const onTheme = () => { dark.value = theme.matches; };
theme.addEventListener('change', onTheme);
onBeforeUnmount(() => theme.removeEventListener('change', onTheme));
const rowColor = (row: LayerRow) => layerColor(row.raster ? row.id : row.featureId, dark.value, props.colors);
const names = (row: LayerRow) => row.layers.map(layer => layer.variable).join(', ');
const shown = (row: LayerRow) => row.layers.filter(layer => !props.hidden.includes(layer.id));
let origin: { pointer: number; x: number; y: number; element: HTMLElement } | undefined;
function start(row: LayerRow, event: PointerEvent) {
  if (event.button !== 0 || (event.target as Element).closest('button, input')) return;
  moving.value = row.id;
  target.value = row.id;
  origin = { pointer: event.pointerId, x: event.clientX, y: event.clientY, element: event.currentTarget as HTMLElement };
  origin.element.setPointerCapture?.(event.pointerId);
  origin.element.focus({ preventScroll: true });
}
function track(event: PointerEvent) {
  if (!origin || event.pointerId !== origin.pointer || Math.hypot(event.clientX - origin.x, event.clientY - origin.y) < 4) return;
  const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-layer-id]');
  if (row && origin.element.parentElement?.contains(row)) target.value = row.dataset.layerId;
}
function finish(cancel = false) {
  if (!cancel && moving.value && target.value && moving.value !== target.value) emit('update:layers', reorderLayerRows(rows.value, moving.value, target.value));
  moving.value = undefined; target.value = undefined; origin = undefined;
}
function key(row: LayerRow, event: KeyboardEvent) {
  if (event.key === 'Escape') { finish(true); return; }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const index = rows.value.findIndex(candidate => candidate.id === row.id);
  const neighbor = rows.value[index + (event.key === 'ArrowUp' ? -1 : 1)];
  if (neighbor) emit('update:layers', reorderLayerRows(rows.value, row.id, neighbor.id));
}
function toggle(row: LayerRow, visible: boolean) {
  const ids = row.layers.map(layer => layer.id);
  emit('update:hidden', visible ? props.hidden.filter(id => !ids.includes(id)) : [...props.hidden, ...ids.filter(id => !props.hidden.includes(id))]);
}
function remove(row: LayerRow) {
  const ids = row.layers.map(layer => layer.id);
  emit('update:layers', props.layers.filter(layer => !ids.includes(layer.id)));
}
</script>

<template>
  <MapSelector v-model:expanded="expanded" class="viewer-layers" :label="label" :value="formatNumber(rows.length)" :aria-label="label" @update:expanded="finish(true)">
    <ol>
      <li v-for="row in rows" :key="row.id" :data-layer-id="row.id" data-overlay-drag-ignore tabindex="0" :aria-label="`${sourceTitle(row)}: ${names(row)}`"
        :class="{ 'is-dragging': moving === row.id, 'is-target': moving && target === row.id && moving !== row.id, 'is-target-after': target === row.id && targetAfter }"
        @pointerdown.stop="start(row, $event)" @pointermove.stop="track" @pointerup.stop="finish()" @pointercancel.stop="finish(true)" @keydown.stop="key(row, $event)">
        <input class="layer-visibility" type="checkbox" :checked="shown(row).length === row.layers.length" :indeterminate="shown(row).length > 0 && shown(row).length < row.layers.length" :aria-label="`${sourceTitle(row)}: ${names(row)}`" :title="`${shown(row).length ? 'Hide' : 'Show'} ${names(row)}`" @change="toggle(row, ($event.target as HTMLInputElement).checked)" />
        <span class="layer-name">
          <span class="layer-title">
            <span v-if="row.layers.every(layer => pending.includes(layer.id))" class="layer-icon" aria-hidden="true" />
            <component :is="row.raster ? MapIcon : ChartNoAxesColumnIncreasing" v-else class="layer-icon" :class="row.raster ? 'layer-icon-raster' : 'layer-icon-chart'" :size="16" :style="{ color: rowColor(row) }" aria-hidden="true" />
            <strong>{{ sourceTitle(row) }}</strong>
          </span>
          <small v-for="layer in row.layers" :key="layer.id" class="layer-variable" :class="{ 'is-hidden': hidden.includes(layer.id) }">{{ layer.variable }}</small>
        </span>
        <button class="control-button remove-layer" type="button" :title="`${removeLabel} ${names(row)}`" :aria-label="`${removeLabel} ${names(row)}`" @click="remove(row)"><X :size="16" /></button>
      </li>
    </ol>
  </MapSelector>
</template>
<style scoped>
.viewer-layers { box-sizing: border-box; max-width: 100%; }
.viewer-layers.is-expanded { width: max-content; }
ol { margin: 0; padding: 0; list-style: none; max-height: min(24rem, 50svh); overflow: auto; }
li { display: flex; align-items: center; gap: 0.5rem; padding: 0.5rem 0.25rem; cursor: grab; touch-action: none; user-select: none; }
li:focus-visible { outline-offset: -2px; }
.is-dragging { opacity: 0.5; cursor: grabbing; }
.is-target { box-shadow: inset 0 2px var(--control-active); }
.is-target.is-target-after { box-shadow: inset 0 -2px var(--control-active); }
.layer-visibility { flex: none; width: 1.1rem; height: 1.1rem; margin: 0; accent-color: var(--control-active); cursor: pointer; }
.layer-title { display: flex; align-items: center; gap: 0.4rem; }
.layer-variable { padding-inline-start: 1.4rem; }
.layer-variable.is-hidden, li:has(.layer-visibility:not(:checked):not(:indeterminate)) :is(.layer-title, .layer-variable) { opacity: 0.55; }
.layer-icon { flex: none; }
span.layer-icon { width: 16px; height: 16px; }
.layer-name { display: grid; gap: 0.15rem; flex: 1; min-width: 0; overflow-wrap: anywhere; }
strong { font-size: 0.8125rem; }
small { font-size: 0.75rem; }
.remove-layer { flex: none; width: 2rem; height: 2rem; }
</style>
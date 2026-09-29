<script setup lang="ts">
import { computed, ref } from 'vue';
import { X } from '@lucide/vue';
import MapSelector from './MapSelector.vue';
import { reorderLayers, type ViewerLayer } from '../viewer/layers';
import { layerColor } from '../viewer/series-data';
import { formatNumber } from '../number-format';

const props = withDefaults(defineProps<{ layers: readonly ViewerLayer[]; hidden?: readonly string[]; sources: readonly { id: string; title: string }[]; label: string; removeLabel: string }>(), { hidden: () => [] });
const emit = defineEmits<{ 'update:layers': [layers: ViewerLayer[]]; 'update:hidden': [ids: string[]] }>();
const expanded = ref(window.matchMedia('(min-width: 56.501rem)').matches);
const moving = ref<string>();
const target = ref<string>();
const targetAfter = computed(() => moving.value !== undefined && target.value !== undefined
  && props.layers.findIndex(layer => layer.id === moving.value) < props.layers.findIndex(layer => layer.id === target.value));
let origin: { pointer: number; x: number; y: number; element: HTMLElement } | undefined;
function start(layer: ViewerLayer, event: PointerEvent) {
  if (event.button !== 0 || (event.target as Element).closest('button, input')) return;
  moving.value = layer.id;
  target.value = layer.id;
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
  if (!cancel && moving.value && target.value && moving.value !== target.value) emit('update:layers', reorderLayers(props.layers, moving.value, target.value));
  moving.value = undefined; target.value = undefined; origin = undefined;
}
function key(layer: ViewerLayer, event: KeyboardEvent) {
  if (event.key === 'Escape') { finish(true); return; }
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
  event.preventDefault();
  const index = props.layers.findIndex(candidate => candidate.id === layer.id);
  const neighbor = props.layers[index + (event.key === 'ArrowUp' ? -1 : 1)];
  if (neighbor) emit('update:layers', reorderLayers(props.layers, layer.id, neighbor.id));
}
</script>

<template>
  <MapSelector v-model:expanded="expanded" class="viewer-layers" :label="label" :value="formatNumber(layers.length)" :aria-label="label" @update:expanded="finish(true)">
    <ol>
      <li v-for="layer in layers" :key="layer.id" :data-layer-id="layer.id" data-overlay-drag-ignore tabindex="0" :aria-label="`${sources.find(source => source.id === layer.featureId)?.title ?? layer.featureId}: ${layer.variable}`"
        :class="{ 'is-dragging': moving === layer.id, 'is-target': moving && target === layer.id && moving !== layer.id, 'is-target-after': target === layer.id && targetAfter }"
        @pointerdown.stop="start(layer, $event)" @pointermove.stop="track" @pointerup.stop="finish()" @pointercancel.stop="finish(true)" @keydown.stop="key(layer, $event)">
        <input class="layer-visibility" type="checkbox" :checked="!hidden.includes(layer.id)" :aria-label="`${sources.find(source => source.id === layer.featureId)?.title ?? layer.featureId}: ${layer.variable}`" :title="`${hidden.includes(layer.id) ? 'Show' : 'Hide'} ${layer.variable}`" @change="emit('update:hidden', ($event.target as HTMLInputElement).checked ? hidden.filter(id => id !== layer.id) : [...hidden, layer.id])" />
        <span class="layer-swatch" :style="{ background: layerColor(layer.id) }" />
        <span class="layer-name"><strong>{{ layer.variable }}</strong><small>{{ sources.find(source => source.id === layer.featureId)?.title ?? layer.featureId }}</small></span>
        <button class="control-button remove-layer" type="button" :title="`${removeLabel} ${layer.variable}`" :aria-label="`${removeLabel} ${layer.variable}`" @click="emit('update:layers', layers.filter(candidate => candidate.id !== layer.id))"><X :size="16" /></button>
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
.layer-swatch { width: 0.6rem; height: 0.6rem; flex: none; }
.layer-visibility { flex: none; width: 1.1rem; height: 1.1rem; margin: 0; accent-color: var(--control-active); cursor: pointer; }
li:has(.layer-visibility:not(:checked)) .layer-name, li:has(.layer-visibility:not(:checked)) .layer-swatch { opacity: 0.55; }
.layer-name { display: grid; gap: 0.15rem; flex: 1; min-width: 0; overflow-wrap: anywhere; }
strong { font-size: 0.8125rem; }
small { font-size: 0.75rem; }
.remove-layer { flex: none; width: 2rem; height: 2rem; }
</style>
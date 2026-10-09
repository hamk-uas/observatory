<script setup lang="ts">
import { useId } from 'vue';
import { messages } from '../i18n';
import './map-controls.css';

export type CarbonMethod = keyof typeof messages.methods;
const selectedMethod = defineModel<CarbonMethod>({ required: true });
withDefaults(defineProps<{ showLegend?: boolean; methods?: CarbonMethod[] }>(), {
  showLegend: true,
  methods: () => ['inverse-modeling', 'ai', 'upscaling'],
});
const groupName = useId();
</script>

<template>
  <fieldset class="method-selector map-control" :aria-label="messages.methodLabel" @keydown.stop>
    <legend v-if="showLegend">{{ messages.methodLabel }}</legend>
    <div class="method-options">
      <label v-for="method in methods" :key="method" class="method-option">
        <input v-model="selectedMethod" class="map-radio" type="radio" :name="groupName" :value="method" />
        <span>{{ messages.methods[method] }}</span>
      </label>
    </div>
  </fieldset>
</template>

<style scoped>
.method-selector { width: fit-content; max-width: 100%; min-width: 0; margin: 0; padding: 0; border: 0; background: transparent; }
.method-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.5rem; }
/* Comparing methods is the point of the thematic pages, so the methods are prominent chips over a dark glass surface; the
   selected one is filled with the accent colour (its radio dot stays, so the choice does not rely on colour alone). The corner
   radius is half a single-line chip's height: one-line chips are pills, wrapped ones rounded rectangles. */
.method-option { position: relative; display: flex; align-items: center; gap: 0.5rem; min-height: 2.5rem; padding: 0.25rem 0.9rem 0.25rem 0.65rem; box-sizing: border-box;
  border: 1.5px solid rgb(255 255 255 / 45%); border-radius: 1.25rem; background: rgb(2 6 21 / 62%); -webkit-backdrop-filter: blur(8px); backdrop-filter: blur(8px);
  box-shadow: 0 2px 8px rgb(0 0 0 / 35%); font-size: 0.9375rem; font-weight: 600; text-shadow: none; cursor: pointer; transition: border-color 120ms, background-color 120ms; }
.method-option input { flex: 0 0 auto; }
.method-option span { overflow-wrap: anywhere; }
.method-option:hover { border-color: var(--control-active); }
.method-option:has(input:checked) { border-color: var(--control-active); background: var(--control-active); color: #0c2414; }
.method-option:has(input:checked) .map-radio { accent-color: #0c2414; }
.method-option:has(input:focus-visible) { outline: 2px solid var(--control-active); outline-offset: 2px; }
.method-option input:focus-visible { outline: none; }

/* On narrow screens chips flow and size to their names, so long names are not squeezed into equal columns and wrapped. */
@media (max-width: 40rem) {
  .method-options { display: flex; flex-wrap: wrap; gap: 0.4rem; }
  .method-option { padding: 0.25rem 0.75rem 0.25rem 0.55rem; gap: 0.4rem; font-size: 0.875rem; }
}
</style>
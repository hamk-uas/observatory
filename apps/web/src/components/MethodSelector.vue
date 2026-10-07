<script setup lang="ts">
import { useId } from 'vue';
import { messages } from '../i18n';
import './map-controls.css';

export type CarbonMethod = keyof typeof messages.methods;
const selectedMethod = defineModel<CarbonMethod>({ required: true });
withDefaults(defineProps<{ showLegend?: boolean; methods?: CarbonMethod[] }>(), {
  showLegend: true,
  methods: () => ['inventory', 'inverse-modeling', 'ai', 'upscaling'],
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
.method-options { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 0.25rem 0.75rem; }
.method-option { position: relative; display: flex; align-items: center; gap: 0.5rem; min-height: 2.5rem; font-size: 0.875rem; font-weight: 600; cursor: pointer; }
.method-option input { flex: 0 0 auto; }
.method-option span { overflow-wrap: anywhere; }
.method-option:has(input:checked) { color: var(--control-active); }

@media (max-width: 23rem) {
  .method-options { grid-template-columns: max-content; }
}
</style>
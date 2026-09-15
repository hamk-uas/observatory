<script setup lang="ts">
import { ref, useId } from 'vue';
import { ChevronRight } from '@lucide/vue';
import BlurHalo from './BlurHalo.vue';
import './map-controls.css';

defineProps<{ label: string; value: string }>();
const expanded = defineModel<boolean>('expanded', { default: false });
const contentId = useId();
const toggle = ref<HTMLButtonElement>();
const body = ref<HTMLElement | null>(null);

function close() {
  expanded.value = false;
  toggle.value?.focus();
}
</script>

<template>
  <section class="map-selector map-control" :class="{ 'is-expanded': expanded }" @keydown.esc.capture.stop.prevent="close">
    <BlurHalo :source="body" />
    <div ref="body" class="selector-body">
      <button ref="toggle" type="button" class="selector-toggle" :aria-expanded="expanded" :aria-controls="contentId" @click="expanded = !expanded">
        <span class="selector-caption">{{ label }}</span>
        <span v-if="!expanded" class="selector-value">{{ value }}</span>
        <ChevronRight class="selector-chevron" :class="{ expanded }" :size="20" aria-hidden="true" />
      </button>
      <div v-show="expanded" :id="contentId" class="selector-content">
        <slot />
      </div>
    </div>
  </section>
</template>

<style scoped>
.map-selector { position: relative; min-width: 0; }
.selector-body { position: relative; }
.selector-toggle { display: grid; grid-template-columns: minmax(0, 1fr) 20px; column-gap: 0.35rem; min-height: 3rem; max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; text-shadow: inherit; cursor: pointer; }
.selector-caption { font-size: 0.75rem; font-weight: 600; }
.selector-value { grid-column: 1; font-size: 0.875rem; font-weight: 700; line-height: 1.35; color: var(--control-active); overflow-wrap: anywhere; }
.selector-chevron { grid-column: 2; grid-row: 1 / 3; align-self: center; filter: drop-shadow(0 1px 3px #000); }
.selector-chevron.expanded { transform: rotate(-90deg); }
.is-expanded .selector-toggle { align-items: center; }
.is-expanded .selector-caption { grid-column: 1; grid-row: 1; }
.is-expanded .selector-chevron { grid-row: 1; }
.selector-content { margin-top: 0.75rem; }
@media (max-width: 56.5rem) {
  .selector-content { position: absolute; bottom: calc(100% + 1rem); inset-inline: 0; margin: 0; }
}
</style>
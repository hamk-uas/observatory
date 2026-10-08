<script setup lang="ts">
import { ref, useId } from 'vue';
import { ChevronRight } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import './map-controls.css';

defineProps<{ label: string; value: string; floating?: boolean }>();
const expanded = defineModel<boolean>('expanded', { default: false });
const contentId = useId();
const toggle = ref<HTMLButtonElement>();
const body = ref<HTMLElement | null>(null);

function close() {
  expanded.value = false;
  toggle.value?.focus();
}
// Nested dialogs marked data-selector-escape handle Escape themselves, closing only the dialog.
function escape(event: KeyboardEvent) {
  if (event.target instanceof Element && event.target.closest('[data-selector-escape]')) return;
  event.stopPropagation();
  event.preventDefault();
  close();
}
</script>

<template>
  <section class="map-selector map-control" :class="{ 'is-expanded': expanded, 'is-floating': floating, 'has-floating-content': floating && expanded }" @keydown.esc.capture="escape">
    <BlurHalo :source="body" />
    <div ref="body" class="selector-body">
      <div class="selector-heading">
        <button ref="toggle" type="button" class="selector-toggle" :aria-expanded="expanded" :aria-controls="contentId" @click="expanded = !expanded">
        <span class="selector-caption" data-overlay-title>{{ label }}</span>
        <span v-if="!expanded || floating" class="selector-value">{{ value }}</span>
        <ChevronRight class="selector-chevron" :class="{ expanded }" :size="20" aria-hidden="true" />
        </button>
        <slot name="actions" />
      </div>
      <div v-show="expanded" :id="contentId" class="selector-content">
        <slot />
      </div>
    </div>
  </section>
</template>

<style scoped>
/* Hosts can enlarge the heading (caption, value and chevron) with --selector-scale. */
.map-selector { --selector-chevron: calc(20px * var(--selector-scale, 1)); position: relative; min-width: 0; }
.selector-body { position: relative; }
.selector-heading { display: flex; align-items: center; gap: 0.75rem; }
.selector-heading .selector-toggle { flex: 1; }
.selector-toggle { display: grid; grid-template-columns: minmax(0, 1fr) var(--selector-chevron); column-gap: 0.35rem; min-height: calc(3rem * var(--selector-scale, 1)); max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.selector-caption { font-size: calc(0.75rem * var(--selector-scale, 1)); font-weight: 600; }
.selector-value { grid-column: 1; font-size: calc(0.875rem * var(--selector-scale, 1)); font-weight: 700; line-height: 1.35; color: var(--control-active); overflow-wrap: anywhere; }
.selector-chevron { grid-column: 2; grid-row: 1 / 3; align-self: center; width: var(--selector-chevron); height: var(--selector-chevron); }
.selector-chevron.expanded { transform: rotate(-90deg); }
.is-expanded:not(.is-floating) .selector-toggle { align-items: center; grid-template-columns: minmax(0, max-content) var(--selector-chevron); justify-content: start; }
/* Fit the expanded toggle to its caption so the empty heading row does not capture map touches. */
.is-expanded:not(.is-floating) .selector-heading { justify-content: space-between; }
.is-expanded:not(.is-floating) .selector-heading .selector-toggle { flex: 0 1 auto; }
.is-expanded:not(.is-floating) .selector-caption { grid-column: 1; grid-row: 1; }
.is-expanded:not(.is-floating) .selector-chevron { grid-row: 1; }
.selector-content { margin-top: 0.75rem; }
.is-floating .selector-content { margin-top: 0; }
</style>
<script setup lang="ts">
import { computed, inject, ref, useId } from 'vue';
import { ChevronRight, GripVertical } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import { overlayItemHandleKey } from '../viewer/overlay-layout';
import './map-controls.css';

defineProps<{ label: string; value: string; floating?: boolean }>();
const expanded = defineModel<boolean>('expanded', { default: false });
const contentId = useId();
const toggle = ref<HTMLButtonElement>();
const body = ref<HTMLElement | null>(null);
const overlayHandle = inject(overlayItemHandleKey, undefined);
const titleHovered = ref(false);
const canDrag = computed(() => !!overlayHandle?.draggable.value);
const showTitleGrip = computed(() => canDrag.value && (titleHovered.value || !!overlayHandle?.moving.value));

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
        <button ref="toggle" type="button" class="selector-toggle" :class="{ 'is-draggable': canDrag, 'is-moving': !!overlayHandle?.moving.value }" data-overlay-drag-handle :aria-expanded="expanded" :aria-controls="contentId" @pointerenter="$event.pointerType !== 'touch' && (titleHovered = true)" @pointerleave="titleHovered = false" @click="expanded = !expanded">
        <span class="selector-caption" data-overlay-title><GripVertical v-if="showTitleGrip" class="title-grip" :size="12" aria-hidden="true" />{{ label }}</span>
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
.map-selector { position: relative; min-width: 0; }
.selector-body { position: relative; }
.selector-heading { display: flex; align-items: center; gap: 0.75rem; }
.selector-heading .selector-toggle { flex: 1; }
.selector-toggle { display: grid; grid-template-columns: minmax(0, 1fr) 20px; column-gap: 0.35rem; min-height: 3rem; max-width: 100%; padding: 0; border: 0; background: transparent; color: inherit; text-align: left; cursor: pointer; }
.selector-toggle.is-draggable { cursor: grab; -webkit-user-select: none; user-select: none; }
.selector-toggle.is-moving { cursor: grabbing; }
.selector-caption { display: inline-flex; align-items: center; gap: 0.2rem; font-size: 0.75rem; font-weight: 600; }
.title-grip { flex: none; opacity: 0.75; }
.selector-value { grid-column: 1; font-size: 0.875rem; font-weight: 700; line-height: 1.35; color: var(--control-active); overflow-wrap: anywhere; }
.selector-chevron { grid-column: 2; grid-row: 1 / 3; align-self: center; }
.selector-chevron.expanded { transform: rotate(-90deg); }
.is-expanded:not(.is-floating) .selector-toggle { align-items: center; grid-template-columns: minmax(0, max-content) 20px; justify-content: start; }
/* Fit the expanded toggle to its caption so the empty heading row does not capture map touches. */
.is-expanded:not(.is-floating) .selector-heading { justify-content: space-between; }
.is-expanded:not(.is-floating) .selector-heading .selector-toggle { flex: 0 1 auto; }
.is-expanded:not(.is-floating) .selector-caption { grid-column: 1; grid-row: 1; }
.is-expanded:not(.is-floating) .selector-chevron { grid-row: 1; }
.selector-content { margin-top: 0.75rem; }
.is-floating .selector-content { margin-top: 0; }
</style>
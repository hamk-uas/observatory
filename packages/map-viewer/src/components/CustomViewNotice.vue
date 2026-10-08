<script setup lang="ts">
import { ref, useId } from 'vue';
import { Info, X } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import type { ViewerLabels } from '../labels';
const props = defineProps<{ labels: ViewerLabels['customView']; initiallyOpen?: boolean }>();
const open = ref(props.initiallyOpen ?? false);
const id = useId();
const button = ref<HTMLButtonElement>();
const heading = ref<HTMLElement | null>(null);
function close() { open.value = false; button.value?.focus(); }
</script>

<template>
  <section class="custom-view map-control" :class="{ 'has-floating-content': open }" @keydown.esc.stop.prevent="close">
    <BlurHalo :source="heading" />
    <div ref="heading" class="custom-view-heading">
      <strong>{{ labels.title }}</strong>
      <button ref="button" class="control-button" type="button" :aria-label="labels.info" :title="labels.info" :aria-expanded="open" :aria-controls="id" @click="open = !open"><Info :size="18" aria-hidden="true" /></button>
    </div>
    <div v-if="open" :id="id" class="custom-view-disclaimer map-floating-panel map-control-surface" role="note">
      <button class="control-button custom-view-close" type="button" :aria-label="labels.close ?? 'Close'" :title="labels.close ?? 'Close'" @click="close"><X :size="18" aria-hidden="true" /></button>
      <p>{{ labels.disclaimer }}</p>
    </div>
  </section>
</template>

<style scoped>
.custom-view { position: relative; align-self: flex-start; }
.custom-view-heading { display: flex; align-items: center; gap: 0.5rem; padding: 0.35rem 0.6rem; }
strong { font-size: 1rem; }
.control-button { display: grid; place-items: center; width: 2rem; height: 2rem; padding: 0; border: 0; background: transparent; color: inherit; cursor: pointer; }
.custom-view-disclaimer { margin: 0; padding: 0.75rem; width: min(24rem, calc(100vw - 2rem)); font-size: 0.85rem; font-weight: 400; line-height: 1.5; color: var(--text); }
.custom-view-disclaimer p { margin: 0; }
/* The close X sits in the top-right corner like the thematic panel's, floated so the text flows around it. */
.custom-view-close { float: right; margin: -0.375rem -0.375rem 0 0.25rem; color: var(--text-muted); }
.custom-view-close:hover { color: var(--text); }
.custom-view-close:focus-visible { outline-color: var(--link); }
</style>

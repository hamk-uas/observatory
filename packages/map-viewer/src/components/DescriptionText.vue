<script setup lang="ts">
import { computed, useId } from 'vue';
import { ChevronDown } from '@lucide/vue';
import { useClampedText } from '../clamped-text';

const props = withDefaults(defineProps<{ text?: string; more?: string; less?: string }>(), { more: 'Read more', less: 'Read less' });
const id = useId();
const { element, toggle, expanded, clamps } = useClampedText(computed(() => props.text));
</script>

<template>
  <div v-if="text" class="description-text">
    <p :id="id" ref="element" :class="{ 'is-clamped': clamps && !expanded }">{{ text }}</p>
    <button v-if="clamps" ref="toggle" type="button" :aria-expanded="expanded" :aria-controls="id" @click="expanded = !expanded">{{ expanded ? less : more }}<ChevronDown :size="14" :class="{ expanded }" aria-hidden="true" /></button>
  </div>
</template>

<style scoped>
.description-text { min-width: 0; font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
p { margin: 0.5rem 0 0; }
.is-clamped { display: -webkit-box; line-clamp: 3; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
button { display: inline-flex; align-items: center; gap: 0.35rem; border: 0; background: transparent; padding: 0.4rem 0; color: inherit; font: inherit; font-weight: 700; cursor: pointer; }
button:hover { text-decoration: underline; }
.expanded { transform: rotate(180deg); }
</style>
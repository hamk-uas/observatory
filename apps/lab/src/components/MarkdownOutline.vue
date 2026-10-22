<script setup lang="ts">
import type { MarkdownHeading } from '../markdown';

defineProps<{ items: readonly MarkdownHeading[]; activeId?: string }>();
defineEmits<{ select: [] }>();
</script>

<template>
  <ul class="outline-list">
    <li v-for="item of items" :key="item.id">
      <a class="outline-link" :href="`#${item.id}`" :aria-current="item.id === activeId ? 'location' : undefined"
        @click="$emit('select')">{{ item.text }}</a>
      <MarkdownOutline v-if="item.children.length" :items="item.children" :active-id="activeId" @select="$emit('select')" />
    </li>
  </ul>
</template>

<style scoped>
.outline-list { margin: 0; padding: 0; list-style: none; }
.outline-list .outline-list { padding-left: 0.75rem; }
.outline-link { display: block; padding: 0.25rem 0.6rem; border-left: 3px solid transparent; color: var(--text-muted); font-size: var(--font-size-small); line-height: 1.35; text-decoration: none; overflow-wrap: anywhere; }
.outline-link:hover { color: var(--heading); text-decoration: underline; }
.outline-link:focus-visible { outline: 2px solid var(--link); outline-offset: -2px; }
.outline-link[aria-current='location'] { border-left-color: var(--green); color: var(--heading); font-weight: 600; background: var(--green-tint); }
</style>

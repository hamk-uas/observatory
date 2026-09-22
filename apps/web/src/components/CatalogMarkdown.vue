<script setup lang="ts">
import { computed } from 'vue';
import { renderMarkdown } from '../catalog/markdown';

const props = defineProps<{ text: string; baseHref?: string; inline?: boolean }>();
const html = computed(() => renderMarkdown(props.text, props.baseHref, props.inline));
</script>

<template>
  <component :is="inline ? 'span' : 'div'" class="catalog-markdown" v-html="html" />
</template>

<style scoped>
.catalog-markdown { min-width: 0; overflow-wrap: anywhere; }
.catalog-markdown :deep(:first-child) { margin-top: 0; }
.catalog-markdown :deep(:last-child) { margin-bottom: 0; }
.catalog-markdown :deep(p), .catalog-markdown :deep(ul), .catalog-markdown :deep(ol) { margin: 0.6em 0; }
.catalog-markdown :deep(ul), .catalog-markdown :deep(ol) { padding-left: 1.5em; }
.catalog-markdown :deep(a) { color: var(--link); text-underline-offset: 3px; }
.catalog-markdown :deep(code) { font-family: ui-monospace, 'Cascadia Code', monospace; font-size: 0.95em; }
.catalog-markdown :deep(pre) { max-width: 100%; overflow-x: auto; padding: 0.6em; background: var(--surface-raised); white-space: pre; }
.catalog-markdown :deep(blockquote) { margin: 0.6em 0; padding-left: 1em; border-left: 2px solid var(--line); color: var(--muted); }
.catalog-markdown :deep(img) { max-width: 100%; height: auto; }
.catalog-markdown :deep(h1), .catalog-markdown :deep(h2), .catalog-markdown :deep(h3),
.catalog-markdown :deep(h4), .catalog-markdown :deep(h5), .catalog-markdown :deep(h6) { font-size: 1.05em; line-height: 1.4; margin: 0.8em 0 0.4em; }
</style>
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
.catalog-markdown :deep(.change-preview) { padding: 0; border: 1px solid var(--line); border-radius: 4px; color: var(--text); }
.catalog-markdown :deep(.change-preview:focus-visible) { outline: 2px solid var(--link); outline-offset: 2px; }
.catalog-markdown :deep(.change-preview > code) { display: block; min-width: 0; font-size: 0.95em; line-height: 1.6; }
.catalog-markdown :deep(.diff-line) { display: grid; grid-template-columns: 3ch 3ch 2ch minmax(0, 1fr); padding-right: 0.75em; }
.catalog-markdown :deep(.diff-number) { color: var(--muted); text-align: right; padding-right: 0.5ch; user-select: none; }
.catalog-markdown :deep(.diff-marker) { text-align: center; font-weight: 700; user-select: none; }
.catalog-markdown :deep(.diff-content) { white-space: pre-wrap; overflow-wrap: anywhere; }
.catalog-markdown :deep(.diff-hunk) { display: block; padding: 0.2em 0.75em; color: var(--muted); background: var(--surface); font-size: 0.9em; white-space: pre-wrap; }
.catalog-markdown :deep(.diff-added) { background: light-dark(#e8f2ff, #17344e); border-left: 3px solid light-dark(#1263a6, #70beff); }
.catalog-markdown :deep(.diff-removed) { background: light-dark(#fff3cf, #453719); border-left: 3px dashed light-dark(#866000, #efc45b); }
.catalog-markdown :deep(.diff-context) { border-left: 3px solid transparent; }
.catalog-markdown :deep(.json-key) { color: light-dark(#185a8e, #94ceff); }
.catalog-markdown :deep(.json-string) { color: light-dark(#396527, #b1d99d); }
.catalog-markdown :deep(.json-literal) { color: light-dark(#854224, #efb297); }
.catalog-markdown :deep(.diff-sr) { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
.catalog-markdown :deep(blockquote) { margin: 0.6em 0; padding-left: 1em; border-left: 2px solid var(--line); color: var(--muted); }
.catalog-markdown :deep(img) { max-width: 100%; height: auto; }
.catalog-markdown :deep(h1), .catalog-markdown :deep(h2), .catalog-markdown :deep(h3),
.catalog-markdown :deep(h4), .catalog-markdown :deep(h5), .catalog-markdown :deep(h6) { font-size: 1.05em; line-height: 1.4; margin: 0.8em 0 0.4em; }
</style>
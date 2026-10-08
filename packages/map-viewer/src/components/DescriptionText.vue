<script setup lang="ts">
import { computed, useId } from 'vue';
import { ChevronDown } from '@lucide/vue';
import { useClampedText } from '../clamped-text';
import { renderMarkdown, uniqueDescriptions, type MarkdownSource } from '../markdown';

// `full` shows the whole description without clamping or a Read more toggle.
const props = withDefaults(defineProps<{ text?: string; baseHref?: string; sources?: readonly MarkdownSource[]; more?: string; less?: string; full?: boolean }>(), { more: 'Read more', less: 'Read less' });
const id = useId();
const sources = computed(() => uniqueDescriptions([{ text: props.text ?? '', baseHref: props.baseHref }, ...(props.sources ?? [])]));
const html = computed(() => sources.value.map(source => renderMarkdown(source.text, source.baseHref)).join('\n'));
const { element, toggle, expanded, clamps } = useClampedText(html);
</script>

<template>
  <div v-if="sources.length" class="description-text">
    <div :id="id" ref="element" class="description-content" :class="{ 'is-clamped': !full && clamps && !expanded }" v-html="html" />
    <button v-if="!full && clamps" ref="toggle" type="button" :aria-expanded="expanded" :aria-controls="id" @click="expanded = !expanded">{{ expanded ? less : more }}<ChevronDown :size="14" :class="{ expanded }" aria-hidden="true" /></button>
  </div>
</template>

<style scoped>
.description-text { min-width: 0; font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
.description-content { margin: 0.5rem 0 0; }
.description-content :deep(:first-child) { margin-top: 0; }
.description-content :deep(:last-child) { margin-bottom: 0; }
.description-content :deep(p), .description-content :deep(ul), .description-content :deep(ol) { margin: 0.6em 0; }
.description-content :deep(ul), .description-content :deep(ol) { padding-left: 1.5em; }
.description-content :deep(a) { color: var(--link); text-underline-offset: 3px; }
.description-content :deep(code) { font-family: ui-monospace, 'Cascadia Code', monospace; font-size: 0.95em; }
.description-content :deep(pre) { max-width: 100%; overflow-x: auto; padding: 0.6em; background: var(--surface-raised); white-space: pre; }
.description-content :deep(blockquote) { margin: 0.6em 0; padding-left: 1em; border-left: 2px solid var(--border); color: var(--text-muted); }
.description-content :deep(img) { max-width: 100%; height: auto; }
.description-content :deep(h1), .description-content :deep(h2), .description-content :deep(h3),
.description-content :deep(h4), .description-content :deep(h5), .description-content :deep(h6) { font-size: 1.05em; line-height: 1.4; margin: 0.8em 0 0.4em; }
.is-clamped { display: -webkit-box; line-clamp: 3; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; }
button { display: inline-flex; align-items: center; gap: 0.35rem; border: 0; background: transparent; padding: 0.4rem 0; color: inherit; font: inherit; font-weight: 700; cursor: pointer; }
button:hover { text-decoration: underline; }
.expanded { transform: rotate(180deg); }
</style>
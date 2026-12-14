<script setup lang="ts">
import { computed, useId } from 'vue';
import { ChevronDown } from '@lucide/vue';
import { useClampedText } from '../clamped-text';
import { renderMarkdown, uniqueDescriptions, type LabeledDescriptionGroup, type MarkdownSource } from '../markdown';

// `full` shows the whole description without clamping or a Read more toggle.
const props = withDefaults(defineProps<{ text?: string; baseHref?: string; sources?: readonly MarkdownSource[]; groups?: readonly LabeledDescriptionGroup[]; more?: string; less?: string; full?: boolean }>(), { more: 'Read more', less: 'Read less' });
const id = useId();
const sources = computed(() => uniqueDescriptions([{ text: props.text ?? '', baseHref: props.baseHref }, ...(props.sources ?? [])]));
const renderedGroups = computed(() => (props.groups ?? []).flatMap(group => {
  const unique = uniqueDescriptions(group.sources);
  if (!unique.length) return [];
  return [{
    items: group.items,
    heading: group.heading,
    html: unique.map(source => renderMarkdown(source.text, source.baseHref)).join('\n'),
  }];
}));
const html = computed(() => sources.value.map(source => renderMarkdown(source.text, source.baseHref)).join('\n'));
const clampKey = computed(() => renderedGroups.value.length
  ? renderedGroups.value.map(g => `${g.heading ?? g.items?.map(i => i.label).join(',') ?? ''}:${g.html}`).join('\n')
  : html.value);
const hasContent = computed(() => renderedGroups.value.length > 0 || sources.value.length > 0);
const { element, toggle, expanded, clamps } = useClampedText(clampKey);
</script>

<template>
  <div v-if="hasContent" class="description-text">
    <div v-if="renderedGroups.length" :id="id" ref="element" class="description-content description-labeled" :class="{ 'is-clamped': !full && clamps && !expanded }">
      <div v-for="(group, index) in renderedGroups" :key="index" class="description-group">
        <div class="description-group-label">
          <template v-if="group.items?.length">
            <span v-for="(item, itemIdx) in group.items" :key="item.id" class="description-item-tag">
              <span v-if="item.color" class="description-item-swatch" :style="{ background: item.color }" aria-hidden="true" />
              <strong>{{ item.label }}</strong><template v-if="itemIdx < group.items.length - 1">, </template>
            </span>
          </template>
          <strong v-else-if="group.heading" class="description-all-tag">{{ group.heading }}</strong>
        </div>
        <div class="description-group-body" v-html="group.html" />
      </div>
    </div>
    <div v-else :id="id" ref="element" class="description-content" :class="{ 'is-clamped': !full && clamps && !expanded }" v-html="html" />
    <button v-if="!full && clamps" ref="toggle" type="button" :aria-expanded="expanded" :aria-controls="id" @click="expanded = !expanded">{{ expanded ? less : more }}<ChevronDown :size="14" :class="{ expanded }" aria-hidden="true" /></button>
  </div>
</template>

<style scoped>
.description-text { min-width: 0; font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
.description-content { margin: 0.5rem 0 0; }
.description-group + .description-group { margin-top: 0.55rem; padding-top: 0.45rem; border-top: 1px solid color-mix(in srgb, var(--border) 65%, transparent); }
.description-group-label { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.15rem 0.35rem; margin-bottom: 0.15rem; font-size: 0.75rem; color: var(--heading); }
.description-item-tag { display: inline-flex; align-items: baseline; gap: 0.3rem; }
.description-item-swatch { display: inline-block; flex: none; width: 0.65rem; height: 0.2rem; vertical-align: middle; }
.description-all-tag { color: var(--text-muted); text-transform: none; letter-spacing: 0.01em; }
.description-group-body :deep(:first-child) { margin-top: 0; }
.description-group-body :deep(:last-child) { margin-bottom: 0; }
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
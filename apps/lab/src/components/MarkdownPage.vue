<script setup lang="ts">
/**
 * An English repository Markdown document, rendered by `renderMarkdown`, under a localized note on its source.
 * With `hideNumberedItemBullets`, list items whose text starts with a section number (`1.`, `2.1.`, …) show no bullet;
 * other items keep theirs.
 */
import { computed, nextTick, onBeforeUnmount, onMounted, ref, useTemplateRef, watch } from 'vue';
import MarkdownOutline from './MarkdownOutline.vue';
import { messages } from '../i18n';
import type { MarkdownHeading, RenderedMarkdown } from '../markdown';

const props = defineProps<{ document: RenderedMarkdown; source: string; hideNumberedItemBullets?: boolean }>();

const wideQuery = window.matchMedia('(min-width: 64rem)');
const wide = ref(wideQuery.matches);
const disclosureOpen = ref(false);
const activeId = ref<string>();
const body = useTemplateRef<HTMLElement>('body');
const panel = useTemplateRef<HTMLElement>('panel');
// One link would not help navigation; such documents get no panel.
const hasOutline = computed(() => flatten(props.document.outline).length > 1);

function flatten(items: readonly MarkdownHeading[]): MarkdownHeading[] {
  return items.flatMap(item => [item, ...flatten(item.children)]);
}

let headings: HTMLElement[] = [];
let frame = 0;
let headerObserver: ResizeObserver | undefined;
// The site header is sticky and wraps on narrow screens; headings and the panel are kept clear of its height.
const headerHeight = ref<number>();

/** The current section is the last outlined heading above the header's bottom edge; at the page end, the last one in view. */
function updateActive() {
  frame = 0;
  const headerBottom = document.querySelector('.site-header')?.getBoundingClientRect().bottom ?? 0;
  const atEnd = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 2;
  const limit = atEnd ? window.innerHeight : headerBottom + 24;
  let current: string | undefined;
  for (const heading of headings) {
    if (heading.getBoundingClientRect().top > limit) break;
    current = heading.id;
  }
  activeId.value = current;
}
function scheduleUpdate() { if (!frame) frame = requestAnimationFrame(updateActive); }
function onWideChange(event: MediaQueryListEvent) { wide.value = event.matches; }

onMounted(() => {
  const header = document.querySelector<HTMLElement>('.site-header');
  if (header) {
    headerHeight.value = header.offsetHeight;
    headerObserver = new ResizeObserver(() => { headerHeight.value = header.offsetHeight; scheduleUpdate(); });
    headerObserver.observe(header);
  }
  const ids = new Set(flatten(props.document.outline).map(item => item.id));
  headings = [...body.value?.querySelectorAll<HTMLElement>('[id]') ?? []].filter(element => ids.has(element.id));
  updateActive();
  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  window.addEventListener('resize', scheduleUpdate, { passive: true });
  wideQuery.addEventListener('change', onWideChange);
});
onBeforeUnmount(() => {
  window.removeEventListener('scroll', scheduleUpdate);
  window.removeEventListener('resize', scheduleUpdate);
  wideQuery.removeEventListener('change', onWideChange);
  headerObserver?.disconnect();
  if (frame) cancelAnimationFrame(frame);
});

// Keep the current section's link visible in a long panel without scrolling the page.
watch(activeId, async () => {
  await nextTick();
  const link = panel.value?.querySelector<HTMLElement>('[aria-current="location"]');
  if (!panel.value || !link) return;
  const panelBox = panel.value.getBoundingClientRect();
  const linkBox = link.getBoundingClientRect();
  if (linkBox.top < panelBox.top) panel.value.scrollTop -= panelBox.top - linkBox.top + 16;
  else if (linkBox.bottom > panelBox.bottom) panel.value.scrollTop += linkBox.bottom - panelBox.bottom + 16;
});
</script>

<template>
  <div class="markdown-page" :class="{ 'has-panel': hasOutline && wide }"
    :style="headerHeight ? { '--header-height': `${headerHeight}px` } : undefined">
    <nav v-if="hasOutline && wide" ref="panel" class="outline-panel" aria-labelledby="markdown-outline-title">
      <p id="markdown-outline-title" class="outline-title">{{ messages.contents }}</p>
      <MarkdownOutline :items="document.outline" :active-id="activeId" lang="en" />
    </nav>
    <article class="readme">
      <p class="readme-source">{{ source }}</p>
      <details v-if="hasOutline && !wide" class="outline-disclosure" :open="disclosureOpen"
        @toggle="disclosureOpen = ($event.target as HTMLDetailsElement).open">
        <summary>{{ messages.contents }}</summary>
        <nav :aria-label="messages.contents">
          <MarkdownOutline :items="document.outline" :active-id="activeId" lang="en" @select="disclosureOpen = false" />
        </nav>
      </details>
      <!-- Rendered from a repository Markdown file with raw HTML disabled. -->
      <div ref="body" class="readme-body" :class="{ 'hide-numbered-item-bullets': hideNumberedItemBullets }" lang="en" v-html="document.html" />
    </article>
  </div>
</template>

<style scoped>
.markdown-page { --header-height: 3.5rem; box-sizing: border-box; display: grid; grid-template-columns: minmax(0, 54rem); justify-content: center; gap: 0 2.5rem; padding: 2rem 1.5rem 4rem; }
.markdown-page.has-panel { grid-template-columns: 15rem minmax(0, 54rem); }
.outline-panel { position: sticky; top: calc(var(--header-height) + 1rem); align-self: start; box-sizing: border-box; max-height: calc(100dvh - var(--header-height) - 2rem); overflow-y: auto; overscroll-behavior: contain; padding: 0 0.25rem 1rem 0; }
.outline-title { margin: 0 0 0.5rem; padding: 0 0.6rem; color: var(--heading); font-size: var(--font-size-label); font-weight: 700; letter-spacing: 0.04em; text-transform: uppercase; }
.outline-disclosure { margin: 0 0 1.5rem; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-raised); }
.outline-disclosure summary { padding: 0.6rem 0.9rem; color: var(--heading); font-size: var(--font-size-ui); font-weight: 600; cursor: pointer; }
.outline-disclosure summary:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; border-radius: var(--radius-md); }
.outline-disclosure nav { max-height: 60vh; overflow-y: auto; padding: 0 0.5rem 0.75rem; }
.readme { min-width: 0; overflow-wrap: anywhere; }
.readme-source { margin: 0 0 1.5rem; color: var(--text-muted); font-size: var(--font-size-small); }
.readme-body :deep(h1), .readme-body :deep(h2), .readme-body :deep(h3), .readme-body :deep(h4) { color: var(--heading); line-height: 1.25; scroll-margin-top: calc(var(--header-height) + 1rem); }
.readme-body :deep(h2) { margin-top: 2.5rem; padding-bottom: 0.3rem; border-bottom: 1px solid var(--border); }
.readme-body :deep(code) { padding: 0.1em 0.3em; border-radius: 4px; background: color-mix(in srgb, var(--text) 8%, transparent); font-size: 0.9em; }
.readme-body :deep(pre) { overflow-x: auto; padding: 0.9rem 1rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); }
.readme-body :deep(pre code) { padding: 0; background: none; }
/* highlight.js classes, coloured by the site's syntax tokens; punctuation and other tokens keep the text colour. */
.readme-body :deep(:is(.hljs-attr, .hljs-attribute, .hljs-property)) { color: var(--syntax-key); }
.readme-body :deep(:is(.hljs-string, .hljs-regexp)) { color: var(--syntax-string); }
.readme-body :deep(:is(.hljs-keyword, .hljs-built_in, .hljs-type, .hljs-title, .language_)) { color: var(--syntax-keyword); }
/* JSON's true, false and null are keywords nested in a literal. */
.readme-body :deep(:is(.hljs-number, .hljs-literal, .hljs-literal *)) { color: var(--syntax-literal); }
.readme-body :deep(.hljs-comment) { color: var(--text-muted); font-style: italic; }
.readme-body :deep(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
.readme-body :deep(th), .readme-body :deep(td) { padding: 0.35rem 0.6rem; border: 1px solid var(--border); text-align: left; vertical-align: top; }
.readme-body :deep(blockquote) { margin: 1rem 0; padding: 0 1rem; border-left: 4px solid var(--border); color: var(--text-muted); }
/*
 * Section-numbered items carry no bullet. Lists of only such items keep their nesting as a smaller indentation,
 * and at the top level align with the text; mixed lists keep the usual indentation so the remaining bullets fit.
 */
.hide-numbered-item-bullets :deep(li.md-numbered) { list-style: none; }
.hide-numbered-item-bullets :deep(li.md-numbered + li.md-numbered) { margin-top: 0.4rem; }
.hide-numbered-item-bullets :deep(ul:not(:has(> li:not(.md-numbered)))) { padding-left: 1.5rem; }
.hide-numbered-item-bullets > :deep(ul:not(:has(> li:not(.md-numbered)))) { padding-left: 0; }
@media (max-width: 48rem) {
  .markdown-page { padding: 1.5rem 1rem 3rem; }
}
</style>
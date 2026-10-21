<script setup lang="ts">
import { TriangleAlert, X } from '@lucide/vue';
import CatalogNodeLink from './CatalogNodeLink.vue';
import type { SourceNotice, SourceNoticeLabels } from '../viewer/source-notices';

/** Dismissible warnings about a viewer's sources: one alert per source, linking to its catalog node when there is one. */
defineProps<{ notices: readonly SourceNotice[]; labels: SourceNoticeLabels }>();
const emit = defineEmits<{ dismiss: [] }>();
</script>

<template>
  <div class="viewer-notices map-control-surface" role="region" :aria-label="labels.notices.region">
    <button class="close-button notice-close" type="button" :aria-label="labels.notices.close" :title="labels.notices.close" @click="emit('dismiss')"><X :size="20" aria-hidden="true" /></button>
    <section v-for="notice in notices" :key="notice.key" class="source-notice" role="alert">
      <p><TriangleAlert :size="20" aria-hidden="true" /><span><strong>{{ notice.title }}:</strong> {{ notice.message }}</span></p>
      <CatalogNodeLink v-if="notice.catalogHref" :href="notice.catalogHref" :path="notice.catalogPath">{{ labels.metadataFix.details }}</CatalogNodeLink>
    </section>
  </div>
</template>

<style scoped>
.viewer-notices { position: relative; box-sizing: border-box; width: 100%; max-height: 50svh; overflow: auto; overscroll-behavior-x: contain; border-radius: 0; background: color-mix(in srgb, #bd7400 12%, var(--surface-glass)); }
.notice-close { position: sticky; float: right; top: 0.25rem; margin: 0.25rem; z-index: 1; display: grid; place-items: center; width: 2rem; height: 2rem; padding: 0; border: 0; border-radius: 4px; background: transparent; cursor: pointer; }
.source-notice:first-of-type p { padding-right: 2rem; }
.source-notice { border-left: 4px solid #bd7400; padding: 0.5rem 0.65rem; color: var(--text); font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
.source-notice svg { flex: none; color: #bd7400; }
.source-notice p { display: flex; align-items: start; gap: 0.5rem; margin: 0 0 0.5rem; }
.source-notice a { display: inline-block; margin-left: 1.75rem; color: inherit; text-decoration: underline; }
</style>

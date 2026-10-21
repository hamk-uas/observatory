<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import type { MetadataRewrite } from '../viewer/netcdf-source';
import { metadataRewriteWarning } from '../viewer/metadata-rewrites';
import { defaultMetadataFixLabels, formatLabel, type MetadataFixLabels } from '../labels';
withDefaults(defineProps<{ rewrites: readonly MetadataRewrite[]; compatibility?: boolean; compact?: boolean; detailsHref?: string; labels?: MetadataFixLabels }>(), { labels: () => defaultMetadataFixLabels });
</script>

<template>
  <section v-if="rewrites.length || compatibility" class="netcdf-notice" :aria-label="labels.region">
    <p v-if="rewrites.length" role="alert"><TriangleAlert :size="20" aria-hidden="true" /><strong>{{ metadataRewriteWarning(rewrites, compatibility, labels) }}</strong></p>
    <p v-else-if="compatibility" role="alert"><TriangleAlert :size="20" aria-hidden="true" /><strong>{{ labels.aggregation }}</strong></p>
    <p v-if="detailsHref"><a :href="detailsHref" target="_blank" rel="noopener">{{ labels.details }}</a></p>
    <details v-else class="author-details" :open="!compact"><summary>{{ labels.diff }}</summary>
    <p v-if="compatibility" role="alert">{{ labels.grouping }}</p>
    <details v-if="compatibility"><summary>{{ labels.assumptions }}</summary>
      <p>{{ labels.temporary }}</p>
      <p>{{ labels.specific }}</p>
    </details>
    <details v-for="rewrite in rewrites" :key="`${rewrite.target ?? 'STAC'}:${rewrite.asset}`"><summary>{{ formatLabel(labels.rewrite, { target: rewrite.target ?? 'STAC', asset: rewrite.asset }) }}</summary><p>{{ rewrite.message }}</p><pre class="rewrite-diff"><code><span v-for="(line, index) in rewrite.diff.split('\n')" :key="index" :class="line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''">{{ line }}{{ '\n' }}</span></code></pre></details>
    </details>
  </section>
</template>

<style scoped>
.netcdf-notice { border-left: 4px solid #bd7400; padding: 0.35rem 0.75rem; margin-block: 0.75rem; background: color-mix(in srgb, #bd7400 9%, transparent); font-size: 0.8125rem; line-height: 1.5; overflow-wrap: anywhere; }
p { margin: 0.5rem 0; }
p[role='alert']:first-child { display: flex; gap: 0.5rem; }
svg { flex: none; color: #bd7400; }
summary { cursor: pointer; padding: 0.35rem 0; }
a { color: inherit; text-decoration: underline; }
.rewrite-diff { white-space: pre-wrap; overflow-wrap: anywhere; font-size: 0.75rem; }
.added { background: color-mix(in srgb, #1681c4 16%, transparent); }
.removed { background: color-mix(in srgb, #bd7400 18%, transparent); }
</style>
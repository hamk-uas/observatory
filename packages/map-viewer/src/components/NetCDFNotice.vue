<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import type { MetadataRewrite } from '../viewer/netcdf-source';
import { metadataRewriteWarning } from '../viewer/metadata-rewrites';
defineProps<{ rewrites: readonly MetadataRewrite[]; compatibility?: boolean; compact?: boolean; detailsHref?: string }>();
</script>

<template>
  <section v-if="rewrites.length || compatibility" class="netcdf-notice" aria-label="Emergency metadata fix warnings">
    <p v-if="rewrites.length" role="alert"><TriangleAlert :size="20" aria-hidden="true" /><strong>{{ metadataRewriteWarning(rewrites, compatibility) }}</strong></p>
    <p v-else-if="compatibility" role="alert"><TriangleAlert :size="20" aria-hidden="true" /><strong>Emergency aggregation fix applied for this viewer session. Published STAC is unchanged.</strong></p>
    <p v-if="detailsHref"><a :href="detailsHref" target="_blank" rel="noopener">View details in STAC Browser</a></p>
    <details v-else class="author-details" :open="!compact"><summary>Emergency fix details and JSON diff</summary>
    <p v-if="compatibility" role="alert">As an emergency fix, this session infers HOUR / YEAR groups from asset keys. These are separate temporal aggregations, not interchangeable files.</p>
    <details v-if="compatibility"><summary>Emergency grouping assumptions</summary>
      <p>The grouping is temporary and does not change the source catalog, create Items or establish provenance between hourly and annual files.</p>
      <p>Coordinates, coverage and units remain specific to each asset. YEAR does not establish an aggregation method, and hourly and annual units are not assumed to match.</p>
    </details>
    <details v-for="rewrite in rewrites" :key="`${rewrite.target ?? 'STAC'}:${rewrite.asset}`"><summary>{{ rewrite.target ?? 'STAC' }}: {{ rewrite.asset }}: emergency fix and runtime diff</summary><p>{{ rewrite.message }}</p><pre class="rewrite-diff"><code><span v-for="(line, index) in rewrite.diff.split('\n')" :key="index" :class="line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''">{{ line }}{{ '\n' }}</span></code></pre></details>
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
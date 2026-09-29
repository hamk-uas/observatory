<script setup lang="ts">
import { TriangleAlert } from '@lucide/vue';
import type { MetadataRewrite } from '../viewer/netcdf-source';
defineProps<{ rewrites: readonly MetadataRewrite[]; compatibility?: boolean; compact?: boolean; detailsHref?: string }>();
</script>

<template>
  <section v-if="rewrites.length || compatibility" class="netcdf-notice" aria-label="STAC compatibility warnings">
    <p v-if="rewrites.length" role="alert"><TriangleAlert :size="20" aria-hidden="true" /><strong>STAC metadata rewritten on the fly. Authors: update the published STAC.</strong></p>
    <p v-else-if="compatibility" role="alert"><TriangleAlert :size="20" aria-hidden="true" /><strong>STAC aggregation grouping rewritten on the fly. Authors: publish explicit HOUR / YEAR metadata.</strong></p>
    <p v-if="detailsHref"><a :href="detailsHref" target="_blank" rel="noopener">View details in STAC Browser</a></p>
    <details v-else class="author-details" :open="!compact"><summary>Author instructions and JSON diff</summary>
    <p v-if="compatibility" role="alert">HOUR / YEAR organization is a compatibility rewrite inferred from the asset keys. They are separate temporal aggregations, not interchangeable files.</p>
    <details v-if="compatibility"><summary>Recommended STAC organization</summary>
      <p>Publish separate hourly and annual Collections, with one Item per coverage period and stable data asset keys. Give each Item its real start_datetime and end_datetime, and a meaningful nominal datetime when available. Link annual Items to hourly inputs with derived_from only when that provenance is confirmed.</p>
      <p>Describe actual coordinates and units with asset-level cube:dimensions and cube:variables. Use temporal step PT1H for hourly coordinates; P1Y applies to a sequence of annual coordinates, not the duration of one annual cell. Describe the aggregation method from CF cell_methods or processing documentation. Never assume that YEAR means a mean, or that annual and hourly units are the same.</p>
      <p>Keeping both assets in one Item is also allowed: give them explicit titles, roles ["data"], individual coverage and their own Datacube metadata. Use separate Collections when aggregation must be discoverable through Item search. Do not use alternate for differently aggregated values.</p>
      <p><a href="https://github.com/stac-extensions/datacube/blob/v2.2.0/README.md#fields" target="_blank" rel="noopener noreferrer">Datacube 2.2</a> · <a href="https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#common-use-cases-of-additional-fields-for-assets" target="_blank" rel="noopener noreferrer">STAC asset best practices</a> · <a href="https://github.com/radiantearth/stac-spec/blob/v1.1.0/best-practices.md#using-relation-types" target="_blank" rel="noopener noreferrer">Provenance links</a></p>
    </details>
    <details v-for="rewrite in rewrites" :key="rewrite.asset"><summary>{{ rewrite.asset }}: metadata rewrite and author patch</summary><p>{{ rewrite.message }}</p><pre class="rewrite-diff"><code><span v-for="(line, index) in rewrite.diff.split('\n')" :key="index" :class="line.startsWith('+') ? 'added' : line.startsWith('-') ? 'removed' : ''">{{ line }}{{ '\n' }}</span></code></pre></details>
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
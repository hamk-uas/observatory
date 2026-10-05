<script setup lang="ts">
import type { LayerInfoLabels } from '../labels';
import type { RightsSource } from '../viewer/layer-info';
defineProps<{ sources: readonly RightsSource[]; labels: LayerInfoLabels; compact?: boolean }>();
const summaryKeys = ['license', 'sci:citation', 'sci:doi', 'cite-as', 'attribution'];
</script>

<template>
  <section v-for="source in sources" :key="source.id" class="source-rights" :class="{ compact }">
    <h4 v-if="!compact">{{ source.title }}</h4>
    <p v-if="source.loading" role="status">{{ labels.loading }}</p>
    <p v-else-if="source.error" role="alert">{{ source.error }}</p>
    <template v-else>
      <p v-if="!source.fields.length">{{ labels.missing }}</p>
      <p v-else-if="!source.fields.some(field => field.key === 'license')">{{ labels.noLicense }}</p>
      <dl><template v-for="(field, index) in source.fields.filter(field => !compact || summaryKeys.includes(field.key))" :key="index"><dt>{{ field.key }}</dt><dd><a v-if="field.href" :href="field.href" target="_blank" rel="noopener noreferrer">{{ field.text }}</a><span v-else>{{ field.text }}</span></dd></template></dl>
    </template>
    <nav><a v-if="source.catalogHref" :href="source.catalogHref" target="_blank" rel="noopener noreferrer">{{ labels.catalog }}</a><a v-if="source.href && (!compact || !source.catalogHref)" :href="source.href" target="_blank" rel="noopener noreferrer">{{ labels.document }}</a></nav>
  </section>
</template>

<style scoped>
.source-rights { border-top: 1px solid var(--border); padding-top: 0.65rem; margin-top: 0.65rem; }
.compact { border: 0; padding-top: 0; }
h4 { margin: 0 0 0.35rem; }
p { margin: 0.4rem 0; }
dl { margin: 0.5rem 0; }
dt { font-weight: 700; }
dd { margin: 0.2rem 0 0.5rem; white-space: pre-wrap; overflow-wrap: anywhere; }
nav { display: flex; flex-wrap: wrap; gap: 0.75rem; }
a { color: var(--link); text-decoration: underline; }
</style>

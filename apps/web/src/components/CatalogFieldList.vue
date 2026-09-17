<script setup lang="ts">
import { CircleAlert, Info, TriangleAlert } from '@lucide/vue';
import type { DisplayField } from '../catalog/display-fields';
import { messages } from '../i18n';
import CatalogValue from './CatalogValue.vue';

defineProps<{ fields: readonly DisplayField[] }>();
</script>

<template>
  <dl class="field-list">
    <div v-for="field of fields" :key="field.key" class="field-row" :class="{ 'non-standard': !field.standard }">
      <dt>
        <details v-if="field.description" class="field-definition"><summary>{{ field.label }}<Info :size="13" aria-hidden="true" /></summary><p>{{ field.description }}</p></details>
        <span v-else>{{ field.label }}</span>
        <span v-if="!field.standard" class="non-standard-badge" :title="messages.browser.nonStandardField"><TriangleAlert :size="13" aria-hidden="true" />{{ messages.browser.nonStandard }}</span>
        <p v-if="field.candidates.length" class="candidate-hint">
          {{ messages.browser.undeclaredExtension }}
          <template v-for="(candidate, index) of field.candidates" :key="candidate.uri"><template v-if="index > 0">, </template><a :href="candidate.uri" rel="noreferrer" target="_blank">{{ candidate.title }}</a></template>
        </p>
        <ul v-if="field.warnings.length" class="warning-list">
          <li v-for="warning of field.warnings" :key="warning.key"><CircleAlert :size="13" aria-hidden="true" /><span class="warning-path">{{ warning.path }}</span><span>{{ warning.message }}</span></li>
        </ul>
      </dt>
      <dd>
        <a v-if="field.href" :href="field.href" rel="noreferrer" target="_blank">{{ field.value }}</a>
        <CatalogValue v-else :value="field.value" />
      </dd>
    </div>
  </dl>
</template>

<style scoped>
.field-definition summary {
  display: flex;
  align-items: center;
  gap: 0.5rem;
  list-style: none;
  cursor: pointer;
}

.field-definition summary::-webkit-details-marker { display: none; }
.field-definition p {
  margin: 0.6rem 0 0;
  color: var(--muted);
  font-size: var(--font-size-ui);
  font-weight: 400;
  line-height: 1.7;
}

.field-list { margin: 0; border-top: 1px solid var(--line); }
.field-row {
  display: grid;
  grid-template-columns: minmax(9rem, 0.8fr) minmax(0, 2fr);
  gap: 1.5rem;
  padding: 1rem 0;
  border-bottom: 1px solid var(--line);
  font-size: 1rem;
  overflow-wrap: anywhere;
}
.field-row dt { color: var(--muted); font-weight: 600; }
.field-row dd { min-width: 0; margin: 0; }
.field-row a { color: var(--link); text-underline-offset: 3px; }
.warning-list {
  display: grid;
  gap: 0.35rem;
  margin: 0.5rem 0 0;
  padding: 0;
  list-style: none;
  color: var(--warning);
  font-size: var(--font-size-label);
  font-weight: 500;
}
.warning-list li { display: flex; align-items: flex-start; gap: 0.35rem; overflow-wrap: anywhere; }
.warning-path { font-family: ui-monospace, 'Cascadia Code', monospace; font-weight: 600; }
.non-standard dt > span:first-child, .non-standard .field-definition summary { font-family: ui-monospace, 'Cascadia Code', monospace; }
.non-standard-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-top: 0.4rem;
  color: var(--warning);
  font-size: var(--font-size-label);
  font-weight: 500;
}
.candidate-hint {
  margin: 0.35rem 0 0;
  color: var(--muted);
  font-size: var(--font-size-label);
  font-weight: 400;
  line-height: 1.5;
}
.candidate-hint a { color: var(--link); text-underline-offset: 3px; }
svg { flex-shrink: 0; stroke-width: 1.7; }
@media (max-width: 48rem) {
  .field-row { grid-template-columns: 1fr; gap: 0.5rem; }
}
</style>
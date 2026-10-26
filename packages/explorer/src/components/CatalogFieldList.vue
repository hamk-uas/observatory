<script setup lang="ts">
import { CircleAlert, TriangleAlert } from '@lucide/vue';
import type { DisplayField } from '../catalog/display-fields';
import { useExplorer } from '../explorer';
import CatalogFindingList from './CatalogFindingList.vue';
import CatalogValue from './CatalogValue.vue';
import CatalogFieldLabel from './CatalogFieldLabel.vue';

const { messages } = useExplorer();
/** `nonStandardLabel`/`nonStandardTitle` name fields that their schemas do not define (default: STAC's "Non-standard");
 * the `extra` slot adds content below a field's value. */
withDefaults(defineProps<{ fields: readonly DisplayField[]; baseHref?: string; showDiagnostics?: boolean; nonStandardLabel?: string; nonStandardTitle?: string }>(), { showDiagnostics: true });
</script>

<template>
  <dl class="field-list">
    <div v-for="field of fields" :key="field.key" class="field-row" :class="{ 'non-standard': showDiagnostics && !field.standard }">
      <dt>
        <CatalogFieldLabel :label="field.label" :field-key="field.derived ? undefined : field.key" :description="field.description" :titled="field.derived || (field.standard && field.label !== field.key)" />
        <span v-if="showDiagnostics && !field.standard" class="non-standard-badge" :title="nonStandardTitle ?? messages.browser.nonStandardField"><TriangleAlert :size="13" aria-hidden="true" />{{ nonStandardLabel ?? messages.browser.nonStandard }}</span>
        <ul v-if="showDiagnostics && field.warnings.length" class="warning-list">
          <li v-for="warning of field.warnings" :key="warning.key"><CircleAlert :size="13" aria-hidden="true" /><span class="warning-path">{{ warning.path }}</span><span>{{ warning.message }}</span></li>
        </ul>
        <CatalogFindingList v-if="showDiagnostics" :findings="field.findings" />
      </dt>
      <dd>
        <a v-if="field.href" :href="field.href" rel="noreferrer" target="_blank">{{ field.value }}</a>
        <CatalogValue v-else :value="field.value" :markdown="field.key === 'description'" :allow-markdown="!field.warnings.length" :base-href="baseHref" :describe="field.describe" />
        <slot name="extra" :field="field" />
      </dd>
    </div>
  </dl>
</template>

<style scoped>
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
.non-standard-badge {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-top: 0.4rem;
  color: var(--warning);
  font-size: var(--font-size-label);
  font-weight: 500;
}
svg { flex-shrink: 0; stroke-width: 1.7; }
@media (max-width: 48rem) {
  .field-row { grid-template-columns: 1fr; gap: 0.5rem; }
}
</style>
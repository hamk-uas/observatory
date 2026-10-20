<script setup lang="ts">
import { Info } from '@lucide/vue';
import { useShowFieldNames } from '../catalog/field-names';
import CatalogMarkdown from './CatalogMarkdown.vue';

/** A field's schema title, with its description behind a disclosure and, when field names are shown, its JSON key.
 * When `titled` is false, `label` is a raw JSON key (an author-chosen name or an unrecognised field) and is set in monospace. */
withDefaults(defineProps<{ label: string; fieldKey?: string; description?: string; titled?: boolean }>(), { titled: true });
const showFieldNames = useShowFieldNames();
</script>

<template>
  <details v-if="description" class="field-definition">
    <summary><span class="field-label" :class="{ 'raw-key': !titled }">{{ label }}<code v-if="showFieldNames && fieldKey && label !== fieldKey" class="field-key">{{ fieldKey }}</code></span><Info :size="13" aria-hidden="true" /></summary>
    <CatalogMarkdown :text="description" class="field-description" />
  </details>
  <span v-else class="field-label" :class="{ 'raw-key': !titled }">{{ label }}<code v-if="showFieldNames && fieldKey && label !== fieldKey" class="field-key">{{ fieldKey }}</code></span>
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
.field-definition .field-description {
  margin: 0.6rem 0 0;
  color: var(--muted);
  font-size: var(--font-size-ui);
  font-weight: 400;
  line-height: 1.7;
}
.raw-key {
  font-family: ui-monospace, 'Cascadia Code', monospace;
}
.field-key {
  display: block;
  font-family: ui-monospace, 'Cascadia Code', monospace;
  font-size: var(--font-size-label);
  font-weight: 400;
  overflow-wrap: anywhere;
}
svg { flex-shrink: 0; stroke-width: 1.7; }
</style>

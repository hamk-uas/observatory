<script setup lang="ts">
import { ChevronDown } from '@lucide/vue';
import { computed, ref, watch } from 'vue';
import { browserHref, isRecord } from '../catalog/display-fields';
import { locale } from '../i18n';
import { useExplorer } from '../explorer';
import { formatNumber } from '@observatory/map-viewer/number-format';
import type { STACSchemaInfo, STACValuePathSegment } from '@observatory/data/metadata';
import CatalogMarkdown from './CatalogMarkdown.vue';
import CatalogFieldLabel from './CatalogFieldLabel.vue';

const { messages } = useExplorer();
const props = withDefaults(defineProps<{ value: unknown; depth?: number; markdown?: boolean; allowMarkdown?: boolean; baseHref?: string;
  /** Schema help for keys inside the field's value (see DisplayField.describe); `path` locates this value within the field. */
  describe?: (path: readonly STACValuePathSegment[]) => STACSchemaInfo | undefined; path?: readonly STACValuePathSegment[] }>(),
  { depth: 0, allowMarkdown: true, path: () => [] });

type Kind = 'empty' | 'link' | 'text' | 'scalar' | 'inline-list' | 'link-list' | 'block-list' | 'table' | 'cards' | 'object';

const MAX_TABLE_COLUMNS = 6;
/** Lists longer than this start collapsed; the toggle reveals the rest. */
const COLLAPSED_ROWS = 8;

function isScalar(value: unknown): boolean {
  return value === null || ['boolean', 'number', 'string'].includes(typeof value);
}

function asLink(value: unknown): string | undefined {
  return typeof value === 'string' && /^https?:\/\/\S+$/.test(value) ? browserHref(value, value) : undefined;
}

function kindOf(value: unknown): Kind {
  if (value === null || value === '' || (Array.isArray(value) && value.length === 0) || (isRecord(value) && Object.keys(value).length === 0)) return 'empty';
  if (Array.isArray(value)) {
    if (value.every(isRecord)) return columnsOf(value).length <= MAX_TABLE_COLUMNS && value.length > 1 ? 'table' : 'cards';
    if (value.every(isScalar)) {
      if (value.every(item => asLink(item))) return 'link-list';
      return value.some(item => typeof item === 'string' && (item.length > 40 || item.includes('\n'))) ? 'block-list' : 'inline-list';
    }
    return 'block-list';
  }
  if (isRecord(value)) return 'object';
  if (asLink(value)) return 'link';
  return typeof value === 'string' ? 'text' : 'scalar';
}

/** Union of keys in first-appearance order, so a sparse column still lines up across rows. */
function columnsOf(rows: readonly Record<string, unknown>[]): string[] {
  const columns: string[] = [];
  for (const row of rows) for (const key of Object.keys(row)) if (!columns.includes(key)) columns.push(key);
  return columns;
}

function isNumberValue(value: unknown): boolean {
  return typeof value === 'number' || typeof value === 'bigint';
}

function scalarText(value: unknown): string {
  if (value === null) return 'null';
  if (value === '') return '∅';
  if (isNumberValue(value)) return formatNumber(value as number | bigint, locale);
  return String(value);
}

const kind = computed(() => kindOf(props.value));
const rows = computed(() => kind.value === 'table' || kind.value === 'cards' ? props.value as Record<string, unknown>[] : []);
const columns = computed(() => kind.value === 'table' ? columnsOf(rows.value) : []);
const items = computed(() => kind.value === 'link-list' || kind.value === 'block-list' ? props.value as unknown[] : []);
const total = computed(() => Math.max(rows.value.length, items.value.length));
const expanded = ref(false);
watch(() => props.value, () => { expanded.value = false; });
const collapsible = computed(() => total.value > COLLAPSED_ROWS);
const visibleRows = computed(() => collapsible.value && !expanded.value ? rows.value.slice(0, COLLAPSED_ROWS) : rows.value);
const visibleItems = computed(() => collapsible.value && !expanded.value ? items.value.slice(0, COLLAPSED_ROWS) : items.value);
const toggleLabel = computed(() => (expanded.value ? messages.browser.showFewer : messages.browser.showAll).replace('{shown}', formatNumber(COLLAPSED_ROWS, locale)).replace('{total}', formatNumber(total.value, locale)));
/** Labels of the keys shown here: table columns (described through the array's items) and object entries. */
const keyInfo = computed(() => {
  const keys = kind.value === 'table' ? columns.value : kind.value === 'object' ? Object.keys(props.value as Record<string, unknown>) : [];
  return Object.fromEntries(keys.map(key => [key, props.describe?.(kind.value === 'table' ? [...props.path, 0, key] : [...props.path, key])]));
});
</script>

<template>
  <CatalogMarkdown v-if="markdown && allowMarkdown && typeof value === 'string' && value" :text="value" :base-href="baseHref" />
  <span v-else-if="kind === 'empty'" class="value-empty">{{ Array.isArray(value) ? '[]' : isRecord(value) ? '{}' : scalarText(value) }}</span>
  <a v-else-if="kind === 'link'" :href="asLink(value)" rel="noreferrer" target="_blank">{{ value }}</a>
  <span v-else-if="kind === 'text'" class="value-text">{{ value }}</span>
  <span v-else-if="kind === 'scalar'" :class="isNumberValue(value) ? 'value-number' : 'value-scalar'">{{ scalarText(value) }}</span>
  <span v-else-if="kind === 'inline-list'" class="value-inline-list">
    <template v-for="(item, index) of (value as unknown[])" :key="index"><template v-if="index > 0">, </template><span :class="typeof item === 'string' ? 'value-text' : isNumberValue(item) ? 'value-number' : 'value-scalar'">{{ scalarText(item) }}</span></template>
  </span>
  <ul v-else-if="kind === 'link-list'" class="value-list">
    <li v-for="(item, index) of (visibleItems as string[])" :key="index"><a :href="asLink(item)" rel="noreferrer" target="_blank">{{ item }}</a></li>
    <li v-if="collapsible" class="value-toggle-row"><button type="button" class="value-toggle" :aria-expanded="expanded" @click="expanded = !expanded">{{ toggleLabel }}<ChevronDown :size="14" :class="{ rotated: expanded }" aria-hidden="true" /></button></li>
  </ul>
  <ol v-else-if="kind === 'block-list'" start="0" class="value-list value-block-list" :class="{ single: total === 1 }">
    <li v-for="(item, index) of visibleItems" :key="index" :data-index="formatNumber(index, locale)"><CatalogValue :value="item" :depth="depth + 1" :allow-markdown="allowMarkdown" :base-href="baseHref" :describe="describe" :path="[...path, index]" /></li>
    <li v-if="collapsible" class="value-toggle-row"><button type="button" class="value-toggle" :aria-expanded="expanded" @click="expanded = !expanded">{{ toggleLabel }}<ChevronDown :size="14" :class="{ rotated: expanded }" aria-hidden="true" /></button></li>
  </ol>
  <div v-else-if="kind === 'table'" class="value-table-wrap">
    <table class="value-table">
      <thead><tr><th v-for="column of columns" :key="column" scope="col"><CatalogFieldLabel :label="keyInfo[column]?.title ?? column" :field-key="column" :description="keyInfo[column]?.description" :titled="Boolean(keyInfo[column]?.title)" /></th></tr></thead>
      <tbody>
        <tr v-for="(row, index) of visibleRows" :key="index">
          <td v-for="column of columns" :key="column" :data-key="column" :data-label="keyInfo[column]?.title ?? column" :class="{ 'raw-column': !keyInfo[column]?.title }">
            <CatalogValue v-if="column in row" :value="row[column]" :depth="depth + 1" :markdown="column === 'description'" :allow-markdown="allowMarkdown" :base-href="baseHref" :describe="describe" :path="[...path, index, column]" />
            <span v-else class="value-empty">–</span>
          </td>
        </tr>
      </tbody>
    </table>
    <button v-if="collapsible" type="button" class="value-toggle" :aria-expanded="expanded" @click="expanded = !expanded">{{ toggleLabel }}<ChevronDown :size="14" :class="{ rotated: expanded }" aria-hidden="true" /></button>
  </div>
  <ol v-else-if="kind === 'cards'" start="0" class="value-list value-cards" :class="{ single: total === 1 }">
    <li v-for="(row, index) of visibleRows" :key="index" :data-index="formatNumber(index, locale)"><CatalogValue :value="row" :depth="depth + 1" :allow-markdown="allowMarkdown" :base-href="baseHref" :describe="describe" :path="[...path, index]" /></li>
    <li v-if="collapsible" class="value-toggle-row"><button type="button" class="value-toggle" :aria-expanded="expanded" @click="expanded = !expanded">{{ toggleLabel }}<ChevronDown :size="14" :class="{ rotated: expanded }" aria-hidden="true" /></button></li>
  </ol>
  <dl v-else class="value-object" :class="{ nested: depth > 0 }">
    <div v-for="(item, key) of (value as Record<string, unknown>)" :key="key" class="value-entry">
      <dt><CatalogFieldLabel :label="keyInfo[key]?.title ?? key" :field-key="key" :description="keyInfo[key]?.description" :titled="Boolean(keyInfo[key]?.title)" /></dt>
      <dd><CatalogValue :value="item" :depth="depth + 1" :markdown="key === 'description'" :allow-markdown="allowMarkdown" :base-href="baseHref" :describe="describe" :path="[...path, key]" /></dd>
    </div>
  </dl>
</template>

<style scoped>
.value-empty, .value-scalar { font-family: ui-monospace, 'Cascadia Code', monospace; font-size: var(--font-size-small); }
.value-number { font-variant-numeric: tabular-nums; font-size: var(--font-size-small); }
.value-empty { color: var(--muted); }
.value-text { white-space: pre-line; overflow-wrap: anywhere; }
a { color: var(--link); text-underline-offset: 3px; overflow-wrap: anywhere; }

.value-list { margin: 0; padding: 0; list-style: none; display: grid; gap: 0.35rem; }
.value-block-list > li, .value-cards > li {
  position: relative;
  padding-left: 1.75rem;
}
.value-block-list > li::before, .value-cards > li::before {
  content: attr(data-index);
  position: absolute;
  left: 0;
  top: 0.15rem;
  min-width: 1.25rem;
  color: var(--muted);
  font-variant-numeric: tabular-nums;
  font-size: var(--font-size-label);
  text-align: right;
}
.value-cards { gap: 0.75rem; }
.value-cards > li + li { padding-top: 0.75rem; border-top: 1px dashed var(--line); }
.value-cards > li + li::before { top: 0.9rem; }
.value-list.single > li { padding-left: 0; }
.value-list.single > li::before { content: none; }

.value-object { margin: 0; display: grid; gap: 0.4rem; }
.value-object.nested { padding-left: 0.85rem; border-left: 2px solid var(--line); }
.value-entry { display: grid; grid-template-columns: minmax(6rem, 11rem) minmax(0, 1fr); gap: 0.25rem 1rem; align-items: baseline; }
.value-entry dt { color: var(--muted); font-size: var(--font-size-small); font-weight: 500; overflow-wrap: break-word; }
.value-entry dd { margin: 0; min-width: 0; }

.value-table-wrap { max-width: 100%; overflow-x: auto; }
.value-table { width: 100%; border-collapse: collapse; font-size: var(--font-size-ui); }
.value-table th, .value-table td { padding: 0.45rem 0.75rem 0.45rem 0; text-align: left; vertical-align: top; border-bottom: 1px solid var(--line); }
.value-table th { color: var(--muted); font-size: var(--font-size-small); font-weight: 500; overflow-wrap: normal; }
.value-table th :deep(summary), .value-table th > :deep(.field-label) { white-space: nowrap; }
.value-table th :deep(.field-description) { max-width: 16rem; white-space: normal; }
.value-table tr:last-child td { border-bottom: 0; }
.value-table td { min-width: 5rem; }

.value-toggle-row { padding-left: 0 !important; }
.value-toggle-row::before { content: none !important; }
.value-toggle {
  display: inline-flex;
  align-items: center;
  gap: 0.3rem;
  margin-top: 0.5rem;
  padding: 0;
  border: 0;
  background: none;
  color: var(--link);
  font: inherit;
  font-size: var(--font-size-ui);
  cursor: pointer;
  text-decoration: underline;
  text-underline-offset: 3px;
}
.value-toggle svg { transition: transform 0.2s ease; }
.value-toggle svg.rotated { transform: rotate(180deg); }

@media (max-width: 48rem) {
  .value-entry { grid-template-columns: 1fr; gap: 0.15rem; }
  .value-object { gap: 0.6rem; }
  .value-table thead { display: none; }
  .value-table, .value-table tbody, .value-table tr, .value-table td { display: block; }
  .value-table tr { padding: 0.5rem 0; border-bottom: 1px solid var(--line); }
  .value-table tr:last-child { border-bottom: 0; }
  .value-table td { display: grid; grid-template-columns: minmax(4.5rem, max-content) minmax(0, 1fr); gap: 0.15rem 0.75rem; align-items: baseline; padding: 0.15rem 0; border: 0; min-width: 0; }
  .value-table td::before { content: attr(data-label); color: var(--muted); font-size: var(--font-size-label); overflow-wrap: anywhere; }
  .value-table td.raw-column::before { font-family: ui-monospace, 'Cascadia Code', monospace; }
}
</style>

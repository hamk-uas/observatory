<script setup lang="ts">
import { computed } from 'vue';
import { Lightbulb, TriangleAlert } from '@lucide/vue';
import type { DisplayFinding } from '../catalog/display-fields';
import { locale } from '../i18n';
import { useExplorer } from '../explorer';
import { formatNumber } from '@observatory/map-viewer/number-format';
import CatalogMarkdown from './CatalogMarkdown.vue';

const { messages } = useExplorer();
const props = defineProps<{ findings: readonly DisplayFinding[]; showPath?: boolean }>();

const groupedFindings = computed(() => {
  const groups = new Map<string, { key: string; finding: DisplayFinding; paths: string[] }>();
  const findings = props.showPath ? [...props.findings].sort((left, right) =>
    left.path.localeCompare(right.path, 'en', { numeric: true })
    || Number(left.severity === 'hint') - Number(right.severity === 'hint')) : props.findings;
  for (const finding of findings) {
    const links = (finding.links ?? []).map(link => [link.href, link.title]).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
    const key = JSON.stringify([finding.code, finding.severity, finding.message, finding.recommendation ?? null, links]);
    const group = groups.get(key);
    if (group) group.paths.push(finding.path);
    else groups.set(key, { key, finding, paths: [finding.path] });
  }
  const grouped = [...groups.values()];
  if (!props.showPath) return grouped;
  const remainingHints = new Set(grouped.filter(group => group.finding.severity === 'hint'));
  const ordered = grouped.filter(group => group.finding.severity !== 'hint').flatMap(warning => {
    const associated = [...remainingHints].filter(hint => hint.paths.some(path => warning.paths.includes(path)));
    associated.forEach(hint => remainingHints.delete(hint));
    return [warning, ...associated];
  });
  return [...ordered, ...remainingHints];
});

</script>

<template>
  <ul v-if="findings.length" class="finding-list">
    <li v-for="{ key, finding, paths } of groupedFindings" :key="key" class="finding" :class="`finding-${finding.severity}`">
      <span class="finding-icon" :title="finding.severity === 'hint' ? messages.browser.hint : messages.browser.schemaWarning">
        <Lightbulb v-if="finding.severity === 'hint'" :size="14" aria-hidden="true" />
        <TriangleAlert v-else :size="14" aria-hidden="true" />
        <span class="visually-hidden">{{ finding.severity === 'hint' ? messages.browser.hint : messages.browser.schemaWarning }}</span>
      </span>
      <div class="finding-body">
        <p class="finding-message">
          <span v-if="showPath && paths.length === 1" class="finding-path">{{ finding.path }}</span>
          <CatalogMarkdown :text="finding.message" inline />
          <span v-if="!showPath && paths.length > 1" class="finding-count">{{ messages.browser.scanOccurrences }}: {{ formatNumber(paths.length, locale) }}</span>
        </p>
        <details v-if="showPath && paths.length > 1" class="finding-occurrences">
          <summary>{{ messages.browser.scanOccurrences }}: {{ formatNumber(paths.length, locale) }}</summary>
          <ul><li v-for="(path, index) of paths" :key="index" class="finding-path">{{ path }}</li></ul>
        </details>
        <CatalogMarkdown v-if="finding.recommendation" :text="finding.recommendation" class="finding-recommendation" />
        <p v-if="finding.links?.length" class="finding-links">
          <template v-for="(link, index) of finding.links" :key="link.href"><template v-if="index > 0">, </template><a :href="link.href" rel="noreferrer" target="_blank">{{ link.title }}</a></template>
        </p>
      </div>
    </li>
  </ul>
</template>

<style scoped>
.finding-list {
  display: grid;
  gap: 0.5rem;
  margin: 0.5rem 0 0;
  padding: 0;
  list-style: none;
  font-size: var(--font-size-label);
  font-weight: 400;
  line-height: 1.55;
}
.finding { display: flex; align-items: flex-start; gap: 0.45rem; overflow-wrap: anywhere; }
.finding-icon { display: inline-flex; flex-shrink: 0; margin-top: 0.15rem; }
.finding-warning .finding-icon { color: var(--warning); }
.finding-hint .finding-icon { color: var(--link); }
.finding-body { display: grid; gap: 0.2rem; min-width: 0; }
.finding-body p { margin: 0; }
.finding-message { color: var(--text); font-weight: 500; }
.finding-count { display: inline-block; margin-left: 0.5rem; color: var(--muted); font-size: var(--font-size-label); }
.finding-occurrences { color: var(--muted); }
.finding-occurrences summary { cursor: pointer; }
.finding-occurrences ul { margin: 0.25rem 0; padding-left: 1.25rem; }
.finding-recommendation, .finding-links { color: var(--muted); }
.finding-path { margin-right: 0.4rem; font-family: ui-monospace, 'Cascadia Code', monospace; font-weight: 600; color: var(--muted); }
code { font-family: ui-monospace, 'Cascadia Code', monospace; font-size: 0.95em; }
a { color: var(--link); text-underline-offset: 3px; }
svg { flex-shrink: 0; stroke-width: 1.7; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip: rect(0 0 0 0); white-space: nowrap; }
</style>

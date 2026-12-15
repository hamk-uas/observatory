<script setup lang="ts">
import { Binary, CircleAlert, CircleCheck, CircleDashed, CircleMinus, ExternalLink, Link2, LoaderCircle, TriangleAlert } from '@lucide/vue';
import { computed, onBeforeUnmount, ref, shallowRef, watch } from 'vue';
import { embeddedReaderKind, resolveSTACHref } from '@observatory/data';
import type { EmbeddedMetadata, EmbeddedNode, STACCorrespondence } from '@observatory/data/embedded';
import { formatLabel } from '@observatory/map-viewer/labels';
import { useExplorer } from '../explorer';
import { locale } from '../i18n';
import { correspondenceKey, embeddedMetadataCache, embeddedNodeFacts, embeddedNodeView, type EmbeddedNodeView } from '../catalog/embedded-fields';
import CatalogFieldList from './CatalogFieldList.vue';

type EmbeddedModule = typeof import('@observatory/data/embedded');

/**
 * The metadata embedded in an asset's data (a Zarr store, a netCDF or TIFF file), read on request and shown apart from the
 * asset's STAC fields: its format, the conventions it uses, and each node's fields grouped by the schema that documents them,
 * with their STAC counterparts.
 */
const props = defineProps<{
  /** The asset's `href` and media type, as in STAC. */
  href: string; type?: string;
  /** URL of the STAC document holding the asset, for relative hrefs. */
  baseHref: string;
  /** The raw asset object and its document (an Item's properties with its top-level keys, or a Collection), to compare with. */
  asset?: Readonly<Record<string, unknown>>; document?: Readonly<Record<string, unknown>>;
}>();

const explorer = useExplorer();
const messages = computed(() => explorer.messages.embedded);
const source = computed(() => ({ href: resolveSTACHref(props.href, props.baseHref) ?? props.href, type: props.type }));
const kind = computed(() => embeddedReaderKind(source.value));
const state = ref<'idle' | 'loading' | 'loaded' | 'failed'>('idle');
const error = ref('');
const metadata = shallowRef<EmbeddedMetadata>();
const module = shallowRef<EmbeddedModule>();
const openNodes = ref(new Set<string>(['']));
let controller: AbortController | undefined;

// Metadata already read in this session, per data context and source; reading again only refreshes it on request.
const cache = embeddedMetadataCache(explorer.context.data);

async function read() {
  controller?.abort();
  const current = controller = new AbortController();
  state.value = 'loading';
  error.value = '';
  try {
    const loaded = module.value ??= await import('@observatory/data/embedded');
    const cacheKey = JSON.stringify(source.value);
    let result = cache.get(cacheKey);
    if (!result) {
      const { readNetCDFMetadataInWorker } = kind.value === 'netcdf' ? await import('@observatory/map-viewer/viewer/embedded-metadata') : { readNetCDFMetadataInWorker: undefined };
      result = await loaded.readEmbeddedMetadata(source.value, { context: explorer.context.data, signal: current.signal,
        development: import.meta.env.DEV, ...(readNetCDFMetadataInWorker ? { readNetCDF: readNetCDFMetadataInWorker } : {}) });
      cache.set(cacheKey, result);
      while (cache.size > 16) cache.delete(cache.keys().next().value!);
    }
    if (current.signal.aborted) return;
    metadata.value = result;
    state.value = 'loaded';
  } catch (caught) {
    if (current.signal.aborted) return;
    error.value = caught instanceof Error ? caught.message : String(caught);
    state.value = 'failed';
  }
}

watch(source, () => {
  controller?.abort();
  metadata.value = undefined;
  openNodes.value = new Set(['']);
  state.value = 'idle';
  const cached = cache.get(JSON.stringify(source.value));
  if (cached) void read();
}, { immediate: true });
onBeforeUnmount(() => controller?.abort());

const views = new Map<string, EmbeddedNodeView>();
watch(metadata, () => views.clear());
function view(node: EmbeddedNode): EmbeddedNodeView {
  let cached = views.get(node.path);
  if (!cached) {
    cached = embeddedNodeView(module.value!, metadata.value!, node, { context: explorer.context.data, locale, messages: messages.value,
      target: { asset: props.asset, document: props.document } });
    views.set(node.path, cached);
  }
  return cached;
}

function toggle(path: string, event: Event) {
  const open = (event.target as HTMLDetailsElement).open;
  const next = new Set(openNodes.value);
  if (open) next.add(path); else next.delete(path);
  openNodes.value = next;
}

const nodeLabel = (node: EmbeddedNode) => node.path === '' ? messages.value.root : node.path;
const noteText = (code: keyof typeof messages.value.notes, params: Readonly<Record<string, string | number>>) => formatLabel(messages.value.notes[code], params);
const stacField = (match: STACCorrespondence) => match.stacPath.map(String).join('.') || 'STAC';
const shortValue = (value: unknown) => {
  const text = typeof value === 'string' ? value : JSON.stringify(value);
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
};
const statusIcon = { same: CircleCheck, different: TriangleAlert, related: Link2, missing: CircleMinus } as const;
</script>

<template>
  <section v-if="kind" class="embedded" :aria-label="messages.heading[kind]">
    <header class="embedded-head">
      <Binary :size="18" aria-hidden="true" />
      <div>
        <h4>{{ messages.heading[kind] }}</h4>
        <p class="embedded-intro">{{ messages.intro }}</p>
      </div>
    </header>

    <div v-if="state === 'idle' || state === 'failed'" class="embedded-actions">
      <button type="button" class="utility-button" @click="read"><Binary :size="16" aria-hidden="true" />{{ messages.read }}</button>
      <p v-if="state === 'failed'" class="embedded-error" role="alert"><CircleAlert :size="14" aria-hidden="true" /><span>{{ messages.failed }}</span><code>{{ error }}</code></p>
    </div>
    <p v-else-if="state === 'loading'" class="embedded-status" role="status" aria-live="polite"><LoaderCircle class="spinning" :size="16" aria-hidden="true" />{{ messages.reading }}</p>

    <template v-else-if="metadata">
      <dl class="embedded-summary">
        <div><dt>{{ messages.format }}</dt><dd><a :href="metadata.format.specification" rel="noreferrer" target="_blank">{{ metadata.format.title }}</a></dd></div>
        <div><dt>{{ messages.readFrom }}</dt><dd><ul class="plain-list"><li v-for="url of metadata.sources" :key="url"><a :href="url" rel="noreferrer" target="_blank" class="url">{{ url }}</a></li></ul></dd></div>
        <div>
          <dt>{{ messages.conventions }}</dt>
          <dd>
            <ul v-if="metadata.conventions.length" class="plain-list convention-list">
              <li v-for="convention of metadata.conventions" :key="`${convention.id}:${convention.declaration}:${convention.schemaUri}`">
                <span class="convention-title">{{ convention.version ? `${convention.title} ${convention.version}` : convention.title }}</span>
                <span class="convention-declaration">{{ messages.declaration[convention.declaration] }}</span>
                <a v-if="convention.specification" :href="convention.specification" rel="noreferrer" target="_blank" class="convention-link">{{ messages.specification }}<ExternalLink :size="12" aria-hidden="true" /></a>
                <a v-if="convention.schemaUri" :href="convention.schemaUri" rel="noreferrer" target="_blank" class="convention-link">{{ messages.schema }}<ExternalLink :size="12" aria-hidden="true" /></a>
                <span v-if="!convention.known" class="convention-warning"><TriangleAlert :size="13" aria-hidden="true" />{{ messages.unknownConvention }}</span>
                <span v-if="convention.resolution === 'disallowed' || convention.resolution === 'unresolved'" class="convention-warning"><TriangleAlert :size="13" aria-hidden="true" />{{ messages.schemaUnavailable }}</span>
              </li>
            </ul>
            <span v-else class="muted">{{ messages.noConventions }}</span>
          </dd>
        </div>
      </dl>
      <ul v-if="metadata.notes.length || metadata.warnings.length" class="plain-list embedded-notes">
        <li v-for="note of metadata.notes" :key="note.code"><CircleDashed :size="14" aria-hidden="true" />{{ noteText(note.code, note.params) }}</li>
        <li v-if="metadata.warnings.length" class="warning"><TriangleAlert :size="14" aria-hidden="true" />{{ formatLabel(messages.warnings, { count: metadata.warnings.length }) }}</li>
      </ul>
      <p class="embedded-documentation">{{ messages.documentation }}</p>

      <h5 class="embedded-nodes-title">{{ formatLabel(messages.nodes, { count: metadata.nodes.length }) }}</h5>
      <details v-for="node of metadata.nodes" :key="node.path" class="embedded-node" :open="openNodes.has(node.path)" @toggle="toggle(node.path, $event)">
        <summary>
          <span class="node-type">{{ messages.nodeTypes[node.nodeType] }}</span>
          <code class="node-path">{{ nodeLabel(node) }}</code>
          <span class="node-facts">{{ embeddedNodeFacts(node, locale) }}</span>
          <span v-if="metadata.warnings.some(warning => warning.node === node.path)" class="node-warning"><TriangleAlert :size="13" aria-hidden="true" /><span class="visually-hidden">{{ formatLabel(messages.warnings, { count: metadata.warnings.filter(warning => warning.node === node.path).length }) }}</span></span>
        </summary>
        <template v-if="openNodes.has(node.path)">
          <ul v-if="view(node).warnings.length" class="plain-list node-warnings">
            <li v-for="warning of view(node).warnings" :key="warning.key"><CircleAlert :size="13" aria-hidden="true" /><code>{{ warning.path }}</code><span>{{ warning.message }}</span></li>
          </ul>
          <section v-for="group of view(node).groups" :key="group.key" class="field-group" :class="`group-${group.kind}`">
            <h6>{{ group.title }}<span v-if="group.subtitle" class="group-subtitle">{{ group.subtitle }}</span></h6>
            <CatalogFieldList :fields="group.fields" :base-href="metadata.href" :non-standard-label="messages.undocumented" :non-standard-title="messages.undocumentedField">
              <template #extra="{ field }">
                <ul v-if="view(node).correspondences.get(correspondenceKey(group.key, field.key))" class="plain-list stac-matches">
                  <li v-for="match of view(node).correspondences.get(correspondenceKey(group.key, field.key))" :key="`${match.entry.id}:${match.path.join('/')}`" :class="`status-${match.status}`" :title="match.entry.note">
                    <component :is="statusIcon[match.status]" :size="13" aria-hidden="true" />
                    <span>{{ formatLabel(messages.stac[match.status], { field: stacField(match) }) }}</span>
                    <span v-if="match.status === 'different' || match.status === 'related'" class="stac-value"><span class="visually-hidden">{{ messages.stacValue }}: </span><code>{{ shortValue(match.stacValue) }}</code></span>
                  </li>
                </ul>
              </template>
            </CatalogFieldList>
          </section>
        </template>
      </details>
    </template>
  </section>
</template>

<style scoped>
.embedded {
  margin-top: 1.25rem;
  padding: 1rem 1.1rem 1.1rem;
  border: 1px solid var(--border, var(--line));
  border-left: 4px solid var(--navy);
  border-radius: var(--radius-md);
  background: var(--surface-raised, var(--surface));
}
.embedded-head { display: flex; align-items: flex-start; gap: 0.6rem; color: var(--heading); }
.embedded-head svg { margin-top: 0.2rem; }
.embedded-head h4 { margin: 0; font-size: var(--font-size-body); }
.embedded-intro, .embedded-documentation { margin: 0.25rem 0 0; color: var(--text-muted, var(--muted)); font-size: var(--font-size-small); line-height: 1.5; }
.embedded-documentation { margin: 0.75rem 0 0; }
.embedded-actions { display: grid; gap: 0.6rem; justify-items: start; margin-top: 0.85rem; }
.embedded-status, .embedded-error { display: flex; flex-wrap: wrap; align-items: center; gap: 0.45rem; margin: 0.85rem 0 0; font-size: var(--font-size-ui); }
.embedded-error { color: var(--warning); }
.embedded-error code { flex-basis: 100%; overflow-wrap: anywhere; color: var(--text-muted, var(--muted)); font-size: var(--font-size-label); }
.embedded-summary { display: grid; gap: 0.5rem; margin: 0.9rem 0 0; font-size: var(--font-size-ui); }
.embedded-summary > div { display: grid; grid-template-columns: minmax(7rem, 0.5fr) minmax(0, 2fr); gap: 1rem; }
.embedded-summary dt { color: var(--text-muted, var(--muted)); font-weight: 600; }
.embedded-summary dd { min-width: 0; margin: 0; overflow-wrap: anywhere; }
.embedded a { color: var(--link); text-underline-offset: 3px; }
.plain-list { margin: 0; padding: 0; list-style: none; }
.url { font-family: ui-monospace, 'Cascadia Code', monospace; font-size: var(--font-size-label); }
.convention-list { display: grid; gap: 0.35rem; }
.convention-list li { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.6rem; }
.convention-title { font-weight: 600; }
.convention-declaration, .group-subtitle, .node-facts, .muted { color: var(--text-muted, var(--muted)); font-size: var(--font-size-label); }
.convention-link { display: inline-flex; align-items: center; gap: 0.2rem; font-size: var(--font-size-label); }
.convention-warning, .warning, .node-warning, .node-warnings { color: var(--warning); }
.convention-warning { display: inline-flex; align-items: center; gap: 0.25rem; flex-basis: 100%; font-size: var(--font-size-label); }
.embedded-notes { display: grid; gap: 0.3rem; margin-top: 0.75rem; font-size: var(--font-size-small); }
.embedded-notes li, .node-warnings li, .stac-matches li { display: flex; align-items: flex-start; gap: 0.35rem; overflow-wrap: anywhere; }
.embedded-nodes-title { margin: 1.1rem 0 0.4rem; font-size: var(--font-size-ui); color: var(--heading); }
.embedded-node { border-top: 1px solid var(--line); }
.embedded-node > summary {
  display: flex;
  flex-wrap: wrap;
  align-items: baseline;
  gap: 0.25rem 0.6rem;
  padding: 0.55rem 0;
  cursor: pointer;
}
.node-type { color: var(--text-muted, var(--muted)); font-size: var(--font-size-label); font-weight: 600; text-transform: uppercase; letter-spacing: 0.03em; }
.node-path { font-family: ui-monospace, 'Cascadia Code', monospace; font-weight: 600; overflow-wrap: anywhere; }
.node-facts { font-variant-numeric: tabular-nums; }
.node-warnings { display: grid; gap: 0.3rem; margin: 0.25rem 0 0.5rem; font-size: var(--font-size-label); }
.field-group { margin: 0.5rem 0 1rem; }
.field-group h6 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 0.25rem 0.6rem; margin: 0 0 0.35rem; font-size: var(--font-size-ui); color: var(--heading); }
.group-undocumented h6 { color: var(--warning); }
.stac-matches { display: grid; gap: 0.25rem; margin-top: 0.5rem; font-size: var(--font-size-label); }
.stac-matches .status-same { color: var(--green-deep, var(--green)); }
.stac-matches .status-different { color: var(--warning); }
.stac-matches .status-related, .stac-matches .status-missing { color: var(--text-muted, var(--muted)); }
.stac-value code { overflow-wrap: anywhere; }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
svg { flex-shrink: 0; stroke-width: 1.7; }
.spinning { animation: spin 1s linear infinite; }
@keyframes spin { to { transform: rotate(360deg); } }
@media (prefers-reduced-motion: reduce) { .spinning { animation: none; } }
@media (max-width: 48rem) {
  .embedded-summary > div { grid-template-columns: 1fr; gap: 0.2rem; }
}
</style>

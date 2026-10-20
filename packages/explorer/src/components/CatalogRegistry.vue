<script setup lang="ts">
import { computed, ref } from 'vue';
import { Plus, X } from '@lucide/vue';
import { builtinCatalogSource, catalogSourceTitle, parseCatalogSource, suggestCatalogKey, type CatalogRegistration } from '@observatory/data';
import { useExplorer } from '../explorer';

/**
 * Registering STAC catalogs in the STAC Browser: by URL or from the built-in quick-select list, and removing them.
 * The parent stores registrations in the page's URL.
 */
const props = defineProps<{ registrations: readonly CatalogRegistration[] }>();
const emit = defineEmits<{ update: [registrations: CatalogRegistration[]] }>();
const explorer = useExplorer();
const context = explorer.context.data;
const text = explorer.messages.registry;
const url = ref('');
const error = ref('');
// Built-in catalogs published as STAC register by their root URL; only constructed ones (such as TESSERA) by `builtin(<name>)`.
const builtins = computed(() => explorer.quickCatalogs().map(catalog => {
  const source = builtinCatalogSource(catalog);
  return { ...catalog, source, key: props.registrations.find(entry => entry.source === source)?.key };
}));

function register(source: string) {
  const existing = props.registrations.find(entry => entry.source === source);
  if (existing) { error.value = text.added.replace('{title}', catalogSourceTitle(existing.source, context)); return; }
  const key = suggestCatalogKey(source, props.registrations.map(entry => entry.key), context);
  emit('update', [...props.registrations, { key, source }]);
  error.value = '';
}
function submit() {
  const parsed = parseCatalogSource(url.value.trim(), context);
  if (!parsed || !('href' in parsed)) { error.value = text.invalidUrl; return; }
  register(parsed.href);
  if (!error.value) url.value = '';
}
function remove(key: string) {
  emit('update', props.registrations.filter(entry => entry.key !== key));
}
/** The root URL of a registered source; constructed built-in catalogs (`builtin(<name>)`) have none. */
function sourceHref(source: string): string | undefined {
  const parsed = parseCatalogSource(source, context);
  return parsed && 'href' in parsed ? parsed.href : undefined;
}
</script>

<template>
  <section class="catalog-registry" :aria-labelledby="'catalog-registry-heading'">
    <h3 id="catalog-registry-heading">{{ text.heading }}</h3>
    <p class="registry-intro">{{ text.intro }}</p>
    <form class="registry-form" @submit.prevent="submit">
      <label class="registry-url">
        <span>{{ text.url }}</span>
        <input v-model="url" type="url" inputmode="url" placeholder="https://example.org/stac/catalog.json" :aria-invalid="!!error || undefined" :aria-describedby="error ? 'catalog-registry-error' : undefined" @input="error = ''" />
      </label>
      <button class="registry-submit" type="submit"><Plus :size="16" aria-hidden="true" />{{ text.add }}</button>
    </form>
    <p v-if="error" id="catalog-registry-error" class="registry-error" role="alert">{{ error }}</p>
    <h4>{{ text.builtin }}</h4>
    <ul class="registry-builtins">
      <li v-for="catalog of builtins" :key="catalog.name">
        <button type="button" class="registry-chip" :disabled="!!catalog.key" :aria-pressed="!!catalog.key" :title="catalog.href ? `${catalog.description ?? catalog.title}\n${catalog.source}` : catalog.description" @click="register(catalog.source)">
          <Plus v-if="!catalog.key" :size="14" aria-hidden="true" />{{ catalog.title }}
        </button>
      </li>
    </ul>
    <h4>{{ text.registered }}</h4>
    <ul v-if="registrations.length" class="registry-list">
      <li v-for="entry of registrations" :key="entry.key">
        <span class="registry-title">{{ catalogSourceTitle(entry.source, context) }}</span>
        <span v-if="sourceHref(entry.source)" class="registry-source">{{ entry.source }}</span>
        <button type="button" class="registry-remove" :title="text.remove.replace('{title}', catalogSourceTitle(entry.source, context))" :aria-label="text.remove.replace('{title}', catalogSourceTitle(entry.source, context))" @click="remove(entry.key)"><X :size="16" aria-hidden="true" /></button>
      </li>
    </ul>
    <p v-else class="registry-empty">{{ text.none }}</p>
  </section>
</template>

<style scoped>
.catalog-registry { margin: 0 2.25rem 1.25rem; padding: 1rem 1.25rem; border: 1px solid var(--border); border-radius: var(--radius-md); background: var(--surface-raised); }
.catalog-registry h3 { margin: 0 0 0.35rem; color: var(--heading); font-size: 1.1rem; }
.catalog-registry h4 { margin: 1rem 0 0.5rem; color: var(--text-muted); font-size: var(--font-size-label); font-weight: 600; text-transform: uppercase; letter-spacing: 0.04em; }
.registry-intro { margin: 0 0 0.75rem; color: var(--text-muted); font-size: var(--font-size-small); }
.registry-form { display: flex; flex-wrap: wrap; align-items: flex-end; gap: 0.5rem; }
.registry-url { display: grid; flex: 1 1 18rem; gap: 0.25rem; font-size: var(--font-size-label); font-weight: 600; color: var(--text-muted); }
.registry-url input { min-width: 0; padding: 0.5rem 0.65rem; border: 1px solid var(--border); border-radius: 0.5rem; background: var(--surface); color: var(--text); font: inherit; font-size: var(--font-size-ui); font-weight: 400; }
.registry-url input[aria-invalid='true'] { border-color: var(--warning-border); }
.registry-submit { display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.5rem 0.9rem; border: 0; border-radius: 0.5rem; background: var(--green-deep); color: #fff; font: inherit; font-size: var(--font-size-ui); font-weight: 600; cursor: pointer; }
.registry-submit:hover { background: var(--green); }
.registry-error { margin: 0.5rem 0 0; color: var(--warning); font-size: var(--font-size-small); }
.registry-builtins, .registry-list { display: flex; flex-wrap: wrap; gap: 0.5rem; margin: 0; padding: 0; list-style: none; }
.registry-list { flex-direction: column; gap: 0.35rem; }
.registry-chip { display: inline-flex; align-items: center; gap: 0.35rem; padding: 0.35rem 0.8rem; border: 1px solid var(--green-border); border-radius: var(--radius-pill); background: var(--green-tint); color: var(--green-deep); font: inherit; font-size: var(--font-size-small); font-weight: 600; cursor: pointer; }
.registry-chip:hover:not(:disabled) { background: var(--green-selected); }
.registry-chip:disabled { border-color: var(--border); background: var(--surface); color: var(--text-muted); cursor: default; }
.registry-list li { display: flex; flex-wrap: wrap; align-items: center; gap: 0.25rem 0.6rem; padding: 0.35rem 0.25rem 0.35rem 0.6rem; border: 1px solid var(--border); border-radius: 0.5rem; }
.registry-title { font-weight: 600; }
.registry-source { flex: 1 1 12rem; min-width: 0; color: var(--text-muted); font-size: var(--font-size-label); overflow-wrap: anywhere; }
.registry-remove { display: grid; place-items: center; width: 2rem; height: 2rem; margin-left: auto; padding: 0; border: 0; border-radius: 50%; background: transparent; color: var(--text-muted); cursor: pointer; }
.registry-remove:hover { background: var(--surface); color: var(--warning); }
.registry-empty { margin: 0; color: var(--text-muted); font-size: var(--font-size-small); }
@media (max-width: 40rem) { .catalog-registry { margin: 0 1rem 1rem; } }
</style>

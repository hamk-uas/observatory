<script setup lang="ts">
import { Info } from '@lucide/vue';
import { defaultLayerInfoLabels, type LayerInfoLabels } from '../labels';
import { renderMarkdown } from '../markdown';
import type { RightsField, RightsSource } from '../viewer/layer-info';
import CatalogNodeLink from './CatalogNodeLink.vue';
defineProps<{ sources: readonly RightsSource[]; labels: LayerInfoLabels }>();
const allFields = (source: RightsSource): RightsField[] => [...source.fields, ...source.collection?.fields ?? []];
const fieldLabel = (field: RightsField, labels: LayerInfoLabels) => field.label
  ?? (field.key === 'providers' ? labels.providers ?? defaultLayerInfoLabels.providers : field.key);
/** The Item's own declarations and links, then its Collection's under their own heading. */
function groups(source: RightsSource): { key: string; title?: string; href?: string; catalogHref?: string; catalogPath?: readonly string[]; fields: RightsField[] }[] {
  return [{ key: 'item', fields: source.loading || source.error ? [] : source.fields, href: source.href, catalogHref: source.catalogHref, catalogPath: source.catalogPath },
    ...source.collection && !source.loading && !source.error ? [{ key: 'collection', ...source.collection }] : []];
}
</script>

<template>
  <section v-for="source in sources" :key="source.id" class="source-rights">
    <h4>{{ source.title }}</h4>
    <p v-if="source.loading" role="status">{{ labels.loading }}</p>
    <p v-else-if="source.error" role="alert">{{ source.error }}</p>
    <p v-else-if="!allFields(source).length">{{ labels.missing }}</p>
    <p v-else-if="!allFields(source).some(field => field.key === 'license')">{{ labels.noLicense }}</p>
    <template v-for="group in groups(source)" :key="group.key">
      <h5 v-if="group.title" class="collection-rights">{{ labels.collection ?? defaultLayerInfoLabels.collection }}: {{ group.title }}</h5>
      <dl v-if="group.fields.length">
        <template v-for="(field, index) in group.fields" :key="index">
          <dt>
            <details v-if="field.description" class="field-definition"><summary>{{ fieldLabel(field, labels) }}<Info :size="13" aria-hidden="true" /></summary><div class="field-description" v-html="renderMarkdown(field.description)" /></details>
            <template v-else>{{ fieldLabel(field, labels) }}</template>
          </dt>
          <dd>
            <ul v-if="field.providers" class="providers">
              <li v-for="(provider, providerIndex) in field.providers" :key="providerIndex">
                <span v-if="'text' in provider">{{ provider.text }}</span>
                <template v-else>
                  <a v-if="provider.href" :href="provider.href" target="_blank" rel="noopener noreferrer">{{ provider.name }}</a>
                  <span v-else class="provider-name">{{ provider.name }}</span>
                  <ul v-if="provider.roles.length" class="provider-roles">
                    <li v-for="(role, roleIndex) in provider.roles" :key="roleIndex">{{ labels.providerRoles?.[role] ?? defaultLayerInfoLabels.providerRoles?.[role] ?? role }}</li>
                  </ul>
                  <p v-if="provider.description">{{ provider.description }}</p>
                  <dl v-if="provider.extra.length"><template v-for="extra in provider.extra" :key="extra.key"><dt>{{ extra.label ?? extra.key }}</dt><dd>{{ extra.text }}</dd></template></dl>
                </template>
              </li>
            </ul>
            <a v-else-if="field.href" :href="field.href" target="_blank" rel="noopener noreferrer">{{ field.text }}</a>
            <span v-else>{{ field.text }}</span>
          </dd>
        </template>
      </dl>
      <nav v-if="group.catalogHref || group.href"><CatalogNodeLink v-if="group.catalogHref" :href="group.catalogHref" :path="group.catalogPath">{{ labels.catalog }}</CatalogNodeLink><a v-if="group.href" :href="group.href" target="_blank" rel="noopener noreferrer">{{ labels.document }}</a></nav>
    </template>
  </section>
</template>

<style scoped>
.source-rights { border-top: 1px solid var(--border); padding-top: 0.65rem; margin-top: 0.65rem; }
h4 { margin: 0 0 0.35rem; }
h5 { margin: 0.65rem 0 0.25rem; font-size: inherit; }
p { margin: 0.4rem 0; }
dl { margin: 0.5rem 0; }
dt { font-weight: 700; }
.field-definition summary { display: inline-flex; align-items: center; gap: 0.35rem; list-style: none; cursor: pointer; }
.field-definition summary::-webkit-details-marker { display: none; }
.field-description { font-weight: 400; white-space: normal; }
.field-description :deep(p) { margin: 0.25rem 0; }
dd { margin: 0.2rem 0 0.5rem; white-space: pre-wrap; overflow-wrap: anywhere; }
nav { display: flex; flex-wrap: wrap; gap: 0.75rem; }
a { color: var(--link); text-decoration: underline; }
.providers, .provider-roles { list-style: none; padding: 0; margin: 0; }
.providers > li + li { margin-top: 0.65rem; }
.providers a, .provider-name { font-weight: 600; }
.provider-roles { display: flex; flex-wrap: wrap; gap: 0.25rem; margin-top: 0.25rem; }
.provider-roles li { border: 1px solid var(--border); border-radius: 0.25rem; padding: 0.1rem 0.35rem; font-size: 0.85em; }
</style>

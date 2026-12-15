<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue';
import { ArrowUpRight, Map, Check, Plus } from '@lucide/vue';
import { DataFeature } from '@observatory/data';
import type { ChunkVariable } from '@observatory/data/ndarray';
import FeatureSourceControl from '@observatory/map-viewer/components/FeatureSourceControl.vue';
import { defaultViewerLabels } from '@observatory/map-viewer/labels';
import { useFeatureViewer } from '@observatory/map-viewer/viewer/useFeatureViewer';
import { createFeatureSource, hasViewerAssets } from '@observatory/map-viewer/viewer/feature-source';
import { isDataLayer, type LayerUncertaintyBinding } from '@observatory/map-viewer/viewer/layers';
import { useDataWorkspace } from '../viewer/data-workspace';
import { locale } from '../i18n';
import { metadataFixLabels, samplingLabels } from '../viewer/viewer-labels';
import { useExplorer } from '../explorer';

const props = defineProps<{ feature: DataFeature; path: string[]; variables: readonly ChunkVariable[]; selected: readonly string[] }>();
const workspace = useDataWorkspace();
const explorer = useExplorer();
const { messages } = explorer;
const source = createFeatureSource(explorer.context);
source.rememberFeature(props.feature);
const requested: string[] = [];
const existing = workspace.selection.value.features.find(feature => JSON.stringify(feature.path) === JSON.stringify(props.path));
const existingUncertainties = computed(() => {
  const feat = workspace.selection.value.features.find(f => JSON.stringify(f.path) === JSON.stringify(props.path));
  const map: Record<string, readonly LayerUncertaintyBinding[] | undefined> = {};
  for (const layer of workspace.selection.value.layers.filter(isDataLayer)) {
    if (layer.featureId === feat?.id && layer.uncertainty !== undefined) map[layer.variable] = layer.uncertainty;
  }
  return map;
});
const userEditedUncertainty = reactive<Record<string, boolean>>({});
const state = useFeatureViewer(() => props.feature.href, () => requested, () => undefined, explorer.resolveHref, source, undefined, () => existingUncertainties.value);
const selected = ref(props.selected.length ? [...props.selected] : workspace.selection.value.layers.filter(isDataLayer).filter(layer => layer.featureId === existing?.id).map(layer => layer.variable));
const variables = computed(() => state.variables.value.length ? state.variables.value : props.variables);
watch(state.variables, values => {
  if (!values.length) return;
  selected.value = selected.value.filter(name => values.some(variable => variable.name === name));
}, { immediate: true });
const viewer = reactive({ ...state, variables, selected });
const error = ref('');
const adding = ref(false);
const text = {
  en: { source: 'Source', variables: 'Variables', view: 'View data', add: 'Add to view', open: 'Reopen viewer', newTab: 'Switch to the Data viewer tab, or open it again', adding: 'Adding...', added: 'Added to view' },
  fi: { source: 'Lähde', variables: 'Muuttujat', view: 'Näytä data', add: 'Lisää näkymään', open: 'Avaa datanäkymä uudelleen', newTab: 'Siirry datanäkymän välilehdelle tai avaa se uudelleen', adding: 'Lisätään...', added: 'Lisätty näkymään' },
  sv: { source: 'Källa', variables: 'Variabler', view: 'Visa data', add: 'Lägg till i vyn', open: 'Öppna datavyn igen', newTab: 'Byt till datavyns flik eller öppna den igen', adding: 'Lägger till...', added: 'Tillagd i vyn' },
}[locale];
const labels = { ...defaultViewerLabels, source: text.source, variables: text.variables, sampling: samplingLabels[locale], metadataFix: metadataFixLabels[locale],
  retry: messages.browser.retry, loading: messages.browser.loadingNode, hints: messages.browser.hints,
  readMore: messages.browser.showMore, readLess: messages.browser.showLess };
const hasData = computed(() => workspace.peerConnected.value && workspace.selection.value.layers.length > 0);
const supported = computed(() => hasViewerAssets(props.feature, explorer.context.sourceAdapters));
const selectedUncertainties = computed(() => {
  const result: Record<string, readonly LayerUncertaintyBinding[] | undefined> = {};
  for (const name of selected.value) {
    const current = state.uncertainty[name];
    if (userEditedUncertainty[name] || current?.length) result[name] = current ?? [];
  }
  return result;
});
const added = computed(() => {
  if (!workspace.peerConnected.value) return false;
  const feature = workspace.selection.value.features.find(feature => JSON.stringify(feature.path) === JSON.stringify(props.path));
  const dataLayers = workspace.selection.value.layers.filter(isDataLayer).filter(layer => layer.featureId === feature?.id);
  return !!feature && selected.value.length > 0 && selected.value.every(name => {
    const found = dataLayers.find(l => l.variable === name);
    if (!found) return false;
    const desired = selectedUncertainties.value[name];
    if (desired === undefined) return true;
    return JSON.stringify(found.uncertainty ?? []) === JSON.stringify(desired);
  });
});
function onUpdateUncertainty(variable: string, bindings: LayerUncertaintyBinding[]) {
  userEditedUncertainty[variable] = true;
  state.setVariableUncertainty(variable, bindings);
}
async function add() {
  adding.value = true;
  error.value = '';
  try {
    if (!workspace.tabs.value) throw new Error(messages.workspace.unavailable);
    await workspace.tabs.value.add(
      props.path,
      selected.value,
      Object.keys(selectedUncertainties.value).length ? selectedUncertainties.value : undefined,
    );
  }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
  finally { adding.value = false; }
}
function openViewer() {
  error.value = '';
  try {
    if (!workspace.tabs.value) throw new Error(messages.workspace.unavailable);
    workspace.tabs.value.open('viewer');
  }
  catch (cause) { error.value = cause instanceof Error ? cause.message : String(cause); }
}
</script>

<template>
  <FeatureSourceControl class="catalog-source-preview" :viewer="viewer" :labels="labels" :locale="locale" embedded :auto-select-single="state.status.value !== 'preparing'" @choose="selected = $event" @update:uncertainty="onUpdateUncertainty">
    <template #actions>
      <p v-if="error" role="alert">{{ error }}</p>
      <div v-if="supported" class="viewer-actions">
        <button class="utility-button add-to-view view-data" type="button" :title="hasData ? undefined : text.newTab" :disabled="!selected.length || added || adding" :aria-busy="adding || undefined" @click="add"><component :is="added ? Check : hasData ? Plus : Map" :size="16" aria-hidden="true" />{{ adding ? text.adding : added ? text.added : hasData ? text.add : text.view }}<ArrowUpRight v-if="!hasData" class="new-tab-icon" :size="14" aria-hidden="true" /></button>
        <button v-if="hasData" class="utility-button open-viewer" type="button" :title="text.newTab" @click="openViewer"><Map :size="16" aria-hidden="true" />{{ text.open }}<ArrowUpRight class="new-tab-icon" :size="14" aria-hidden="true" /></button>
      </div>
    </template>
  </FeatureSourceControl>
</template>

<style scoped>
.catalog-source-preview { margin-block: 0.75rem; }
.catalog-source-preview :deep(.map-control) { --control-ink: var(--text); --control-active: var(--accent); }
.viewer-actions { display: flex; flex-wrap: wrap; gap: 0.5rem; margin-top: 0.75rem; }
.viewer-actions button { max-width: 100%; cursor: pointer; }
.viewer-actions svg { flex: none; }
</style>
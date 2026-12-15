<script setup lang="ts">
import { computed, reactive, ref, watch, type UnwrapNestedRefs } from 'vue';
import { ArrowLeft, Check, RotateCw, Settings2, Square, TriangleAlert } from '@lucide/vue';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { defaultSamplingLabels, formatLabel, type ViewerLabels } from '../labels';
import type { useFeatureViewer } from '../viewer/useFeatureViewer';
import type { LayerUncertaintyBinding } from '../viewer/layers';
import MapSelector from './MapSelector.vue';
import DescriptionText from './DescriptionText.vue';
import NetCDFNotice from './NetCDFNotice.vue';
import { formatUnit } from '../units';
import { formatNumber } from '@observatory/data/number-format';

const props = withDefaults(defineProps<{ viewer: UnwrapNestedRefs<ReturnType<typeof useFeatureViewer>>; labels: ViewerLabels; locale?: string; inline?: boolean; embedded?: boolean; autoSelectSingle?: boolean }>(), { locale: 'en' });
const emit = defineEmits<{ back: []; choose: [names: string[]]; 'update:uncertainty': [variable: string, bindings: LayerUncertaintyBinding[]] }>();
const expanded = defineModel<boolean>('expanded', { default: false });
const settingsOpen = ref(false);
const aggregation = ref('');
watch(() => props.viewer.raster, raster => {
  aggregation.value = raster?.groups.find(group => group.variables.some(variable => props.viewer.selected.includes(variable.name)))?.id ?? raster?.groups[0]?.id ?? '';
}, { immediate: true });
const activeGroup = computed(() => props.viewer.raster?.groups.find(group => group.id === aggregation.value));
const visibleVariables = computed(() => activeGroup.value?.variables ?? props.viewer.variables);
const companionPool = computed(() => activeGroup.value?.companions ?? activeGroup.value?.variables ?? props.viewer.variables);
const splitUncertainty = reactive<Record<string, boolean>>({});
const uncertaintyExpanded = reactive<Record<string, boolean>>({});
watch(() => props.viewer.uncertainty, unc => {
  if (!unc) return;
  for (const [varName, bindings] of Object.entries(unc)) {
    if (bindings?.length && uncertaintyExpanded[varName] === undefined) uncertaintyExpanded[varName] = true;
    if (bindings?.some(b => b.role === 'random' || b.role === 'systematic') && splitUncertainty[varName] === undefined) {
      splitUncertainty[varName] = true;
    }
  }
}, { immediate: true, deep: true });

function isUncertaintyOpen(variable: ChunkVariable): boolean {
  if (uncertaintyExpanded[variable.name] !== undefined) return uncertaintyExpanded[variable.name]!;
  return (props.viewer.uncertainty?.[variable.name]?.length ?? 0) > 0
    || (variable.related ?? []).some(r => ['standard_error', 'random_uncertainty', 'systematic_uncertainty'].includes(r.relation));
}

function companionCandidates(variable: ChunkVariable) {
  const declaredSet = new Set((variable.related ?? [])
    .filter(r => ['standard_error', 'random_uncertainty', 'systematic_uncertainty'].includes(r.relation))
    .map(r => r.column));
  return companionPool.value.filter(candidate => candidate.name !== variable.name).map(candidate => {
    const shortName = candidate.name.includes('::') ? candidate.name.slice(candidate.name.indexOf('::') + 2) : candidate.name;
    const isDeclared = declaredSet.has(candidate.name) || declaredSet.has(shortName);
    return {
      value: candidate.name,
      label: isDeclared
        ? formatLabel(props.labels.sampling.uncertaintyMetadata ?? defaultSamplingLabels.uncertaintyMetadata!, { variable: shortName })
        : shortName,
    };
  });
}

function bindingForRole(varName: string, role: LayerUncertaintyBinding['role']): string {
  return props.viewer.uncertainty?.[varName]?.find(b => b.role === role)?.variable ?? '';
}

function updateBindings(varName: string, next: LayerUncertaintyBinding[]) {
  props.viewer.setVariableUncertainty?.(varName, next);
  emit('update:uncertainty', varName, next);
}

function toggleSplitUncertainty(varName: string, split: boolean) {
  splitUncertainty[varName] = split;
  const current = props.viewer.uncertainty?.[varName] ?? [];
  if (split) {
    const retained = current.filter(b => b.role === 'random' || b.role === 'systematic');
    updateBindings(varName, retained);
  } else {
    const first = current[0]?.variable;
    updateBindings(varName, first ? [{ variable: first, role: 'standard_error' }] : []);
  }
}

function setStandardUncertainty(varName: string, target: string) {
  updateBindings(varName, target ? [{ variable: target, role: 'standard_error' }] : []);
}

function setComponentUncertainty(varName: string, role: 'random' | 'systematic', target: string) {
  const others = (props.viewer.uncertainty?.[varName] ?? []).filter(b => b.role !== role && (b.role === 'random' || b.role === 'systematic'));
  const next = target ? [...others.filter(b => b.variable !== target), { variable: target, role }] : others;
  updateBindings(varName, next);
}
const deselected = new Set<string>();
watch([visibleVariables, () => props.autoSelectSingle], ([values, enabled]) => {
  if (!enabled) return;
  const selected = props.viewer.raster && values.length
    ? props.viewer.selected.filter(name => values.some(variable => variable.name === name))
    : [...props.viewer.selected];
  const name = values.length === 1 ? values[0]!.name : undefined;
  if (name && !deselected.has(name) && !selected.includes(name)) selected.push(name);
  if (selected.length !== props.viewer.selected.length || selected.some((value, index) => value !== props.viewer.selected[index])) emit('choose', selected);
}, { immediate: true });
const selectedVariables = computed(() => props.viewer.variables.filter(variable => props.viewer.selected.includes(variable.name)));
const timezoneWarning = computed(() => props.viewer.warnings.find(message => message.includes('UTC is assumed')));
const otherWarnings = computed(() => props.viewer.warnings.filter(message => message !== timezoneWarning.value));
function choose(name: string, checked: boolean) {
  if (checked) deselected.delete(name); else deselected.add(name);
  emit('choose', checked ? [...props.viewer.selected, name] : props.viewer.selected.filter(value => value !== name));
}
</script>

<template>
  <div class="source-control">
    <component :is="embedded ? 'div' : MapSelector" v-bind="embedded ? {} : { expanded, label: labels.source, value: viewer.title, floating: !inline }" @update:expanded="expanded = $event">
      <section class="source-details" :class="{ 'map-control-surface': !embedded, 'map-floating-panel': !inline && !embedded, 'is-embedded': embedded }" tabindex="0" :aria-label="labels.source">
        <header><button v-if="!embedded" type="button" @click="emit('back')" :title="labels.back" :aria-label="labels.back" class="icon-button"><ArrowLeft :size="18" /></button><h1>{{ viewer.title }}</h1><button v-if="!viewer.raster" type="button" class="icon-button" :title="labels.sampling.settings" :aria-label="labels.sampling.settings" :aria-expanded="settingsOpen" @click="settingsOpen = !settingsOpen"><Settings2 :size="18" /></button></header>
        <NetCDFNotice :rewrites="viewer.rewrites ?? []" :compatibility="viewer.raster?.compatibility" :labels="labels.metadataFix" />
        <label v-if="viewer.raster && viewer.raster.groups.length > 1" class="aggregation">{{ labels.sampling.aggregation }}<select v-model="aggregation"><option v-for="group in viewer.raster.groups" :key="group.id" :value="group.id">{{ group.label }}</option></select></label>
        <DescriptionText :text="typeof viewer.feature?.effectiveProperties.description === 'string' ? viewer.feature.effectiveProperties.description : undefined" :base-href="viewer.feature?.href" :more="labels.readMore" :less="labels.readLess" />
        <p v-if="viewer.status === 'preparing'" role="status">{{ labels.loading }}</p>
        <p v-if="timezoneWarning" class="warning" role="status"><TriangleAlert :size="16" aria-hidden="true" />{{ timezoneWarning }}</p>
        <details v-if="otherWarnings.length"><summary>{{ labels.hints }} ({{ formatNumber(otherWarnings.length, locale) }})</summary><p v-for="warning in otherWarnings" :key="warning" class="warning">{{ warning }}</p></details>
        <details v-if="viewer.variables.length" class="variables" :open="embedded"><summary>{{ labels.variables }} ({{ formatNumber(viewer.selected.length, locale) }}/{{ formatNumber(viewer.variables.length, locale) }})</summary><fieldset><div v-for="variable in visibleVariables" :key="variable.name" class="variable-option"><label><input type="checkbox" :checked="viewer.selected.includes(variable.name)" @change="choose(variable.name, ($event.target as HTMLInputElement).checked)" /><span>{{ variable.metadata?.title ?? variable.name }}</span><small v-if="variable.metadata?.unit ?? variable.metadata?.units">{{ formatUnit(variable.metadata?.unit ?? variable.metadata?.units) }}</small><small v-if="variable.related?.length">+ {{ variable.related.map(relation => relation.column.includes('::') ? relation.column.slice(relation.column.indexOf('::') + 2) : relation.column).join(', ') }}</small></label><DescriptionText :text="typeof variable.metadata?.description === 'string' ? variable.metadata.description : undefined" :base-href="viewer.feature?.href" :more="labels.readMore" :less="labels.readLess" /><div v-if="viewer.selected.includes(variable.name) && companionCandidates(variable).length" class="uncertainty-pairing"><button v-if="!isUncertaintyOpen(variable)" type="button" class="uncertainty-open" :data-uncertainty-open="variable.name" @click="uncertaintyExpanded[variable.name] = true">+ {{ labels.sampling.uncertainty ?? defaultSamplingLabels.uncertainty }}</button><template v-else><label v-if="!splitUncertainty[variable.name]" class="uncertainty-field"><span>{{ labels.sampling.uncertainty ?? defaultSamplingLabels.uncertainty }}</span><select :data-uncertainty-select="variable.name" :value="bindingForRole(variable.name, 'standard_error')" @change="setStandardUncertainty(variable.name, ($event.target as HTMLSelectElement).value)"><option value="">{{ labels.sampling.uncertaintyNone ?? defaultSamplingLabels.uncertaintyNone }}</option><option v-for="cand in companionCandidates(variable)" :key="cand.value" :value="cand.value">{{ cand.label }}</option></select></label><template v-else><label class="uncertainty-field"><span>{{ labels.sampling.uncertaintyRandom ?? defaultSamplingLabels.uncertaintyRandom }}</span><select :data-uncertainty-random="variable.name" :value="bindingForRole(variable.name, 'random')" @change="setComponentUncertainty(variable.name, 'random', ($event.target as HTMLSelectElement).value)"><option value="">{{ labels.sampling.uncertaintyNone ?? defaultSamplingLabels.uncertaintyNone }}</option><option v-for="cand in companionCandidates(variable)" :key="cand.value" :value="cand.value">{{ cand.label }}</option></select></label><label class="uncertainty-field"><span>{{ labels.sampling.uncertaintySystematic ?? defaultSamplingLabels.uncertaintySystematic }}</span><select :data-uncertainty-systematic="variable.name" :value="bindingForRole(variable.name, 'systematic')" @change="setComponentUncertainty(variable.name, 'systematic', ($event.target as HTMLSelectElement).value)"><option value="">{{ labels.sampling.uncertaintyNone ?? defaultSamplingLabels.uncertaintyNone }}</option><option v-for="cand in companionCandidates(variable)" :key="cand.value" :value="cand.value">{{ cand.label }}</option></select></label></template><label v-if="companionCandidates(variable).length > 1 || splitUncertainty[variable.name]" class="uncertainty-split"><input type="checkbox" :data-uncertainty-split="variable.name" :checked="!!splitUncertainty[variable.name]" @change="toggleSplitUncertainty(variable.name, ($event.target as HTMLInputElement).checked)" /><span>{{ labels.sampling.uncertaintySplit ?? defaultSamplingLabels.uncertaintySplit }}</span></label></template></div></div></fieldset></details>
        <form v-if="settingsOpen && !viewer.raster" class="sampling" @submit.prevent="viewer.apply()">
          <label>{{ labels.sampling.startColumn }}<input v-model="viewer.settings.startColumn" required /></label>
          <label>{{ labels.sampling.endColumn }}<input v-model="viewer.settings.endColumn" /></label>
          <label><span>{{ labels.sampling.irregular }}</span><input v-model="viewer.settings.irregular" type="checkbox" /></label>
          <label>{{ labels.sampling.format }}<select v-model="viewer.settings.timestampFormat"><option value="yyyyMMddHHmm">yyyyMMddHHmm</option><option value="iso8601">ISO 8601</option><option value="yyyy">{{ labels.sampling.year }}</option><option value="yyyy-MM">{{ labels.sampling.month }}</option></select></label>
          <label v-if="!viewer.settings.irregular">{{ labels.sampling.calendarStep }}<input v-model="viewer.settings.calendarStep" placeholder="P1Y, P3M, P1D, PT6H, PT30M, PT1S" /></label>
          <label v-if="!viewer.settings.irregular && !viewer.settings.calendarStep">{{ labels.sampling.period }}<input v-model.number="viewer.settings.minutes" type="number" min="0.0000166666666667" step="any" required /></label>
          <label v-if="!viewer.settings.irregular">{{ labels.sampling.origin }}<input v-model="viewer.settings.origin" placeholder="2026-01-01T00:40:00Z" /></label>
          <label>{{ labels.sampling.offset }}<input v-model="viewer.settings.offset" type="number" min="-840" max="840" step="1" :placeholder="labels.sampling.offsetPlaceholder" /></label>
          <label>{{ labels.sampling.assetEnd }}<select v-model="viewer.settings.assetEnd"><option value="inclusive">{{ labels.sampling.inclusive }}</option><option value="exclusive">{{ labels.sampling.exclusive }}</option></select></label>
          <label v-for="variable in selectedVariables" :key="variable.name">{{ formatLabel(labels.sampling.quality, { variable: variable.name }) }}<select v-model="viewer.quality[variable.name]"><option value="">{{ labels.sampling.qualityNone }}</option><option v-for="companion in viewer.variables.filter(value => value.name !== variable.name)" :key="companion.name" :value="companion.name">{{ companion.name }}</option></select></label>
          <button type="submit" class="apply-button"><Check :size="16" />{{ labels.sampling.apply }}</button>
        </form>
        <p v-if="viewer.error" role="alert" class="warning">{{ viewer.error }}</p>
        <details v-if="viewer.failures.length" open><summary>{{ formatLabel(labels.sampling.failed, { count: formatNumber(viewer.failures.length, locale) }) }}</summary><p v-for="failure in viewer.failures" :key="failure.id" role="alert" class="warning">{{ failure.id }}: {{ failure.message }}</p></details>
        <div v-if="!embedded" class="load-status"><span role="status">{{ labels.sampling.status[viewer.status] }}<template v-if="viewer.expected"> · {{ formatNumber(viewer.loaded, locale) }}/{{ formatNumber(viewer.expected, locale) }}</template></span><button v-if="viewer.status === 'loading'" class="icon-button" type="button" :title="labels.sampling.stop" :aria-label="labels.sampling.stop" @click="viewer.cancel()"><Square :size="16" /></button><button v-else class="icon-button" type="button" :title="labels.retry" :aria-label="labels.retry" @click="viewer.retry()"><RotateCw :size="16" /></button></div>
        <slot name="actions" />
      </section>
    </component>
    <p v-if="!embedded && (timezoneWarning || viewer.error)" class="collapsed-warning map-control" :style="{ visibility: expanded ? 'hidden' : undefined }" role="status"><TriangleAlert :size="16" aria-hidden="true" />{{ viewer.error || timezoneWarning }}</p>
  </div>
</template>

<style scoped>
.source-control { min-width: 0; overflow-wrap: anywhere; }
.aggregation { display: grid; gap: 0.35rem; margin-block: 1rem; font-size: 0.875rem; }
.aggregation select { max-width: 100%; min-width: 0; padding: 0.5rem; font: inherit; color: var(--text); background: var(--surface-raised); border: 1px solid var(--border); border-radius: 4px; }
.source-details { box-sizing: border-box; width: min(27rem, calc(100vw - 2rem)); max-width: 100%; padding: 0.8rem; color: var(--text); }
.source-details.is-embedded { width: 100%; padding: 0; }
.collapsed-warning { display: flex; align-items: start; gap: 0.4rem; max-width: 23rem; font-size: 0.75rem; line-height: 1.5; margin: 0.4rem 0 0; text-shadow: 0 1px 4px #000; }
.collapsed-warning svg { flex-shrink: 0; margin-top: 0.2rem; }
header { display: flex; align-items: center; gap: 0.5rem; }
h1 { margin: 0; flex: 1; min-width: 0; font-size: 1.05rem; color: var(--heading); }
.icon-button { display: inline-grid; place-items: center; flex-shrink: 0; width: 2.5rem; height: 2.5rem; border: 1px solid var(--border); border-radius: 4px; background: transparent; color: var(--text); cursor: pointer; }
.warning { display: flex; gap: 0.4rem; font-size: 0.8125rem; line-height: 1.5; color: var(--text); }
.warning svg { flex-shrink: 0; margin-top: 0.2rem; color: #bd7400; }
summary { cursor: pointer; font-size: 0.875rem; padding: 0.5rem 0; }
fieldset { display: grid; grid-template-columns: minmax(0, 1fr); gap: 0.75rem; border: 0; margin: 0; padding: 0.4rem 0; }
.variable-option { padding-bottom: 0.5rem; border-bottom: 1px solid var(--border); }
.uncertainty-pairing { display: grid; gap: 0.45rem; margin: 0.45rem 0 0.15rem 1.25rem; }
.uncertainty-open { justify-self: start; padding: 0.25rem 0.55rem; border: 1px dashed var(--border); border-radius: 4px; background: transparent; color: var(--text-muted); font: inherit; font-size: 0.75rem; cursor: pointer; }
.uncertainty-open:hover { border-color: var(--accent); color: var(--text); }
.uncertainty-field { display: flex; flex-direction: column; align-items: stretch; gap: 0.25rem; font-size: 0.75rem; font-weight: 600; color: var(--text-muted); }
.uncertainty-field select { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.4rem 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.8125rem; font-weight: 400; }
.uncertainty-split { display: flex; align-items: center; gap: 0.35rem; font-size: 0.75rem; color: var(--text-muted); }
.uncertainty-split input { margin: 0; accent-color: var(--accent); }
fieldset label { display: flex; align-items: start; gap: 0.3rem; font-size: 0.8125rem; min-width: 0; flex-wrap: wrap; }
fieldset small { color: var(--text-muted); }
fieldset input { margin-top: 0.2rem; accent-color: var(--accent); }
.sampling { display: grid; gap: 0.65rem; padding-top: 0.5rem; border-top: 1px solid var(--border); }
.sampling label { display: flex; flex-direction: column; gap: 0.3rem; font-size: 0.75rem; min-width: 0; }
.sampling input, .sampling select { box-sizing: border-box; min-width: 0; width: 100%; padding: 0.45rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; font-size: 0.875rem; }
.apply-button { display: inline-flex; align-items: center; justify-content: center; gap: 0.4rem; padding: 0.6rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; cursor: pointer; }
.load-status { display: flex; align-items: center; justify-content: space-between; gap: 0.5rem; margin-top: 0.5rem; font-size: 0.75rem; }
</style>
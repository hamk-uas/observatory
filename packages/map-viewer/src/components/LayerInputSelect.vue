<script setup lang="ts">
import { computed, nextTick, ref, useId } from 'vue';
import { Calculator, ChartNoAxesColumnIncreasing, ChevronDown, Map as MapIcon, Pentagon } from '@lucide/vue';
import type { ComputeInputOption } from '../viewer/layers';

const props = defineProps<{ options: readonly ComputeInputOption[]; label: string }>();
const model = defineModel<string>({ required: true });
const id = useId();
const open = ref(false);
const active = ref(0);
const button = ref<HTMLButtonElement>();
const list = ref<HTMLElement>();
const selected = computed(() => props.options.find(option => option.id === model.value));
const icon = (option: ComputeInputOption) => option.kind === 'geometry' ? Pentagon : option.kind === 'series' ? ChartNoAxesColumnIncreasing : MapIcon;
function close() { open.value = false; }
function choose(index: number) {
  const option = props.options[index];
  if (!option) return;
  model.value = option.id;
  close();
  button.value?.focus();
}
async function reveal() {
  open.value = true;
  active.value = Math.max(0, props.options.findIndex(option => option.id === model.value));
  await nextTick();
  list.value?.children[active.value]?.scrollIntoView?.({ block: 'nearest' });
}
function key(event: KeyboardEvent) {
  if (event.key === 'Escape' && open.value) { event.stopPropagation(); event.preventDefault(); close(); return; }
  if (event.key === 'Tab') { close(); return; }
  if (['ArrowDown', 'ArrowUp', 'Home', 'End', 'Enter', ' '].includes(event.key)) {
    event.preventDefault();
    if (!open.value) { void reveal(); return; }
    if (event.key === 'Enter' || event.key === ' ') { choose(active.value); return; }
    active.value = event.key === 'Home' ? 0 : event.key === 'End' ? props.options.length - 1
      : Math.max(0, Math.min(props.options.length - 1, active.value + (event.key === 'ArrowDown' ? 1 : -1)));
  } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
    const index = props.options.findIndex((option, index) => index > active.value && option.title.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase()));
    const match = index < 0 ? props.options.findIndex(option => option.title.toLocaleLowerCase().startsWith(event.key.toLocaleLowerCase())) : index;
    if (match >= 0) { event.preventDefault(); active.value = match; if (!open.value) choose(match); }
  }
  void nextTick(() => list.value?.children[active.value]?.scrollIntoView?.({ block: 'nearest' }));
}
</script>

<template>
  <div class="layer-input-select" data-selector-escape @focusout="event => { if (!(event.currentTarget as HTMLElement).contains(event.relatedTarget as Node | null)) close(); }" @keydown="key">
    <span :id="`${id}-label`" class="input-label">{{ label }}</span>
    <button ref="button" type="button" class="selection" role="combobox" aria-haspopup="listbox" aria-required="true" :aria-expanded="open" :aria-controls="`${id}-options`" :aria-labelledby="`${id}-label`" :aria-activedescendant="open && options[active] ? `${id}-${active}` : undefined" @click="open ? close() : reveal()">
      <component :is="icon(selected)" v-if="selected" :size="16" aria-hidden="true" />
      <span>{{ selected?.title ?? '\u00a0' }}<template v-if="selected?.computed"> <Calculator class="computed-icon" :size="14" aria-hidden="true" /></template></span>
      <ChevronDown :size="16" aria-hidden="true" />
    </button>
    <div v-if="open" :id="`${id}-options`" ref="list" class="options" role="listbox" :aria-labelledby="`${id}-label`">
      <div v-for="(option, index) in options" :id="`${id}-${index}`" :key="option.id" role="option" :aria-selected="model === option.id" :class="{ active: active === index }" :data-value="option.id" @pointerdown.prevent @click="choose(index)">
        <component :is="icon(option)" :size="16" aria-hidden="true" />
        <span>{{ option.title }}<template v-if="option.computed"> <Calculator class="computed-icon" :size="14" aria-hidden="true" /></template></span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.layer-input-select { position: relative; min-width: 0; display: grid; gap: 0.3rem; }
.input-label { font-weight: 600; }
.selection { display: flex; gap: 0.4rem; align-items: center; text-align: left; width: 100%; padding: 0.45rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); color: var(--text); font: inherit; cursor: pointer; }
.selection span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.selection > svg, [role="option"] > svg { flex: none; }
.computed-icon { display: inline; vertical-align: -0.15em; }
.options { position: absolute; top: 100%; left: 0; right: 0; z-index: 15; max-height: 12rem; overflow: auto; border: 1px solid var(--border); border-radius: 4px; background: var(--surface-raised); box-shadow: 0 4px 12px rgb(0 0 0 / 30%); }
[role="option"] { display: flex; align-items: center; gap: 0.4rem; padding: 0.5rem; cursor: pointer; overflow-wrap: anywhere; }
[role="option"].active, [role="option"]:hover { background: color-mix(in srgb, var(--accent) 20%, var(--surface-raised)); }
[aria-selected="true"] { font-weight: 700; }
</style>

<script setup lang="ts">
import { computed, inject, ref } from 'vue';
import { Map as MapIcon, Pencil } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import { dimmedColor, rasterColor, rasterColors, sequentialRasterColor, rasterVariableLabel, type LegendScaleDisplay, type RasterDisplay } from '../viewer/raster-tiles';
import { formatUnit } from '../units';
import { formatScaleTicks } from '@observatory/data/number-format';
import { defaultRasterLegendLabels, type RasterLegendLabels } from '../labels';
import { overlayItemHandleKey } from '../viewer/overlay-layout';
import './map-controls.css';
const props = withDefaults(defineProps<{ editable?: boolean; raster?: RasterDisplay; scale?: LegendScaleDisplay; note?: string; locale: string; layerColors?: readonly string[]; scaleChanged?: boolean; labels?: RasterLegendLabels }>(), { editable: true, labels: () => defaultRasterLegendLabels });
const legend = ref<HTMLElement | null>(null);
const emit = defineEmits<{ scale: [maximum: number]; minimum: [minimum: number]; reset: [] }>();
const overlayHandle = inject(overlayItemHandleKey, undefined);
const canDrag = computed(() => !!overlayHandle?.draggable.value);
const maximum = computed(() => props.scale?.maximum ?? props.raster?.maximum ?? 1);
const rawMinimum = computed(() => props.scale ? props.scale.minimum : props.raster?.minimum);
const sequential = computed(() => rawMinimum.value !== undefined);
const minimum = computed(() => rawMinimum.value ?? -maximum.value);
const variableLabel = computed(() => props.scale?.title ?? (props.raster ? rasterVariableLabel(props.raster.frame) : ''));
const scaleNote = computed(() => (props.note ?? props.scale?.note)?.trim() || undefined);
const unitLabel = computed(() => formatUnit(props.scale ? props.scale.units : props.raster?.frame.variable.attrs.units));
// Legend colours are dimmed like the map under its overlay (Spinal Tap's 11 down to 10, see mapDimming), so they match it exactly.
const css = (rgb: readonly number[]) => `rgb(${dimmedColor(rgb).join(' ')})`;
const gradient = computed(() => `linear-gradient(to top, ${Array.from({ length: 17 }, (_, index) => css(sequential.value ? sequentialRasterColor(index / 16) : rasterColor(index / 8 - 1))).join(', ')})`);
const capAbove = computed(() => css(sequential.value ? sequentialRasterColor(1) : rasterColors.clipAbove));
const capBelow = computed(() => css(sequential.value ? sequentialRasterColor(0) : rasterColors.clipBelow));
const positions = [1, 0.75, 0.5, 0.25, 0] as const;
const tickLabels = computed(() => {
  const span = maximum.value - minimum.value;
  const values = positions.map(position => minimum.value + position * span);
  return formatScaleTicks(values, span / 4, props.locale);
});
function change(event: Event, lower = false) {
  if (!props.editable) return;
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  const valid = Number.isFinite(value) && (lower ? value < maximum.value : sequential.value ? value > minimum.value : value > 0);
  if (input.value.trim() !== '' && valid) {
    input.setCustomValidity('');
    if (lower) emit('minimum', value);
    else emit('scale', value);
  } else {
    input.setCustomValidity(lower ? props.labels.minimumInvalid : sequential.value ? props.labels.maximumInvalid : props.labels.maximumPositive);
    input.reportValidity();
    input.value = String(lower ? minimum.value : maximum.value);
  }
}
</script>
<template>
  <div ref="legend" class="raster-legend map-control"><BlurHalo :source="legend" />
    <div class="legend-caption map-control-hit"><span class="legend-variable" :class="{ 'is-draggable': canDrag, 'is-moving': !!overlayHandle?.moving.value }" data-overlay-title data-overlay-drag-handle><span v-if="layerColors?.length" class="legend-layers" aria-hidden="true"><MapIcon v-for="(color, index) in layerColors" :key="index" :size="16" :style="{ color }" /></span>{{ variableLabel }}</span><span v-if="scaleNote" class="legend-note">{{ scaleNote }}</span><span class="legend-unit-row"><button v-if="editable" type="button" class="legend-reset map-control-hit" :title="labels.reset" :aria-label="labels.reset" :disabled="!scaleChanged" @click="emit('reset')"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="10" r="7" /><path d="m15 15 6 6M10 6v8m-2-6 2-2 2 2m-4 4 2 2 2-2" /></svg></button><span>{{ unitLabel }}</span></span></div>
    <div class="legend-scale"><div class="legend-bar map-control-hit" :style="{ background: gradient }" /><div class="legend-cap above map-control-hit" :style="{ background: capAbove }" /><div class="legend-cap below map-control-hit" :style="{ background: capBelow }" />
      <span v-for="(position, index) in positions" :key="position" class="map-control-hit" :style="{ top: `${(1 - position) * 100}%` }"><label v-if="editable && position === 1" class="legend-bound map-editable-field"><Pencil class="editable-pen" :size="11" aria-hidden="true" /><input class="legend-maximum" type="number" :value="maximum" :min="sequential ? undefined : 0" step="any" :aria-label="sequential ? labels.maximum : labels.maximumAbsolute" :title="sequential ? labels.maximum : labels.maximumAbsolute" @change="change($event)" @input="($event.target as HTMLInputElement).setCustomValidity('')" @keydown.enter="($event.target as HTMLInputElement).blur()" /></label><label v-else-if="editable && position === 0 && sequential" class="legend-bound map-editable-field"><Pencil class="editable-pen" :size="11" aria-hidden="true" /><input class="legend-maximum legend-minimum" type="number" :value="minimum" step="any" :aria-label="labels.minimum" :title="labels.minimum" @change="change($event, true)" @input="($event.target as HTMLInputElement).setCustomValidity('')" @keydown.enter="($event.target as HTMLInputElement).blur()" /></label><template v-else>{{ tickLabels[index] }}</template></span>
    </div>
  </div>
</template>
<style scoped>
.raster-legend { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; width: max-content; max-width: min(100%, 19rem); align-self: flex-end; font-size: 0.75rem; }
.legend-caption { flex: none; display: grid; gap: 0.2rem; text-align: right; overflow-wrap: anywhere; margin-bottom: 1rem; }
.legend-variable.is-draggable { cursor: grab; -webkit-user-select: none; user-select: none; }
.legend-variable.is-moving { cursor: grabbing; }
.legend-note { font-size: 0.6875rem; line-height: 1.3; opacity: 0.88; }
/* The reset icon is the chart's reset-zoom magnifier with vertical arrows, matching the vertical scale. */
.legend-unit-row { display: flex; align-items: center; justify-content: flex-end; gap: 0.35rem; }
.legend-reset { display: grid; place-items: center; width: 1.75rem; height: 1.75rem; margin: -0.35rem 0; padding: 0; border: 0; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
.legend-reset:hover:not(:disabled) { color: var(--control-active); }
.legend-reset:disabled { opacity: 0.4; cursor: default; }
.legend-layers { display: inline-flex; gap: 0.25rem; margin-right: 0.35rem; vertical-align: text-bottom; }
.legend-scale { flex: 1 1 11rem; min-height: 4rem; position: relative; margin-bottom: 0.6rem; }
.legend-bar { position: absolute; right: 0; height: 100%; width: 1rem; }
.legend-scale span { position: absolute; right: 1.6rem; transform: translateY(-50%); font-variant-numeric: tabular-nums; }
.legend-cap { position: absolute; right: 0; width: 1rem; height: 0.375rem; }
.above { top: -0.5rem; clip-path: polygon(50% 0,100% 100%,0 100%); }
.below { bottom: -0.5rem; clip-path: polygon(0 0,100% 0,50% 100%); }
.legend-bound { padding: 0.1rem 0; margin: -0.1rem 0; }
.legend-maximum { box-sizing: content-box; field-sizing: content; min-width: 2ch; max-width: 9rem; padding: 0.1rem 0; margin: 0; font: inherit; line-height: 1.5; font-variant-numeric: tabular-nums; text-align: right; color: inherit; background: transparent; border: 0; border-radius: 0; appearance: textfield; -moz-appearance: textfield; }
.legend-maximum::-webkit-inner-spin-button, .legend-maximum::-webkit-outer-spin-button { appearance: none; margin: 0; }
.legend-maximum:focus-visible { outline: none; }
@media (max-width: 36rem) {
  .raster-legend { max-width: min(100%, 9rem); }
  .legend-scale { flex-basis: 8rem; }
}
:global(.overlay-item:has(> .raster-legend)) { display: flex; flex-direction: column; min-height: 0; }
/* The scale stretches, so in a shared side column the legend shrinks to its minimum before other controls (lists) do. */
:global(.overlay-group:has(> .overlay-item > .raster-legend)) { --overlay-group-shrink: 100000; }
:global(.overlay-left .raster-legend), :global(.overlay-align-start .raster-legend) { align-self: flex-start; }
:global(.overlay-left .raster-legend .legend-caption), :global(.overlay-align-start .raster-legend .legend-caption) { text-align: left; }
:global(.overlay-left .raster-legend .legend-unit-row), :global(.overlay-align-start .raster-legend .legend-unit-row) { flex-direction: row-reverse; justify-content: flex-end; }
:global(.overlay-left .raster-legend .legend-bar), :global(.overlay-left .raster-legend .legend-cap), :global(.overlay-align-start .raster-legend .legend-bar), :global(.overlay-align-start .raster-legend .legend-cap) { left: 0; right: auto; }
:global(.overlay-left .raster-legend .legend-scale span), :global(.overlay-align-start .raster-legend .legend-scale span) { left: 1.6rem; right: auto; }
:global(.overlay-left .raster-legend .legend-bound), :global(.overlay-align-start .raster-legend .legend-bound) { flex-direction: row-reverse; }
:global(.overlay-left .raster-legend .legend-maximum), :global(.overlay-align-start .raster-legend .legend-maximum) { text-align: left; }
</style>
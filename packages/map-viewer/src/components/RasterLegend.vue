<script setup lang="ts">
import { computed, ref } from 'vue';
import { ChevronRight } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import { rasterColor, rasterColors, rasterVariableLabel, type RasterDisplay } from '../viewer/raster-tiles';
import { formatUnit } from '../units';
import { createNumberFormatter } from '../number-format';
const props = defineProps<{ raster: RasterDisplay; locale: string }>();
const legend = ref<HTMLElement | null>(null);
const emit = defineEmits<{ scale: [maximum: number] }>();
const gradient = `linear-gradient(to top, ${Array.from({ length: 17 }, (_, index) => `rgb(${rasterColor(index / 8 - 1).join(' ')})`).join(', ')})`;
const format = computed(() => createNumberFormatter(props.locale, { maximumSignificantDigits: 3 }));
function change(event: Event) { const value = Number((event.target as HTMLInputElement).value); if (Number.isFinite(value) && value > 0) emit('scale', value); }
</script>
<template>
  <div ref="legend" class="raster-legend map-control"><BlurHalo :source="legend" />
    <div class="legend-caption"><span class="legend-variable">{{ rasterVariableLabel(raster.frame) }}</span><span>{{ formatUnit(raster.frame.variable.attrs.units) }}</span></div>
    <div class="legend-scale"><div class="legend-bar" :style="{ background: gradient }" /><div class="legend-cap above" :style="{ background: `rgb(${rasterColors.clipAbove.join(' ')})` }" /><div class="legend-cap below" :style="{ background: `rgb(${rasterColors.clipBelow.join(' ')})` }" /><span v-for="value in [1, 0.5, 0, -0.5, -1]" :key="value" :style="{ top: `${(1 - value) * 50}%` }">{{ format.format(value * raster.maximum) }}</span></div>
    <details class="scale-settings"><summary><span>Scale</span><ChevronRight class="scale-chevron" :size="20" aria-hidden="true" /></summary><label>Maximum absolute value<input type="number" :value="raster.maximum" min="0" step="any" @change="change" /></label></details>
  </div>
</template>
<style scoped>
.raster-legend { position: relative; width: max-content; max-width: min(100%, 19rem); font-size: 0.75rem; }
.legend-caption { display: grid; gap: 0.2rem; text-align: right; overflow-wrap: anywhere; margin-bottom: 1.2rem; }
.legend-scale { height: 11rem; position: relative; margin-bottom: 1.2rem; }
.legend-bar { position: absolute; right: 0; height: 100%; width: 1rem; }
.legend-scale span { position: absolute; right: 1.6rem; transform: translateY(-50%); font-variant-numeric: tabular-nums; }
.legend-cap { position: absolute; right: 0; width: 1rem; height: 0.375rem; }
.above { top: -0.5rem; clip-path: polygon(50% 0,100% 100%,0 100%); }
.below { bottom: -0.5rem; clip-path: polygon(0 0,100% 0,50% 100%); }
summary { display: grid; grid-template-columns: minmax(0, 1fr) 20px; gap: 0.35rem; align-items: center; min-height: 3rem; width: max-content; max-width: 100%; margin-left: auto; cursor: pointer; text-align: left; font-weight: 600; list-style: none; }
summary::-webkit-details-marker { display: none; }
summary::marker { content: ''; }
.scale-settings[open] .scale-chevron { transform: rotate(-90deg); }
.scale-settings:not([open]) > label { display: none; }
label { display: grid; gap: 0.3rem; max-width: 12rem; }
input { box-sizing: border-box; width: 100%; min-width: 0; padding: 0.35rem; font: inherit; color: var(--text); background: var(--surface-raised); border: 1px solid var(--border); border-radius: 4px; }
@media (max-width: 36rem) {
  .raster-legend { max-width: 9rem; }
  .legend-scale { height: 8rem; }
}
:global(.overlay-left .raster-legend .legend-caption), :global(.overlay-align-start .raster-legend .legend-caption) { text-align: left; }
:global(.overlay-left .raster-legend .legend-bar), :global(.overlay-left .raster-legend .legend-cap), :global(.overlay-align-start .raster-legend .legend-bar), :global(.overlay-align-start .raster-legend .legend-cap) { left: 0; right: auto; }
:global(.overlay-left .raster-legend .legend-scale span), :global(.overlay-align-start .raster-legend .legend-scale span) { left: 1.6rem; right: auto; }
</style>
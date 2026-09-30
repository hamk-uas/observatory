<script setup lang="ts">
import { computed, ref } from 'vue';
import { Map as MapIcon } from '@lucide/vue';
import { BlurHalo } from '@observatory/blur-halo/vue';
import { rasterColor, rasterColors, rasterVariableLabel, type RasterDisplay } from '../viewer/raster-tiles';
import { formatUnit } from '../units';
import { createNumberFormatter } from '../number-format';
const props = defineProps<{ raster: RasterDisplay; locale: string; layerColors?: readonly string[] }>();
const legend = ref<HTMLElement | null>(null);
const emit = defineEmits<{ scale: [maximum: number] }>();
const gradient = `linear-gradient(to top, ${Array.from({ length: 17 }, (_, index) => `rgb(${rasterColor(index / 8 - 1).join(' ')})`).join(', ')})`;
const format = computed(() => createNumberFormatter(props.locale, { maximumSignificantDigits: 3 }));
function change(event: Event) {
  const input = event.target as HTMLInputElement;
  const value = Number(input.value);
  if (input.value.trim() !== '' && Number.isFinite(value) && value > 0) emit('scale', value);
  else input.value = String(props.raster.maximum);
}
</script>
<template>
  <div ref="legend" class="raster-legend map-control"><BlurHalo :source="legend" />
    <div class="legend-caption"><span class="legend-variable"><span v-if="layerColors?.length" class="legend-layers" aria-hidden="true"><MapIcon v-for="(color, index) in layerColors" :key="index" :size="16" :style="{ color }" /></span>{{ rasterVariableLabel(raster.frame) }}</span><span>{{ formatUnit(raster.frame.variable.attrs.units) }}</span></div>
    <div class="legend-scale"><div class="legend-bar" :style="{ background: gradient }" /><div class="legend-cap above" :style="{ background: `rgb(${rasterColors.clipAbove.join(' ')})` }" /><div class="legend-cap below" :style="{ background: `rgb(${rasterColors.clipBelow.join(' ')})` }" />
      <span v-for="value in [1, 0.5, 0, -0.5, -1]" :key="value" :style="{ top: `${(1 - value) * 50}%` }"><input v-if="value === 1" class="legend-maximum" type="number" :value="raster.maximum" min="0" step="any" aria-label="Maximum absolute value" title="Maximum absolute value" @change="change" @keydown.enter="($event.target as HTMLInputElement).blur()" /><template v-else>{{ format.format(value * raster.maximum) }}</template></span>
    </div>
  </div>
</template>
<style scoped>
.raster-legend { position: relative; display: flex; flex-direction: column; flex: 1 1 auto; min-height: 0; width: max-content; max-width: min(100%, 19rem); font-size: 0.75rem; }
.legend-caption { flex: none; display: grid; gap: 0.2rem; text-align: right; overflow-wrap: anywhere; margin-bottom: 1rem; }
.legend-layers { display: inline-flex; gap: 0.25rem; margin-right: 0.35rem; vertical-align: text-bottom; }
.legend-scale { flex: 1 1 11rem; min-height: 4rem; position: relative; margin-bottom: 0.6rem; }
.legend-bar { position: absolute; right: 0; height: 100%; width: 1rem; }
.legend-scale span { position: absolute; right: 1.6rem; transform: translateY(-50%); font-variant-numeric: tabular-nums; }
.legend-cap { position: absolute; right: 0; width: 1rem; height: 0.375rem; }
.above { top: -0.5rem; clip-path: polygon(50% 0,100% 100%,0 100%); }
.below { bottom: -0.5rem; clip-path: polygon(0 0,100% 0,50% 100%); }
.legend-maximum { box-sizing: content-box; field-sizing: content; min-width: 2ch; max-width: 9rem; padding: 0.2rem 0; margin: -0.2rem 0; font: inherit; line-height: 1.5; font-variant-numeric: tabular-nums; text-align: right; color: var(--control-active); background: transparent; border: 0; border-radius: 0; appearance: textfield; -moz-appearance: textfield; }
.legend-maximum::-webkit-inner-spin-button, .legend-maximum::-webkit-outer-spin-button { appearance: none; margin: 0; }
.legend-maximum:hover, .legend-maximum:focus { box-shadow: inset 0 -1px currentColor; }
.legend-maximum:focus-visible { outline: none; }
@media (max-width: 36rem) {
  .raster-legend { max-width: 9rem; }
  .legend-scale { flex-basis: 8rem; }
}
:global(.overlay-item:has(> .raster-legend)) { display: flex; flex-direction: column; min-height: 0; }
:global(.overlay-left .raster-legend .legend-caption), :global(.overlay-align-start .raster-legend .legend-caption) { text-align: left; }
:global(.overlay-left .raster-legend .legend-bar), :global(.overlay-left .raster-legend .legend-cap), :global(.overlay-align-start .raster-legend .legend-bar), :global(.overlay-align-start .raster-legend .legend-cap) { left: 0; right: auto; }
:global(.overlay-left .raster-legend .legend-scale span), :global(.overlay-align-start .raster-legend .legend-scale span) { left: 1.6rem; right: auto; }
:global(.overlay-left .raster-legend .legend-maximum), :global(.overlay-align-start .raster-legend .legend-maximum) { text-align: left; }
</style>
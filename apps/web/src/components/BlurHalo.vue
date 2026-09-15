<script setup lang="ts">
import { ref, toRef } from 'vue';
import { useBlurHalo } from '../viewer/useBlurHalo';

/** Blurs the map only behind the text and shapes rendered inside `source`; place it inside a positioned ancestor. */
const props = defineProps<{ source: HTMLElement | null }>();
const halo = ref<HTMLElement | null>(null);
const { maskId, filterId, group, haloStyle, haloBox } = useBlurHalo(toRef(props, 'source'), halo);
</script>

<template>
  <div ref="halo" class="blur-halo" :style="haloStyle" data-blur-halo aria-hidden="true"></div>
  <svg class="blur-halo-mask" width="0" height="0" data-blur-halo aria-hidden="true" focusable="false">
    <filter :id="filterId" filterUnits="userSpaceOnUse" x="0" y="0" :width="haloBox.width" :height="haloBox.height">
      <feMorphology operator="dilate" radius="3" />
      <feGaussianBlur stdDeviation="5" />
      <feComponentTransfer><feFuncA type="linear" slope="2" /></feComponentTransfer>
    </filter>
    <mask :id="maskId" maskUnits="objectBoundingBox" maskContentUnits="userSpaceOnUse" x="0" y="0" width="1" height="1" style="mask-type: alpha">
      <g ref="group" fill="#fff" :filter="`url(#${filterId})`"></g>
    </mask>
  </svg>
</template>

<style scoped>
.blur-halo { position: absolute; z-index: -1; pointer-events: none; -webkit-backdrop-filter: blur(5px); backdrop-filter: blur(5px); }
.blur-halo-mask { position: absolute; }
</style>

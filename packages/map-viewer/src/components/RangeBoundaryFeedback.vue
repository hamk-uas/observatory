<script setup lang="ts">
defineProps<{ pulses: readonly [number, number] }>();
</script>

<template>
  <div class="range-boundary-feedback" aria-hidden="true">
    <template v-for="(pulse, index) in pulses" :key="index">
      <span v-if="pulse" :key="pulse" class="boundary-pulse" :class="index === 0 ? 'boundary-start' : 'boundary-end'" />
    </template>
  </div>
</template>

<style scoped>
.range-boundary-feedback { position: absolute; pointer-events: none; color: var(--control-active, var(--text)); }
.boundary-pulse { position: absolute; top: 0; bottom: 0; width: clamp(16px, 8%, 48px); opacity: 0; animation: range-boundary-pulse 360ms ease-out 1; }
.boundary-start { left: 0; background: linear-gradient(to right, currentColor, transparent); }
.boundary-end { right: 0; background: linear-gradient(to left, currentColor, transparent); }
@keyframes range-boundary-pulse { 0%, 100% { opacity: 0; } 25%, 55% { opacity: 0.8; } }
@media (prefers-reduced-motion: reduce) {
  .boundary-pulse { animation: range-boundary-still 720ms linear 1; }
  @keyframes range-boundary-still { 0%, 80% { opacity: 0.8; } 100% { opacity: 0; } }
}
</style>

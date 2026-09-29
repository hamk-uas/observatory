<script setup lang="ts">
defineProps<{ label: string }>();
</script>

<template>
  <span class="loading-indicator" role="status"><span class="visually-hidden">{{ label }}</span><svg class="loading-dots" width="34" height="6" viewBox="-17 -3 34 6" aria-hidden="true"><circle cx="-14" r="3" /><circle r="3" /><circle cx="14" r="3" /></svg></span>
</template>

<style scoped>
.loading-indicator { display: flex; pointer-events: none; }
.loading-indicator .loading-dots circle { fill: var(--text); animation: loading-dot 2s linear infinite; animation-duration: 2s !important; }
.loading-dots circle:nth-child(2) { animation-delay: -1.6s; }
.loading-dots circle:nth-child(3) { animation-delay: -1.2s; }
@keyframes loading-dot { 0%, 100% { fill: var(--surface-raised); } 20% { fill: var(--text-muted); } 40%, 80% { fill: var(--text); } }
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
<script setup lang="ts">
import { RefreshCw } from '@lucide/vue';
import { messages } from '../i18n';
import type { TropomiDebugState } from './useTropomiDebug';

defineProps<{ state: TropomiDebugState }>();
defineEmits<{ retry: [] }>();
</script>

<template>
  <div class="debug-panel">
    <p class="debug-kicker">Debug</p>
    <h3 class="debug-title">TROPOMI yearly asset datetimes</h3>
    <p class="debug-copy">CH4 yearly collection</p>
    <p v-if="state.status === 'loading'" class="debug-status" role="status">{{ messages.browser.loadingNode }}</p>
    <div v-else-if="state.status === 'error'" class="debug-status debug-status-error" role="alert">
      <p>{{ state.error }}</p>
      <button type="button" @click="$emit('retry')"><RefreshCw :size="16" aria-hidden="true" />{{ messages.browser.retry }}</button>
    </div>
    <ul v-else-if="state.entries.length" class="debug-list">
      <li v-for="entry of state.entries" :key="`${entry.itemHref}:${entry.assetKey}:${entry.assetHref}`" class="debug-item">
        <span class="debug-datetime">{{ entry.assetDatetime }}</span>
        <span class="debug-item-label">{{ entry.itemLabel }}</span>
        <span class="debug-asset-label">{{ entry.assetKey }}</span>
      </li>
    </ul>
    <p v-else class="debug-status">{{ messages.browser.noResults }}</p>
  </div>
</template>

<style scoped>
.debug-panel { width: 100%; padding: 1.5rem; overflow-wrap: anywhere; }
.debug-kicker { margin: 0 0 0.35rem; color: var(--green-deep); font-size: var(--font-size-label); font-weight: 700; text-transform: uppercase; }
.debug-title { margin: 0; color: var(--heading); font-size: 1rem; }
.debug-copy { margin: 0.5rem 0 1rem; color: var(--text-muted); line-height: 1.5; }
.debug-status { margin: 0; color: var(--text-muted); }
.debug-status-error { color: var(--warning); }
.debug-list { display: grid; gap: 0.65rem; margin: 0; padding: 0; list-style: none; }
.debug-item { display: flex; flex-wrap: wrap; gap: 0.45rem; padding: 0.8rem 0.95rem; background: var(--surface-raised); border: 1px solid var(--border); border-radius: 4px; color: var(--text); line-height: 1.45; }
.debug-datetime { font-family: ui-monospace, Consolas, monospace; font-size: var(--font-size-small); font-weight: 600; }
.debug-item-label, .debug-asset-label { color: var(--text-muted); }
button { display: inline-flex; align-items: center; gap: 0.5rem; cursor: pointer; }
</style>
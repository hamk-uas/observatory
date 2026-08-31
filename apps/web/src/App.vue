<script setup lang="ts">
import { shallowRef } from 'vue';
import { NButton } from 'naive-ui';

import { computeWorker } from './workers/compute.client';

const result = shallowRef<number | null>(null);
const running = shallowRef(false);

async function compute() {
  running.value = true;
  try {
    result.value = await computeWorker.fibonacci(50);
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <main class="app">
    <h1>Observatory</h1>
    <p>Hello world.</p>
    <n-button type="primary" :loading="running" @click="compute">
      Compute in worker
    </n-button>
    <p v-if="result !== null">fibonacci(50) = {{ result }}</p>
  </main>
</template>

<style scoped>
.app {
  font-family: system-ui, sans-serif;
  display: grid;
  gap: 1rem;
  place-content: center;
  min-height: 100dvh;
  text-align: center;
}
</style>

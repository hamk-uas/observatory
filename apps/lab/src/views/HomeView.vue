<script setup lang="ts">
import { onMounted } from 'vue';
import { messages } from '../i18n';

onMounted(() => { document.title = messages.siteName; });
</script>

<template>
  <!-- Intentionally empty: the lab's pages are in the header. -->
  <h1 class="visually-hidden">{{ messages.siteName }}</h1>
</template>

<style scoped>
.visually-hidden { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
</style>
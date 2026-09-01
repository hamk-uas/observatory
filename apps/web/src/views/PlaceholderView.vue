<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';

import { messages } from '../i18n';

const route = useRoute();

const title = computed(
  () => messages.nav[route.meta.navKey as keyof typeof messages.nav],
);
</script>

<template>
  <section class="page">
    <h1>{{ title }}</h1>
    <p>{{ messages.placeholderBody }}</p>
  </section>
</template>

<style scoped>
.page {
  max-width: 64rem;
  margin: 0 auto;
  padding: 2rem 1.5rem 3rem;
}

h1 {
  margin: 0 0 0.5rem;
  color: #1c2440;
}
</style>

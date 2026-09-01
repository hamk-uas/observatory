<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import { NEmpty } from 'naive-ui';

import { findDataset } from '../datasets';
import { locale, messages } from '../i18n';

const route = useRoute();

const dataset = computed(() => {
  const id = route.params.datasetId;

  return findDataset(typeof id === 'string' ? id : '');
});
</script>

<template>
  <section class="viewer">
    <RouterLink class="back-link" :to="{ name: 'home' }">
      ← {{ messages.backToHome }}
    </RouterLink>

    <template v-if="dataset">
      <div class="viewer-hero" :style="{ background: dataset.accent }" />
      <h1>{{ dataset.title[locale] }}</h1>
      <p>{{ dataset.description[locale] }}</p>

      <div class="viewer-panel">
        <n-empty :description="messages.dataViewerPlaceholder" size="large" />
      </div>
    </template>

    <template v-else>
      <h1>404</h1>
      <p>{{ messages.notFound }}</p>
    </template>
  </section>
</template>

<style scoped>
.viewer {
  max-width: 64rem;
  margin: 0 auto;
  padding: 2rem 1.5rem 3rem;
}

.back-link {
  display: inline-block;
  margin-bottom: 1.5rem;
  color: #2b3557;
  font-weight: 600;
  text-decoration: none;
}

.back-link:hover {
  text-decoration: underline;
}

.viewer-hero {
  height: 10rem;
  margin-bottom: 1.5rem;
}

h1 {
  margin: 0 0 0.5rem;
  color: #1c2440;
}

.viewer-panel {
  display: grid;
  place-content: center;
  min-height: 24rem;
  margin-top: 2rem;
  border: 1px dashed #aab;
  background: #f7f8fa;
}
</style>

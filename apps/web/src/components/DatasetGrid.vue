<script setup lang="ts">
import { datasets } from '../datasets';
import { locale, messages } from '../i18n';

const featured = datasets.filter((dataset) => dataset.featured);
const cases = datasets.filter((dataset) => !dataset.featured);
</script>

<template>
  <section class="grid" :aria-label="messages.datasetsLabel">
    <RouterLink
      v-for="dataset of featured"
      :key="dataset.id"
      class="card card-featured"
      :to="{ name: 'data-viewer', params: { datasetId: dataset.id } }"
    >
      <div class="card-image-wrap">
        <img :src="dataset.image" alt="" class="card-image" />
      </div>
      <span class="card-label">{{ dataset.title[locale] }}</span>
    </RouterLink>

    <div class="case-grid">
      <RouterLink
        v-for="dataset of cases"
        :key="dataset.id"
        class="card"
        :to="{ name: 'data-viewer', params: { datasetId: dataset.id } }"
      >
        <div class="card-image-wrap">
          <img :src="dataset.image" alt="" class="card-image" />
        </div>
        <span class="card-label">
          {{ messages.caseLabel }}:<br />{{ dataset.title[locale] }}
        </span>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.grid {
  display: grid;
  grid-template-columns: 1fr 2fr;
  gap: 1.25rem;
  max-width: 64rem;
  margin: 0 auto;
  padding: 0 1.5rem;
}

.case-grid {
  display: grid;
  grid-template-columns: repeat(2, 1fr);
  grid-auto-rows: 1fr;
  gap: 1.25rem;
}

.card {
  display: flex;
  flex-direction: column;
  background: #2b3557;
  color: #fff;
  text-decoration: none;
  transition: transform 120ms ease, box-shadow 120ms ease;
  border: 1px solid #1c2440;
}

.card:hover,
.card:focus-visible {
  transform: translateY(-2px);
  box-shadow: 0 6px 18px rgb(0 0 0 / 25%);
}

.card-image-wrap {
  flex: 1;
  display: flex;
  padding: 0.5rem;
}

.card-image {
  width: 100%;
  object-fit: cover;
  border: 1px solid #fff;
  min-height: 9rem;
}

.card-featured .card-image {
  min-height: 18rem;
}

.card-label {
  padding: 0 1rem 1rem;
  font-size: 1.1rem;
  font-weight: 600;
  line-height: 1.35;
}

@media (max-width: 48rem) {
  .grid,
  .case-grid {
    grid-template-columns: 1fr;
  }
}
</style>

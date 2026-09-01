<script setup lang="ts">
import { datasets } from '../datasets';
import { locale, messages } from '../i18n';

const featured = datasets.filter((dataset) => dataset.featured);
const cases = datasets.filter((dataset) => !dataset.featured);
</script>

<template>
  <section class="hero" role="img" aria-label="">
    <div class="hero-banner">
      <h1>{{ messages.banner }}</h1>
    </div>
  </section>

  <section class="grid" aria-label="Datasets">
    <RouterLink
      v-for="dataset of featured"
      :key="dataset.id"
      class="card card-featured"
      :to="{ name: 'data-viewer', params: { datasetId: dataset.id } }"
    >
      <div class="card-image" :style="{ background: dataset.accent }" />
      <span class="card-label">{{ dataset.title[locale] }}</span>
    </RouterLink>

    <div class="case-grid">
      <RouterLink
        v-for="dataset of cases"
        :key="dataset.id"
        class="card"
        :to="{ name: 'data-viewer', params: { datasetId: dataset.id } }"
      >
        <div class="card-image" :style="{ background: dataset.accent }" />
        <span class="card-label">
          {{ messages.caseLabel }}:<br />{{ dataset.title[locale] }}
        </span>
      </RouterLink>
    </div>
  </section>
</template>

<style scoped>
.hero {
  position: relative;
  min-height: 20rem;
  background:
    linear-gradient(rgb(10 25 12 / 35%), rgb(10 25 12 / 55%)),
    linear-gradient(165deg, #33552f 0%, #1c3320 45%, #0d1c10 100%);
}

.hero-banner {
  position: absolute;
  inset: auto 10% -2.5rem;
  padding: 1.5rem 2rem;
  background: #4d7c3a;
  text-align: center;
}

.hero-banner h1 {
  margin: 0;
  color: #fff;
  font-size: clamp(1.25rem, 3vw, 2rem);
  letter-spacing: 0.05em;
  text-transform: uppercase;
}

.grid {
  display: grid;
  grid-template-columns: 1fr 2fr;
  gap: 1.25rem;
  max-width: 64rem;
  margin: 0 auto;
  padding: 5rem 1.5rem 3rem;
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
  overflow: hidden;
  background: #2b3557;
  color: #fff;
  text-decoration: none;
  transition: transform 120ms ease, box-shadow 120ms ease;
}

.card:hover,
.card:focus-visible {
  transform: translateY(-2px);
  box-shadow: 0 6px 18px rgb(0 0 0 / 25%);
}

.card-image {
  flex: 1;
  min-height: 7rem;
}

.card-featured .card-image {
  min-height: 18rem;
}

.card-label {
  padding: 0.9rem 1rem;
  font-size: 1rem;
  font-weight: 600;
  line-height: 1.35;
}

@media (max-width: 48rem) {
  .grid,
  .case-grid {
    grid-template-columns: 1fr;
  }

  .hero-banner {
    inset: auto 5% -2.5rem;
  }
}
</style>

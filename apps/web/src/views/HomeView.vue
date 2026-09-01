<script setup lang="ts">
import DatasetGrid from '../components/DatasetGrid.vue';
import { messages } from '../i18n';
</script>

<template>
  <section class="hero" role="img" aria-label="">
    <div class="hero-banner">
      <h1>{{ messages.banner }}</h1>
    </div>
  </section>

  <div class="grid-wrap">
    <DatasetGrid />
  </div>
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

/* Clears the banner overlapping the hero's bottom edge. */
.grid-wrap {
  padding: 5rem 0 3rem;
}

@media (max-width: 48rem) {
  .hero-banner {
    inset: auto 5% -2.5rem;
  }
}
</style>

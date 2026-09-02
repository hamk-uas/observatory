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
  min-height: clamp(20rem, 42vh, 26rem);
  background:
    linear-gradient(rgb(10 25 12 / 25%) 30%, rgb(10 25 12 / 60%)),
    linear-gradient(165deg, #33552f 0%, #1c3320 45%, #0d1c10 100%);
}

.hero-banner {
  position: absolute;
  inset: auto 0 -2.75rem;
  width: fit-content;
  max-width: calc(100% - 3rem);
  margin-inline: auto;
  padding: 1.6rem 2.5rem 1.8rem;
  background: rgb(63 106 48 / 88%);
  backdrop-filter: blur(8px);
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  text-align: center;
}

.hero-banner h1 {
  margin: 0;
  color: #fff;
  font-size: clamp(1.35rem, 3vw, 2.1rem);
  font-weight: 700;
  letter-spacing: 0.06em;
  white-space: nowrap;
  text-transform: uppercase;
}

@media (max-width: 42rem) {
  .hero-banner h1 {
    white-space: normal;
  }
}

/* Clears the banner overlapping the hero's bottom edge. */
.grid-wrap {
  padding: 5.5rem 0 3rem;
}
</style>

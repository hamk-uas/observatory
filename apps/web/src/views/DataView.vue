<script setup lang="ts">
import ThematicGrid from '../components/ThematicGrid.vue';
import { messages } from '../i18n';
</script>

<template>
  <section class="hero" role="img" aria-label="">
    <div class="hero-banner">
      <h1>{{ messages.banner }}</h1>
    </div>
  </section>

  <div class="grid-wrap">
    <section class="intro">
      <p class="intro-body">{{ messages.intro.body }}</p>
    </section>
    <ThematicGrid />
  </div>
</template>

<style scoped>
.hero {
  position: relative;
  min-height: clamp(20rem, 42vh, 26rem);
  background:
    linear-gradient(rgb(10 25 12 / 25%) 30%, rgb(10 25 12 / 60%)),
    url('/images/main-header.jpg') center/cover;
}

.hero-banner {
  position: absolute;
  inset: auto 0 -2.75rem;
  width: min(61rem, calc(100% - 3rem));
  max-width: calc(100% - 3rem);
  margin-inline: auto;
  padding: 1.6rem 3.25rem 1.8rem;
  background: rgb(63 106 48 / 88%);
  backdrop-filter: blur(8px);
  border: 1px solid rgb(255 255 255 / 18%);
  border-radius: 0;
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
  .hero-banner {
    padding-inline: 1.25rem;
  }

  .hero-banner h1 {
    white-space: normal;
    overflow-wrap: anywhere;
  }
}

/* Clears the banner overlapping the hero's bottom edge. */
.grid-wrap {
  padding: 5.5rem 0 3rem;
}

.intro {
  max-width: 61rem;
  margin: 0 auto 2.5rem;
  padding: 0 1.5rem;
  text-align: center;
}

.intro-body {
  margin: 0 auto;
  max-width: 48rem;
  color: var(--text-muted);
  font-size: 1.05rem;
  line-height: 1.6;
}
</style>

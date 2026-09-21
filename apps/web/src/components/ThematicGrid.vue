<script setup lang="ts">
import { thematics } from '../thematics';
import { locale, messages } from '../i18n';
import { assetHref } from '../site-links';

const featured = thematics.filter((thematic) => thematic.featured);
const cases = thematics.filter((thematic) => !thematic.featured);
</script>

<template>
  <section class="grid" :aria-label="messages.thematicsLabel">
    <RouterLink
      v-for="thematic of featured"
      :key="thematic.id"
      class="card card-featured"
      :to="{ name: 'data-viewer', params: { thematicId: thematic.id } }"
    >
      <div class="card-image-wrap">
        <img v-if="thematic.image" :src="assetHref(thematic.image)" alt="" class="card-image" />
        <div v-else class="card-image card-image-placeholder" aria-hidden="true"></div>
      </div>
      <span class="card-label">{{ thematic.title[locale] }}</span>
    </RouterLink>

    <div class="case-grid">
      <RouterLink
        v-for="thematic of cases"
        :key="thematic.id"
        class="card"
        :to="{ name: 'data-viewer', params: { thematicId: thematic.id } }"
      >
        <div class="card-image-wrap">
          <img v-if="thematic.image" :src="assetHref(thematic.image)" alt="" class="card-image" />
          <div v-else class="card-image card-image-placeholder" aria-hidden="true"></div>
        </div>
        <span class="card-label">
          <span class="case-chip" :class="{ 'observation-chip': thematic.kind === 'observation' }">{{ thematic.kind === 'observation' ? messages.observationLabel : messages.caseLabel }}</span>
          {{ thematic.title[locale] }}
        </span>
      </RouterLink>
    </div>

    <section class="catalog-callout">
      <p class="catalog-copy">{{ messages.catalogDescription }}</p>
      <RouterLink
        class="catalog-cta"
        :to="{ name: 'catalog' }"
      >
        {{ messages.catalogCta }}
      </RouterLink>
    </section>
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
  position: relative;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  isolation: isolate;
  color: #fff;
  text-decoration: none;
  border-radius: var(--radius-lg);
  box-shadow: var(--shadow-card);
  transition: transform 160ms ease, box-shadow 160ms ease;
}

/* Underlay carries the background, inset a touch so the image fully covers it on every edge. */
.card::before {
  content: '';
  position: absolute;
  inset: 1.5px;
  z-index: -1;
  background: var(--navy);
  border-radius: var(--radius-lg);
}

.card:hover,
.card:focus-visible {
  transform: translateY(-3px);
  box-shadow: var(--shadow-card-hover);
}

.card-image-wrap {
  position: relative;
  flex: 1;
  display: flex;
  overflow: hidden;
}

.card-image-wrap::after {
  content: 'AI';
  position: absolute;
  top: 50%;
  left: 50%;
  z-index: 1;
  color: rgb(255 255 255 / 15%);
  font-size: clamp(2.3rem, 7.5vw, 4rem);
  font-weight: 800;
  letter-spacing: 0.2em;
  text-transform: uppercase;
  transform: translate(-50%, -50%);
  pointer-events: none;
  text-shadow: 0 1px 8px rgb(16 22 43 / 5%);
}

.card-image {
  width: 100%;
  min-height: 10rem;
  object-fit: cover;
  transition: transform 300ms ease;
}
.card-image-placeholder { background: linear-gradient(135deg, #7f8995, #2166ac); }

.card:hover .card-image {
  transform: scale(1.04);
}

.card-featured .card-image {
  min-height: 20rem;
}

/* Legibility gradient behind the label, over the imagery. */
.card::after {
  content: '';
  position: absolute;
  inset: 40% 0 0;
  pointer-events: none;
  background: linear-gradient(rgb(16 22 43 / 0%), rgb(16 22 43 / 85%));
}

.card-label {
  position: absolute;
  inset: auto 0 0;
  z-index: 1;
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 0.4rem;
  padding: 1rem 1.1rem;
  font-size: 1.05rem;
  font-weight: 650;
  line-height: 1.3;
  text-shadow: 0 1px 3px rgb(0 0 0 / 40%);
}

.case-chip {
  padding: 0.15rem 0.6rem;
  background: var(--green);
  border-radius: var(--radius-pill);
  font-size: 0.7rem;
  font-weight: 700;
  letter-spacing: 0.1em;
  text-transform: uppercase;
  text-shadow: none;
}
.observation-chip { background: var(--observation); }

.catalog-cta {
  justify-self: center;
  padding: 0.85rem 2.5rem;
  background: var(--navy);
  border-radius: var(--radius-pill);
  box-shadow: var(--shadow-card);
  color: #fff;
  font-size: 0.95rem;
  font-weight: 600;
  text-align: center;
  text-decoration: none;
  transition: background 160ms ease, transform 160ms ease, box-shadow 160ms ease;
}

.catalog-cta:hover,
.catalog-cta:focus-visible {
  background: var(--navy-soft);
  transform: translateY(-2px);
  box-shadow: var(--shadow-card-hover);
}

.catalog-callout {
  grid-column: 1 / -1;
  display: grid;
  gap: 1rem;
  justify-items: center;
  max-width: 54rem;
  margin: 1rem auto 0;
  padding: 1rem 0 0;
  text-align: center;
}

.catalog-copy {
  margin: 0;
  color: var(--text-muted);
  font-size: 1.05rem;
  line-height: 1.6;
}

@media (max-width: 48rem) {
  .grid,
  .case-grid {
    grid-template-columns: 1fr;
  }
}
</style>

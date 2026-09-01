<script setup lang="ts">
import { buildLocaleHref, locale, locales, messages } from './i18n';

const localeLinks = locales.map((value) => ({
  code: value,
  // Preserve the in-app route when switching between locale entry points.
  href: buildLocaleHref(window.location.pathname, value) + window.location.hash,
}));

const navItems = [
  { key: 'project', label: messages.nav.project },
  { key: 'news', label: messages.nav.news },
  { key: 'data', label: messages.nav.data },
  { key: 'modelling', label: messages.nav.modelling },
  { key: 'research', label: messages.nav.research },
];

const partners = [
  'HIKET',
  'University of Helsinki',
  'Luke',
  'Finnish Meteorological Institute',
];
</script>

<template>
  <div class="app">
    <header class="site-header">
      <nav class="site-nav" aria-label="Main">
        <RouterLink
          v-for="item of navItems"
          :key="item.key"
          class="site-nav-link"
          :to="{ name: 'home' }"
        >
          {{ item.label }}
        </RouterLink>
      </nav>
      <nav class="language-nav" aria-label="Languages">
        <a
          v-for="item of localeLinks"
          :key="item.code"
          :href="item.href"
          :aria-current="item.code === locale ? 'page' : undefined"
        >
          {{ item.code.toUpperCase() }}
        </a>
      </nav>
    </header>

    <main class="site-main">
      <RouterView />
    </main>

    <footer class="site-footer" :aria-label="messages.partners">
      <span v-for="partner of partners" :key="partner" class="partner">
        {{ partner }}
      </span>
    </footer>
  </div>
</template>

<style scoped>
.app {
  display: flex;
  flex-direction: column;
  min-height: 100dvh;
  font-family: system-ui, sans-serif;
}

.site-header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 1rem;
  padding: 0.75rem 1.5rem;
  background: #1c2440;
  color: #fff;
}

.site-nav {
  display: flex;
  flex-wrap: wrap;
  gap: 1.5rem;
}

.site-nav-link {
  color: inherit;
  font-size: 0.9rem;
  text-decoration: none;
}

.site-nav-link:hover {
  text-decoration: underline;
}

.language-nav {
  display: flex;
  gap: 0.75rem;
}

.language-nav a {
  color: inherit;
  font-size: 0.9rem;
  text-decoration: none;
}

.language-nav a[aria-current='page'] {
  font-weight: 700;
  text-decoration: underline;
}

.site-main {
  flex: 1;
}

.site-footer {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: center;
  gap: 2rem;
  padding: 1.5rem;
  background: #fff;
  border-top: 4px solid #1c2440;
}

.partner {
  color: #1c2440;
  font-weight: 600;
}
</style>

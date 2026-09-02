<script setup lang="ts">
import { computed } from 'vue';
import { useRoute } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';

import { datasets } from './datasets';
import { buildLocaleHref, locale, locales, messages } from './i18n';

const hiketProjectHref = 'https://www.helsinki.fi/en/projects/holistic-infrastructure-land-use-sector-carbon-sinks';
const hiketCatalogHref = 'https://browser.moregeo.it/external/lake.fmi.fi/hiket-stac/catalog.json';

const route = useRoute();

// Recomputed per navigation so locale switching preserves the current route.
const localeLinks = computed(() =>
  locales.map((value) => ({
    code: value,
    href: buildLocaleHref(value, route.path),
  })),
);

interface NavChildItem {
  href?: string;
  key: string;
  label: string;
  to?: RouteLocationRaw;
}

interface NavItem {
  children?: NavChildItem[];
  href?: string;
  key: string;
  label: string;
  to?: RouteLocationRaw;
}

const navItems: NavItem[] = [
  {
    children: [
      ...datasets.map((dataset) => ({
        key: dataset.id,
        label: dataset.title[locale],
        to: { name: 'data-viewer', params: { datasetId: dataset.id } },
      })),
      { href: hiketCatalogHref, key: 'catalog', label: messages.nav.catalog },
    ],
    key: 'data',
    label: messages.nav.data,
    to: { name: 'data' },
  },
  { href: hiketProjectHref, key: 'project', label: messages.nav.project }
];

</script>

<template>
  <div class="app">
    <header class="site-header">
      <nav class="site-nav" aria-label="Main">
        <div v-for="item of navItems" :key="item.key" class="nav-item">
          <RouterLink v-if="item.to" class="site-nav-link" :to="item.to">
            {{ item.label }}
          </RouterLink>
          <a v-else class="site-nav-link" :href="item.href">
            {{ item.label }}
          </a>
          <div v-if="item.children" class="dropdown">
            <template v-for="child of item.children" :key="child.key">
              <RouterLink v-if="child.to" class="dropdown-link" :to="child.to">
                {{ child.label }}
              </RouterLink>
              <a
                v-else
                class="dropdown-link"
                :href="child.href"
                rel="noreferrer"
                target="_blank"
              >
                {{ child.label }}
              </a>
            </template>
          </div>
        </div>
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
      <span v-for="partner of messages.partnerList" :key="partner" class="partner">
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

.nav-item {
  position: relative;
}

.site-nav-link {
  color: inherit;
  font-size: 0.9rem;
  text-decoration: none;
}

.site-nav-link:hover {
  text-decoration: underline;
}

.dropdown {
  position: absolute;
  top: 100%;
  left: 0;
  z-index: 10;
  display: none;
  flex-direction: column;
  min-width: 15rem;
  max-width: calc(100vw - 3rem);
  padding: 0.5rem 0;
  background: #1c2440;
  box-shadow: 0 8px 20px rgb(0 0 0 / 30%);
}

/* Hover-driven dropdown is desktop-only; touch users tap through to the grid page. */
@media (hover: hover) {
  .nav-item:hover .dropdown,
  .nav-item:focus-within .dropdown {
    display: flex;
  }
}

.dropdown-link {
  padding: 0.55rem 1.1rem;
  color: #fff;
  font-size: 0.9rem;
  text-decoration: none;
  white-space: nowrap;
}

.dropdown-link:hover,
.dropdown-link:focus-visible {
  background: #2b3557;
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

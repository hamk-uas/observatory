<script setup lang="ts">
import { shallowRef } from 'vue';
import { NButton } from 'naive-ui';

import { computeWorker } from './workers/compute.client';

const locales = ['en', 'fi', 'sv'] as const;

type Locale = typeof locales[number];

function isLocale(value: string | undefined): value is Locale {
  return value !== undefined && locales.includes(value as Locale);
}

function resolveLocale(pathname: string): Locale {
  const segments = pathname.split('/').filter(Boolean);
  const localeSegment = segments.find(isLocale);

  return localeSegment ?? 'en';
}

function buildLocaleHref(pathname: string, target: Locale): string {
  const segments = pathname.split('/').filter(Boolean);
  const lastSegment = segments.at(-1);

  if (isLocale(lastSegment)) {
    return target === lastSegment ? './' : `../${target}/`;
  }

  return `./${target}/`;
}

const locale = resolveLocale(window.location.pathname);
const localeLinks = locales.map((value) => ({
  code: value,
  href: buildLocaleHref(window.location.pathname, value),
}));

const messages: Record<Locale, {
  action: string;
  description: string;
  heading: string;
  resultPrefix: string;
}> = {
  en: {
    action: 'Compute in worker',
    description: 'Hello world.',
    heading: 'Observatory',
    resultPrefix: 'fibonacci(50) =',
  },
  fi: {
    action: 'Laske taustasateessa',
    description: 'Hei maailma.',
    heading: 'Observatory',
    resultPrefix: 'fibonacci(50) =',
  },
  sv: {
    action: 'Berakna i worker',
    description: 'Hej varlden.',
    heading: 'Observatory',
    resultPrefix: 'fibonacci(50) =',
  },
};

const result = shallowRef<number | null>(null);
const running = shallowRef(false);

async function compute() {
  running.value = true;
  try {
    result.value = await computeWorker.fibonacci(50);
  } finally {
    running.value = false;
  }
}
</script>

<template>
  <main class="app">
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
    <h1>{{ messages[locale].heading }}</h1>
    <p>{{ messages[locale].description }}</p>
    <n-button type="primary" :loading="running" @click="compute">
      {{ messages[locale].action }}
    </n-button>
    <p v-if="result !== null">{{ messages[locale].resultPrefix }} {{ result }}</p>
  </main>
</template>

<style scoped>
.app {
  font-family: system-ui, sans-serif;
  display: grid;
  gap: 1rem;
  place-content: center;
  min-height: 100dvh;
  text-align: center;
}

.language-nav {
  display: flex;
  gap: 0.75rem;
  justify-content: center;
}

.language-nav a {
  color: inherit;
  text-decoration: none;
}

.language-nav a[aria-current='page'] {
  font-weight: 700;
  text-decoration: underline;
}
</style>

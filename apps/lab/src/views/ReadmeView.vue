<script setup lang="ts">
import { onMounted } from 'vue';
import readme from '../../../../README.md?raw';
import { messages } from '../i18n';
import { renderReadme } from '../readme';

const html = renderReadme(readme);
onMounted(() => { document.title = `README · ${messages.siteName}`; });
</script>

<template>
  <article class="readme" lang="en">
    <p class="readme-source">{{ messages.readmeSource }}</p>
    <!-- Rendered from the repository README with raw HTML disabled. -->
    <div class="readme-body" v-html="html" />
  </article>
</template>

<style scoped>
.readme { box-sizing: border-box; max-width: 54rem; margin: 0 auto; padding: 2rem 1.5rem 4rem; overflow-wrap: anywhere; }
.readme-source { margin: 0 0 1.5rem; color: var(--text-muted); font-size: var(--font-size-small); }
.readme-body :deep(h1), .readme-body :deep(h2), .readme-body :deep(h3), .readme-body :deep(h4) { color: var(--heading); line-height: 1.25; scroll-margin-top: 4.5rem; }
.readme-body :deep(h2) { margin-top: 2.5rem; padding-bottom: 0.3rem; border-bottom: 1px solid var(--border); }
.readme-body :deep(code) { padding: 0.1em 0.3em; border-radius: 4px; background: color-mix(in srgb, var(--text) 8%, transparent); font-size: 0.9em; }
.readme-body :deep(pre) { overflow-x: auto; padding: 0.9rem 1rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); }
.readme-body :deep(pre code) { padding: 0; background: none; }
.readme-body :deep(table) { display: block; max-width: 100%; overflow-x: auto; border-collapse: collapse; }
.readme-body :deep(th), .readme-body :deep(td) { padding: 0.35rem 0.6rem; border: 1px solid var(--border); text-align: left; vertical-align: top; }
.readme-body :deep(blockquote) { margin: 1rem 0; padding: 0 1rem; border-left: 4px solid var(--border); color: var(--text-muted); }
</style>
<script setup lang="ts">
import { onMounted } from 'vue';
import bestPractices from '../../../../docs/best-practices.md?raw';
import MarkdownPage from '../components/MarkdownPage.vue';
import { messages } from '../i18n';
import { renderMarkdown } from '../markdown';

const rendered = renderMarkdown(bestPractices, 'docs/best-practices.md');
onMounted(() => { document.title = `${messages.nav.bestPractices} · ${messages.siteName}`; });
</script>

<template>
  <MarkdownPage :document="rendered" :source="messages.bestPracticesSource" hide-numbered-item-bullets />
</template>

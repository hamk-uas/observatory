<script setup lang="ts">
import { onMounted } from 'vue';
import readme from '../../../../README.md?raw';
import MarkdownPage from '../components/MarkdownPage.vue';
import { messages } from '../i18n';
import { renderMarkdown } from '../markdown';

const rendered = renderMarkdown(readme, 'README.md');
onMounted(() => { document.title = messages.siteName; });
</script>

<template>
  <MarkdownPage :document="rendered" :source="messages.readmeSource" />
</template>
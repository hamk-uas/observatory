<script setup lang="ts">
import YearTimeline from '@observatory/map-viewer/components/YearTimeline.vue';
import { formatLocale, messages } from '../i18n';
import { timelineYears } from '../years';

const selectedDate = defineModel<string>({ required: true });
withDefaults(defineProps<{ showLegend?: boolean }>(), { showLegend: true });
</script>

<template>
  <YearTimeline v-model="selectedDate" :years="timelineYears" :locale="formatLocale" :show-legend="showLegend"
    :label="messages.timelineLabel" :selector-label="messages.yearSelectorLabel" :previous-label="messages.previousYear" :next-label="messages.nextYear" />
</template>

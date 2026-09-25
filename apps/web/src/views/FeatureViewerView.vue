<script setup lang="ts">
import { computed } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { resolveS3Href } from '@observatory/data';
import MapDataViewer from '@observatory/map-viewer/MapDataViewer.vue';
import { featureSource } from '@observatory/map-viewer/viewer/feature-source';
import { locale, messages } from '../i18n';
import { routePaths } from '../site-config';

const route = useRoute();
const router = useRouter();
const href = computed(() => typeof route.query.node === 'string' ? route.query.node : '');
const collection = computed(() => typeof route.query.collection === 'string' ? route.query.collection : undefined);
const variables = computed(() => route.query.variable === undefined ? undefined : (Array.isArray(route.query.variable) ? route.query.variable : [route.query.variable]).filter((value): value is string => !!value));
const localized = {
  en: { source: 'Source', variables: 'Variables', from: 'From', through: 'Through', invalidDate: 'Enter a valid date.' },
  fi: { source: 'Lähde', variables: 'Muuttujat', from: 'Alkaen', through: 'Asti', invalidDate: 'Anna kelvollinen päivämäärä.' },
  sv: { source: 'Källa', variables: 'Variabler', from: 'Från', through: 'Till', invalidDate: 'Ange ett giltigt datum.' },
};
const labels = { ...localized[locale], time: messages.timelineLabel, readMore: messages.browser.showMore, readLess: messages.browser.showLess,
  retry: messages.browser.retry, loading: messages.browser.loadingNode, hints: messages.browser.hints, back: messages.browser.title,
  resize: messages.resizeMap, attribution: messages.overlay.attribution, overlay: messages.overlay };
const resolveHref = (value: string) => resolveS3Href(value, 'https://lake.fmi.fi');
function choose(names: string[]) { void router.push({ query: { ...route.query, variable: names.length ? names : '' } }); }
function back() { void router.push({ path: routePaths.catalog, query: { node: typeof route.query.catalog === 'string' ? route.query.catalog : href.value } }); }
</script>

<template>
  <MapDataViewer :href="href" :collection-href="collection" :variables="variables" :locale="locale" :labels="labels" :resolve-href="resolveHref" :source="featureSource" @update:variables="choose" @back="back" />
</template>

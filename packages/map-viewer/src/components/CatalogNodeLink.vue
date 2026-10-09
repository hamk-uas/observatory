<script setup lang="ts">
import { inject } from 'vue';
import { catalogNavigationKey } from '../viewer/catalog-navigation';

/**
 * A link to a STAC catalog node. Every catalog link in the viewer goes through this component: a plain click opens the
 * node through the host's catalog navigation (switching to the paired catalog tab), while modified clicks, other
 * buttons and hosts without navigation follow the link.
 */
const props = defineProps<{ href: string; path?: readonly string[] }>();
const navigate = inject(catalogNavigationKey, undefined);
function open(event: MouseEvent) {
  if (!navigate || !props.path || event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  navigate(props.path);
}
</script>

<template>
  <a :href="href" target="_blank" rel="noopener noreferrer" data-catalog-link @click="open"><slot /></a>
</template>
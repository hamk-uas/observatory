import { createRouter, createWebHistory } from 'vue-router';

import { resolveRouterBase } from './i18n';
import DataView from './views/DataView.vue';
import DataViewerView from './views/DataViewerView.vue';

export const router = createRouter({
  history: createWebHistory(resolveRouterBase(window.location.pathname)),
  routes: [
    { name: 'home', path: '/', redirect: '/data/' },
    { component: DataView, name: 'data', path: '/data/' },
    { component: DataViewerView, name: 'data-viewer', path: '/data/:datasetId/' },
    { path: '/:pathMatch(.*)*', redirect: { name: 'data' } },
  ],
  scrollBehavior() {
    return { top: 0 };
  },
});

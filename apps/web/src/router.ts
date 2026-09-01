import { createRouter, createWebHistory } from 'vue-router';

import { resolveRouterBase } from './i18n';
import DataView from './views/DataView.vue';
import DataViewerView from './views/DataViewerView.vue';
import PlaceholderView from './views/PlaceholderView.vue';

export const router = createRouter({
  history: createWebHistory(resolveRouterBase(window.location.pathname)),
  routes: [
    { name: 'home', path: '/', redirect: '/data/' },
    { component: DataView, name: 'data', path: '/data/' },
    { component: DataViewerView, name: 'data-viewer', path: '/data/:datasetId/' },
    { component: PlaceholderView, meta: { navKey: 'project' }, name: 'project', path: '/project/' },
    { component: PlaceholderView, meta: { navKey: 'news' }, name: 'news', path: '/news/' },
    { component: PlaceholderView, meta: { navKey: 'modelling' }, name: 'modelling', path: '/modelling/' },
    { component: PlaceholderView, meta: { navKey: 'research' }, name: 'research', path: '/research/' },
    { path: '/:pathMatch(.*)*', redirect: { name: 'data' } },
  ],
  scrollBehavior() {
    return { top: 0 };
  },
});

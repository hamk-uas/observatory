import { createRouter, createWebHistory } from 'vue-router';

import { resolveRouterBase, routePaths } from './site-config';

export const router = createRouter({
  history: createWebHistory(resolveRouterBase(window.location.pathname)),
  routes: [
    { component: () => import('./views/DataView.vue'), name: 'home', path: routePaths.home },
    { component: () => import('./views/CatalogBrowserView.vue'), name: 'catalog', path: routePaths.catalog },
    { name: 'data', path: routePaths.data, redirect: { name: 'home' } },
    { component: () => import('./views/DataViewerView.vue'), name: 'data-viewer', path: routePaths['data-viewer'] },
    { component: () => import('./views/FeatureViewerView.vue'), name: 'viewer', path: routePaths.viewer },
    { path: '/:pathMatch(.*)*', redirect: { name: 'home' } },
  ],
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0 };
  },
});

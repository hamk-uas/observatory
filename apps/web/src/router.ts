import { createRouter, createWebHistory } from 'vue-router';

import { resolveRouterBase, routePaths } from './site-config';

export const router = createRouter({
  history: createWebHistory(resolveRouterBase(window.location.pathname)),
  routes: [
    { name: 'home', path: routePaths.home, redirect: { name: 'data' } },
    { component: () => import('./views/CatalogBrowserView.vue'), name: 'catalog', path: routePaths.catalog },
    { component: () => import('./views/DataView.vue'), name: 'data', path: routePaths.data },
    { component: () => import('./views/DataViewerView.vue'), name: 'data-viewer', path: routePaths['data-viewer'] },
    { component: () => import('./views/FeatureViewerView.vue'), name: 'viewer', path: routePaths.viewer },
    { path: '/:pathMatch(.*)*', redirect: { name: 'data' } },
  ],
  scrollBehavior(_to, _from, savedPosition) {
    return savedPosition ?? { top: 0 };
  },
});

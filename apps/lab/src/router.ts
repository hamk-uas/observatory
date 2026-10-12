import { createRouter, createWebHistory } from 'vue-router';

import { resolveRouterBase, routePaths } from './site';

export const router = createRouter({
  history: createWebHistory(resolveRouterBase(window.location.pathname)),
  routes: [
    { component: () => import('./views/HomeView.vue'), name: 'home', path: routePaths.home },
    { component: () => import('./views/ReadmeView.vue'), name: 'readme', path: routePaths.readme },
    { component: () => import('@observatory/explorer/views/CatalogBrowserView.vue'), name: 'catalog', path: routePaths.catalog },
    { component: () => import('@observatory/explorer/views/FeatureViewerView.vue'), name: 'viewer', path: routePaths.viewer },
  ],
  scrollBehavior(to, _from, savedPosition) {
    if (savedPosition) return savedPosition;
    return to.hash ? { el: to.hash } : { top: 0 };
  },
});
import { createRouter, createWebHistory } from 'vue-router';

import { resolveRouterBase, routePaths } from './site';

export const router = createRouter({
  history: createWebHistory(resolveRouterBase(window.location.pathname)),
  routes: [
    { component: () => import('./views/HomeView.vue'), name: 'home', path: routePaths.home },
    { component: () => import('./views/BestPracticesView.vue'), name: 'best-practices', path: routePaths.bestPractices },
    { component: () => import('@observatory/explorer/views/CatalogBrowserView.vue'), name: 'catalog', path: routePaths.catalog },
    { component: () => import('@observatory/explorer/views/FeatureViewerView.vue'), name: 'viewer', path: routePaths.viewer },
  ],
  scrollBehavior(to, from, savedPosition) {
    if (to.name === 'viewer' && from.name === 'viewer' && !to.hash) return savedPosition ?? false;
    if (savedPosition) return savedPosition;
    // Native scrolling honors the headings' scroll-margin below the sticky header; the router's `el` option does not.
    const target = to.hash ? document.getElementById(decodeURIComponent(to.hash.slice(1))) : null;
    if (!target) return { top: 0 };
    target.scrollIntoView();
    return false;
  },
});
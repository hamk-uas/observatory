import { createRouter, createWebHashHistory } from 'vue-router';

import DataViewerView from './views/DataViewerView.vue';
import HomeView from './views/HomeView.vue';

// Hash history keeps routing client-side across the static /en/, /fi/, /sv/ entry points.
export const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    { component: HomeView, name: 'home', path: '/' },
    { component: DataViewerView, name: 'data-viewer', path: '/data/:datasetId' },
    { path: '/:pathMatch(.*)*', redirect: '/' },
  ],
  scrollBehavior() {
    return { top: 0 };
  },
});

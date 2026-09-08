import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { datasets } from '../src/datasets';
import { locales, localizedHref, publicAssetHref, resolveRouterBase, staticRouteDirs } from '../src/site-config';
import App from '../src/App.vue';

describe('deployment configuration', () => {
  it('resolves images and language links at root and subpath deployments', () => {
    for (const prefix of ['', '/observatory']) {
      for (const locale of locales) {
        for (const route of ['/catalog/', '/data/', '/data/peatland-fields/']) {
          const pathname = `${prefix}/${locale}${route}`;
          expect(resolveRouterBase(pathname)).toBe(`${prefix}/${locale}/`);
          expect(publicAssetHref('/images/test.png', pathname)).toBe(`${prefix}/images/test.png`);
          expect(localizedHref('sv', route, pathname)).toBe(`${prefix}/sv${route}`);
        }
      }
      expect(publicAssetHref('images/test.png', `${prefix}/data/`)).toBe(`${prefix}/images/test.png`);
    }
  });

  it('only emits active static routes', () => {
    expect(staticRouteDirs(datasets.map(dataset => dataset.id))).toEqual(['catalog', 'data', ...datasets.map(dataset => `data/${dataset.id}`)]);
  });

  it('labels every partner logo with its own organization', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', name: 'home', component: { template: '<div />' } }, { path: '/data/', name: 'data', component: { template: '<div />' } }, { path: '/catalog/', name: 'catalog', component: { template: '<div />' } }, { path: '/data/:datasetId/', name: 'data-viewer', component: { template: '<div />' } }] });
    await router.push('/data/');
    const wrapper = mount(App, { global: { plugins: [router] } });
    const labels = wrapper.findAll('.partner-logo').map(image => image.attributes('alt'));
    expect(labels).toEqual(['University of Helsinki', 'Luke', 'Finnish Meteorological Institute', 'Website: HAMK']);
    wrapper.unmount();
  });
});
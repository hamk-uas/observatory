import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { thematics } from '../src/thematics';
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
          expect(publicAssetHref('country-borders.geojson', pathname)).toBe(`${prefix}/country-borders.geojson`);
          expect(localizedHref('sv', route, pathname)).toBe(`${prefix}/sv${route}`);
        }
      }
      expect(publicAssetHref('images/test.png', `${prefix}/data/`)).toBe(`${prefix}/images/test.png`);
    }
  });

  it('only emits active static routes', () => {
    expect(staticRouteDirs(thematics.map(thematic => thematic.id))).toEqual(['catalog', 'data', ...thematics.map(thematic => `data/${thematic.id}`)]);
  });

  it('labels every partner logo with its own organization', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', name: 'home', component: { template: '<div />' } }, { path: '/data/', name: 'data', component: { template: '<div />' } }, { path: '/catalog/', name: 'catalog', component: { template: '<div />' } }, { path: '/data/:thematicId/', name: 'data-viewer', component: { template: '<div />' } }] });
    await router.push('/data/');
    const wrapper = mount(App, { global: { plugins: [router] } });
    const labels = wrapper.findAll('.partner-logo').map(image => image.attributes('alt'));
    expect(labels).toEqual(['University of Helsinki', 'Luke', 'Finnish Meteorological Institute', 'Website: HAMK']);
    const catalogLinks = wrapper.findAll('.dropdown-link').filter(link => link.text().startsWith('HIKET STAC catalog'));
    expect(catalogLinks.map(link => [link.text(), link.attributes('href')])).toEqual([
      ['HIKET STAC catalog', '/catalog/'],
      ['HIKET STAC catalog (debug)', '/catalog/?debug=true'],
    ]);
    wrapper.unmount();
  });
});
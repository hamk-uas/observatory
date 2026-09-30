import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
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

  it.each(['/', '/observatory/fi/'])('shares the current viewer without its workspace at base %s', async base => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    vi.stubGlobal('navigator', { clipboard: { writeText } });
    const router = createRouter({ history: createMemoryHistory(base), routes: [
      { path: '/', name: 'home', component: { template: '<div />' } },
      { path: '/data/', name: 'data', component: { template: '<div />' } },
      { path: '/catalog/', name: 'catalog', component: { template: '<div />' } },
      { path: '/data/:thematicId/', name: 'data-viewer', component: { template: '<div />' } },
      { path: '/viewer/', name: 'viewer', component: { template: '<div />' } },
    ] });
    await router.push('/viewer/?a=observations.first%252Edot&b=a.NEE&workspace=private-pair&debug=true#chart');
    const wrapper = mount(App, { global: { plugins: [router] } });
    try {
      expect(wrapper.get('.site-header .viewer-share-button').attributes('popovertarget')).toBe('viewer-share');
      const currentRoute = router.currentRoute.value.fullPath;
      const link = new URL((wrapper.get('#viewer-share-link').element as HTMLInputElement).value);
      expect(link.pathname).toBe(`${base}viewer/`);
      expect(link.searchParams.has('workspace')).toBe(false);
      expect(link.searchParams.get('a')).toBe('observations.first%2Edot');
      expect(link.searchParams.get('b')).toBe('a.NEE');
      expect(link.searchParams.get('debug')).toBe('true');
      expect(link.hash).toBe('#chart');
      await wrapper.get('.share-copy').trigger('click');
      await flushPromises();
      expect(writeText).toHaveBeenCalledWith(link.href);
      expect(wrapper.get('#viewer-share [role="status"]').text()).toBe('Link copied');
      expect(router.currentRoute.value.fullPath).toBe(currentRoute);
      await router.replace({ query: { ...router.currentRoute.value.query, c: 'a.CO2' } });
      expect(wrapper.find('#viewer-share [role="status"]').exists()).toBe(false);
      expect(new URL((wrapper.get('#viewer-share-link').element as HTMLInputElement).value).searchParams.get('c')).toBe('a.CO2');
      writeText.mockRejectedValueOnce(new Error('Clipboard denied'));
      await wrapper.get('.share-copy').trigger('click');
      await flushPromises();
      expect(wrapper.get('#viewer-share [role="status"]').text()).toContain('copy the link manually');
      expect(wrapper.get('#viewer-share-link').attributes('readonly')).toBeDefined();
      await router.push('/catalog/');
      expect(wrapper.find('.viewer-share-button').exists()).toBe(false);
    } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
  });

  it('only emits active static routes', () => {
    expect(staticRouteDirs(thematics.map(thematic => thematic.id))).toEqual(['catalog', 'data', 'viewer', ...thematics.map(thematic => `data/${thematic.id}`)]);
  });

  it('renders partner labels and dismisses the filtered header menu after selection', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', name: 'home', component: { template: '<div />' } }, { path: '/data/', name: 'data', component: { template: '<div />' } }, { path: '/catalog/', name: 'catalog', component: { template: '<div />' } }, { path: '/viewer/', name: 'viewer', component: { template: '<div />' } }, { path: '/data/:thematicId/', name: 'data-viewer', component: { template: '<div />' } }] });
    await router.push('/data/');
    const wrapper = mount(App, { global: { plugins: [router] } });
    const labels = wrapper.findAll('.partner-logo').map(image => image.attributes('alt'));
    expect(labels).toEqual(['University of Helsinki', 'Luke', 'Finnish Meteorological Institute', 'Website: HAMK']);
    const thematicLinks = wrapper.findAll('.dropdown-link').filter(link => link.attributes('href')?.startsWith('/data/'));
    expect(thematicLinks.map(link => [link.text(), link.attributes('href')])).toEqual([
      [thematics.find(thematic => thematic.id === 'national-carbon-balance')!.title.en, '/data/national-carbon-balance/'],
    ]);
    const catalogLinks = wrapper.findAll('.dropdown-link').filter(link => link.text().startsWith('HIKET STAC catalog'));
    expect(catalogLinks.map(link => [link.text(), link.attributes('href')])).toEqual([
      ['HIKET STAC catalog', '/catalog/'],
      ['HIKET STAC catalog (debug)', '/catalog/?debug=true'],
    ]);
    expect(wrapper.findAll('.dropdown-link').map(link => [link.text(), link.attributes('href')])).toContainEqual(['HIKET data viewer', '/viewer/']);
    const menu = wrapper.find('.nav-item');
    await thematicLinks[0]!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/data/national-carbon-balance/');
    expect(menu.classes()).toContain('menu-dismissed');
    await menu.trigger('pointerenter');
    expect(menu.classes()).not.toContain('menu-dismissed');
    await thematicLinks[0]!.trigger('click');
    await flushPromises();
    expect(menu.classes()).toContain('menu-dismissed');
    await menu.trigger('focusin');
    expect(menu.classes()).not.toContain('menu-dismissed');
    await catalogLinks[0]!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/catalog/');
    expect(menu.classes()).toContain('menu-dismissed');
    wrapper.unmount();
  });
});
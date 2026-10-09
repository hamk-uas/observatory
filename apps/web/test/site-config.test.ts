import { describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { createMemoryHistory, createRouter } from 'vue-router';
import { thematics } from '../src/thematics';
import { locales, localizedHref, publicAssetHref, resolveRouterBase, staticRouteDirs } from '../src/site-config';
import App from '../src/App.vue';
import DataView from '../src/views/DataView.vue';
import { router as appRouter } from '../src/router';
import { parseLayerQuery } from '../src/viewer/layer-query';

describe('deployment configuration', () => {
  it('resolves images and language links at root and subpath deployments', () => {
    for (const prefix of ['', '/observatory']) {
      for (const locale of locales) {
        for (const route of ['/', '/catalog/', '/data/', '/data/peatland-fields/']) {
          const pathname = `${prefix}/${locale}${route}`;
          expect(resolveRouterBase(pathname)).toBe(`${prefix}/${locale}/`);
          expect(publicAssetHref('/images/test.png', pathname)).toBe(`${prefix}/images/test.png`);
          expect(publicAssetHref('data/boundaries-2025/country-FI.wkb.gz', pathname)).toBe(`${prefix}/data/boundaries-2025/country-FI.wkb.gz`);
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

  it.each(['/', '/observatory/', ...locales.flatMap(locale => [`/${locale}/`, `/observatory/${locale}/`])])('renders the data landing page and viewer links at base %s', async base => {
    const router = createRouter({ history: createMemoryHistory(base), routes: appRouter.options.routes });
    await router.push('/');
    const wrapper = mount(App, { global: { plugins: [router] } });
    try {
      await flushPromises();
      expect(router.currentRoute.value.name).toBe('home');
      expect(router.currentRoute.value.path).toBe('/');
      expect(wrapper.findComponent(DataView).exists()).toBe(true);
      expect(wrapper.get('.brand').attributes('href')).toBe(base);
      const links = wrapper.findAll('.viewer-link');
      for (const link of links) {
        expect(link.classes()).toContain('utility-button');
        expect(link.get('.lucide-map').attributes()).toMatchObject({ width: '16', height: '16', 'aria-hidden': 'true' });
      }
      expect(wrapper.get('.viewer-examples p').text()).toBe('Sample data views:');
      expect(wrapper.find('.viewer-examples h2').exists()).toBe(false);
      expect(wrapper.get('.grid-wrap').element.lastElementChild).toBe(wrapper.get('.viewer-examples').element);
      expect(links.map(link => link.text())).toEqual(['INAR CO2 flux', 'TROPOMI L3 NO2', 'Tree carbon stock', 'JSBACH-HIMMELI CO2 Åland']);
      const params = (href: string) => [...new URL(href, 'https://deployment.example').searchParams.entries()];
      // The Åland link must carry exactly the shared link's (decoded) query, in its layer order.
      expect(params(links[3]!.attributes('href')!)).toEqual(params('/viewer/?a=ecosystem-modelling.jsbach-himmeli-co2.jsbach-himmeli-co2-flux&c=builtin%28finland_regions%2C21%29&h=sum%28g%29.JSBACH%2520HIMMELI%2520CO2%2520%25C3%2585land%2520annual%2520totals&g=convert%28f%2Cmol%2520%252F%2520year%2C4%252E40095e-11%2CMt%2520%252F%2520year%29.Mol%2520-%253E%2520Mt&f=multiply%28e%2Cd%29.CO2%2520per%2520raster%2520cell&e=area%28d%29.Raster%2520cell%2520area&d=mask%28b%2Cc%29.JSBACH%2520HIMMELI%2520%25C3%2585land&b=a.yearly%253A%253ACO2_flux_net&hidden=g%2Cf%2Ce%2Cb&noOutline=h%2Cd'));
      expect(links[3]!.attributes('href')!.startsWith(`${base}viewer/?`)).toBe(true);
      const aland = parseLayerQuery(Object.fromEntries(params(links[3]!.attributes('href')!))).layers;
      expect(aland.find(layer => layer.id === 'c')).toMatchObject({ geometry: 'builtin(finland_regions,21)' });
      expect(aland.find(layer => layer.id === 'h')).toMatchObject({ name: 'JSBACH HIMMELI CO2 Åland annual totals', compute: { kind: 'sum', input: 'g' }, hideFootprint: true });
      expect(aland.filter(layer => layer.hidden).map(layer => layer.id).sort()).toEqual(['b', 'e', 'f', 'g']);
      expect(links.slice(0, 3).map(link => link.attributes('href'))).toEqual([
        `${base}viewer/?a=in-situ-observations.uh-inar-data.smear-data.Hyytiala_2_flux&c=in-situ-observations.uh-inar-data.smear-data.Varrio_1_flux&d=c.NEE&b=a.NEE`,
        `${base}viewer/?a=remote-sensing-data.tropomi-catalog.tropomi-l3-no2&b=a.data%253A%253Atropospheric_NO2_column_number_density`,
        `${base}viewer/?c=large-scale-inventories.hiket-luke-paituli-stac.luke_carbon_stock_at_paituli&d=c.luke_carbon_stock_at_paituli_tiff%253A%253Aband_1`,
      ]);
      expect(links.slice(0, 3).map(link => parseLayerQuery(Object.fromEntries(new URL(link.attributes('href')!, 'https://deployment.example').searchParams)).layers)).toEqual([
        [{ id: 'd', featureId: 'c', variable: 'NEE' }, { id: 'b', featureId: 'a', variable: 'NEE' }],
        [{ id: 'b', featureId: 'a', variable: 'data::tropospheric_NO2_column_number_density' }],
        [{ id: 'd', featureId: 'c', variable: 'luke_carbon_stock_at_paituli_tiff::band_1' }],
      ]);
      await router.push('/data/?debug=true#grid');
      expect(router.currentRoute.value.fullPath).toBe('/?debug=true#grid');
      expect(wrapper.findComponent(DataView).exists()).toBe(true);
    } finally { wrapper.unmount(); }
  });

  it('omits the debug catalog entry from the Azure deployment build', async () => {
    vi.stubEnv('VITE_DEPLOYMENT', 'azure');
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', name: 'home', component: { template: '<div />' } }, { path: '/catalog/', name: 'catalog', component: { template: '<div />' } }, { path: '/viewer/', name: 'viewer', component: { template: '<div />' } }, { path: '/data/:thematicId/', name: 'data-viewer', component: { template: '<div />' } }] });
    await router.push('/');
    const wrapper = mount(App, { global: { plugins: [router] } });
    try {
      expect(wrapper.findAll('.dropdown-link').filter(link => link.text().startsWith('HIKET data catalog')).map(link => link.text())).toEqual(['HIKET data catalog']);
    } finally { wrapper.unmount(); vi.unstubAllEnvs(); }
  });

  it('renders partner labels and dismisses the filtered header menu after selection', async () => {
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:pathMatch(.*)*', name: 'home', component: { template: '<div />' } }, { path: '/data/', name: 'data', component: { template: '<div />' } }, { path: '/catalog/', name: 'catalog', component: { template: '<div />' } }, { path: '/viewer/', name: 'viewer', component: { template: '<div />' } }, { path: '/data/:thematicId/', name: 'data-viewer', component: { template: '<div />' } }] });
    await router.push('/data/');
    const wrapper = mount(App, { attachTo: document.body, global: { plugins: [router] } });
    try {
    const labels = wrapper.findAll('.partner-logo').map(image => image.attributes('alt'));
    expect(labels).toEqual(['University of Helsinki', 'Luke', 'Finnish Meteorological Institute', 'Website: HAMK']);
    const thematicLinks = wrapper.findAll('.dropdown-link').filter(link => link.attributes('href')?.startsWith('/data/'));
    expect(thematicLinks.map(link => [link.text(), link.attributes('href')])).toEqual([
      [thematics.find(thematic => thematic.id === 'national-carbon-balance')!.title.en, '/data/national-carbon-balance/'],
    ]);
    const catalogLinks = wrapper.findAll('.dropdown-link').filter(link => link.text().startsWith('HIKET data catalog'));
    expect(catalogLinks.map(link => [link.text(), link.attributes('href')])).toEqual([
      ['HIKET data catalog', '/catalog/'],
      ['HIKET data catalog (debug)', '/catalog/?debug=true'],
    ]);
    expect(wrapper.findAll('.dropdown-link').map(link => [link.text(), link.attributes('href')])).toContainEqual(['HIKET data viewer', '/viewer/']);
    const menu = wrapper.find('.nav-item');
    const trigger = menu.get('button');
    const dropdown = menu.get('.dropdown');
    expect(trigger.attributes('aria-controls')).toBe(dropdown.attributes('id'));
    expect(trigger.attributes('aria-expanded')).toBe('false');
    expect(dropdown.isVisible()).toBe(false);
    await menu.trigger('pointerenter');
    await trigger.trigger('focusin');
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    expect(trigger.attributes('aria-expanded')).toBe('true');
    expect(dropdown.isVisible()).toBe(true);
    expect(router.currentRoute.value.path).toBe('/data/');
    await trigger.trigger('click');
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    await thematicLinks[0]!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/data/national-carbon-balance/');
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    await thematicLinks[0]!.trigger('click');
    await flushPromises();
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    await catalogLinks[0]!.trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/catalog/');
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    (catalogLinks[0]!.element as HTMLAnchorElement).focus();
    await catalogLinks[0]!.trigger('keydown', { key: 'Escape' });
    expect(dropdown.isVisible()).toBe(false);
    expect(document.activeElement).toBe(trigger.element);
    await trigger.trigger('click');
    await wrapper.get('.brand').trigger('pointerdown');
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    (wrapper.get('.brand').element as HTMLAnchorElement).focus();
    await flushPromises();
    expect(dropdown.isVisible()).toBe(false);
    await trigger.trigger('click');
    await router.push('/viewer/');
    await flushPromises();
    expect(dropdown.isVisible()).toBe(false);
    } finally { wrapper.unmount(); }
  });
});
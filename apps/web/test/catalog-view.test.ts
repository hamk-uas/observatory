import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import CatalogBrowserView from '../src/views/CatalogBrowserView.vue';

afterEach(() => { vi.unstubAllGlobals(); });

it('opens duplicate catalog item links, preserves bookmarks, and renders malformed assets', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const href = 'https://lake.fmi.fi/hiket-stac/item%2Fname.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href }, { rel: 'item', href }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'item/name', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: { malformed: { href: './data.nc', roles: 'data' }, empty: null } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === href ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(2));
    await wrapper.findAll('.link-button')[1]!.trigger('click');
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('item/name');
    const bookmark = router.currentRoute.value.query.node;
    expect(JSON.parse(String(bookmark))[0]).toEqual({ href, occurrence: 1 });
    expect(wrapper.find('#panel-assets').text()).toContain('must be array');
    expect(wrapper.find('#panel-assets').text()).toContain('null');
    await router.replace({ query: { node: '' } });
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('root');
    await router.replace({ query: { node: bookmark } });
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('item/name');
    expect(wrapper.findAll('.tree-row.is-selected')).toHaveLength(1);
  } finally { wrapper.unmount(); }
});
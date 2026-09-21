import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import CatalogBrowserView from '../src/views/CatalogBrowserView.vue';

vi.mock('../src/components/CatalogMap.vue', () => ({ default: { props: ['record', 'inherited', 'label'], template: '<div class="map-stub" />' } }));

afterEach(() => { vi.unstubAllGlobals(); });

it('opens an item, preserves a compact bookmark, and renders malformed assets', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const href = 'https://lake.fmi.fi/hiket-stac/item%2Fname.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'item/name', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: { malformed: { href: './data.nc', roles: 'data' }, empty: null } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === href ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(1));
    await wrapper.find('.link-button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('item/name');
    const bookmark = router.currentRoute.value.query.node;
    expect(bookmark).toBe('item%2Fname');
    expect(wrapper.find('#tab-assets').text()).toContain('2');
    expect(wrapper.find('.tree-asset-count').text()).toBe('2');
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

it('warns when a compact bookmark matches duplicate IDs', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const firstHref = 'https://lake.fmi.fi/hiket-stac/first.json';
  const secondHref = 'https://lake.fmi.fi/hiket-stac/second.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href: firstHref }, { rel: 'item', href: secondHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'duplicate', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: {} };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === firstHref || input === secondHref ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?node=duplicate');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('.path-warning').text()).toContain('multiple entries have the ID "duplicate"'));
    expect(wrapper.find('.detail-header h2').text()).toBe('root');
  } finally { wrapper.unmount(); }
});

it('opens the exact duplicate-ID entry selected by the user', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const firstHref = 'https://lake.fmi.fi/hiket-stac/first.json';
  const secondHref = 'https://lake.fmi.fi/hiket-stac/second.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href: firstHref }, { rel: 'item', href: secondHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'duplicate', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: {} };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === firstHref || input === secondHref ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(2));
    await wrapper.findAll('.link-button')[1]!.trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('duplicate'));
    expect(wrapper.find('.path-warning').text()).toContain('multiple entries have the ID "duplicate"');
  } finally { wrapper.unmount(); }
});

it('searches the whole catalog recursively from the browser and resolves circular links safely', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const rootHref = 'https://lake.fmi.fi/hiket-stac/catalog.json';
  const branchHref = 'https://lake.fmi.fi/hiket-stac/branch.json';
  const nestedHref = 'https://lake.fmi.fi/hiket-stac/nested.json';
  const otherHref = 'https://lake.fmi.fi/hiket-stac/other.json';
  const itemHref = 'https://lake.fmi.fi/hiket-stac/needle.json';
  const root = {
    stac_version: '1.1.0',
    type: 'Catalog',
    id: 'root',
    description: 'Root description',
    links: [
      { rel: 'child', href: branchHref, title: 'Branch' },
      { rel: 'child', href: otherHref, title: 'Other' },
    ],
  };
  const branch = {
    stac_version: '1.1.0',
    type: 'Catalog',
    id: 'branch',
    description: 'Nested branch',
    links: [
      { rel: 'child', href: nestedHref, title: 'Nested' },
      { rel: 'child', href: rootHref, title: 'Catalog root' },
    ],
  };
  const nested = {
    stac_version: '1.1.0',
    type: 'Catalog',
    id: 'nested',
    description: 'Nested catalog',
    links: [{ rel: 'item', href: itemHref, title: 'Needle item' }],
  };
  const other = {
    stac_version: '1.1.0',
    type: 'Catalog',
    id: 'other',
    description: 'Other branch',
    links: [],
  };
  const item = {
    stac_version: '1.1.0',
    type: 'Feature',
    id: 'needle',
    geometry: null,
    links: [],
    assets: {},
    properties: { datetime: '2020-01-01T00:00:00Z', title: 'Needle item' },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const body = input === branchHref ? branch : input === nestedHref ? nested : input === otherHref ? other : input === itemHref ? item : root;
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  }));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(2));
    await wrapper.findAll('.link-button')[0]!.trigger('click');
    await flushPromises();
    await wrapper.find('.search-field input').setValue('needle');
    await flushPromises();
    expect(wrapper.findAll('.link-button')).toHaveLength(0);
    expect(wrapper.find('#panel-contents .empty-state').text()).toContain('No matching entries.');
    await wrapper.find('.recursive-toggle input').setValue(true);
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(1));
    expect(wrapper.find('.link-title').text()).toBe('Needle item');
    expect(wrapper.find('.link-path').text()).toContain('root / branch');
    await wrapper.find('.link-button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('Needle item');
  } finally { wrapper.unmount(); }
});
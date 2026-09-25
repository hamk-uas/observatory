import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import CatalogBrowserView from '../src/views/CatalogBrowserView.vue';

vi.mock('../src/components/CatalogMap', () => ({ default: { name: 'CatalogMapStub', props: ['record', 'records', 'selectedKeys', 'inherited', 'label'], template: '<div class="map-stub" />' } }));

it('maps catalog children beyond the prefetch limit and clears them when selecting an Item', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://lake.fmi.fi/hiket-stac/catalog.json';
  const items = Array.from({ length: 14 }, (_, index) => ({
    stac_version: '1.1.0', type: 'Feature', id: `station-${index}`, links: [], assets: {},
    geometry: { type: 'Point', coordinates: [25, 61 + index / 10] },
    bbox: [25, 61 + index / 10, 25, 61 + index / 10], properties: { datetime: '2020-01-01T00:00:00Z' },
  }));
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Stations',
    links: items.map(item => ({ rel: 'item', href: `https://lake.fmi.fi/hiket-stac/${item.id}.json` })) };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === rootHref ? root
    : items.find(item => input.endsWith(`/${item.id}.json`))), { headers: { 'Content-Type': 'application/json' } })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('records')).toHaveLength(14));
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('record').id).toBe('root');
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('records')[13].record.geometry).toEqual(items[13]!.geometry);
    const preview = wrapper.getComponent({ name: 'CatalogMapStub' });
    const records = preview.props('records');
    const scroll = vi.fn();
    for (const row of wrapper.findAll('.link-item')) Object.defineProperty(row.element, 'scrollIntoView', { value: scroll });
    preview.vm.$emit('select', [records[13].key, records[12].key]);
    await flushPromises();
    expect(preview.props('selectedKeys')).toEqual([records[12].key, records[13].key]);
    expect(wrapper.findAll('.is-map-selected')).toHaveLength(2);
    expect(scroll).toHaveBeenCalledWith({ block: 'nearest', behavior: 'smooth' });
    expect(scroll.mock.instances[0]).toBe(wrapper.findAll('.link-item')[12]!.element);
    expect(wrapper.find('.detail-header h2').text()).toBe('root');
    preview.vm.$emit('select', [records[0].key]);
    await flushPromises();
    expect(preview.props('selectedKeys')).toEqual([records[0].key]);
    preview.vm.$emit('select', [records[0].key]);
    await flushPromises();
    expect(preview.props('selectedKeys')).toEqual([]);
    expect(scroll).toHaveBeenCalledTimes(2);
    await wrapper.findAll('.link-button')[13]!.trigger('click');
    await flushPromises();
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('records')).toEqual([]);
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('record').id).toBe('station-13');
    expect(router.currentRoute.value.query.node).toBe('station-13');
  } finally { wrapper.unmount(); }
});

afterEach(() => { vi.unstubAllGlobals(); });

it('exposes scans only in debug mode and supports stopping, restarting and opening report nodes', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://lake.fmi.fi/hiket-stac/catalog.json';
  const childHref = 'https://lake.fmi.fi/hiket-stac/scan-child.json';
  const pending = Promise.withResolvers<Response>();
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'scan-root', description: 'Scan fixture', links: [{ rel: 'child', href: childHref }] };
  const child = { stac_version: '1.1.0', type: 'Catalog', id: 'scan-child', description: 'Child fixture', links: [] };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => input === rootHref ? new Response(JSON.stringify(root)) : pending.promise));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  const response = () => new Response(JSON.stringify(child));
  try {
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('scan-root'));
    expect(wrapper.find('#tab-scan').exists()).toBe(false);
    await router.replace({ query: { ...router.currentRoute.value.query, debug: 'true' } });
    await flushPromises();
    await wrapper.get('#tab-scan').trigger('click');
    const start = () => wrapper.get('.scan-toolbar button');
    await start().trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.scan-status[aria-busy="true"]').exists()).toBe(true));
    await wrapper.findAll('.scan-toolbar button')[1]!.trigger('click');
    expect(wrapper.find('.scan-status').exists()).toBe(false);
    await start().trigger('click');
    pending.resolve(response());
    await vi.waitFor(() => expect(wrapper.find('.scan-status:not([aria-busy])').text()).toContain('2 documents scanned'));
    expect(wrapper.findAll('.rule-table tbody tr').length).toBeGreaterThan(0);
    const entry = wrapper.findAll('.scan-entry').find(candidate => candidate.find('.link-title').text() === 'scan-child')!;
    expect(entry.find('.finding-list').exists()).toBe(true);
    await entry.get('.scan-entry-actions button').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('scan-child'));
    expect(router.currentRoute.value.query.debug).toBe('true');
    await wrapper.get('#tab-scan').trigger('click');
    await start().trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.scan-status:not([aria-busy])').text()).toContain('1 documents scanned'));
    await router.replace({ query: { ...router.currentRoute.value.query, debug: undefined } });
    await flushPromises();
    expect(wrapper.find('#tab-scan').exists()).toBe(false);
    expect(wrapper.find('#panel-scan').exists()).toBe(false);
    expect(wrapper.get('#tab-metadata').attributes('aria-selected')).toBe('true');
  } finally { pending.resolve(response()); wrapper.unmount(); }
});

it('opens an item, preserves a compact bookmark, and renders malformed assets', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const href = 'https://lake.fmi.fi/hiket-stac/item%2Fname.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'item/name', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z', 'table:columns': [{ name: 'flux', unit: 'mol' }] }, assets: { malformed: { href: './data.nc', roles: 'data' }, empty: null } };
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
    expect(new URL(wrapper.find('.detail-toolbar a[href^="/viewer/"]').attributes('href')!, 'https://example.com').searchParams.get('node')).toBe(href);
    await vi.waitFor(() => expect(wrapper.find('.variable-picker input[value="flux"]').exists()).toBe(true));
    await wrapper.find('.variable-picker input[value="flux"]').setValue(true);
    expect(new URL(wrapper.find('.detail-toolbar a[href^="/viewer/"]').attributes('href')!, 'https://example.com').searchParams.getAll('variable')).toEqual(['flux']);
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
    expect(wrapper.find('.tree-row.is-selected .tree-node').attributes('title')).toBe('duplicate');
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('record')).toBeDefined();
    expect(wrapper.find('.utility-button[href="https://lake.fmi.fi/hiket-stac/second.json"]').exists()).toBe(true);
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
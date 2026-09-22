import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import CatalogBrowserView from '../src/views/CatalogBrowserView.vue';

vi.mock('../src/components/CatalogMap.vue', () => ({ default: { props: ['record', 'records', 'selectedKeys', 'inherited', 'label'], template: '<div class="map-stub" />' } }));

it('maps catalog children beyond the prefetch limit and clears them when selecting an Item', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://lake.fmi.fi/hiket-stac/catalog.json';
  const items = Array.from({ length: 14 }, (_, index) => ({
    stac_version: '1.1.0', type: 'Feature', id: `station-${index}`, links: [], assets: {},
    geometry: { type: 'Point', coordinates: [25, 61 + index / 10] },
    bbox: [25, 61 + index / 10, 25, 61 + index / 10], properties: { datetime: '2020-01-01T00:00:00Z' },
  }));
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: '**Stations**\n\n[Guide](./guide.md)\n\n- One\n- Two',
    links: items.map(item => ({ rel: 'item', href: `https://lake.fmi.fi/hiket-stac/${item.id}.json` })) };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === rootHref ? root
    : items.find(item => input.endsWith(`/${item.id}.json`))), { headers: { 'Content-Type': 'application/json' } })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.findComponent('.map-stub').props('records')).toHaveLength(14));
    expect(wrapper.findComponent('.map-stub').props('record').id).toBe('root');
    expect(wrapper.find('#catalog-description strong').text()).toBe('Stations');
    expect(wrapper.find('#catalog-description a').attributes('href')).toBe('https://lake.fmi.fi/hiket-stac/guide.md');
    expect(wrapper.findAll('#catalog-description li')).toHaveLength(2);
    expect(wrapper.findComponent('.map-stub').props('records')[13].record.geometry).toEqual(items[13]!.geometry);
    const preview = wrapper.findComponent('.map-stub');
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
    expect(wrapper.findComponent('.map-stub').props('records')).toEqual([]);
    expect(wrapper.findComponent('.map-stub').props('record').id).toBe('station-13');
    expect(router.currentRoute.value.query.node).toBe('station-13');
  } finally { wrapper.unmount(); }
});

afterEach(() => { vi.unstubAllGlobals(); });

it.each(['', '?debug=false', '?debug=1'])('gates diagnostics behind debug=true and preserves the mode during navigation: %s', async query => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const itemHref = 'https://lake.fmi.fi/hiket-stac/check.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root',
    contacts: [{ name: 'Creator' }], links: [{ rel: 'item', href: itemHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'check', geometry: null,
    links: [{ rel: 'icon', href: 'icon.png' }], properties: { datetime: '2020-01-01T00:00:00Z', dataset: 'co2' },
    assets: { data: { href: 'data.nc', roles: 'data' } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === itemHref ? item : root))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push(`/catalog/${query}`);
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  const diagnostics = '#tab-scan, #panel-scan, .validation-summary, .finding, .warning-list, .non-standard-badge, .tree-logo-warning, .entry-warning';
  try {
    await vi.waitFor(() => expect(wrapper.find('.tree-logo').exists()).toBe(true));
    expect(wrapper.findAll(diagnostics)).toHaveLength(0);
    expect(wrapper.find('#panel-metadata').text()).toContain('Creator');
    await router.replace({ query: { debug: 'true' } });
    await flushPromises();
    expect(wrapper.find('#tab-scan').exists()).toBe(true);
    expect(wrapper.find('.finding').exists()).toBe(true);
    expect(wrapper.find('.tree-logo-warning').exists()).toBe(true);
    expect(wrapper.find('.entry-warning').exists()).toBe(true);
    await wrapper.find('.link-button').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({ debug: 'true', node: 'check' });
    expect(wrapper.find('#panel-assets .warning-list').exists()).toBe(true);
    expect(wrapper.find('.hint-summary').exists()).toBe(true);
    await wrapper.find('#tab-scan').trigger('click');
    await router.replace({ query: { node: 'check' } });
    await flushPromises();
    expect(wrapper.findAll(diagnostics)).toHaveLength(0);
    expect(wrapper.find('#tab-metadata').attributes('aria-selected')).toBe('true');
    expect(wrapper.find('#panel-assets').text()).toContain('data');
    expect(wrapper.find('#panel-metadata').text()).toContain('co2');
  } finally { wrapper.unmount(); }
});

it('shows all non-navigation link relations with safe relative resolution and preserves titles and malformed entries', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const citation = 'https://urn.fi/urn:nbn:fi:fd-bd072211-e142-3e89-a643-4bd14eb13d97';
  const root = { stac_version: '1.1.0', type: 'Collection', id: 'LU_30', description: 'Dataset', license: 'CC-BY-4.0',
    extent: { spatial: { bbox: [[19, 59, 32, 71]] }, temporal: { interval: [[null, null]] } },
    links: [{ rel: 'cite-as', href: citation }, { rel: 'cite-as', href: './citation', title: 'Dataset citation' },
      { rel: 'cite-as', href: 'javascript:alert(1)' },
      ...['license', 'via', 'describedby', 'about', 'alternate', 'https://example.com/custom-relation'].map(rel => ({ rel, href: './reference' })),
      { rel: 'invalid-href', href: 42, title: 'Broken link' },
      ...['self', 'root', 'parent', 'collection'].map(rel => ({ rel, href: './catalog.json' }))] };
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(root))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('#tab-metadata').exists()).toBe(true));
    await wrapper.find('#tab-metadata').trigger('click');
    const linkRows = wrapper.findAll('[data-section="links"] .field-row');
    expect(linkRows).toHaveLength(10);
    expect(linkRows.map(row => row.find('dt').text())).toEqual([
      'cite-as', 'cite-as: Dataset citation', 'cite-as', 'license', 'via', 'describedby', 'about', 'alternate',
      'https://example.com/custom-relation', 'invalid-href: Broken link',
    ]);
    expect(linkRows[9]!.find('dd').text()).toContain('Broken link');
    const rows = linkRows.filter(row => row.find('dt').text().startsWith('cite-as'));
    expect(rows).toHaveLength(3);
    expect(rows[0]!.find('a').attributes()).toMatchObject({ href: citation, target: '_blank', rel: 'noreferrer' });
    expect(rows[1]!.find('dt').text()).toBe('cite-as: Dataset citation');
    expect(rows[1]!.find('a').attributes('href')).toBe('https://lake.fmi.fi/hiket-stac/citation');
    expect(rows[2]!.find('a').exists()).toBe(false);
    expect(rows[2]!.find('dd').text()).toBe('javascript:alert(1)');
  } finally { wrapper.unmount(); }
});

it.each([false, true])('preserves asset-container warnings with a dedicated tab: %s', async hasAssetTab => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const extension = 'https://stac-extensions.github.io/observatory-asset-container/v1.0.0/schema.json';
  const root = { stac_version: '1.1.0', type: 'Collection', id: 'root', description: 'Root', license: 'CC-BY-4.0',
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] }, temporal: { interval: [[null, null]] } },
    links: [], stac_extensions: [extension],
    assets: hasAssetTab ? { first: { href: 'first.nc', type: 'application/netcdf' }, second: { href: 'second.nc', type: 'application/netcdf' } } : [] };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === extension
    ? { $id: extension, type: 'object', properties: { assets: { type: 'object', maxProperties: 1 } } } : root))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?debug=true');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('#tab-metadata').exists()).toBe(true));
    await wrapper.find('#tab-metadata').trigger('click');
    const metadata = wrapper.find('#panel-metadata');
    expect(wrapper.find('#tab-assets').exists()).toBe(hasAssetTab);
    if (hasAssetTab) {
      expect(metadata.findAll('.field-row > dt').some(field => field.text().startsWith('assets'))).toBe(false);
      expect(metadata.findAll('.finding').filter(finding => finding.text().includes('must NOT have more than 1 properties'))).toHaveLength(1);
      expect(wrapper.findAll('#panel-assets .asset-entry')).toHaveLength(2);
    } else {
      expect(metadata.findAll('.field-row > dt').some(field => field.text().startsWith('assets'))).toBe(true);
      expect(metadata.text()).toContain('must be object');
    }
  } finally { wrapper.unmount(); }
});

it('shows document-level schema warnings once in recommendations instead of under every field', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const extension = 'https://stac-extensions.github.io/observatory-document-warning/v1.0.0/schema.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [], stac_extensions: [extension] };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === extension
    ? { $id: extension, type: 'object', required: ['example:required'] } : root))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?debug=true');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('#tab-metadata').exists()).toBe(true));
    await wrapper.find('#tab-metadata').trigger('click');
    const panel = wrapper.find('#panel-metadata');
    expect(panel.text().split("must have required property 'example:required'")).toHaveLength(2);
    expect(panel.findAll('.field-row .warning-list')).toHaveLength(0);
    expect(panel.findAll('.finding').some(finding => finding.text().includes("must have required property 'example:required'"))).toBe(true);
  } finally { wrapper.unmount(); }
});

it('scans findings and failed children, orders warnings first, and scans a selected item', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://lake.fmi.fi/hiket-stac/catalog.json';
  const itemHref = 'https://lake.fmi.fi/hiket-stac/check.json';
  const failedHref = 'https://lake.fmi.fi/hiket-stac/failed.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root',
    links: [{ rel: 'root', href: rootHref }, { rel: 'item', href: itemHref }, { rel: 'child', href: failedHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'check', geometry: null,
    links: [{ rel: 'parent', href: rootHref }, { rel: 'root', href: rootHref },
      { rel: 'license', href: 42 },
      { rel: 'describedby', href: 'https://example.com/metadata', type: 'application/html' },
      { rel: 'cite-as', href: 'https://doi.org/10.1234/example' }],
    properties: { datetime: '2020-01-01T00:00:00Z', dataset: 'co2' }, assets: { data: { href: 'data.nc' } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => input === failedHref ? new Response('missing', { status: 404 })
    : new Response(JSON.stringify(input === rootHref ? root : item), { headers: { 'Content-Type': 'application/json' } })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?debug=true');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('#tab-scan').exists()).toBe(true));
    await wrapper.find('#tab-scan').trigger('click');
    await wrapper.find('.scan-toolbar button').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.scan-status').text()).toContain('2 documents scanned, 1 with findings'));
    expect(wrapper.find('.scan-error-list').text()).toContain(failedHref);
    expect(wrapper.find('.rule-table tbody tr').classes()).toContain('rule-warning');
    expect(wrapper.findAll('.scan-entry')).toHaveLength(1);
    expect(wrapper.find('.scan-entry').text()).toContain('keywords');
    expect(wrapper.find('.scan-entry').text()).toContain('/properties/dataset');
    expect(wrapper.find('.scan-entry').text()).toContain('/links/2/href');
    expect(wrapper.find('.scan-entry').text()).toContain('must be string');
    expect(wrapper.find('.scan-entry').text()).toContain('/links/3/type');
    expect(wrapper.find('.scan-entry').text()).toContain('text/html');
    expect(wrapper.find('.scan-entry').text()).not.toContain('/links/4');
    expect(vi.mocked(fetch).mock.calls.every(([href]) => [rootHref, itemHref, failedHref].includes(String(href)))).toBe(true);
    await wrapper.find('.scan-entry-actions button').trigger('click');
    await flushPromises();
    expect(wrapper.find('#tab-scan').attributes('aria-selected')).toBe('true');
    expect(wrapper.find('.detail-header h2').text()).toBe('check');
    await wrapper.find('.scan-toolbar button').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.scan-status').text()).toContain('1 documents scanned, 1 with findings'));
    expect(wrapper.find('.scan-error-list').exists()).toBe(false);
  } finally { wrapper.unmount(); }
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
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: { malformed: { href: './data.nc', roles: 'data' }, empty: null } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === href ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?debug=true');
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
    expect(wrapper.find('#panel-metadata').text()).not.toContain('must be array');
    expect(wrapper.find('#panel-metadata').text()).not.toContain('malformed');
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
    expect(wrapper.findComponent('.map-stub').props('record')).toBeDefined();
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
import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import CatalogBrowserView from '../src/views/CatalogBrowserView.vue';
import CatalogSourcePreview from '../src/components/CatalogSourcePreview.vue';
import { connectWorkspaceChannel } from '../src/viewer/workspace-channel';
import { createDataWorkspace } from '../src/viewer/data-workspace';
import type { NetCDFRequest, NetCDFResponse } from '@observatory/map-viewer/viewer/netcdf-client';
import { createExplorer, type ExplorerOptions } from '../src/explorer';
import { createViewerContext } from '@observatory/map-viewer/viewer/context';
import { createDataContext, isRecord, type STACDocumentRewriter } from '@observatory/data';

// A single-catalog deployment, as the catalog pages run without registrations.
const options: ExplorerOptions = { catalogHref: 'https://stac.example.org/catalog.json', registration: false };
const explorer = createExplorer(options);

vi.mock('@observatory/map-viewer/components/CatalogMap.vue', () => ({ default: { name: 'CatalogMapStub', props: ['record', 'records', 'selectedKeys', 'inherited', 'label'], template: '<div class="map-stub" />' } }));

it('maps catalog children beyond the prefetch limit and clears them when selecting an Item', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://stac.example.org/catalog.json';
  const items = Array.from({ length: 14 }, (_, index) => ({
    stac_version: '1.1.0', type: 'Feature', id: `station-${index}`, links: [], assets: {},
    geometry: { type: 'Point', coordinates: [25, 61 + index / 10] },
    bbox: [25, 61 + index / 10, 25, 61 + index / 10], properties: { datetime: '2020-01-01T00:00:00Z', description: '**Station** [guide](./guide.md)' },
  }));
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: '**Stations** [guide](./guide.md)\n\n<script>alert(1)</script>',
    links: items.map(item => ({ rel: 'item', href: `https://stac.example.org/${item.id}.json` })) };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === rootHref ? root
    : items.find(item => input.endsWith(`/${item.id}.json`))), { headers: { 'Content-Type': 'application/json' } })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
  try {
    expect(wrapper.get('h1').text()).toBe('STAC Browser');
    expect(document.title).toBe('STAC Browser');
    await vi.waitFor(() => expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('records')).toHaveLength(14));
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('record').id).toBe('root');
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('records')[13].record.geometry).toEqual(items[13]!.geometry);
    expect(wrapper.get('#catalog-description strong').text()).toBe('Stations');
    expect(wrapper.get('#catalog-description a').attributes('href')).toBe('https://stac.example.org/guide.md');
    expect(wrapper.find('#catalog-description script').exists()).toBe(false);
    expect(wrapper.findAll('.link-description')[0]!.text()).toBe('Station guide');
    expect(wrapper.find('.link-button a').exists()).toBe(false);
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
    expect(wrapper.get('#catalog-description strong').text()).toBe('Station');
    expect(wrapper.get('#catalog-description a').attributes('href')).toBe('https://stac.example.org/guide.md');
  } finally { wrapper.unmount(); }
});

afterEach(() => { vi.unstubAllGlobals(); });

it('shows registered STAC rewrite warnings and diffs outside tabs for Collections and XLSX Items', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://stac.example.org/catalog.json';
  const collectionHref = 'https://stac.example.org/ecosystem-modelling/uh/prebas/collection.json';
  const itemHref = new URL('./prebas-nbe/prebas-nbe.json', collectionHref).href;
  // Session repairs of the kind a deployment registers for verified catalog defects.
  const targets: Record<string, string> = { parent: '../../catalog.json', root: '../../../catalog.json', self: collectionHref };
  const rewriter: STACDocumentRewriter = (document, href) => href === collectionHref
    ? Object.entries(targets).map(([rel, target]) => ({ asset: `/links/${rel}`, reason: `Repair the ${rel} link.`, matches: () => true,
      transform: data => { for (const link of data.links as unknown[]) if (isRecord(link) && link.rel === rel) link.href = target; return data; } }))
    : href === itemHref ? [
      { asset: '/collection', reason: 'The linked Collection declares id "uh-prebas-data".', matches: data => data.collection === undefined,
        transform: data => { data.collection = 'uh-prebas-data'; return data; } },
      { asset: '/assets/areas', reason: 'Add the companion areas.xlsx from the same Zenodo record.', matches: data => isRecord(data.assets) && !Object.hasOwn(data.assets, 'areas'),
        transform: data => { (data.assets as Record<string, unknown>).areas = { href: 'https://zenodo.org/records/7850309/files/areas.xlsx?download=1',
          type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', title: 'Forest areas', roles: ['data'] }; return data; } },
    ] : undefined;
  const repairing = createExplorer({ ...options, context: createViewerContext({ data: createDataContext({ rewriters: [rewriter] }) }) });
  const documents: Record<string, unknown> = {
    [rootHref]: { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root',
      links: [{ rel: 'child', href: collectionHref }] },
    [collectionHref]: { stac_version: '1.1.0', type: 'Collection', id: 'uh-prebas-data', description: 'PREBAS', license: 'CC-BY-4.0',
      extent: { spatial: { bbox: [[20, 59, 32, 71]] }, temporal: { interval: [[null, null]] } },
      links: [{ rel: 'parent', href: './catalog.json' }, { rel: 'root', href: './catalog.json' },
        { rel: 'self', href: './collection.json' }, { rel: 'item', href: itemHref }] },
    [itemHref]: { stac_version: '1.1.0', type: 'Feature', id: 'prebas-nbe', geometry: null,
      properties: { datetime: '2023-08-15T02:27:11Z' }, links: [{ rel: 'collection', href: '../collection.json' }],
      assets: { data: { href: 'https://zenodo.org/records/7850309/files/NBEave.xlsx?download=1', roles: ['data'] } } },
  };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(documents[input]))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?node=uh-prebas-data');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, repairing] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('uh-prebas-data'));
    const notice = wrapper.get('.netcdf-notice');
    expect(notice.isVisible()).toBe(true);
    expect(notice.get('[role="alert"]').text()).toContain('Emergency STAC metadata fix');
    expect(notice.element.closest('.tab-panel')).toBeNull();
    expect(notice.findAll('.rewrite-diff')).toHaveLength(3);
    expect(notice.findAll('.rewrite-diff')[0]!.text()).toMatch(/^\+.*"href": "\.\.\/\.\.\/catalog.json"/m);
    expect(notice.findAll('.rewrite-diff')[0]!.text()).toMatch(/^-.*"href": "\.\/catalog.json"/m);
    await wrapper.get('.link-button').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('prebas-nbe'));
    expect(wrapper.get('.netcdf-notice').isVisible()).toBe(true);
    expect(wrapper.get('.netcdf-notice').element.closest('.tab-panel')).toBeNull();
    expect(wrapper.get('.netcdf-notice .rewrite-diff').text()).toMatch(/^\+.*"collection": "uh-prebas-data"/m);
    expect(wrapper.find('.tree-node .rewrite-addition').exists()).toBe(false);
    expect(wrapper.get('.tree-node[aria-current="true"] .tree-asset-count').text()).toBe('2');
    expect(wrapper.findAll('.asset-entry')).toHaveLength(2);
    const area = wrapper.findAll('.asset-entry').find(entry => entry.find('h3').text() === 'Forest areas')!;
    expect(area.get('.rewrite-addition').text()).toBe('Added by rewrite');
    expect(area.get('a.utility-button').attributes('href')).toBe('https://zenodo.org/records/7850309/files/areas.xlsx?download=1');
    expect(wrapper.findAll('.asset-entry .rewrite-addition')).toHaveLength(1);
    expect(wrapper.findAll('.netcdf-notice .rewrite-diff').some(diff => /^\+.*"areas": \{/m.test(diff.text()))).toBe(true);
  } finally { wrapper.unmount(); }
});

it('exposes scans only in debug mode and supports stopping, restarting and opening report nodes', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://stac.example.org/catalog.json';
  const childHref = 'https://stac.example.org/scan-child.json';
  const pending = Promise.withResolvers<Response>();
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'scan-root', description: 'Scan fixture', links: [{ rel: 'child', href: childHref }] };
  const child = { stac_version: '1.1.0', type: 'Catalog', id: 'scan-child', description: 'Child fixture', links: [] };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => input === rootHref ? new Response(JSON.stringify(root)) : pending.promise));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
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

it('inspects CSV columns during Scan and cancels in-flight inspection requests', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const rootHref = 'https://stac.example.org/catalog.json';
  const itemHref = 'https://stac.example.org/csv-station.json';
  const csvHref = 'https://stac.example.org/scan-data.csv';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'CSV scan', links: [{ rel: 'item', href: itemHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'station', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z', 'table:columns': [{ name: 'advertised_flux' }] },
    assets: { data: { href: csvHref, type: 'text/csv', roles: ['data'] } } };
  let pending = false;
  let csvSignal: AbortSignal | undefined;
  const csvRequests = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async (input: string, options?: RequestInit) => {
    if (input !== csvHref) return new Response(JSON.stringify(input === rootHref ? root : item));
    csvRequests();
    if (!pending) return new Response('TIMESTAMP_START,TIMESTAMP_END,actual_flux\n202001010000,202001010030,1\n');
    csvSignal = options?.signal ?? undefined;
    return new Promise<Response>((_resolve, reject) => csvSignal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }));
  }));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?debug=true');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
  try {
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('root'));
    await wrapper.get('#tab-scan').trigger('click');
    await wrapper.get('.scan-toolbar button').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.scan-status:not([aria-busy])').text()).toContain('2 documents scanned'));
    expect(csvRequests).toHaveBeenCalledTimes(1);
    expect(wrapper.get('.scan-list').text()).toContain('CSV headers differ from the catalog metadata');
    expect(wrapper.get('.rule-table').text()).toContain('CSV inspection');
    pending = true;
    await wrapper.get('.scan-toolbar button').trigger('click');
    await vi.waitFor(() => expect(csvRequests).toHaveBeenCalledTimes(2));
    await wrapper.findAll('.scan-toolbar button')[1]!.trigger('click');
    expect(csvSignal?.aborted).toBe(true);
    await flushPromises();
    expect(wrapper.find('.scan-status').exists()).toBe(false);
    pending = false;
    await wrapper.get('.scan-toolbar button').trigger('click');
    await vi.waitFor(() => expect(wrapper.find('.scan-status:not([aria-busy])').text()).toContain('2 documents scanned'));
    expect(csvRequests).toHaveBeenCalledTimes(3);
  } finally { wrapper.unmount(); }
});

it.each([['flux'], ['flux', 'other']])('opens an item with columns %j, defaults only a sole variable, and preserves its bookmark', async (...columns) => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const href = 'https://stac.example.org/item%2Fname.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'item/name', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z', 'table:columns': columns.map(name => ({ name, unit: 'mol' })) }, assets: { malformed: { href: './data.nc', roles: 'data' }, empty: null, data: { href: './data.csv', type: 'text/csv', roles: ['data'] } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => input.endsWith('.csv') ? new Response(`time,${columns.join(',')}\n2020-01-01,${columns.map(() => 1).join(',')}\n`, { headers: { 'Content-Type': 'text/csv' } })
    : new Response(JSON.stringify(input === href ? item : root), { headers: { 'Content-Type': 'application/json' } })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
  const viewer = createDataWorkspace(explorer);
  const connection = connectWorkspaceChannel({
    channel: new BroadcastChannel(`observatory:${sessionStorage.getItem('observatory-workspace')}`), role: 'viewer', query: () => viewer.viewer.value,
    peer: () => {}, notify: () => {}, navigate: async () => {},
    add: async (path, variables) => { viewer.add(path, variables); },
  });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(1));
    await wrapper.find('.link-button').trigger('click');
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('item/name');
    expect(wrapper.get('.view-data').text()).toBe('View data');
    expect(wrapper.get('.view-data').classes()).toContain('utility-button');
    expect(wrapper.get('.view-data .lucide-map').attributes()).toMatchObject({ width: '16', height: '16' });
    expect(wrapper.find('.view-data .new-tab-icon').exists()).toBe(true);
    expect(wrapper.find('.open-viewer').exists()).toBe(false);
    expect(wrapper.find('.detail-toolbar .view-data').exists()).toBe(false);
    expect(wrapper.findAll('.detail-tabs [role="tab"]')[0]!.attributes('id')).toBe('tab-variables');
    expect(wrapper.get('#tab-variables').attributes('aria-selected')).toBe('true');
    expect(wrapper.get('#tab-variables math mi').text()).toBe('x');
    expect(wrapper.get('#tab-variables math mi').attributes('mathvariant')).toBe('italic');
    expect(wrapper.find('#tab-variables svg').exists()).toBe(false);
    expect(wrapper.find('.variable-picker').exists()).toBe(false);
    expect(wrapper.find('.catalog-source-preview .selector-toggle').exists()).toBe(false);
    expect(wrapper.find('.catalog-source-preview .load-status').exists()).toBe(false);
    await vi.waitFor(() => expect(wrapper.find('.variable-option input').exists()).toBe(true));
    expect(wrapper.findAll('.variable-option input')).toHaveLength(columns.length);
    await vi.waitFor(() => expect((wrapper.get('.variable-option input').element as HTMLInputElement).checked).toBe(columns.length === 1));
    expect((wrapper.get('.add-to-view').element as HTMLButtonElement).disabled).toBe(columns.length !== 1);
    await wrapper.get('.variable-option input').setValue(true);
    expect(wrapper.get('.add-to-view').attributes('disabled')).toBeUndefined();
    await wrapper.get('.variable-option input').setValue(false);
    await flushPromises();
    expect((wrapper.get('.variable-option input').element as HTMLInputElement).checked).toBe(false);
    expect(wrapper.get('.add-to-view').attributes('disabled')).toBeDefined();
    await wrapper.get('.variable-option input').setValue(true);
    await flushPromises();
    await wrapper.get('.add-to-view').trigger('click');
    await vi.waitFor(() => expect(wrapper.get('.add-to-view').text()).toBe('Added to view'));
    expect(wrapper.get('.open-viewer .lucide-map').attributes()).toMatchObject({ width: '16', height: '16' });
    expect(viewer.viewer.value).toEqual({ a: 'item%2Fname', b: 'a.flux' });
    expect(wrapper.find('.workspace-switch').exists()).toBe(false);
    expect(router.currentRoute.value.path).toBe('/catalog/');
    const bookmark = router.currentRoute.value.query.node;
    expect(bookmark).toBe('item%2Fname');
    expect(wrapper.find('#tab-assets').text()).toContain('3');
    expect(wrapper.find('.tree-asset-count').text()).toBe('3');
    expect(wrapper.find('#panel-assets').text()).toContain('must be array');
    expect(wrapper.find('#panel-assets').text()).toContain('null');
    await router.replace({ query: { node: '' } });
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('root');
    await router.replace({ query: { node: bookmark } });
    await flushPromises();
    expect(wrapper.find('.detail-header h2').text()).toBe('item/name');
    expect(wrapper.findAll('.tree-row.is-selected')).toHaveLength(1);
    expect((wrapper.get('.variable-option input').element as HTMLInputElement).checked).toBe(true);
  } finally { connection.close(); wrapper.unmount(); }
});

it.each([
  { name: 'hides the Add to view and Open viewer buttons for an unsupported ZIP asset', id: 'archive', file: 'data.zip', type: 'application/zip', supported: false },
  { name: 'enables viewing a supported COG after inspecting its native band', id: 'cog', file: 'data.tif', type: 'image/tiff; application=geotiff', supported: true },
])('$name', async ({ id, file, type, supported }) => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const workerRequests = vi.fn();
  vi.stubGlobal('Worker', class extends EventTarget {
    postMessage(message: NetCDFRequest) {
      workerRequests(message);
      this.dispatchEvent(new MessageEvent('message', { data: {
        id: message.id,
        value: {
          projection: 'EPSG:3067',
          coords: [
            { name: 'x', dim: 'x', values: new Float64Array([500008, 500024]), attrs: { axis: 'X', units: 'm' } },
            { name: 'y', dim: 'y', values: new Float64Array([7000008, 6999992]), attrs: { axis: 'Y', units: 'm' } },
          ],
          variables: [{ name: 'band_1', dims: ['y', 'x'], shape: [2, 2], chunks: [2, 2], nativeChunks: true, attrs: {} }],
        },
      } satisfies NetCDFResponse }));
    }
    terminate() {}
  });
  const href = `https://stac.example.org/${id}.json`;
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [{ rel: 'item', href }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id, geometry: null, links: [], properties: { datetime: '2020-01-01T00:00:00Z' },
    assets: { data: { href: `./${file}`, type, roles: ['data'] } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === href ? item : root))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(1));
    await wrapper.find('.link-button').trigger('click');
    if (supported) {
      await vi.waitFor(() => expect(wrapper.findAll('.variable-option input')).toHaveLength(1));
      await vi.waitFor(() => expect((wrapper.get('.add-to-view').element as HTMLButtonElement).disabled).toBe(false));
      expect((wrapper.get('.variable-option input').element as HTMLInputElement).checked).toBe(true);
      expect(workerRequests).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        type: 'open', href: 'https://stac.example.org/data.tif', options: { format: 'geotiff' },
      }));
    } else {
      await vi.waitFor(() => expect(wrapper.find('.catalog-source-preview [role="alert"], .catalog-source-preview .load-error').exists()).toBe(true));
      expect(wrapper.find('.add-to-view').exists()).toBe(false);
      expect(workerRequests).not.toHaveBeenCalled();
    }
    expect(wrapper.find('.open-viewer').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it.each(['hourly', 'yearly'])('hands off only %s and restores its aggregation while retaining explicit deselection', async group => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const workerRequests = vi.fn();
  vi.stubGlobal('Worker', class { addEventListener() {} postMessage = workerRequests; terminate() {} });
  const rootHref = 'https://stac.example.org/catalog.json';
  const itemHref = 'https://stac.example.org/grouped.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Grouped raster', links: [{ rel: 'item', href: itemHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'grouped', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z',
      'cube:variables': { flux: { dimensions: ['time', 'lat', 'lon'] } },
      'cube:dimensions': { time: { type: 'temporal' }, lat: { type: 'spatial', axis: 'y' }, lon: { type: 'spatial', axis: 'x' } } },
    assets: Object.fromEntries(['hourly', 'yearly'].map(group => [`2020-${group}`, { href: `${group}.nc`, type: 'application/netcdf', roles: ['data'],
      start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z' }])) };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === rootHref ? root : item))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?node=grouped');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
  const viewer = createDataWorkspace(explorer);
  const connection = connectWorkspaceChannel({
    channel: new BroadcastChannel(`observatory:${sessionStorage.getItem('observatory-workspace')}`), role: 'viewer', query: () => viewer.viewer.value,
    peer: () => {}, notify: () => {}, navigate: async () => {},
    add: async (path, variables) => { viewer.add(path, variables); },
  });
  try {
    await vi.waitFor(() => expect(wrapper.find('.aggregation select').exists()).toBe(true));
    const selection = () => wrapper.get('.variables summary').text();
    const checked = () => (wrapper.get('.variable-option input').element as HTMLInputElement).checked;
    expect(wrapper.findAll('.variable-option')).toHaveLength(1);
    expect((wrapper.get('.aggregation select').element as HTMLSelectElement).value).toBe('yearly');
    expect(checked()).toBe(true);
    expect(selection()).toContain('(1/2)');
    expect(wrapper.get('.view-data').attributes('disabled')).toBeUndefined();
    await wrapper.get('.aggregation select').setValue('hourly');
    expect(checked()).toBe(true);
    expect(selection()).toContain('(1/2)');
    await wrapper.get('.variable-option input').setValue(false);
    expect(selection()).toContain('(0/2)');
    expect(wrapper.get('.view-data').attributes('disabled')).toBeDefined();
    await wrapper.get('.aggregation select').setValue('yearly');
    expect(checked()).toBe(true);
    await wrapper.get('.aggregation select').setValue('hourly');
    expect(checked()).toBe(false);
    expect(selection()).toContain('(0/2)');
    await wrapper.get('.variable-option input').setValue(true);
    expect(selection()).toContain('(1/2)');
    await wrapper.get('.aggregation select').setValue(group);
    await vi.waitFor(() => expect((wrapper.getComponent(CatalogSourcePreview).vm as unknown as { workspace: ReturnType<typeof createDataWorkspace> }).workspace.peerConnected.value).toBe(true));
    await wrapper.get('.add-to-view').trigger('click');
    await vi.waitFor(() => expect(wrapper.get('.add-to-view').text()).toBe('Added to view'));
    expect(viewer.selection.value.layers.map(layer => layer.variable)).toEqual([`${group}::flux`]);
    await router.replace({ query: { node: '' } });
    await flushPromises();
    await router.replace({ query: { node: 'grouped' } });
    await vi.waitFor(() => expect(wrapper.find('.aggregation select').exists()).toBe(true));
    expect((wrapper.get('.aggregation select').element as HTMLSelectElement).value).toBe(group);
    expect(checked()).toBe(true);
    expect(selection()).toContain('(1/2)');
    expect(wrapper.get('.add-to-view').text()).toBe('Added to view');
    expect(workerRequests).not.toHaveBeenCalled();
  } finally { connection.close(); wrapper.unmount(); }
});

it('warns when a compact bookmark matches duplicate IDs', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const firstHref = 'https://stac.example.org/first.json';
  const secondHref = 'https://stac.example.org/second.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href: firstHref }, { rel: 'item', href: secondHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'duplicate', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: {} };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === firstHref || input === secondHref ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/?node=duplicate');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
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
  const firstHref = 'https://stac.example.org/first.json';
  const secondHref = 'https://stac.example.org/second.json';
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root description',
    links: [{ rel: 'item', href: firstHref }, { rel: 'item', href: secondHref }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'duplicate', geometry: null, links: [],
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: {} };
  vi.stubGlobal('fetch', vi.fn(async (input: string) => new Response(JSON.stringify(input === firstHref || input === secondHref ? item : root), {
    headers: { 'Content-Type': 'application/json' },
  })));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/catalog/');
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
  try {
    await vi.waitFor(() => expect(wrapper.findAll('.link-button')).toHaveLength(2));
    await wrapper.findAll('.link-button')[1]!.trigger('click');
    await flushPromises();
    await vi.waitFor(() => expect(wrapper.find('.detail-header h2').text()).toBe('duplicate'));
    expect(wrapper.find('.path-warning').text()).toContain('multiple entries have the ID "duplicate"');
    expect(wrapper.find('.tree-row.is-selected .tree-node').attributes('title')).toBe('duplicate');
    expect(wrapper.getComponent({ name: 'CatalogMapStub' }).props('record')).toBeDefined();
    expect(wrapper.find('.utility-button[href="https://stac.example.org/second.json"]').exists()).toBe(true);
  } finally { wrapper.unmount(); }
});

it('searches the whole catalog recursively from the browser and resolves circular links safely', async () => {
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    disconnect() {}
  });
  const rootHref = 'https://stac.example.org/catalog.json';
  const branchHref = 'https://stac.example.org/branch.json';
  const nestedHref = 'https://stac.example.org/nested.json';
  const otherHref = 'https://stac.example.org/other.json';
  const itemHref = 'https://stac.example.org/needle.json';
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
  const wrapper = mount(CatalogBrowserView, { global: { plugins: [router, explorer] } });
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
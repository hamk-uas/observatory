import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { catalogNavigationKey } from '@observatory/map-viewer/viewer/catalog-navigation';
import { fullscreenStackKey, type FullscreenStack } from '@observatory/map-viewer/viewer/fullscreen-stack';
import FeatureViewerView from '../src/views/FeatureViewerView.vue';
import CatalogBrowserView from '../src/views/CatalogBrowserView.vue';
import { createExplorer } from '../src/explorer';

// A single-catalog deployment with the default viewer projection.
const explorer = createExplorer({ catalogHref: 'https://example.org/catalog.json', registration: false });

vi.mock('@observatory/map-viewer/components/CatalogMap.vue', () => ({ default: { template: '<div />' } }));

const resolveFeature = vi.hoisted(() => vi.fn(async (path: string[]) => ({ id: path.at(-1), href: `https://example.org/${path.at(-1)}.json` })));
vi.mock('../src/viewer/resolve-feature-path', () => ({ createFeaturePathResolver: () => resolveFeature }));
vi.mock('@observatory/map-viewer/MapDataViewer.vue', () => ({ default: { name: 'ViewerStub', props: ['features', 'layers', 'columnLayers', 'chartOptions', 'seriesOptions', 'projection', 'editControls', 'initialEditing', 'catalogLink'],
  inject: {
    navigateCatalog: { from: catalogNavigationKey as symbol, default: undefined },
    fullscreenStack: { from: fullscreenStackKey as symbol, default: undefined },
  }, methods: { startEditing }, template: '<div />' } }));
const startEditing = vi.hoisted(() => vi.fn());
const tab = { closed: false, location: { href: 'about:blank' }, focus: vi.fn() };
beforeEach(() => {
  sessionStorage.clear();
  tab.location.href = 'about:blank';
  tab.focus.mockClear();
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
});
afterEach(() => { resolveFeature.mockClear(); startEditing.mockClear(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('restores independent chart preferences through history and edits without restarting graph inputs', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?a=station&b=a.flux&c=a.temperature&columns=b');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' }), layers = viewer.props('layers'), features = viewer.props('features');
    expect(viewer.props('columnLayers')).toEqual(['b']);
    const resolved = resolveFeature.mock.calls.length;
    viewer.vm.$emit('update:columnLayers', ['b', 'c']);
    await flushPromises();
    expect(router.currentRoute.value.query.columns).toBe('b,c');
    expect(viewer.props('layers')).toBe(layers);
    expect(viewer.props('features')).toBe(features);
    expect(resolveFeature).toHaveBeenCalledTimes(resolved);
    viewer.vm.$emit('update:columnLayers', []);
    await flushPromises();
    expect(router.currentRoute.value.query).not.toHaveProperty('columns');
    expect(viewer.props('columnLayers')).toEqual([]);
    router.back();
    await vi.waitFor(() => expect(viewer.props('columnLayers')).toEqual(['b', 'c']));
    router.back();
    await vi.waitFor(() => expect(viewer.props('columnLayers')).toEqual(['b']));
    router.forward();
    await vi.waitFor(() => expect(viewer.props('columnLayers')).toEqual(['b', 'c']));
    viewer.vm.$emit('update:layers', [layers[1]]);
    await flushPromises();
    expect(router.currentRoute.value.query.columns).toBe('c');
    expect(viewer.props('columnLayers')).toEqual(['c']);
    viewer.vm.$emit('update:layers', []);
    await flushPromises();
    expect(router.currentRoute.value.query).not.toHaveProperty('columns');
    expect(wrapper.find('[role="alert"]').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('adds from an independent browser without navigating or remounting either page', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [{ rel: 'item', href: 'second.json' }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'second', links: [], geometry: null, assets: { data: { href: './data.csv', type: 'text/csv', roles: ['data'] } }, properties: { datetime: '2020-01-01T00:00:00Z', 'table:columns': [{ name: 'flux' }, { name: 'temperature' }] } };
  vi.stubGlobal('fetch', vi.fn(async (href: string) => new Response(JSON.stringify(href.endsWith('second.json') ? item : root))));
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: CatalogBrowserView }] });
  await router.push('/viewer/?a=observations.station&b=a.NEE&c=second&d=c.temperature');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  const browserRouter = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }, { path: '/viewer/', component: FeatureViewerView }] });
  await browserRouter.push('/catalog/');
  const browser = mount(CatalogBrowserView, { global: { plugins: [browserRouter, explorer] } });
  let viewerMounted = true;
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' }).vm;
    expect(wrapper.getComponent({ name: 'ViewerStub' }).props('editControls')).toBe('');
    await vi.waitFor(() => expect(browser.findAll('.link-button')).toHaveLength(1));
    await browser.get('.link-button').trigger('click');
    await flushPromises();
    expect(browser.get('#tab-variables').attributes('aria-selected')).toBe('true');
    await vi.waitFor(() => expect(browser.findAll('.variable-option')).toHaveLength(2));
    await browser.findAll('.variable-option').find(option => option.text().includes('flux'))!.get('input').setValue(true);
    await browser.findAll('.variable-option').find(option => option.text().includes('temperature'))!.get('input').setValue(false);
    await flushPromises();
    await vi.waitFor(() => expect(browser.get('.add-to-view').attributes('disabled')).toBeUndefined());
    expect(browser.get('.add-to-view').text()).toBe('Add to view');
    expect(browser.get('.open-viewer').text()).toBe('Reopen viewer');
    expect(browser.find('.open-viewer .new-tab-icon').exists()).toBe(true);
    expect(startEditing).not.toHaveBeenCalled();
    await browser.get('.add-to-view').trigger('click');
    await vi.waitFor(() => expect(browser.get('.add-to-view').text()).toBe('Added to view'));
    // Layers added from the catalog switch the viewer to edit mode.
    expect(startEditing).toHaveBeenCalledTimes(1);
    expect(wrapper.getComponent({ name: 'ViewerStub' }).vm).toBe(viewer);
    expect(wrapper.getComponent({ name: 'ViewerStub' }).props('features')).toHaveLength(2);
    expect(router.currentRoute.value.query.c).toBe('second');
    expect(router.currentRoute.value.query.d).toBe('c.temperature');
    expect(router.currentRoute.value.query.e).toBe('c.flux');
    expect(wrapper.getComponent({ name: 'ViewerStub' }).props('layers').map((layer: { variable: string }) => layer.variable)).toEqual(['flux', 'NEE', 'temperature']);
    expect(router.currentRoute.value.path).toBe('/viewer/');
    expect(browserRouter.currentRoute.value.fullPath).toBe('/catalog/?node=second');
    expect(browser.get('#tab-variables').attributes('aria-selected')).toBe('true');
    expect(browser.get('.add-to-view').attributes('disabled')).toBeDefined();
    expect(window.open).not.toHaveBeenCalled();

    // Choosing an uncertainty variable in STAC Browser re-enables Add to view and updates the paired DataLayer.
    await browser.get('[data-uncertainty-open="flux"]').trigger('click');
    await browser.get('[data-uncertainty-select="flux"]').setValue('temperature');
    await vi.waitFor(() => expect(browser.get('.add-to-view').attributes('disabled')).toBeUndefined());
    await browser.get('.add-to-view').trigger('click');
    await vi.waitFor(() => expect(browser.get('.add-to-view').text()).toBe('Added to view'));
    expect(router.currentRoute.value.query.unc).toBe('{"e":[{"variable":"temperature","role":"standard_error"}]}');
    expect(wrapper.getComponent({ name: 'ViewerStub' }).props('layers').find((l: { id: string }) => l.id === 'e')).toMatchObject({
      variable: 'flux',
      uncertainty: [{ variable: 'temperature', role: 'standard_error' }],
    });

    const previousQuery = { ...router.currentRoute.value.query };
    // The named lookup finds the open viewer tab.
    tab.location.href = 'https://example.org/en/viewer/';
    await browser.get('.open-viewer').trigger('click');
    expect(window.open).toHaveBeenCalledWith('', expect.stringMatching(/-viewer$/));
    expect(tab.focus).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.query).toEqual(previousQuery);
    expect(browser.find('.workspace-switch').exists()).toBe(false);
    expect(wrapper.find('.workspace-switch').exists()).toBe(false);
    expect(wrapper.find('.viewer-toolbar').exists()).toBe(false);
    expect(browserRouter.currentRoute.value.path).toBe('/catalog/');
    wrapper.unmount();
    viewerMounted = false;
    await vi.waitFor(() => expect(browser.get('.add-to-view').text()).toBe('View data'));
    expect(browser.get('.add-to-view').attributes('disabled')).toBeUndefined();
    expect(browser.find('.open-viewer').exists()).toBe(false);
    expect(browser.find('.add-to-view .new-tab-icon').exists()).toBe(true);
  } finally { browser.unmount(); if (viewerMounted) wrapper.unmount(); }
});

it('opens an empty viewer and switches to the connected catalog tab from its catalog link', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    expect(viewer.props('layers')).toEqual([]);
    expect(viewer.attributes('catalog-href')).toMatch(/^\/catalog\/\?workspace=/);
    const click = new MouseEvent('click', { button: 0, cancelable: true });
    viewer.vm.$emit('open-catalog', click);
    expect(click.defaultPrevented).toBe(true);
    expect(window.open).toHaveBeenCalledWith('', expect.stringMatching(/-catalog$/));
    expect(tab.focus).toHaveBeenCalledTimes(1);
    const modified = new MouseEvent('click', { button: 0, ctrlKey: true, cancelable: true });
    viewer.vm.$emit('open-catalog', modified);
    expect(modified.defaultPrevented).toBe(false);
    viewer.vm.$emit('update:layers', [{ id: 'layer-1', geometry: 'builtin(finland_administrative)', name: 'Region' }]);
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({ a: 'builtin(finland_administrative).Region' });
  } finally { wrapper.unmount(); }
});

it('keeps aliases stable through ordering, additions, reload-style navigation and catalog back links', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?a=observations.station&b=a.NEE&c=a.CO2');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    expect(viewer.props('projection')).toBe('EPSG:3857');
    expect(viewer.props('features')[0].href).toBe('https://example.org/station.json');
    // Sources carry their catalog path; the viewer builds STAC Browser links (also for Collections and members) from paths.
    expect(viewer.props('features')[0].catalogPath).toEqual(['observations', 'station']);
    const workspaceId = sessionStorage.getItem('observatory-workspace');
    expect(viewer.props('catalogLink')(['observations', 'station'])).toBe(`/catalog/?node=observations.station&workspace=${workspaceId}`);
    expect(viewer.props('catalogLink')(['observations'])).toBe(`/catalog/?node=observations&workspace=${workspaceId}`);
    expect(wrapper.find('.viewer-message[role="status"]').exists()).toBe(false);
    const original = viewer.props('layers');
    viewer.vm.$emit('update:layers', [...original].reverse());
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/viewer/?a=observations.station&c=a.CO2&b=a.NEE');
    expect(resolveFeature).toHaveBeenCalledTimes(1);
    viewer.vm.$emit('update:layers', [...viewer.props('layers'), { id: 'new-1', featureId: 'a', variable: 'GPP' }]);
    await flushPromises();
    expect(router.currentRoute.value.query.d).toBe('a.GPP');
    await router.push('/viewer/?a=observations.station&b=a.NEE&c=a.CO2');
    await flushPromises();
    expect(viewer.props('layers').map((layer: { id: string }) => layer.id)).toEqual(['b', 'c']);
    viewer.vm.$emit('back', 'a');
    await flushPromises();
    expect(router.currentRoute.value.path).toBe('/viewer/');
    expect(new URL(tab.location.href).searchParams.get('node')).toBe('observations.station');
    expect(window.open).toHaveBeenCalledWith('', expect.stringMatching(/-catalog$/));
  } finally { wrapper.unmount(); }
});

it('prunes unused one- and two-letter aliases on removal while retaining shared sources and URL settings', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  const extra = { workspace: 'cleanup-test', debug: 'true' };
  await router.push({ path: '/viewer/', query: { ...extra, a: 'observations.first', b: 'a.NEE', c: 'a.CO2', aa: 'observations.second', ab: 'aa.NEE', ac: 'aa.CO2', z: 'observations.unused', noFit: 'b,c' } });
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    // Clearing skipFit on `c` updates `noFit` cleanly without leaving stale query parameters.
    viewer.vm.$emit('update:layers', viewer.props('layers').map((layer: { id: string; skipFit?: boolean }) => layer.id === 'c' ? { ...layer, skipFit: undefined } : layer));
    await flushPromises();
    expect(router.currentRoute.value.query.noFit).toBe('b');
    for (const [removed, expected] of [
      ['b', { a: 'observations.first', c: 'a.CO2', aa: 'observations.second', ab: 'aa.NEE', ac: 'aa.CO2' }],
      ['c', { aa: 'observations.second', ab: 'aa.NEE', ac: 'aa.CO2' }],
      ['ab', { aa: 'observations.second', ac: 'aa.CO2' }],
      ['ac', {}],
    ] as const) {
      viewer.vm.$emit('update:layers', viewer.props('layers').filter((layer: { id: string }) => layer.id !== removed));
      await flushPromises();
      expect(router.currentRoute.value.query).toEqual({ ...extra, ...expected });
    }
    // Removing every layer leaves an empty viewer ready for adding layers.
    expect(wrapper.getComponent({ name: 'ViewerStub' }).props('layers')).toEqual([]);
  } finally { wrapper.unmount(); }
});

it('reports invalid alias cycles instead of loading a guessed path', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?a=b.NEE&b=a.NEE');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('must reference a feature');
    expect(resolveFeature).not.toHaveBeenCalled();
  } finally { wrapper.unmount(); }
});

it('re-aliases new compute dependencies together and preserves them on URL restoration', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }] });
  await router.push('/viewer/?a=observations.station&b=a.NEE');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    viewer.vm.$emit('update:layers', [
      ...viewer.props('layers'),
      { id: 'new-geometry', geometry: 'builtin(finland_administrative)', keepListed: true, hideFootprint: true, hideLabel: true },
      { id: 'new-mask', compute: { kind: 'mask', input: 'b', geometry: 'new-geometry' }, name: 'Finland' },
      { id: 'new-sum', compute: { kind: 'sum', input: 'new-mask' }, name: 'Total' },
      { id: 'new-conversion', compute: { kind: 'convert', input: 'new-sum', fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' }, name: 'Mass' },
    ]);
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({ a: 'observations.station', b: 'a.NEE', c: 'builtin(finland_administrative)', d: 'mask(b,c).Finland', e: 'sum(d).Total', listed: 'c' });
    expect(router.currentRoute.value.query.noOutline).toBe('c');
    expect(router.currentRoute.value.query.noLabels).toBe('c');
    const url = router.currentRoute.value.fullPath;
    await router.push('/viewer/');
    await router.push(url);
    await flushPromises();
    expect(viewer.props('layers').at(-2)).toEqual({ id: 'e', compute: { kind: 'sum', input: 'd' }, name: 'Total' });
    expect(viewer.props('layers').at(-1)).toEqual({ id: 'f', compute: { kind: 'convert', input: 'e', fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' }, name: 'Mass' });
    viewer.vm.$emit('update:layers', viewer.props('layers').map((layer: { id: string }) => layer.id === 'd'
      ? { id: 'd', compute: { kind: 'multiply', left: 'b', right: 'b' }, name: 'Squared flux' } : layer));
    await flushPromises();
    expect(router.currentRoute.value.query).toMatchObject({ d: 'multiply(b,b).Squared%20flux', e: 'sum(d).Total' });
    const editedUrl = router.currentRoute.value.fullPath;
    await router.push('/viewer/');
    await router.push(editedUrl);
    await flushPromises();
    expect(viewer.props('layers').find((layer: { id: string }) => layer.id === 'd')).toEqual({ id: 'd', compute: { kind: 'multiply', left: 'b', right: 'b' }, name: 'Squared flux' });
    viewer.vm.$emit('update:layers', viewer.props('layers').map((layer: { id: string }) => layer.id === 'b' ? { ...layer, hidden: true, keepListed: true }
      : layer.id === 'd' ? { ...layer, unit: 'kg / m2' } : layer));
    await flushPromises();
    expect(router.currentRoute.value.query.hidden).toBe('b');
    expect(router.currentRoute.value.query.listed).toBe('b,c');
    expect(router.currentRoute.value.query.units).toBe('{"d":"kg / m2"}');
    const stateUrl = router.currentRoute.value.fullPath;
    await router.push('/viewer/');
    await router.push(stateUrl);
    await flushPromises();
    expect(viewer.props('layers').find((layer: { id: string }) => layer.id === 'b')).toMatchObject({ hidden: true, keepListed: true });
    expect(viewer.props('layers').find((layer: { id: string }) => layer.id === 'c')).toMatchObject({ hideFootprint: true, hideLabel: true });
    expect(viewer.props('layers').find((layer: { id: string }) => layer.id === 'd')).toMatchObject({ unit: 'kg / m2' });
    viewer.vm.$emit('update:layers', viewer.props('layers').map(({ hidden: _hidden, unit: _unit, keepListed: _listed, hideFootprint: _outline, hideLabel: _label, ...layer }: { hidden?: boolean; unit?: string; keepListed?: boolean; hideFootprint?: boolean; hideLabel?: boolean }) => layer));
    await flushPromises();
    expect(router.currentRoute.value.query.hidden).toBeUndefined();
    expect(router.currentRoute.value.query.units).toBeUndefined();
    expect(router.currentRoute.value.query.listed).toBeUndefined();
    expect(router.currentRoute.value.query.noOutline).toBeUndefined();
    expect(router.currentRoute.value.query.noLabels).toBeUndefined();
  } finally { wrapper.unmount(); }
});

it('opens catalog links from layer and chart information in the paired catalog tab, not in a new unconnected tab', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?a=observations.station&b=a.NEE');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const navigate = (wrapper.getComponent({ name: 'ViewerStub' }).vm as unknown as { navigateCatalog: (path: string[]) => void }).navigateCatalog;
    expect(navigate).toBeTypeOf('function');
    // No catalog tab yet: it opens under the workspace's catalog name at the node, so it pairs with this viewer.
    navigate(['observations', 'smear']);
    expect(window.open).toHaveBeenCalledWith('', expect.stringMatching(/-catalog$/));
    expect(new URL(tab.location.href).searchParams.get('node')).toBe('observations.smear');
    expect(new URL(tab.location.href).searchParams.get('workspace')).toBe(sessionStorage.getItem('observatory-workspace'));
    expect(tab.focus).toHaveBeenCalledTimes(1);
    // An open catalog tab is switched to (and navigated over the channel) instead of being replaced.
    const shown = tab.location.href;
    navigate(['observations', 'station']);
    expect(tab.location.href).toBe(shown);
    expect(tab.focus).toHaveBeenCalledTimes(2);
  } finally { wrapper.unmount(); }
});

it('consumes a one-shot edit=true query parameter to open populated views in edit mode and strips it from the URL', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?edit=true&a=observations.station&b=a.NEE#chart');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    expect(viewer.props('initialEditing')).toBe(true);
    expect(router.currentRoute.value.query).toEqual({ a: 'observations.station', b: 'a.NEE' });
    expect(router.currentRoute.value.hash).toBe('#chart');

    startEditing.mockClear();
    await router.push('/viewer/?edit=false&a=observations.station&b=a.NEE');
    await flushPromises();
    expect(startEditing).not.toHaveBeenCalled();
    expect(router.currentRoute.value.query).toEqual({ a: 'observations.station', b: 'a.NEE' });

    await router.push('/viewer/?edit=true&a=observations.station&b=a.NEE');
    await flushPromises();
    expect(startEditing).toHaveBeenCalledTimes(1);
    expect(router.currentRoute.value.query).toEqual({ a: 'observations.station', b: 'a.NEE' });
  } finally { wrapper.unmount(); }
});

it('unwinds and restores nested fullscreen views via browser Back/Forward without leaking URL params or leaving phantom history entries', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/catalog/');
  await router.push('/viewer/?a=observations.station&b=a.NEE&c=a.CO2');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    const stack = (viewer.vm as unknown as { fullscreenStack: FullscreenStack }).fullscreenStack;
    const releaseChart = stack.register('series:b');
    const releaseInfo = stack.register('chart-info:b:b');
    try {
      stack.enter('series:b');
      await flushPromises();
      expect(stack.stack.value).toEqual(['series:b']);
      expect(router.currentRoute.value.query).toEqual({ a: 'observations.station', b: 'a.NEE', c: 'a.CO2' });

      stack.enter('chart-info:b:b');
      await flushPromises();
      expect(stack.stack.value).toEqual(['series:b', 'chart-info:b:b']);

      // First Back exits nested LayerInfoPanel fullscreen; chart stays fullscreen.
      router.back();
      await vi.waitFor(() => expect(stack.stack.value).toEqual(['series:b']));
      expect(router.currentRoute.value.path).toBe('/viewer/');

      // Forward restores nested LayerInfoPanel fullscreen.
      router.forward();
      await vi.waitFor(() => expect(stack.stack.value).toEqual(['series:b', 'chart-info:b:b']));

      // Two Backs exit both fullscreen levels while remaining on the viewer route.
      router.back();
      await vi.waitFor(() => expect(stack.stack.value).toEqual(['series:b']));
      router.back();
      await vi.waitFor(() => expect(stack.stack.value).toEqual([]));
      expect(router.currentRoute.value.path).toBe('/viewer/');

      // Exiting fullscreen via UI (Escape / Minimize) pops its synthetic history entry, so the next Back navigates to /catalog/.
      stack.enter('series:b');
      await flushPromises();
      expect(stack.stack.value).toEqual(['series:b']);
      stack.exit('series:b');
      await vi.waitFor(() => expect(stack.stack.value).toEqual([]));
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/viewer/');

      router.back();
      await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/catalog/'));
    } finally {
      releaseInfo();
      releaseChart();
    }
  } finally { wrapper.unmount(); }
});

it('preserves chart tweaks and simultaneous layer saves made inside fullscreen when exiting via Back or Save', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/catalog/');
  await router.push('/viewer/?a=observations.station&b=a.NEE&c=a.CO2');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    const stack = (viewer.vm as unknown as { fullscreenStack: FullscreenStack }).fullscreenStack;
    const resolvedBefore = resolveFeature.mock.calls.length;
    const releaseChart = stack.register('series:b');
    const releaseInfo = stack.register('layer-info:b');
    try {
      // Change columns and chart options while fullscreen, then press Browser Back.
      stack.enter('series:b');
      await flushPromises();
      viewer.vm.$emit('update:columnLayers', ['b']);
      await flushPromises();
      viewer.vm.$emit('update:chartOptions', { b: { aggregationStep: 'P1Y' } });
      await flushPromises();
      expect(router.currentRoute.value.query.columns).toBe('b');
      expect(viewer.props('chartOptions')).toEqual({ b: { aggregationStep: 'P1Y' } });

      router.back();
      await vi.waitFor(() => expect(stack.stack.value).toEqual([]));
      await flushPromises();
      expect(router.currentRoute.value.path).toBe('/viewer/');
      expect(router.currentRoute.value.query.columns).toBe('b');
      expect(viewer.props('columnLayers')).toEqual(['b']);
      expect(viewer.props('chartOptions')).toEqual({ b: { aggregationStep: 'P1Y' } });
      expect(resolveFeature).toHaveBeenCalledTimes(resolvedBefore);

      // Simultaneous `@save` (`update:layers`) + fullscreen exit in the same synchronous turn retains the saved edit and cleans up history.
      stack.enter('layer-info:b');
      await flushPromises();
      const updatedLayers = [
        ...viewer.props('layers').map((layer: { id: string }) =>
          layer.id === 'b' ? { ...layer, hidden: true, keepListed: true } : layer),
        { id: 'new-sum', compute: { kind: 'sum', input: 'b' }, name: 'Total', unit: 'mol / m2' },
      ];
      viewer.vm.$emit('update:layers', updatedLayers);
      stack.exit('layer-info:b');
      await vi.waitFor(() => expect(router.currentRoute.value.query.units).toBe('{"d":"mol / m2"}'));
      await flushPromises();
      expect(stack.stack.value).toEqual([]);
      expect(router.currentRoute.value.path).toBe('/viewer/');
      expect(router.currentRoute.value.query.hidden).toBe('b');
      expect(viewer.props('layers').find((l: { id: string }) => l.id === 'd')).toMatchObject({ name: 'Total', unit: 'mol / m2' });

      // Only one history step remains above `/catalog/` (no phantom entries left behind).
      router.back();
      await vi.waitFor(() => expect(router.currentRoute.value.path).toBe('/catalog/'));
    } finally {
      releaseInfo();
      releaseChart();
    }
  } finally { wrapper.unmount(); }
});

it('ignores stale reload fullscreen history state and preserves layers added from a paired catalog tab while fullscreen', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [{ rel: 'item', href: 'second.json' }] };
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'second', links: [], geometry: null, assets: { data: { href: './data.csv', type: 'text/csv', roles: ['data'] } }, properties: { datetime: '2020-01-01T00:00:00Z', 'table:columns': [{ name: 'flux' }] } };
  vi.stubGlobal('fetch', vi.fn(async (href: string) => new Response(JSON.stringify(href.endsWith('second.json') ? item : root))));

  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: CatalogBrowserView }] });
  await router.push({
    path: '/viewer/',
    query: { a: 'observations.station', b: 'a.NEE' },
    state: { observatoryFullscreen: ['series:b'], observatoryFullscreenSession: 'stale-before-reload' },
  });
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router, explorer] } });
  const browserRouter = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: CatalogBrowserView }, { path: '/viewer/', component: FeatureViewerView }] });
  await browserRouter.push('/catalog/');
  const browser = mount(CatalogBrowserView, { global: { plugins: [browserRouter, explorer] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    const stack = (viewer.vm as unknown as { fullscreenStack: FullscreenStack }).fullscreenStack;
    const releaseChart = stack.register('series:b');
    try {
      // Stale history.state from before a reload does not enter fullscreen.
      expect(stack.stack.value).toEqual([]);

      // Enter fullscreen, then add a variable from the paired STAC Browser tab.
      stack.enter('series:b');
      await flushPromises();
      expect(stack.stack.value).toEqual(['series:b']);

      await vi.waitFor(() => expect(browser.findAll('.link-button')).toHaveLength(1));
      await browser.get('.link-button').trigger('click');
      await vi.waitFor(() => expect(browser.findAll('.variable-option')).toHaveLength(1));
      await browser.get('.variable-option input').setValue(true);
      await vi.waitFor(() => expect(browser.get('.add-to-view').attributes('disabled')).toBeUndefined());
      await browser.get('.add-to-view').trigger('click');
      await vi.waitFor(() => expect(browser.get('.add-to-view').text()).toBe('Added to view'));
      expect(stack.stack.value).toEqual(['series:b']);
      expect(router.currentRoute.value.query.d).toBe('c.flux');

      // Pressing Back exits fullscreen while keeping the newly added layer from the paired tab.
      router.back();
      await vi.waitFor(() => expect(stack.stack.value).toEqual([]));
      await flushPromises();
      expect(router.currentRoute.value.query.d).toBe('c.flux');
      expect(viewer.props('layers').map((l: { variable: string }) => l.variable)).toEqual(['flux', 'NEE']);
    } finally {
      releaseChart();
    }
  } finally {
    browser.unmount();
    wrapper.unmount();
  }
});




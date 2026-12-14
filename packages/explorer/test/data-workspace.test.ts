import { expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createDataWorkspace } from '../src/viewer/data-workspace';
import { createWorkspaceTabs } from '../src/viewer/workspace-tabs';
import { connectWorkspaceChannel } from '../src/viewer/workspace-channel';
import { createExplorer } from '../src/explorer';

const explorer = createExplorer();

it('preserves saved visibility and listing preferences when catalog variables are added', () => {
  const workspace = createDataWorkspace(explorer);
  workspace.viewer.value = { a: 'observations.first', b: 'a.NEE', hidden: 'b', listed: 'b', noOutline: 'b', noLabels: 'b', noFit: 'b', columns: 'b' };
  workspace.add(['observations', 'first'], ['CO2']);
  expect(workspace.viewer.value).toEqual({ a: 'observations.first', c: 'a.CO2', b: 'a.NEE', hidden: 'b', listed: 'b', noOutline: 'b', noLabels: 'b', noFit: 'b', columns: 'b' });
  expect(workspace.selection.value.columnLayers).toEqual(['b']);
  expect(workspace.selection.value.layers.find(layer => layer.id === 'b')).toMatchObject({ hidden: true, keepListed: true, skipFit: true });
});

it('adds multiple features with stable aliases and deduplicates repeated additions', () => {
  const workspace = createDataWorkspace(explorer);
  workspace.viewer.value = { a: 'observations.first', b: 'a.NEE', debug: 'true' };
  workspace.catalog.value = { node: 'observations.second' };
  workspace.add(['observations', 'second'], ['CO2', 'CO2']);
  expect(workspace.viewer.value).toEqual({ debug: 'true', a: 'observations.first', c: 'observations.second', d: 'c.CO2', b: 'a.NEE' });
  expect(Object.keys(workspace.viewer.value).filter(key => key !== 'debug')).toEqual(['a', 'c', 'd', 'b']);
  workspace.add(['observations', 'second'], ['NEE']);
  expect(workspace.selection.value.features).toHaveLength(2);
  expect(workspace.selection.value.layers.map(layer => layer.id)).toEqual(['e', 'd', 'b']);
  workspace.add(['observations', 'second'], ['NEE']);
  expect(workspace.selection.value.layers.map(layer => layer.id)).toEqual(['e', 'd', 'b']);
  workspace.add(['observations', 'second'], []);
  expect(workspace.selection.value.layers.map(layer => layer.variable)).toEqual(['NEE', 'CO2', 'NEE']);
  expect(workspace.selection.value.layers.map(layer => layer.id)).toEqual(['e', 'd', 'b']);
  expect(workspace.catalog.value).toEqual({ node: 'observations.second' });
});

it('reports a blocked popup without adding a feature or changing the browser route', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/catalog/?node=station');
  const workspace = createDataWorkspace(explorer);
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const tabs = createWorkspaceTabs(workspace, router, 'catalog', explorer);
  try {
    await expect(tabs.add(['station'], ['NEE'])).rejects.toThrow('Allow this site');
    expect(workspace.selection.value.features).toEqual([]);
    expect(router.currentRoute.value.fullPath).toBe('/catalog/?node=station');
    expect(open).toHaveBeenCalledWith('', expect.stringMatching(/-viewer$/));
  } finally { tabs.close(); open.mockRestore(); }
});

it('clears a closed viewer even without a departure message and opens it without old layers', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/catalog/');
  const workspace = createDataWorkspace(explorer);
  const peer = { closed: false, location: { href: 'https://example.org/viewer/' }, focus: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(peer as unknown as Window);
  let checkPeer = () => {};
  const interval = vi.spyOn(window, 'setInterval').mockImplementation(callback => { checkPeer = callback as () => void; return 42; });
  const clear = vi.spyOn(window, 'clearInterval');
  const tabs = createWorkspaceTabs(workspace, router, 'catalog', explorer);
  const oldId = sessionStorage.getItem('observatory-workspace');
  const oldAdd = vi.fn(async () => {});
  let replacement: ReturnType<typeof connectWorkspaceChannel> | undefined;
  const viewer = connectWorkspaceChannel({
    channel: new BroadcastChannel(`observatory:${oldId}`), role: 'viewer',
    query: () => ({ a: 'station', b: 'a.NEE' }), peer: () => {}, add: oldAdd, navigate: async () => {}, notify: () => {},
  });
  try {
    await vi.waitFor(() => expect(workspace.peerConnected.value).toBe(true));
    tabs.open('viewer');
    peer.closed = true;
    checkPeer();
    expect(workspace.peerConnected.value).toBe(false);
    expect(workspace.viewer.value).toEqual({});
    viewer.announce();
    await vi.waitFor(() => expect(workspace.peerConnected.value).toBe(true));
    checkPeer();
    expect(workspace.peerConnected.value).toBe(true);
    expect(workspace.viewer.value).toEqual({ a: 'station', b: 'a.NEE' });
    viewer.disconnect();
    await vi.waitFor(() => expect(workspace.peerConnected.value).toBe(false));
    peer.location.href = 'about:blank';
    peer.closed = false;
    tabs.open('viewer');
    const reopened = new URL(peer.location.href);
    expect(reopened.searchParams.has('a')).toBe(false);
    expect(reopened.searchParams.has('b')).toBe(false);
    const newId = reopened.searchParams.get('workspace');
    expect(newId).toBeTruthy();
    expect(newId).not.toBe(oldId);
    expect(sessionStorage.getItem('observatory-workspace')).toBe(newId);
    expect(router.currentRoute.value.query).not.toHaveProperty('workspace');
    expect(window.name).toBe(`observatory-${newId}-catalog`);
    expect(peer).toHaveProperty('name', `observatory-${newId}-viewer`);
    const newAdd = vi.fn(async () => {});
    replacement = connectWorkspaceChannel({
      channel: new BroadcastChannel(`observatory:${newId}`), role: 'viewer',
      query: () => ({ a: 'new-station', b: 'a.CO2', workspace: newId! }), peer: () => {}, add: newAdd, navigate: async () => {}, notify: () => {},
    });
    viewer.announce();
    await vi.waitFor(() => expect(workspace.peerConnected.value).toBe(true));
    await tabs.add(['new-station'], ['CO2']);
    expect(newAdd).toHaveBeenCalledExactlyOnceWith(['new-station'], ['CO2'], {});
    expect(oldAdd).not.toHaveBeenCalled();
    expect(workspace.viewer.value).toEqual({ a: 'new-station', b: 'a.CO2', workspace: newId });
    tabs.open('viewer');
    expect(new URL(peer.location.href).searchParams.get('workspace')).toBe(newId);
    viewer.disconnect();
    await tabs.add(['new-station'], ['CO2']);
    expect(workspace.peerConnected.value).toBe(true);
    replacement.disconnect();
    await vi.waitFor(() => expect(workspace.peerConnected.value).toBe(false));
    expect(workspace.viewer.value).toEqual({});
    window.dispatchEvent(new Event('pagehide'));
    window.dispatchEvent(new Event('pageshow'));
    tabs.close();
    expect(clear).toHaveBeenCalledWith(42);
  } finally { viewer.close(); replacement?.close(); tabs.close(); open.mockRestore(); interval.mockRestore(); clear.mockRestore(); }
});

it('does not restore a closed viewer from an older saved query', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/catalog/?workspace=closed-viewer');
  const key = 'observatory-workspace:closed-viewer:viewer';
  sessionStorage.setItem(key, JSON.stringify({ a: 'station', b: 'a.NEE' }));
  const workspace = createDataWorkspace(explorer);
  const tabs = createWorkspaceTabs(workspace, router, 'catalog', explorer);
  try {
    expect(workspace.viewer.value).toEqual({});
    expect(workspace.selection.value.layers).toEqual([]);
    expect(sessionStorage.getItem(key)).toBeNull();
  } finally { tabs.close(); }
});

it('drops a stale handoff workspace from the catalog URL when starting a new viewer workspace', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/catalog/?node=station&workspace=old-handoff');
  const blank = { closed: false, location: { href: 'about:blank' }, focus: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(blank as unknown as Window);
  const tabs = createWorkspaceTabs(createDataWorkspace(explorer), router, 'catalog', explorer);
  try {
    tabs.open('viewer');
    const newId = new URL(blank.location.href).searchParams.get('workspace');
    expect(newId).not.toBe('old-handoff');
    expect(sessionStorage.getItem('observatory-workspace')).toBe(newId);
    await vi.waitFor(() => expect(router.currentRoute.value.query).toEqual({ node: 'station' }));
    expect(window.name).toBe(`observatory-${newId}-catalog`);
  } finally { tabs.close(); open.mockRestore(); }
});
it('opens the catalog in a new tab instead of taking over a demo tab that left the catalog role', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/viewer/');
  const workspace = createDataWorkspace(explorer);
  const tabs = createWorkspaceTabs(workspace, router, 'viewer', explorer);
  const id = sessionStorage.getItem('observatory-workspace');
  const catalogName = `observatory-${id}-catalog`;
  const stale = { closed: false, name: catalogName, location: { href: 'https://example.org/en/data/' }, focus: vi.fn() };
  const fresh = { closed: false, name: catalogName, location: { href: 'https://example.org/en/catalog/' }, focus: vi.fn() };
  const open = vi.spyOn(window, 'open').mockImplementation((url, target) => (url ? fresh : [stale, fresh].find(tab => tab.name === target)) as unknown as Window);
  try {
    tabs.open('catalog');
    expect(open).toHaveBeenNthCalledWith(1, '', catalogName);
    expect(open).toHaveBeenNthCalledWith(2, expect.stringMatching(new RegExp(`/catalog/\\?workspace=${id}$`)), catalogName);
    expect(stale).toMatchObject({ name: '', location: { href: 'https://example.org/en/data/' } });
    expect(stale.focus).not.toHaveBeenCalled();
    expect(fresh.focus).toHaveBeenCalledTimes(1);
    open.mockClear();
    tabs.open('catalog');
    expect(open).toHaveBeenCalledExactlyOnceWith('', catalogName);
    expect(fresh.focus).toHaveBeenCalledTimes(2);
    // A remembered peer that has since taken another role is looked up by name again.
    fresh.name = `observatory-${id}-viewer`;
    const blank = { closed: false, name: catalogName, location: { href: 'about:blank' }, focus: vi.fn() };
    open.mockReturnValue(blank as unknown as Window);
    open.mockClear();
    tabs.open('catalog');
    expect(open).toHaveBeenCalledExactlyOnceWith('', catalogName);
    expect(fresh.location.href).toBe('https://example.org/en/catalog/');
    expect(blank.location.href).toMatch(/\/catalog\/\?workspace=/);
    expect(window.name).toBe(`observatory-${id}-viewer`);
  } finally { tabs.close(); open.mockRestore(); }
  expect(window.name).toBe('');
});

it('switches from a catalog tab to the viewer that opened it through a user-activated named lookup', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/catalog/?workspace=opener-test');
  const viewer = { closed: false, name: 'observatory-opener-test-viewer', location: { href: 'https://example.org/en/viewer/' }, focus: vi.fn() };
  Object.defineProperty(window, 'opener', { configurable: true, value: viewer });
  const open = vi.spyOn(window, 'open').mockImplementation((_url, target) => (target === viewer.name ? viewer : null) as unknown as Window);
  const tabs = createWorkspaceTabs(createDataWorkspace(explorer), router, 'catalog', explorer);
  try {
    tabs.open('viewer');
    expect(open).toHaveBeenCalledExactlyOnceWith('', 'observatory-opener-test-viewer');
    expect(viewer.focus).toHaveBeenCalledTimes(1);
    expect(viewer.location.href).toBe('https://example.org/en/viewer/');
    expect(router.currentRoute.value.query.workspace).toBe('opener-test');
  } finally { tabs.close(); open.mockRestore(); Reflect.deleteProperty(window, 'opener'); }
});

it('keeps the workspace when the connected peer is in a tab it cannot reach, closing the blank tab the lookup created', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/catalog/', component: {} }, { path: '/viewer/', component: {} }] });
  await router.push('/catalog/?node=station&workspace=unreachable-viewer');
  const workspace = createDataWorkspace(explorer);
  const blank = { closed: false, name: 'observatory-unreachable-viewer-viewer', location: { href: 'about:blank' }, focus: vi.fn(), close: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(blank as unknown as Window);
  const tabs = createWorkspaceTabs(workspace, router, 'catalog', explorer);
  const focus = vi.fn();
  // The viewer answers on the channel (it opened this catalog through a plain link, without an opener).
  const viewer = connectWorkspaceChannel({
    channel: new BroadcastChannel('observatory:unreachable-viewer'), role: 'viewer',
    query: () => ({ a: 'station', b: 'a.NEE' }), peer: () => {}, add: async () => {}, navigate: async () => {}, notify: () => {}, focus,
  });
  try {
    await vi.waitFor(() => expect(workspace.peerConnected.value).toBe(true));
    expect(() => tabs.open('viewer')).toThrow('already open in another tab');
    expect(blank.close).toHaveBeenCalledTimes(1);
    expect(blank.location.href).toBe('about:blank');
    await vi.waitFor(() => expect(focus).toHaveBeenCalledTimes(1));
    // The workspace and its layers are kept; no new empty viewer workspace is started.
    expect(sessionStorage.getItem('observatory-workspace')).toBe('unreachable-viewer');
    expect(workspace.viewer.value).toEqual({ a: 'station', b: 'a.NEE' });
    expect(window.name).toBe('observatory-unreachable-viewer-catalog');
  } finally { viewer.close(); tabs.close(); open.mockRestore(); }
});

it('adds and updates variable uncertainty bindings from STAC Browser into the viewer query', () => {
  const workspace = createDataWorkspace(explorer);
  workspace.add(['arctic-tropomi-ch4', 'arctic-tropomi-ch4-l3-2021'], ['data::CH4_column_volume_mixing_ratio_dry_air'], {}, {
    'data::CH4_column_volume_mixing_ratio_dry_air': [
      { variable: 'data::CH4_column_volume_mixing_ratio_dry_air_uncertainty', role: 'standard_error' },
    ],
  });
  expect(workspace.selection.value.layers[0]).toEqual({
    id: 'b',
    featureId: 'a',
    variable: 'data::CH4_column_volume_mixing_ratio_dry_air',
    uncertainty: [{ variable: 'data::CH4_column_volume_mixing_ratio_dry_air_uncertainty', role: 'standard_error' }],
  });

  // Changing uncertainty pairing in STAC Browser updates the existing layer alias in place.
  workspace.add(['arctic-tropomi-ch4', 'arctic-tropomi-ch4-l3-2021'], ['data::CH4_column_volume_mixing_ratio_dry_air'], {}, {
    'data::CH4_column_volume_mixing_ratio_dry_air': [],
  });
  expect(workspace.selection.value.layers[0]).toEqual({
    id: 'b',
    featureId: 'a',
    variable: 'data::CH4_column_volume_mixing_ratio_dry_air',
    uncertainty: [],
  });
});


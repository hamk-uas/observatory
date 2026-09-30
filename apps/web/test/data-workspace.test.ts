import { expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { createDataWorkspace } from '../src/viewer/data-workspace';
import { createWorkspaceTabs } from '../src/viewer/workspace-tabs';
import { connectWorkspaceChannel } from '../src/viewer/workspace-channel';

it('adds multiple features with stable aliases and deduplicates repeated additions', () => {
  const workspace = createDataWorkspace();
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
  const workspace = createDataWorkspace();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const tabs = createWorkspaceTabs(workspace, router, 'catalog');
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
  const workspace = createDataWorkspace();
  const peer = { closed: false, location: { href: 'https://example.org/viewer/' }, focus: vi.fn() };
  const open = vi.spyOn(window, 'open').mockReturnValue(peer as unknown as Window);
  let checkPeer = () => {};
  const interval = vi.spyOn(window, 'setInterval').mockImplementation(callback => { checkPeer = callback as () => void; return 42; });
  const clear = vi.spyOn(window, 'clearInterval');
  const tabs = createWorkspaceTabs(workspace, router, 'catalog');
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
    await vi.waitFor(() => expect(router.currentRoute.value.query.workspace).toBe(newId));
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
    expect(newAdd).toHaveBeenCalledExactlyOnceWith(['new-station'], ['CO2']);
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
  const workspace = createDataWorkspace();
  const tabs = createWorkspaceTabs(workspace, router, 'catalog');
  try {
    expect(workspace.viewer.value).toEqual({});
    expect(workspace.selection.value.layers).toEqual([]);
    expect(sessionStorage.getItem(key)).toBeNull();
  } finally { tabs.close(); }
});
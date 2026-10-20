import { afterEach, expect, it, vi } from 'vitest';
import { connectWorkspaceChannel } from '../src/viewer/workspace-channel';
import { createDataWorkspace } from '../src/viewer/data-workspace';
import { createExplorer } from '../src/explorer';

const ports = new Set<Port>();
class Port {
  onmessage?: (event: MessageEvent) => void;
  postMessage(message: unknown) {
    for (const port of ports) if (port !== this) queueMicrotask(() => port.onmessage?.({ data: structuredClone(message) } as MessageEvent));
  }
  close() { ports.delete(this); }
  constructor() { ports.add(this); }
}
const connections: ReturnType<typeof connectWorkspaceChannel>[] = [];
afterEach(() => { connections.splice(0).forEach(connection => connection.close()); ports.clear(); vi.useRealTimers(); });
function connect(role: 'viewer' | 'catalog') {
  const workspace = createDataWorkspace(createExplorer());
  const notify = vi.fn();
  const peerClosed = vi.fn();
  const add = vi.fn(async (path: string[], variables: string[]) => { workspace.add(path, variables); });
  const connection = connectWorkspaceChannel({
    channel: new Port() as unknown as BroadcastChannel, role, query: () => workspace[role].value,
    peer: query => { workspace[role === 'catalog' ? 'viewer' : 'catalog'].value = query; },
    add, notify, peerClosed, navigate: async query => { workspace[role].value = query; },
  });
  connections.push(connection);
  return { workspace, connection, add, notify, peerClosed };
}

it('delivers an addition queued before the viewer joins, exactly once', async () => {
  const browser = connect('catalog');
  const added = browser.connection.add(['group', 'station'], ['NEE']);
  await Promise.resolve();
  const viewer = connect('viewer');
  await added;
  expect(viewer.add).toHaveBeenCalledTimes(1);
  expect(viewer.notify).toHaveBeenCalledTimes(1);
  expect(browser.workspace.viewer.value).toEqual({ a: 'group.station', b: 'a.NEE' });
  await browser.connection.add(['group', 'station'], ['NEE']);
  expect(viewer.notify).toHaveBeenCalledTimes(1);
  await browser.connection.add(['group', 'station'], ['CO2']);
  expect(browser.workspace.viewer.value).toEqual({ a: 'group.station', b: 'a.NEE', c: 'a.CO2' });
  await browser.connection.add(['group', 'station'], ['NEE']);
  expect(viewer.notify).toHaveBeenCalledTimes(2);
  expect(viewer.workspace.selection.value.layers.map(layer => layer.variable)).toEqual(['CO2', 'NEE']);
});

it('serializes simultaneous additions and shares subsequent viewer edits', async () => {
  const viewer = connect('viewer');
  const browser = connect('catalog');
  await Promise.all([browser.connection.add(['first'], ['NEE']), browser.connection.add(['second'], ['CO2'])]);
  expect(viewer.workspace.selection.value.features).toHaveLength(2);
  expect(viewer.add).toHaveBeenCalledTimes(2);
  const edited = { ...viewer.workspace.viewer.value };
  delete edited.b;
  viewer.workspace.viewer.value = edited;
  viewer.connection.publish();
  await Promise.resolve();
  expect(browser.workspace.selection.value.layers.map(layer => layer.variable)).toEqual(['CO2']);
});

it('reports an unavailable viewer instead of claiming an addition succeeded', async () => {
  vi.useFakeTimers();
  const browser = connect('catalog');
  const result = expect(browser.connection.add(['station'], ['NEE'])).rejects.toThrow('did not respond');
  await vi.advanceTimersByTimeAsync(20000);
  await result;
  expect(browser.workspace.selection.value.features).toHaveLength(0);
});

it('returns viewer errors to the browser without notifying or changing its badge', async () => {
  const viewer = connect('viewer');
  viewer.add.mockRejectedValueOnce(new Error('Invalid feature selection'));
  const browser = connect('catalog');
  await expect(browser.connection.add(['station'], ['NEE'])).rejects.toThrow('Invalid feature selection');
  expect(browser.workspace.selection.value.features).toHaveLength(0);
  expect(viewer.notify).not.toHaveBeenCalled();
});

it('announces viewer departure without discarding the remembered selection', async () => {
  const viewer = connect('viewer');
  const browser = connect('catalog');
  await browser.connection.add(['station'], ['NEE']);
  viewer.connection.disconnect();
  await Promise.resolve();
  expect(browser.peerClosed).toHaveBeenCalledTimes(1);
  expect(browser.workspace.viewer.value).toEqual({ a: 'station', b: 'a.NEE' });
  viewer.connection.announce();
  await Promise.resolve();
  await browser.connection.add(['station'], ['CO2']);
  expect(browser.workspace.selection.value.layers.map(layer => layer.variable)).toEqual(['CO2', 'NEE']);
  viewer.connection.close();
  await Promise.resolve();
  expect(browser.peerClosed).toHaveBeenCalledTimes(2);
});

it('releases a pending add immediately when the viewer closes', async () => {
  const viewer = connect('viewer');
  const browser = connect('catalog');
  const delayed = Promise.withResolvers<void>();
  viewer.add.mockReturnValueOnce(delayed.promise);
  const result = expect(browser.connection.add(['station'], ['NEE'])).rejects.toThrow('viewer was closed');
  await vi.waitFor(() => expect(viewer.add).toHaveBeenCalledTimes(1));
  viewer.connection.close();
  await result;
  delayed.resolve();
  expect(browser.peerClosed).toHaveBeenCalledTimes(1);
});
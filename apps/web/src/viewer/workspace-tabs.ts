import { watch } from 'vue';
import type { LocationQuery, Router } from 'vue-router';
import { routePaths } from '../site-config';
import type { createDataWorkspace } from './data-workspace';
import { connectWorkspaceChannel, type WorkspaceRole } from './workspace-channel';
import { createTabNotification } from './tab-notification';

export interface WorkspaceTabs {
  href(target: WorkspaceRole, query?: LocationQuery): string;
  open(target: WorkspaceRole, query?: LocationQuery, focus?: boolean): void;
  add(path: string[], variables: readonly string[]): Promise<void>;
  close(): void;
}

export function createWorkspaceTabs(workspace: ReturnType<typeof createDataWorkspace>, router: Router, role: WorkspaceRole): WorkspaceTabs {
  const supplied = router.currentRoute.value.query.workspace;
  let saved: string | null = null;
  try { saved = sessionStorage.getItem('observatory-workspace'); } catch {}
  let id = typeof supplied === 'string' && /^[\w-]{1,80}$/.test(supplied) ? supplied : saved ?? crypto.randomUUID();
  try { sessionStorage.setItem('observatory-workspace', id); } catch {}
  const name = (target: WorkspaceRole) => `observatory-${id}-${target}`;
  window.name = name(role);
  const peerRole = role === 'catalog' ? 'viewer' : 'catalog';
  let storageKey = `observatory-workspace:${id}:${peerRole}`;
  function resetPeer() {
    workspace.peerConnected.value = false;
    if (role === 'catalog') {
      workspace.viewer.value = {};
      try { sessionStorage.removeItem(storageKey); } catch {}
    }
  }
  resetPeer();
  try {
    const stored = role === 'viewer' ? JSON.parse(sessionStorage.getItem(storageKey) ?? 'null') : null;
    if (stored && typeof stored === 'object' && !Array.isArray(stored)) workspace[peerRole].value = stored;
  } catch {}
  let peer: Window | undefined;
  try { if (window.opener?.name === name(peerRole)) peer = window.opener; } catch {}
  const notification = role === 'viewer' ? createTabNotification() : undefined;
  const navigate = async (query: LocationQuery) => { await router.replace({ query }); };
  const connect = () => typeof BroadcastChannel === 'undefined' ? undefined : connectWorkspaceChannel({
    channel: new BroadcastChannel(`observatory:${id}`), role,
    query: () => ({ ...workspace[role].value, workspace: id }),
    peer: query => {
      if (peer?.closed) peer = undefined;
      workspace.peerConnected.value = true;
      workspace[peerRole].value = query;
      if (role === 'viewer') {
        try { sessionStorage.setItem(storageKey, JSON.stringify(query)); } catch {}
      }
    },
    peerClosed: resetPeer,
    navigate,
    add: async (path, variables) => {
      const previous = workspace.viewer.value;
      workspace.add(path, variables);
      const query = workspace.viewer.value;
      workspace.viewer.value = previous;
      const failure = await router.replace({ query });
      if (failure && JSON.stringify(router.currentRoute.value.query) !== JSON.stringify(query)) throw new Error('Could not update the Data viewer.');
    },
    notify: () => notification?.notify(),
  });
  let channel = connect();
  const checkPeer = () => { if (peer?.closed) resetPeer(); };
  const disconnect = () => channel?.disconnect();
  const reconnect = () => { checkPeer(); channel?.announce(); };
  const presenceTimer = role === 'catalog' ? window.setInterval(checkPeer, 500) : undefined;
  window.addEventListener('focus', checkPeer);
  window.addEventListener('pagehide', disconnect);
  window.addEventListener('pageshow', reconnect);
  const stop = watch(workspace[role], () => channel?.publish());
  const href = (target: WorkspaceRole, query?: LocationQuery) => router.resolve({ path: routePaths[target], query: { ...workspace[target].value, ...query, workspace: id } }).href;
  function open(target: WorkspaceRole, query?: LocationQuery, focus = true) {
    checkPeer();
    if (!peer || peer.closed) peer = window.open('', name(target)) ?? undefined;
    if (!peer) throw new Error('Allow this site to open the Data viewer and STAC Browser in another tab.');
    let needsNavigation = true;
    try { needsNavigation = !new URL(peer.location.href).pathname.replace(/\/$/, '').endsWith(`/${target}`); } catch {}
    if (needsNavigation) {
      if (target === 'viewer') {
        resetPeer();
        channel?.close();
        id = crypto.randomUUID();
        storageKey = `observatory-workspace:${id}:${peerRole}`;
        try { sessionStorage.setItem('observatory-workspace', id); } catch {}
        window.name = name(role);
        peer.name = name(target);
        channel = connect();
        void router.replace({ query: { ...router.currentRoute.value.query, workspace: id } });
      }
      peer.location.href = new URL(href(target, query), window.location.href).href;
    }
    else if (query) channel?.navigate({ ...workspace[target].value, ...query, workspace: id });
    if (focus) peer.focus();
  }
  return {
    href, open,
    async add(path: string[], variables: readonly string[]) {
      if (!channel) throw new Error('This browser does not support communication between tabs.');
      checkPeer();
      if (!workspace.peerConnected.value) open('viewer', undefined, false);
      await channel.add(path, variables);
    },
    close() {
      stop();
      window.clearInterval(presenceTimer);
      window.removeEventListener('focus', checkPeer);
      window.removeEventListener('pagehide', disconnect);
      window.removeEventListener('pageshow', reconnect);
      channel?.close();
      notification?.dispose();
      workspace.peerConnected.value = false;
    },
  };
}
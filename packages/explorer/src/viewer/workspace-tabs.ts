import { watch } from 'vue';
import type { LocationQuery, Router } from 'vue-router';
import type { LayerUncertaintyBinding } from '@observatory/map-viewer/viewer/layers';
import type { createDataWorkspace } from './data-workspace';
import { connectWorkspaceChannel, type WorkspaceRole } from './workspace-channel';
import { preserveFullscreenHistoryState } from './fullscreen-history';
import { createTabNotification } from './tab-notification';
import { pathRegistrationQuery, type RegistrationContext } from '../catalog/registrations';

export interface WorkspaceTabs {
  href(target: WorkspaceRole, query?: LocationQuery): string;
  open(target: WorkspaceRole, query?: LocationQuery, focus?: boolean): void;
  add(
    path: string[],
    variables: readonly string[],
    uncertainties?: Readonly<Record<string, readonly LayerUncertaintyBinding[] | undefined>>,
  ): Promise<void>;
  close(): void;
}

/** Pairs this tab with its peer page; `explorer` gives the pages' routes and the registrations links carry. */
export function createWorkspaceTabs(workspace: ReturnType<typeof createDataWorkspace>, router: Router, role: WorkspaceRole, explorer: RegistrationContext): WorkspaceTabs {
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
  const notification = createTabNotification();
  const navigate = async (query: LocationQuery) => { await router.replace({ query, state: preserveFullscreenHistoryState(router) }); };
  const connect = () => typeof BroadcastChannel === 'undefined' ? undefined : connectWorkspaceChannel({
    channel: new BroadcastChannel(`observatory:${id}`), role, messages: explorer.messages.workspace,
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
    add: async (path, variables, catalogs, uncertainties) => {
      const previous = workspace.viewer.value;
      workspace.add(path, variables, catalogs, uncertainties);
      const query = workspace.viewer.value;
      workspace.viewer.value = previous;
      const failure = await router.replace({ query, state: preserveFullscreenHistoryState(router) });
      if (failure && JSON.stringify(router.currentRoute.value.query) !== JSON.stringify(query)) throw new Error('Could not update the Data viewer.');
      workspace.additions.value++;
    },
    notify: () => notification.notify(),
    // Asked by a peer that cannot reach this tab's window: raise it where the browser allows, and mark its tab icon.
    focus: () => { window.focus(); notification.notify(); },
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
  const href = (target: WorkspaceRole, query?: LocationQuery) => router.resolve({ path: explorer.config.routes[target], query: { ...workspace[target].value, ...query, workspace: id } }).href;
  function open(target: WorkspaceRole, query?: LocationQuery, focus = true) {
    checkPeer();
    // A remembered tab that has since taken another role is no longer the peer.
    try { if (peer && peer.name !== name(target)) peer = undefined; } catch { peer = undefined; }
    if (peer?.closed) peer = undefined;
    // Within the click's user activation, window.open by name switches to an existing tab;
    // focus() alone cannot raise a remembered tab such as window.opener.
    if (!peer || focus) peer = window.open('', name(target)) ?? peer;
    if (!peer) throw new Error('Allow this site to open the Data viewer and STAC Browser in another tab.');
    let location: URL | undefined;
    try { location = new URL(peer.location.href); } catch {}
    if (location?.pathname.replace(/\/$/, '').endsWith(`/${target}`)) {
      if (query) channel?.navigate({ ...workspace[target].value, ...query, workspace: id });
      if (focus) peer.focus();
      return;
    }
    // The peer answers on the channel, yet the lookup by name created a blank tab: the peer lives in a tab this one cannot
    // reach (opened without an opener, e.g. from a plain link). Keep the workspace instead of starting an empty one there:
    // close the blank tab, update the peer over the channel and ask it to come forward.
    if (target === peerRole && workspace.peerConnected.value && location?.href === 'about:blank') {
      try { peer.close(); } catch {}
      peer = undefined;
      if (query) channel?.navigate({ ...workspace[target].value, ...query, workspace: id });
      channel?.focus();
      throw new Error(target === 'viewer' ? 'The Data viewer is already open in another tab; switch to it there (its tab icon is marked).'
        : 'The STAC Browser is already open in another tab and now shows this source; switch to it there (its tab icon is marked).');
    }
    // A named tab now showing another page (e.g. a full reload elsewhere in the app) keeps that page;
    // its stale name is released and the target opens in a new tab, which the browser brings to the front.
    if (location && location.href !== 'about:blank') {
      try { peer.name = ''; } catch {}
      peer = undefined;
    }
    if (target === 'viewer') {
      resetPeer();
      channel?.close();
      id = crypto.randomUUID();
      storageKey = `observatory-workspace:${id}:${peerRole}`;
      try { sessionStorage.setItem('observatory-workspace', id); } catch {}
      window.name = name(role);
      if (peer) peer.name = name(target);
      channel = connect();
      // The new ID is saved in sessionStorage; a stale handoff ID in this tab's URL would win on reload, so it is dropped.
      if ('workspace' in router.currentRoute.value.query) {
        const { workspace: _stale, ...rest } = router.currentRoute.value.query;
        void router.replace({ query: rest });
      }
    }
    const url = new URL(href(target, query), window.location.href).href;
    if (peer) peer.location.href = url;
    else {
      peer = window.open(url, name(target)) ?? undefined;
      if (!peer) throw new Error('Allow this site to open the Data viewer and STAC Browser in another tab.');
    }
    if (focus) peer.focus();
  }
  return {
    href, open,
    async add(
      path: string[],
      variables: readonly string[],
      uncertainties?: Readonly<Record<string, readonly LayerUncertaintyBinding[] | undefined>>,
    ) {
      if (!channel) throw new Error('This browser does not support communication between tabs.');
      checkPeer();
      if (!workspace.peerConnected.value) open('viewer', undefined, false);
      const regs = pathRegistrationQuery(path, workspace.catalog.value, explorer);
      if (uncertainties !== undefined) await channel.add(path, variables, regs, uncertainties);
      else await channel.add(path, variables, regs);
    },
    close() {
      stop();
      // A tab leaving the catalog or viewer page gives up its role name, so the peer cannot target the page shown next.
      if (window.name === name(role)) window.name = '';
      window.clearInterval(presenceTimer);
      window.removeEventListener('focus', checkPeer);
      window.removeEventListener('pagehide', disconnect);
      window.removeEventListener('pageshow', reconnect);
      channel?.close();
      notification.dispose();
      workspace.peerConnected.value = false;
    },
  };
}
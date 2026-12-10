import type { LocationQuery } from 'vue-router';
import type { LayerUncertaintyBinding } from '@observatory/map-viewer/viewer/layers';

export type WorkspaceRole = 'catalog' | 'viewer';
type Message =
  | { type: 'hello'; role: WorkspaceRole }
  | { type: 'bye'; role: WorkspaceRole }
  | { type: 'state'; role: WorkspaceRole; query: LocationQuery }
  | {
    type: 'add';
    role: 'catalog';
    id: string;
    path: string[];
    variables: string[];
    catalogs?: Record<string, string>;
    uncertainties?: Record<string, readonly LayerUncertaintyBinding[] | undefined>;
  }
  | { type: 'ack'; role: 'viewer'; id: string; query: LocationQuery; error?: string }
  | { type: 'navigate'; role: WorkspaceRole; query: LocationQuery }
  | { type: 'focus'; role: WorkspaceRole };

export function connectWorkspaceChannel(options: {
  channel: BroadcastChannel;
  role: WorkspaceRole;
  query: () => LocationQuery;
  peer: (query: LocationQuery) => void;
  peerClosed?: () => void;
  /** `catalogs` holds the `stac.<key>` registration the path starts in, when the catalog page registers catalogs. */
  add: (
    path: string[],
    variables: string[],
    catalogs: Record<string, string>,
    uncertainties?: Record<string, readonly LayerUncertaintyBinding[] | undefined>,
  ) => Promise<void>;
  navigate: (query: LocationQuery) => Promise<void>;
  notify: () => void;
  /** A peer that cannot reach this tab's window asks it to come forward. */
  focus?: () => void;
  /** Why pending additions fail; English by default. */
  messages?: { viewerClosed: string; connectionClosed: string };
}) {
  const { channel, role } = options;
  const messages = options.messages ?? { viewerClosed: 'The Data viewer was closed. Try adding the data again.', connectionClosed: 'The browser connection was closed.' };
  const pending = new Map<string, { message: Message; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  const handled = new Map<string, Promise<Message>>();
  const isQuery = (value: unknown): value is LocationQuery => !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every(entry => entry === null || entry === undefined || typeof entry === 'string'
      || (Array.isArray(entry) && entry.every(item => item === null || typeof item === 'string')));
  let additions = Promise.resolve();
  let closed = false;
  const post = (message: Message) => { if (!closed) channel.postMessage(message); };
  const publish = () => post({ type: 'state', role, query: JSON.parse(JSON.stringify(options.query())) });
  const rejectPending = (message: string) => {
    for (const request of pending.values()) {
      clearTimeout(request.timer);
      request.reject(new Error(message));
    }
    pending.clear();
  };
  channel.onmessage = (event: MessageEvent<Message>) => {
    const message = event.data;
    if (!message || message.role === role) return;
    if (message.type === 'bye') {
      options.peerClosed?.();
      rejectPending(messages.viewerClosed);
    }
    else if (message.type === 'hello') publish();
    else if (message.type === 'state') {
      if (!isQuery(message.query)) return;
      options.peer(message.query);
      for (const request of pending.values()) post(request.message);
    } else if (message.type === 'ack' && role === 'catalog') {
      const request = pending.get(message.id);
      if (!request) return;
      if (isQuery(message.query)) options.peer(message.query);
      clearTimeout(request.timer);
      pending.delete(message.id);
      if (message.error) request.reject(new Error(message.error));
      else request.resolve();
    } else if (message.type === 'add' && role === 'viewer') {
      if (typeof message.id !== 'string' || !message.id || !Array.isArray(message.path) || !message.path.length || !message.path.every(part => typeof part === 'string' && part.length) || !Array.isArray(message.variables) || !message.variables.every(name => typeof name === 'string')) return;
      let response = handled.get(message.id);
      if (!response) {
        response = additions.then(async (): Promise<Message> => {
          try {
            const before = JSON.stringify(options.query());
            const catalogs = message.catalogs && typeof message.catalogs === 'object' ? Object.fromEntries(Object.entries(message.catalogs).filter(([, value]) => typeof value === 'string')) : {};
            const uncertainties = message.uncertainties && typeof message.uncertainties === 'object' && !Array.isArray(message.uncertainties)
              ? message.uncertainties : undefined;
            if (uncertainties !== undefined) await options.add(message.path, message.variables, catalogs, uncertainties);
            else await options.add(message.path, message.variables, catalogs);
            if (before !== JSON.stringify(options.query())) options.notify();
            return { type: 'ack', role: 'viewer', id: message.id, query: options.query() };
          } catch (error) {
            return { type: 'ack', role: 'viewer', id: message.id, query: options.query(), error: error instanceof Error ? error.message : String(error) };
          }
        });
        handled.set(message.id, response);
        while (handled.size > 128) handled.delete(handled.keys().next().value!);
        additions = response.then(() => undefined);
      }
      void response.then(post);
    } else if (message.type === 'navigate') {
      if (!isQuery(message.query)) return;
      void options.navigate(message.query).catch(() => undefined);
    } else if (message.type === 'focus') options.focus?.();
  };
  post({ type: 'hello', role });
  publish();
  return {
    publish,
    announce() { post({ type: 'hello', role }); publish(); },
    disconnect() { post({ type: 'bye', role }); },
    navigate: (query: LocationQuery) => post({ type: 'navigate', role, query }),
    focus: () => post({ type: 'focus', role }),
    add(
      path: string[],
      variables: readonly string[],
      catalogs: Readonly<Record<string, string>> = {},
      uncertainties?: Readonly<Record<string, readonly LayerUncertaintyBinding[] | undefined>>,
    ) {
      const id = crypto.randomUUID();
      const message: Message = {
        type: 'add', role: 'catalog', id, path: [...path], variables: [...variables], catalogs: { ...catalogs },
        ...(uncertainties ? { uncertainties: JSON.parse(JSON.stringify(uncertainties)) } : {}),
      };
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('The Data viewer did not respond. Open the viewer tab and try again.'));
        }, 20000);
        pending.set(id, { message, resolve, reject, timer });
        post(message);
        post({ type: 'hello', role });
      });
    },
    close() {
      post({ type: 'bye', role });
      closed = true;
      channel.close();
      rejectPending(messages.connectionClosed);
    },
  };
}
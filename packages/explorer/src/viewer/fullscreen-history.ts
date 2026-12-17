import { onScopeDispose, watch, type ComputedRef } from 'vue';
import type { HistoryState, LocationQuery, Router } from 'vue-router';
import type { FullscreenStack } from '@observatory/map-viewer/viewer/fullscreen-stack';
import type { createDataWorkspace } from './data-workspace';

export const FULLSCREEN_STATE_KEY = 'observatoryFullscreen';
export const FULLSCREEN_SESSION_KEY = 'observatoryFullscreenSession';

/** Retains active fullscreen markers on `router.replace` calls (including in `createMemoryHistory`). */
export function preserveFullscreenHistoryState(router: Router): HistoryState | undefined {
  const raw = router.options.history.state as Record<string, unknown> | null | undefined;
  if (!raw || typeof raw[FULLSCREEN_SESSION_KEY] !== 'string') return undefined;
  const list = raw[FULLSCREEN_STATE_KEY];
  if (!Array.isArray(list) || list.length === 0) return undefined;
  return {
    [FULLSCREEN_STATE_KEY]: list.filter((item): item is string => typeof item === 'string' && item.length > 0),
    [FULLSCREEN_SESSION_KEY]: raw[FULLSCREEN_SESSION_KEY],
  };
}

function readHistoryStack(router: Router, sessionId: string): string[] {
  const raw = router.options.history.state as Record<string, unknown> | null | undefined;
  if (!raw || raw[FULLSCREEN_SESSION_KEY] !== sessionId) return [];
  const list = raw[FULLSCREEN_STATE_KEY];
  if (!Array.isArray(list)) return [];
  return list.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function buildHistoryState(items: readonly string[], sessionId: string): HistoryState {
  return items.length > 0
    ? { [FULLSCREEN_STATE_KEY]: [...items], [FULLSCREEN_SESSION_KEY]: sessionId }
    : { [FULLSCREEN_STATE_KEY]: [], [FULLSCREEN_SESSION_KEY]: null };
}

function sameStack(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

function isPrefix(prefix: readonly string[], full: readonly string[]): boolean {
  return prefix.length <= full.length && prefix.every((item, index) => item === full[index]);
}

function normalizeQuery(query: LocationQuery): string {
  const entries = Object.entries(query).filter(([, value]) => value !== undefined);
  return JSON.stringify(entries);
}

function sameQuery(a: LocationQuery, b: LocationQuery): boolean {
  return normalizeQuery(a) === normalizeQuery(b);
}

function stripEditParam(query: LocationQuery): LocationQuery {
  if (!Object.hasOwn(query, 'edit')) return { ...query };
  const { edit: _edit, ...rest } = query;
  return rest;
}

function goAndWait(router: Router, delta: number): Promise<void> {
  return new Promise<void>(resolve => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      stopAfter();
      clearTimeout(timer);
      resolve();
    };
    const stopAfter = router.afterEach(() => {
      finish();
    });
    const timer = setTimeout(finish, 250);
    router.go(delta);
  });
}

export interface FullscreenHistoryController {
  /**
   * Navigates a viewer query change. Outside fullscreen, delegates to `router.push` (or `router.replace` when
   * `options.replace` is true); while fullscreen is active or unwinding, coalesces edits via `router.replace` and
   * carries the latest query onto the base entry when exiting fullscreen so Back closes fullscreen without losing edits.
   */
  navigateQuery(nextQuery: LocationQuery, options?: { replace?: boolean }): Promise<unknown>;
}

/**
 * Bridges a viewer {@link FullscreenStack} with `vue-router` Session History so Browser Back / Forward unwind and
 * restore full-screened charts and layer info panels in LIFO order without polluting share URLs or losing edits.
 */
export function useRouterFullscreenHistory(options: {
  router: Router;
  active: ComputedRef<boolean>;
  stack: FullscreenStack;
  workspace: ReturnType<typeof createDataWorkspace>;
}): FullscreenHistoryController {
  const { router, active, stack, workspace } = options;
  const sessionId = crypto.randomUUID();
  let disposed = false;
  let committedStack: string[] = [];
  let dirtyQuery: LocationQuery | undefined;
  let internalNav = false;
  let reconcileRunning = false;
  let reconcilePending = false;
  let pruneStaleForward = false;
  let pendingPopDelta: number | undefined;
  let activeReconcile: Promise<void> = Promise.resolve();

  const queryFilter = (incoming: LocationQuery): LocationQuery | undefined => {
    if (disposed) return undefined;
    if (dirtyQuery !== undefined) {
      if (internalNav) return dirtyQuery;
      if (pendingPopDelta !== undefined) {
        // If the user jumped past the pre-fullscreen base entry (e.g. via long-press Back menu), honor that historic entry.
        const targetDepth = readHistoryStack(router, sessionId).length;
        if (pendingPopDelta < -committedStack.length || (pendingPopDelta > 0 && targetDepth === 0)) {
          dirtyQuery = undefined;
          return undefined;
        }
        return dirtyQuery;
      }
      // External non-pop query update while fullscreen (e.g. paired STAC Browser `Add to view`): adopt as new dirty query.
      dirtyQuery = { ...incoming };
      return undefined;
    }
    if (!internalNav && pendingPopDelta === undefined && committedStack.length > 0) {
      if (!sameQuery(incoming, workspace.viewer.value)) {
        dirtyQuery = { ...incoming };
      }
    }
    return undefined;
  };
  workspace.viewerQueryFilter.value = queryFilter;

  const stopHistoryListen = router.options.history.listen((_to, _from, info) => {
    if (!internalNav && info.type === 'pop') {
      pendingPopDelta = info.delta;
    }
  });

  function scheduleReconcile(): Promise<void> {
    if (disposed || !active.value) return activeReconcile;
    reconcilePending = true;
    if (!reconcileRunning) {
      activeReconcile = runReconcile();
    }
    return activeReconcile;
  }

  async function runReconcile(): Promise<void> {
    if (reconcileRunning || disposed) return;
    reconcileRunning = true;
    try {
      // Yield one microtask so synchronous pairs (e.g. `@save` query update + fullscreen exit) coalesce cleanly.
      await Promise.resolve();
      while (reconcilePending && !disposed && active.value) {
        reconcilePending = false;
        const desired = [...stack.stack.value];

        // 1. Stack grew by extending committedStack: push one history entry per added fullscreen level.
        if (desired.length > committedStack.length && isPrefix(committedStack, desired)) {
          const nextCommitted = desired.slice(0, committedStack.length + 1);
          const targetQuery = dirtyQuery ?? stripEditParam(router.currentRoute.value.query);
          committedStack = nextCommitted;
          internalNav = true;
          try {
            await router.push({
              query: { ...targetQuery },
              hash: router.currentRoute.value.hash,
              force: true,
              state: buildHistoryState(committedStack, sessionId),
            });
          } finally {
            internalNav = false;
          }
          if (!sameStack(committedStack, stack.stack.value) || (dirtyQuery && !sameQuery(stripEditParam(router.currentRoute.value.query), dirtyQuery))) {
            reconcilePending = true;
          }
          continue;
        }

        // 2. Stack shrank to a prefix of committedStack (Escape, Minimize, Close, Save, or stale Forward): pop back.
        if (desired.length < committedStack.length && isPrefix(desired, committedStack)) {
          const delta = desired.length - committedStack.length;
          committedStack = [...desired];
          internalNav = true;
          try {
            await goAndWait(router, delta);
          } finally {
            internalNav = false;
          }
          if (disposed || !active.value) break;
          const actualAfterPop = readHistoryStack(router, sessionId);
          if (actualAfterPop.length < committedStack.length) {
            committedStack = actualAfterPop;
            stack.restoreFromHistory(actualAfterPop);
          }
          const needsPrune = pruneStaleForward;
          pruneStaleForward = false;
          if (!sameStack(committedStack, stack.stack.value)) {
            reconcilePending = true;
            continue;
          }
          if (dirtyQuery !== undefined && !sameQuery(stripEditParam(router.currentRoute.value.query), dirtyQuery)) {
            reconcilePending = true;
            continue;
          }
          if (needsPrune) {
            internalNav = true;
            try {
              await router.replace({
                query: { ...(dirtyQuery ?? stripEditParam(router.currentRoute.value.query)) },
                hash: router.currentRoute.value.hash,
                force: true,
                state: buildHistoryState(committedStack, sessionId),
              });
            } finally {
              internalNav = false;
            }
          }
          if (committedStack.length === 0) {
            dirtyQuery = undefined;
          }
          continue;
        }

        // 3. Non-prefix transition (e.g. in-place chart ID rename on intra-chart series reorder).
        if (!sameStack(committedStack, desired)) {
          if (desired.length < committedStack.length) {
            const delta = desired.length - committedStack.length;
            committedStack = committedStack.slice(0, desired.length);
            internalNav = true;
            try {
              await goAndWait(router, delta);
            } finally {
              internalNav = false;
            }
            reconcilePending = true;
            continue;
          }
          const replaceStack = desired.slice(0, Math.max(1, committedStack.length));
          const targetQuery = dirtyQuery ?? stripEditParam(router.currentRoute.value.query);
          committedStack = replaceStack;
          internalNav = true;
          try {
            await router.replace({
              query: { ...targetQuery },
              hash: router.currentRoute.value.hash,
              force: true,
              state: buildHistoryState(committedStack, sessionId),
            });
          } finally {
            internalNav = false;
          }
          if (!sameStack(committedStack, stack.stack.value)) {
            reconcilePending = true;
          }
          continue;
        }

        // 4. Stacks match: ensure current entry reflects `dirtyQuery` and `committedStack`.
        if (dirtyQuery !== undefined) {
          const currentClean = stripEditParam(router.currentRoute.value.query);
          if (!sameQuery(currentClean, dirtyQuery) || !sameStack(readHistoryStack(router, sessionId), committedStack)) {
            const targetQuery = { ...dirtyQuery };
            internalNav = true;
            try {
              await router.replace({
                query: targetQuery,
                hash: router.currentRoute.value.hash,
                force: true,
                state: buildHistoryState(committedStack, sessionId),
              });
            } finally {
              internalNav = false;
            }
          }
          if (committedStack.length === 0 && sameQuery(stripEditParam(router.currentRoute.value.query), dirtyQuery)) {
            dirtyQuery = undefined;
          }
        }
      }
    } finally {
      reconcileRunning = false;
    }
  }

  const stopAfterEach = router.afterEach((_to, _from, failure) => {
    const popDelta = pendingPopDelta;
    pendingPopDelta = undefined;
    if (disposed || failure) return;
    if (!active.value) {
      committedStack = [];
      dirtyQuery = undefined;
      stack.restoreFromHistory([]);
      return;
    }
    if (internalNav) return;

    const rawHistoryStack = readHistoryStack(router, sessionId);
    const validStack = rawHistoryStack.filter(id => stack.registeredIds.has(id));
    if (popDelta !== undefined && (popDelta < -committedStack.length || (popDelta > 0 && rawHistoryStack.length === 0))) {
      dirtyQuery = undefined;
    }
    committedStack = rawHistoryStack;
    stack.restoreFromHistory(validStack);
    if (validStack.length < rawHistoryStack.length) {
      pruneStaleForward = true;
      void scheduleReconcile();
    } else if (dirtyQuery !== undefined) {
      void scheduleReconcile();
    }
  });

  const stopStackWatch = watch(
    () => stack.stack.value,
    next => {
      if (disposed || !active.value) return;
      if (!sameStack(next, committedStack)) {
        void scheduleReconcile();
      }
    },
    { flush: 'sync' },
  );

  onScopeDispose(() => {
    disposed = true;
    if (workspace.viewerQueryFilter.value === queryFilter) {
      workspace.viewerQueryFilter.value = undefined;
    }
    stopStackWatch();
    stopAfterEach();
    stopHistoryListen();
  });

  return {
    navigateQuery(nextQuery: LocationQuery, navOptions?: { replace?: boolean }): Promise<unknown> {
      if (!active.value || disposed) return Promise.resolve();
      const inFullscreenFlow = committedStack.length > 0 || stack.stack.value.length > 0 || reconcileRunning || dirtyQuery !== undefined;
      if (!inFullscreenFlow) {
        if (sameQuery(nextQuery, stripEditParam(router.currentRoute.value.query))) return Promise.resolve();
        return navOptions?.replace ? router.replace({ query: nextQuery }) : router.push({ query: nextQuery });
      }
      dirtyQuery = { ...nextQuery };
      workspace.viewer.value = { ...nextQuery };
      return scheduleReconcile();
    },
  };
}

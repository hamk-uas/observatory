/**
 * Centralized LIFO stack for viewport-fullscreen viewer surfaces (such as full-screened `TimeSeriesChart` and
 * `LayerInfoPanel` views). Coordinates nested Escape/Back dismissal order across descendant components and lets
 * router-backed hosts (such as `@observatory/explorer`) mirror full-screen state in Session History.
 *
 * @module
 */
import { computed, inject, onScopeDispose, provide, ref, shallowRef, watch, type ComputedRef, type InjectionKey, type Ref, type WritableComputedRef } from 'vue';

/** Reactive LIFO coordinator of active viewport-fullscreen surfaces within one viewer instance. */
export interface FullscreenStack {
  /** Active fullscreen item identifiers, ordered from earliest (bottom) to most recent (topmost). */
  readonly stack: Readonly<Ref<readonly string[]>>;
  /** Currently mounted item identifiers eligible to enter or restore fullscreen. */
  readonly registeredIds: ReadonlySet<string>;
  /** Registers a mounted fullscreenable surface and returns its cleanup disposer. */
  register(id: string): () => void;
  /** Pushes (or raises) `id` to the top of the fullscreen stack. */
  enter(id: string): void;
  /** Removes `id` from the fullscreen stack. */
  exit(id: string): void;
  /** Toggles `id` in the fullscreen stack. */
  toggle(id: string): void;
  /** True when `id` is currently active in the fullscreen stack. */
  isActive(id: string): boolean;
  /** True when `id` is the topmost active item in the fullscreen stack. */
  isTop(id: string): boolean;
  /** Exits and returns the topmost fullscreen item, if any. */
  popTop(): string | undefined;
  /** Renames an item identifier in-place while preserving stack order (e.g. when a chart's lead layer ID changes). */
  rename(oldId: string, newId: string): void;
  /** Synchronizes the active stack with an external history entry, retaining only mounted items. */
  restoreFromHistory(ids: readonly string[]): void;
  /** Marks the stack disposed during viewer teardown so child unmounts do not emit spurious history pops. */
  dispose(): void;
}

function sameList(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((item, index) => item === b[index]);
}

/** Creates an isolated LIFO fullscreen stack for one viewer tree. */
export function createFullscreenStack(): FullscreenStack {
  const stack = shallowRef<readonly string[]>([]);
  const counts = new Map<string, number>();
  const registered = new Set<string>();
  let disposed = false;

  const setStack = (next: readonly string[]) => {
    if (!sameList(stack.value, next)) stack.value = Object.freeze([...next]);
  };

  return {
    stack,
    registeredIds: registered,
    register(id: string) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
      registered.add(id);
      let active = true;
      return () => {
        if (!active) return;
        active = false;
        const nextCount = (counts.get(id) ?? 1) - 1;
        if (nextCount > 0) {
          counts.set(id, nextCount);
          return;
        }
        counts.delete(id);
        registered.delete(id);
        if (!disposed && stack.value.includes(id)) {
          setStack(stack.value.filter(entry => entry !== id));
        }
      };
    },
    enter(id: string) {
      if (disposed || !id) return;
      if (stack.value.at(-1) === id) return;
      setStack([...stack.value.filter(entry => entry !== id), id]);
    },
    exit(id: string) {
      if (disposed || !stack.value.includes(id)) return;
      setStack(stack.value.filter(entry => entry !== id));
    },
    toggle(id: string) {
      if (stack.value.includes(id)) this.exit(id);
      else this.enter(id);
    },
    isActive(id: string) {
      return stack.value.includes(id);
    },
    isTop(id: string) {
      return stack.value.length > 0 && stack.value.at(-1) === id;
    },
    popTop() {
      if (disposed || !stack.value.length) return undefined;
      const top = stack.value.at(-1)!;
      setStack(stack.value.slice(0, -1));
      return top;
    },
    rename(oldId: string, newId: string) {
      if (disposed || !oldId || !newId || oldId === newId || !stack.value.includes(oldId)) return;
      const next: string[] = [];
      for (const entry of stack.value) {
        const mapped = entry === oldId ? newId : entry;
        if (!next.includes(mapped)) next.push(mapped);
      }
      setStack(next);
    },
    restoreFromHistory(ids: readonly string[]) {
      if (disposed) return;
      const next: string[] = [];
      for (const id of ids) {
        if (id && registered.has(id) && !next.includes(id)) next.push(id);
      }
      setStack(next);
    },
    dispose() {
      disposed = true;
    },
  };
}

/** Shared symbol so source and built `@observatory/map-viewer` imports agree on the provided stack. */
export const fullscreenStackKey: InjectionKey<FullscreenStack> =
  Symbol.for('@observatory/map-viewer/fullscreen-stack') as InjectionKey<FullscreenStack>;

/** Provides `stack` to descendant viewer components (`TimeSeriesChart`, `LayerInfoPanel`, etc.). */
export function provideFullscreenStack(stack: FullscreenStack): void {
  provide(fullscreenStackKey, stack);
}

/** Returns the ancestor `FullscreenStack` if one was provided. */
export function useFullscreenStack(): FullscreenStack | undefined {
  return inject(fullscreenStackKey, undefined);
}

/** Handle returned to a fullscreenable component by {@link useFullscreenItem}. */
export interface FullscreenItemHandle {
  readonly fullscreen: WritableComputedRef<boolean>;
  readonly isTop: ComputedRef<boolean>;
}

/**
 * Connects a component's fullscreen toggle to the enclosing {@link FullscreenStack}, falling back to local component
 * state when mounted standalone outside a viewer.
 */
export function useFullscreenItem(id: () => string): FullscreenItemHandle {
  const stack = useFullscreenStack();
  if (!stack) {
    const local = ref(false);
    const fullscreen = computed({
      get: () => local.value,
      set: (value: boolean) => { local.value = value; },
    });
    return { fullscreen, isTop: computed(() => local.value) };
  }

  let unregister: (() => void) | undefined;
  let currentId = '';
  watch(
    id,
    nextId => {
      if (nextId === currentId && unregister) return;
      const previousRelease = unregister;
      const previousId = currentId;
      currentId = nextId;
      unregister = nextId ? stack.register(nextId) : undefined;
      if (previousId && nextId && previousId !== nextId) {
        stack.rename(previousId, nextId);
      }
      previousRelease?.();
    },
    { immediate: true, flush: 'sync' },
  );
  onScopeDispose(() => {
    unregister?.();
    unregister = undefined;
  });

  const fullscreen = computed({
    get: () => stack.isActive(id()),
    set: (value: boolean) => {
      if (value) stack.enter(id());
      else stack.exit(id());
    },
  });
  const isTop = computed(() => stack.isTop(id()));
  return { fullscreen, isTop };
}

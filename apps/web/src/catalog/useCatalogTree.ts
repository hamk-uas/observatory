import { computed, markRaw, onScopeDispose, reactive, ref, shallowRef } from 'vue';
import { buildDataFrom, DataCatalogLike, type DataComponent } from '@observatory/data';
import { encodeNodePath, parseNodePath } from './node-path';

export interface BrowserNode {
  children: BrowserNode[];
  component?: DataComponent;
  error?: string;
  expanded: boolean;
  href: string;
  key: string;
  kind: 'root' | 'child' | 'item';
  label: string;
  load: () => Promise<void>;
  parent?: BrowserNode;
  state: 'idle' | 'loading' | 'ready' | 'error';
}

export interface BrowserSearchResult {
  node: BrowserNode;
  path: BrowserNode[];
}

interface TreeOptions {
  fetchRoot?: (href: string) => Promise<DataComponent>;
  onNavigate?: (query: string) => Promise<unknown>;
  prefetchLimit?: number;
  concurrency?: number;
}

export function componentTitle(component: DataComponent): string {
  const raw = component.stac.raw;
  const properties = raw.properties;
  const title = raw.title ?? (properties && typeof properties === 'object' ? Reflect.get(properties, 'title') : undefined);
  return typeof title === 'string' && title ? title : component.id || component.type;
}

export function getNodePath(node: BrowserNode): string[] {
  const ids: string[] = [];
  let current = node;
  while (current.parent) {
    if (!current.component?.id) return [];
    ids.unshift(current.component.id);
    current = current.parent;
  }
  return ids;
}

function getNodeChain(node: BrowserNode): BrowserNode[] {
  const path: BrowserNode[] = [];
  let current: BrowserNode | undefined = node;
  while (current) {
    path.unshift(current);
    current = current.parent;
  }
  return path;
}

/** Hrefs of the loaded documents above `node`, tree root first. */
export function getAncestorHrefs(node: BrowserNode): string[] {
  return getNodeChain(node).slice(0, -1).map(ancestor => ancestor.component?.href ?? ancestor.href);
}

function getDuplicateSiblingId(node: BrowserNode): string {
  const id = node.component?.id;
  if (!id || !node.parent) return '';
  return node.parent.children.some(sibling => sibling !== node && sibling.component?.id === id) ? id : '';
}

export function useCatalogTree(rootHref: string, options: TreeOptions = {}) {
  const rootNode = shallowRef<BrowserNode | null>(null);
  const selectedNode = shallowRef<BrowserNode | null>(null);
  const browserState = ref<'loading' | 'ready' | 'error'>('loading');
  const browserError = ref('');
  const pathWarning = ref('');
  const concurrency = Math.max(1, options.concurrency ?? 4);
  const prefetchLimit = Math.max(0, options.prefetchLimit ?? 12);
  let navigationGeneration = 0;
  let searchGeneration = 0;
  let rootGeneration = 0;
  let disposed = false;
  let activeLoads = 0;
  const queue: (() => void)[] = [];

  async function schedule<T>(loader: () => Promise<T>): Promise<T> {
    if (activeLoads >= concurrency) await new Promise<void>(resolve => queue.push(resolve));
    else activeLoads += 1;
    try {
      return await loader();
    } finally {
      const next = queue.shift();
      if (next) next();
      else activeLoads -= 1;
    }
  }

  function createNode(href: string, kind: BrowserNode['kind'], label: string, loader: () => Promise<DataComponent>, parent?: BrowserNode, index = 0): BrowserNode {
    let pending: Promise<void> | undefined;
    const node: BrowserNode = reactive({
      children: [], expanded: kind === 'root', href, key: parent ? `${parent.key}/${index}` : 'root',
      kind, label, parent, state: 'idle',
      load() {
        if (pending) return pending;
        if (node.state === 'ready') return Promise.resolve();
        node.state = 'loading';
        node.error = undefined;
        pending = schedule(loader).then(component => {
          node.component = markRaw(component);
          node.label = componentTitle(component);
          node.children = createChildren(component, node);
          node.state = 'ready';
        }).catch(error => {
          node.error = error instanceof Error ? error.message : String(error);
          node.state = 'error';
        }).finally(() => { pending = undefined; });
        return pending;
      },
    });
    return node;
  }

  function createChildren(component: DataComponent, parent: BrowserNode): BrowserNode[] {
    if (!(component instanceof DataCatalogLike)) return [];
    const links = [
      ...component.childNodes.map(link => ({ link, kind: 'child' as const })),
      ...component.itemNodes.map(link => ({ link, kind: 'item' as const })),
    ];
    return links.map(({ link, kind }, index) => createNode(link.href, kind,
      link.title ?? link.href.split('/').filter(Boolean).at(-1) ?? link.href, () => link.get(), parent, index));
  }

  function prefetch(node: BrowserNode) {
    if (disposed) return;
    for (const child of node.children.slice(0, prefetchLimit)) {
      if (child.state === 'idle') void child.load();
    }
  }

  async function hydrateChildren(node: BrowserNode, generation: number) {
    for (const child of node.children) {
      await child.load();
      if (generation !== navigationGeneration || disposed) return;
    }
  }

  async function selectPath(value: unknown) {
    const generation = ++navigationGeneration;
    const ids = parseNodePath(value);
    let current = rootNode.value;
    if (!current) return;
    pathWarning.value = '';
    selectedNode.value = current;
    for (const id of ids) {
      if (generation !== navigationGeneration || disposed) return;
      const matches: BrowserNode[] = [];
      for (const child of current.children) {
        await child.load();
        if (generation !== navigationGeneration || disposed) return;
        if (child.component?.id === id) matches.push(child);
      }
      if (matches.length > 1) {
        pathWarning.value = id;
        break;
      }
      const next = matches[0];
      if (!next) break;
      current.expanded = true;
      selectedNode.value = next;
      await next.load();
      if (generation !== navigationGeneration || disposed) return;
      current = next;
      if (current.state === 'error') break;
    }
    if (generation === navigationGeneration && !disposed) {
      current.expanded = true;
      if (ids.length) await hydrateChildren(current, generation);
      else prefetch(current);
    }
  }

  async function openNode(node: BrowserNode) {
    const generation = ++navigationGeneration;
    selectedNode.value = node;
    pathWarning.value = '';
    await node.load();
    if (generation !== navigationGeneration || disposed) return;
    pathWarning.value = getDuplicateSiblingId(node);
    if (node.component?.id) await options.onNavigate?.(encodeNodePath(getNodePath(node)));
    if (generation !== navigationGeneration || disposed) return;
    node.expanded = true;
    await hydrateChildren(node, generation);
  }

  async function search(predicate: (node: BrowserNode) => boolean, startNode: BrowserNode | null = rootNode.value, onProgress?: (visited: number) => void,
    scan?: { signal: AbortSignal; onError: (node: BrowserNode) => void }): Promise<BrowserSearchResult[]> {
    const generation = scan ? searchGeneration : ++searchGeneration;
    const cancelled = () => disposed || (scan ? scan.signal.aborted : generation !== searchGeneration);
    if (!startNode) return [];
    const results: BrowserSearchResult[] = [];
    const seen = new Set<string>();
    let visited = 0;
    const initialAncestors = new Set(
      getNodeChain(startNode)
        .slice(0, -1)
        .map(node => node.component?.href ?? node.href),
    );

    const queue: { ancestors: Set<string>; node: BrowserNode }[] = [{ ancestors: initialAncestors, node: startNode }];
    for (let index = 0; index < queue.length; index += 1) {
      if (cancelled()) break;
      const entry = queue[index]!;
      const href = entry.node.component?.href ?? entry.node.href;
      if (entry.ancestors.has(href) || (scan && seen.has(href))) continue;
      seen.add(href);
      await entry.node.load();
      if (cancelled()) continue;
      onProgress?.(++visited);
      if (entry.node.state !== 'ready' || !entry.node.component) {
        scan?.onError(entry.node);
        continue;
      }
      const resolvedHref = entry.node.component.href;
      if (entry.ancestors.has(resolvedHref) || (scan && resolvedHref !== href && seen.has(resolvedHref))) continue;
      seen.add(resolvedHref);
      const nextAncestors = new Set(entry.ancestors);
      nextAncestors.add(entry.node.component.href);
      if (predicate(entry.node)) results.push({ node: entry.node, path: getNodeChain(entry.node) });
      for (const child of entry.node.children) queue.push({ ancestors: nextAncestors, node: child });
    }

    return !cancelled() ? results : [];
  }

  /** Abandons a running `search`; its promise resolves with an empty result. */
  function cancelSearch() {
    ++searchGeneration;
  }

  async function loadRoot(value?: unknown) {
    const generation = ++rootGeneration;
    ++navigationGeneration;
    browserState.value = 'loading';
    browserError.value = '';
    const root = createNode(rootHref, 'root', rootHref, () => (options.fetchRoot ?? buildDataFrom)(rootHref));
    await root.load();
    if (generation !== rootGeneration || disposed) return;
    if (root.state === 'error') {
      browserState.value = 'error';
      browserError.value = root.error ?? '';
      return;
    }
    rootNode.value = root;
    selectedNode.value = root;
    browserState.value = 'ready';
    await selectPath(value);
  }

  async function toggleExpanded(node: BrowserNode) {
    node.expanded = !node.expanded;
    if (!node.expanded) return;
    const generation = navigationGeneration;
    await node.load();
    if (generation !== navigationGeneration || disposed) return;
    await hydrateChildren(node, generation);
  }

  const treeRows = computed(() => {
    const rows: { depth: number; node: BrowserNode }[] = [];
    function visit(node: BrowserNode, depth: number) {
      rows.push({ node, depth });
      if (node.expanded) for (const child of node.children) visit(child, depth + 1);
    }
    if (rootNode.value) visit(rootNode.value, 0);
    return rows;
  });

  onScopeDispose(() => { disposed = true; ++navigationGeneration; ++searchGeneration; ++rootGeneration; });
  return { rootNode, selectedNode, selectedNodeKey: computed(() => selectedNode.value?.key ?? ''),
    selectedComponent: computed(() => selectedNode.value?.component ?? null), browserState, browserError, pathWarning,
    treeRows, loadRoot, openNode, search, cancelSearch, selectPath, toggleExpanded };
}
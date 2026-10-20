import { computed, markRaw, onScopeDispose, reactive, ref, shallowRef } from 'vue';
import { buildDataFrom, DataCatalogLike, DataCollection, type DataComponent, type DataContext, type DataItemNode } from '@observatory/data';
import { encodeNodePath, hrefNamesId, parseNodePath } from './node-path';

/** The tree's root: a STAC document URL, or a key naming the root (for example the registered catalogs) with its loader. */
export type CatalogTreeRoot = string | { href: string; load: () => Promise<DataComponent> };

export interface BrowserNode {
  /** True for items listed by a collection's STAC API `items` endpoint rather than linked as `item` documents. */
  api?: boolean;
  children: BrowserNode[];
  component?: DataComponent;
  error?: string;
  expanded: boolean;
  href: string;
  key: string;
  kind: 'root' | 'child' | 'item';
  label: string;
  load: () => Promise<void>;
  /** Paging state of a collection's STAC API items; `next` is absent once every page is loaded. */
  more?: { error?: string; matched?: number; next?: string; state: 'idle' | 'loading' | 'error' };
  parent?: BrowserNode;
  /** ID of the node in catalog paths instead of its component's `id` (a registered catalog's key). */
  pathId?: string;
  state: 'idle' | 'loading' | 'ready' | 'error';
}

export interface BrowserSearchResult {
  node: BrowserNode;
  path: BrowserNode[];
}

interface TreeOptions {
  /** Data context a root given by URL loads with (its children follow it); defaultDataContext by default. */
  context?: DataContext;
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
    const id = current.pathId ?? current.component?.id;
    if (!id) return [];
    ids.unshift(id);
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

/** `root` is read on every {@link loadRoot}, so a getter lets the tree follow a changing root (registrations). */
export function useCatalogTree(root: CatalogTreeRoot | (() => CatalogTreeRoot), options: TreeOptions = {}) {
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

  function createNode(href: string, kind: BrowserNode['kind'], label: string, loader: () => Promise<DataComponent>, parent?: BrowserNode, index = 0, api = false, pathId?: string): BrowserNode {
    let pending: Promise<void> | undefined;
    const node: BrowserNode = reactive({
      api, children: [], expanded: kind === 'root', href, key: parent ? `${parent.key}/${index}` : 'root',
      kind, label, parent, state: 'idle', ...(pathId ? { pathId } : {}),
      load() {
        if (pending) return pending;
        if (node.state === 'ready') return Promise.resolve();
        node.state = 'loading';
        node.error = undefined;
        pending = schedule(loader).then(async component => {
          node.component = markRaw(component);
          node.label = componentTitle(component);
          node.children = createChildren(component, node);
          if (component instanceof DataCollection && component.itemsHref) node.more = { next: component.itemsHref, state: 'idle' };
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

  function appendApiItem(parent: BrowserNode, item: DataItemNode): BrowserNode {
    const child = createNode(item.href, 'item', item.title ?? item.href, () => item.get(), parent, parent.children.length, true);
    parent.children.push(child);
    return child;
  }

  /** Appends the next page of a collection's STAC API items; failures stay on `node.more` and leave the node usable. */
  async function loadMore(node: BrowserNode) {
    const collection = node.component;
    const more = node.more;
    if (!(collection instanceof DataCollection) || !more?.next || more.state === 'loading') return;
    more.state = 'loading';
    more.error = undefined;
    try {
      const page = await schedule(() => collection.loadItemsPage(more.next));
      if (disposed) return;
      const known = new Set(node.children.filter(child => child.api).map(child => child.href));
      for (const item of page.nodes) if (!known.has(item.href)) appendApiItem(node, item);
      more.next = page.next;
      more.matched = page.matched;
      more.state = 'idle';
    } catch (error) {
      more.error = error instanceof Error ? error.message : String(error);
      more.state = 'error';
    }
  }

  function createChildren(component: DataComponent, parent: BrowserNode): BrowserNode[] {
    if (!(component instanceof DataCatalogLike)) return [];
    const links = [
      ...component.childNodes.map(link => ({ link, kind: 'child' as const })),
      ...component.itemNodes.map(link => ({ link, kind: 'item' as const })),
    ];
    return links.map(({ link, kind }, index) => createNode(link.href, kind,
      link.title ?? link.href.split('/').filter(Boolean).at(-1) ?? link.href, () => link.get(), parent, index, false, 'pathId' in link ? link.pathId : undefined));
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

  const itemsRequested = new WeakSet<BrowserNode>();

  /** Loads the first page of a collection's STAC API items once; later pages come from `loadMore`. */
  async function loadFirstItems(node: BrowserNode) {
    if (!node.more || itemsRequested.has(node)) return;
    itemsRequested.add(node);
    await loadMore(node);
  }

  /** The child whose document URL names `id`, so most path steps fetch one document instead of every sibling. */
  function hintedChild(parent: BrowserNode, id: string): BrowserNode | undefined {
    return parent.children.find(child => !child.pathId && hrefNamesId(child.href, id));
  }

  /** Walks the path without selecting intermediate nodes, then selects the deepest resolved node once. */
  async function selectPath(value: unknown) {
    const generation = ++navigationGeneration;
    const ids = parseNodePath(value);
    const root = rootNode.value;
    if (!root) return;
    const cancelled = () => generation !== navigationGeneration || disposed;
    let current = root;
    let warning = '';
    for (const id of ids) {
      if (cancelled()) return;
      const matches: BrowserNode[] = [];
      const keyed = current.children.find(child => child.pathId === id);
      if (keyed) matches.push(keyed);
      const hinted = keyed ? undefined : hintedChild(current, id);
      if (hinted) {
        await hinted.load();
        if (cancelled()) return;
        if (hinted.component?.id === id) matches.push(hinted);
      }
      if (!matches.length) {
        for (const child of current.children.filter(child => !child.pathId)) {
          await child.load();
          if (cancelled()) return;
          if (child.component?.id === id) matches.push(child);
        }
      }
      if (!matches.length && current.component instanceof DataCollection) {
        const item = await current.component.findApiItem(id).catch(() => undefined);
        if (cancelled()) return;
        if (item) matches.push(appendApiItem(current, item));
      }
      if (matches.length > 1) {
        warning = id;
        break;
      }
      const next = matches[0];
      if (!next) break;
      await next.load();
      if (cancelled()) return;
      current = next;
      if (current.state === 'error') break;
    }
    pathWarning.value = warning;
    for (let ancestor: BrowserNode | undefined = current; ancestor; ancestor = ancestor.parent) ancestor.expanded = true;
    selectedNode.value = current;
    if (!ids.length) {
      prefetch(current);
      return;
    }
    void (async () => {
      await loadFirstItems(current);
      if (!cancelled()) await hydrateChildren(current, generation);
    })();
  }

  async function openNode(node: BrowserNode) {
    const generation = ++navigationGeneration;
    selectedNode.value = node;
    pathWarning.value = '';
    await node.load();
    if (generation !== navigationGeneration || disposed) return;
    pathWarning.value = getDuplicateSiblingId(node);
    if (node.pathId ?? node.component?.id) await options.onNavigate?.(encodeNodePath(getNodePath(node)));
    if (generation !== navigationGeneration || disposed) return;
    node.expanded = true;
    await loadFirstItems(node);
    if (generation !== navigationGeneration || disposed) return;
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
      // Each document is visited once, through its breadth-first (shortest) path; shared subcatalogs are not crawled again.
      if (entry.ancestors.has(href) || seen.has(href)) continue;
      seen.add(href);
      await entry.node.load();
      if (cancelled()) continue;
      onProgress?.(++visited);
      if (entry.node.state !== 'ready' || !entry.node.component) {
        scan?.onError(entry.node);
        continue;
      }
      const resolvedHref = entry.node.component.href;
      if (entry.ancestors.has(resolvedHref) || (resolvedHref !== href && seen.has(resolvedHref))) continue;
      seen.add(resolvedHref);
      const nextAncestors = new Set(entry.ancestors);
      nextAncestors.add(entry.node.component.href);
      if (predicate(entry.node)) results.push({ node: entry.node, path: getNodeChain(entry.node) });
      if (!scan) await loadFirstItems(entry.node);
      if (cancelled()) continue;
      for (const child of entry.node.children) {
        if (!(scan && child.api)) queue.push({ ancestors: nextAncestors, node: child });
      }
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
    const current = typeof root === 'function' ? root() : root;
    const rootHref = typeof current === 'string' ? current : current.href;
    const node = createNode(rootHref, 'root', rootHref, typeof current === 'string' ? () => options.fetchRoot ? options.fetchRoot(rootHref) : buildDataFrom(rootHref, { context: options.context }) : current.load);
    await node.load();
    if (generation !== rootGeneration || disposed) return;
    if (node.state === 'error') {
      browserState.value = 'error';
      browserError.value = node.error ?? '';
      return;
    }
    rootNode.value = node;
    const ids = parseNodePath(value);
    if (!ids.length) {
      selectedNode.value = node;
      browserState.value = 'ready';
    }
    await selectPath(value);
    if (generation === rootGeneration && !disposed) browserState.value = 'ready';
  }

  async function toggleExpanded(node: BrowserNode) {
    node.expanded = !node.expanded;
    if (!node.expanded) return;
    const generation = navigationGeneration;
    await node.load();
    if (generation !== navigationGeneration || disposed) return;
    await loadFirstItems(node);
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
    treeRows, loadRoot, loadMore, openNode, search, cancelSearch, selectPath, toggleExpanded };
}
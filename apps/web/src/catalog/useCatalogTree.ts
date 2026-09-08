import { computed, markRaw, onScopeDispose, reactive, ref, shallowRef } from 'vue';
import { buildDataFrom, DataCatalogLike, type DataComponent } from '@observatory/data';
import { encodeNodePath, parseNodePath, type LinkSegment } from './node-path';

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

export function getNodePath(node: BrowserNode): LinkSegment[] {
  const segments: LinkSegment[] = [];
  let current = node;
  while (current.parent) {
    const siblings = current.parent.children.filter(child => child.href === current.href);
    segments.unshift({ href: current.href, occurrence: siblings.indexOf(current) });
    current = current.parent;
  }
  return segments;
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

export function useCatalogTree(rootHref: string, options: TreeOptions = {}) {
  const rootNode = shallowRef<BrowserNode | null>(null);
  const selectedNode = shallowRef<BrowserNode | null>(null);
  const browserState = ref<'loading' | 'ready' | 'error'>('loading');
  const browserError = ref('');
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

  async function selectPath(value: unknown) {
    const generation = ++navigationGeneration;
    const path = parseNodePath(value);
    let current = rootNode.value;
    if (!current) return;
    selectedNode.value = current;
    const segments = path.kind === 'links' ? path.segments : path.ids;
    for (const segment of segments) {
      if (generation !== navigationGeneration || disposed) return;
      let next: BrowserNode | undefined;
      if (typeof segment === 'string') {
        for (const child of current.children) {
          await child.load();
          if (generation !== navigationGeneration || disposed) return;
          if (child.component?.id === segment) { next = child; break; }
        }
      } else {
        next = current.children.filter(child => child.href === segment.href)[segment.occurrence];
      }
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
      prefetch(current);
    }
  }

  async function openNode(node: BrowserNode) {
    const generation = ++navigationGeneration;
    selectedNode.value = node;
    await options.onNavigate?.(encodeNodePath(getNodePath(node)));
    await node.load();
    if (generation !== navigationGeneration || disposed) return;
    node.expanded = true;
    prefetch(node);
  }

  async function search(predicate: (node: BrowserNode) => boolean, startNode: BrowserNode | null = rootNode.value): Promise<BrowserSearchResult[]> {
    const generation = ++searchGeneration;
    if (!startNode) return [];
    const results: BrowserSearchResult[] = [];
    const initialAncestors = new Set(
      getNodeChain(startNode)
        .slice(0, -1)
        .map(node => node.component?.href ?? node.href),
    );

    const queue: { ancestors: Set<string>; node: BrowserNode }[] = [{ ancestors: initialAncestors, node: startNode }];
    for (let index = 0; index < queue.length; index += 1) {
      if (generation !== searchGeneration || disposed) break;
      const entry = queue[index]!;
      const href = entry.node.component?.href ?? entry.node.href;
      if (entry.ancestors.has(href)) continue;
      await entry.node.load();
      if (generation !== searchGeneration || disposed || entry.node.state !== 'ready' || !entry.node.component) continue;
      const nextAncestors = new Set(entry.ancestors);
      nextAncestors.add(entry.node.component.href);
      if (predicate(entry.node)) results.push({ node: entry.node, path: getNodeChain(entry.node) });
      for (const child of entry.node.children) queue.push({ ancestors: nextAncestors, node: child });
    }

    return generation === searchGeneration && !disposed ? results : [];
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

  function toggleExpanded(node: BrowserNode) {
    node.expanded = !node.expanded;
    if (node.expanded) prefetch(node);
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
    selectedComponent: computed(() => selectedNode.value?.component ?? null), browserState, browserError,
    treeRows, loadRoot, openNode, search, selectPath, toggleExpanded };
}
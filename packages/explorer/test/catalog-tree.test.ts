import { effectScope } from 'vue';
import { describe, expect, it, vi } from 'vitest';
import { DataCatalog, STACCatalog } from '@observatory/data';
import { encodeNodePath, parseNodePath } from '../src/catalog/node-path';
import { getNodePath, useCatalogTree } from '../src/catalog/useCatalogTree';

function catalog(id: string, links: { href: string; rel: string }[] = []) {
  return new DataCatalog(new STACCatalog({ id, sourceHref: `https://example.com/${id}.json`, links }));
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}

describe('catalog navigation', () => {
  it('scans unique URLs, reports failures and remains independent of text-search cancellation', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './leaf.json', rel: 'child' }, { href: './leaf.json', rel: 'child' }, { href: './failed.json', rel: 'child' }]);
      const leaf = deferred<DataCatalog>();
      root.childNodes[0]!.get = () => leaf.promise;
      root.childNodes[1]!.get = async () => { throw new Error('duplicate fetched'); };
      root.childNodes[2]!.get = async () => { throw new Error('unavailable'); };
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const controller = new AbortController();
      const errors: string[] = [];
      const progress: number[] = [];
      const scan = tree.search(() => true, tree.rootNode.value, count => progress.push(count), { signal: controller.signal, onError: node => errors.push(node.error!) });
      tree.cancelSearch();
      leaf.resolve(catalog('leaf'));
      expect((await scan).map(result => result.node.component?.id)).toEqual(['root', 'leaf']);
      expect(errors).toEqual(['unavailable']);
      expect(progress).toEqual([1, 2, 3]);
      controller.abort();
      expect(await tree.search(() => true, tree.rootNode.value, undefined, { signal: controller.signal, onError: () => {} })).toEqual([]);
    } finally { scope.stop(); }
  });

  it('allows failed node loads to be retried', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './retry.json', rel: 'child' }]);
      let attempts = 0;
      root.childNodes[0]!.get = async () => {
        if (++attempts === 1) throw new Error('temporary failure');
        return catalog('retry');
      };
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const node = tree.rootNode.value!.children[0]!;
      await tree.openNode(node);
      expect(node.state).toBe('error');
      await tree.openNode(node);
      expect(node.state).toBe('ready');
      expect(attempts).toBe(2);
    } finally { scope.stop(); }
  });

  it('does not select a root whose load completes after disposal', async () => {
    const scope = effectScope();
    const pending = deferred<DataCatalog>();
    const tree = scope.run(() => useCatalogTree('https://example.com/root.json', { fetchRoot: () => pending.promise }))!;
    const load = tree.loadRoot();
    scope.stop();
    pending.resolve(catalog('root'));
    await load;
    expect(tree.selectedNode.value).toBeNull();
  });
  it('round-trips ID paths', () => {
    const ids = ['group', 'item/name'];
    expect(encodeNodePath(ids)).toBe('group.item%2Fname');
    expect(encodeNodePath(['group.name', 'item'])).toBe('group%2Ename.item');
    expect(parseNodePath(encodeNodePath(['group.name', 'item']))).toEqual(['group.name', 'item']);
    expect(parseNodePath(encodeNodePath(ids))).toEqual(ids);
    expect(parseNodePath('')).toEqual([]);
  });

  it('writes loaded node IDs as the navigation path', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './child.json', rel: 'child' }]);
      root.childNodes[0]!.get = async () => catalog('child/id');
      let navigationPath = '';
      const tree = scope.run(() => useCatalogTree(root.href, {
        fetchRoot: async () => root,
        onNavigate: async path => { navigationPath = path; },
        prefetchLimit: 0,
      }))!;
      await tree.loadRoot();
      await tree.openNode(tree.rootNode.value!.children[0]!);
      expect(navigationPath).toBe('child%2Fid');
    } finally { scope.stop(); }
  });

  it('hydrates child titles and counts after opening a catalog node', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './branch.json', rel: 'child' }]);
      const branch = catalog('branch', [{ href: './leaf.json', rel: 'child' }]);
      const leaf = catalog('leaf');
      root.childNodes[0]!.get = async () => branch;
      branch.childNodes[0]!.get = async () => leaf;
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const branchNode = tree.rootNode.value!.children[0]!;
      await tree.openNode(branchNode);
      const leafNode = branchNode.children[0]!;
      expect(branchNode.label).toBe('branch');
      expect(branchNode.children).toHaveLength(1);
      expect(leafNode.label).toBe('leaf');
      expect(leafNode.children).toHaveLength(0);
    } finally { scope.stop(); }
  });

  it('hydrates children after resolving a multi-segment bookmark', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './group.json', rel: 'child' }]);
      const group = catalog('group', [{ href: './target.json', rel: 'child' }]);
      const target = catalog('target', [{ href: './leaf.json', rel: 'child' }]);
      const leaf = catalog('leaf');
      root.childNodes[0]!.get = async () => group;
      group.childNodes[0]!.get = async () => target;
      target.childNodes[0]!.get = async () => leaf;
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot('group.target');
      const targetNode = tree.rootNode.value!.children[0]!.children[0]!;
      expect(tree.selectedNode.value).toBe(targetNode);
      expect(targetNode.children).toHaveLength(1);
      await vi.waitFor(() => expect(targetNode.children[0]!.label).toBe('leaf'));
    } finally { scope.stop(); }
  });

  it('hydrates child titles and counts when expanding a catalog node', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './branch.json', rel: 'child' }]);
      const branch = catalog('branch', [{ href: './leaf.json', rel: 'child' }]);
      const leaf = catalog('leaf');
      root.childNodes[0]!.get = async () => branch;
      branch.childNodes[0]!.get = async () => leaf;
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const branchNode = tree.rootNode.value!.children[0]!;
      await tree.toggleExpanded(branchNode);
      expect(branchNode.expanded).toBe(true);
      expect(branchNode.label).toBe('branch');
      expect(branchNode.children).toHaveLength(1);
      expect(branchNode.children[0]!.label).toBe('leaf');
    } finally { scope.stop(); }
  });

  it('shares pending loads, reports ambiguous IDs, and ignores stale navigation', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './first.json', rel: 'child' }, { href: './second.json', rel: 'child' }]);
      const slow = deferred<DataCatalog>();
      root.childNodes[0]!.get = () => slow.promise;
      root.childNodes[1]!.get = async () => catalog('slow');
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const [first, second] = tree.rootNode.value!.children;
      expect(first!.key).not.toBe(second!.key);
      const pending = first!.load();
      expect(first!.load()).toBe(pending);
      const staleNavigation = tree.selectPath('slow');
      const activeNavigation = tree.selectPath('slow');
      slow.resolve(catalog('slow'));
      await staleNavigation;
      await activeNavigation;
      await pending;
      expect(first!.state).toBe('ready');
      expect(tree.selectedNode.value).toBe(tree.rootNode.value);
      expect(tree.pathWarning.value).toBe('slow');
    } finally { scope.stop(); }
  });

  it('bounds background prefetch and leaves the rest lazy', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', Array.from({ length: 20 }, (_, index) => ({ href: `./${index}.json`, rel: 'child' })));
      const release = deferred<DataCatalog>();
      let calls = 0;
      for (const child of root.childNodes) child.get = () => { calls += 1; return release.promise; };
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, concurrency: 2, prefetchLimit: 3 }))!;
      await tree.loadRoot();
      expect(tree.browserState.value).toBe('ready');
      expect(calls).toBe(2);
      expect(tree.rootNode.value!.children[3]!.state).toBe('idle');
      release.resolve(catalog('child'));
      await Promise.all(tree.rootNode.value!.children.slice(0, 3).map(child => child.load()));
      expect(calls).toBe(3);
    } finally { scope.stop(); }
  });

  it('searches the whole catalog recursively and skips circular references', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './branch.json', rel: 'child' }, { href: './other.json', rel: 'child' }]);
      const branch = catalog('branch', [{ href: './leaf.json', rel: 'child' }, { href: './root.json', rel: 'child' }]);
      const leaf = catalog('leaf');
      const other = catalog('other');
      root.childNodes[0]!.get = async () => branch;
      root.childNodes[1]!.get = async () => other;
      branch.childNodes[0]!.get = async () => leaf;
      branch.childNodes[1]!.get = async () => root;
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const results = await tree.search(node => node.component?.id === 'leaf');
      expect(results).toHaveLength(1);
      expect(results[0]!.node.component?.id).toBe('leaf');
      expect(results[0]!.path.map(node => node.component?.id ?? node.label)).toEqual(['root', 'branch', 'leaf']);

      const branchResults = await tree.search(node => node.component?.id === 'other', tree.rootNode.value!.children[0]!);
      expect(branchResults).toEqual([]);
    } finally { scope.stop(); }
  });

  it('searches breadth-first so siblings are visited before deeper descendants', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './branch-a.json', rel: 'child' }, { href: './branch-b.json', rel: 'child' }]);
      const branchA = catalog('branch-a', [{ href: './leaf-a.json', rel: 'child' }]);
      const branchB = catalog('branch-b', [{ href: './leaf-b.json', rel: 'child' }]);
      const leafA = catalog('leaf-a');
      const leafB = catalog('leaf-b');
      root.childNodes[0]!.get = async () => branchA;
      root.childNodes[1]!.get = async () => branchB;
      branchA.childNodes[0]!.get = async () => leafA;
      branchB.childNodes[0]!.get = async () => leafB;
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();

      const results = await tree.search(node => node.component?.id !== 'root');

      expect(results.map(result => result.node.component?.id)).toEqual(['branch-a', 'branch-b', 'leaf-a', 'leaf-b']);
    } finally { scope.stop(); }
  });

  it('visits a subcatalog shared by several parents once in a text search', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './branch-a.json', rel: 'child' }, { href: './branch-b.json', rel: 'child' }]);
      const branchA = catalog('branch-a', [{ href: './shared.json', rel: 'child' }]);
      const branchB = catalog('branch-b', [{ href: './shared.json', rel: 'child' }]);
      const shared = catalog('shared', [{ href: './leaf.json', rel: 'child' }]);
      const loads = vi.fn(async () => catalog('leaf'));
      root.childNodes[0]!.get = async () => branchA;
      root.childNodes[1]!.get = async () => branchB;
      branchA.childNodes[0]!.get = async () => shared;
      branchB.childNodes[0]!.get = async () => { throw new Error('shared subcatalog fetched twice'); };
      shared.childNodes[0]!.get = loads;
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();

      const results = await tree.search(node => ['shared', 'leaf'].includes(node.component?.id ?? ''));

      expect(results.map(result => result.path.map(node => node.component?.id))).toEqual([['root', 'branch-a', 'shared'], ['root', 'branch-a', 'shared', 'leaf']]);
      expect(loads).toHaveBeenCalledOnce();
    } finally { scope.stop(); }
  });
});
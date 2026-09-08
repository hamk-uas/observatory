import { effectScope } from 'vue';
import { describe, expect, it } from 'vitest';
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
  it('round-trips unusual URLs and duplicate occurrences, and reads old bookmarks', () => {
    const segments = [{ href: 'https://example.com/group/item%2Fname.json?a=1&b=2#part', occurrence: 1 }];
    expect(parseNodePath(encodeNodePath(segments))).toEqual({ kind: 'links', segments });
    expect(parseNodePath('group/item%2Fname')).toEqual({ kind: 'ids', ids: ['group', 'item/name'] });
    expect(parseNodePath('[invalid')).toEqual({ kind: 'links', segments: [] });
  });

  it('shares pending loads, distinguishes occurrences, and ignores stale navigation', async () => {
    const scope = effectScope();
    try {
      const root = catalog('root', [{ href: './shared.json', rel: 'child' }, { href: './shared.json', rel: 'child' }]);
      const slow = deferred<DataCatalog>();
      root.childNodes[0]!.get = () => slow.promise;
      root.childNodes[1]!.get = async () => catalog('fast');
      const tree = scope.run(() => useCatalogTree(root.href, { fetchRoot: async () => root, prefetchLimit: 0 }))!;
      await tree.loadRoot();
      const [first, second] = tree.rootNode.value!.children;
      expect(first!.key).not.toBe(second!.key);
      expect(getNodePath(second!)[0]!.occurrence).toBe(1);
      const pending = first!.load();
      expect(first!.load()).toBe(pending);
      const staleNavigation = tree.selectPath(encodeNodePath(getNodePath(first!)));
      await tree.selectPath(encodeNodePath(getNodePath(second!)));
      slow.resolve(catalog('slow'));
      await staleNavigation;
      await pending;
      expect(first!.state).toBe('ready');
      expect(tree.selectedNode.value).toBe(second);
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
});
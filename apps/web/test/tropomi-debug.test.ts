import { effectScope } from 'vue';
import { expect, it } from 'vitest';
import { DataCollection, DataFeature, STACCollection, STACFeature } from '@observatory/data';
import { loadTropomiAssetDatetimes, useTropomiDebug } from '../src/debug/useTropomiDebug';

it('loads only yearly items and uses inherited asset datetimes', async () => {
  const collection = new DataCollection(new STACCollection({ sourceHref: 'https://example.com/collection.json', links: [
    { rel: 'item', href: './ch4-2020/ch4-2020.json' }, { rel: 'item', href: './monthly.json' },
  ] }));
  collection.itemNodes[0]!.get = async () => new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json',
    properties: { datetime: '2020-01-01T00:00:00Z' }, assets: { data: { href: './data.nc', roles: ['data'] } } }));
  collection.itemNodes[1]!.get = async () => { throw new Error('must remain lazy'); };
  const entries = await loadTropomiAssetDatetimes(async () => collection);
  expect(entries).toHaveLength(1);
  expect(entries[0]!.assetDatetime).toBe('2020-01-01T00:00:00Z');
});

it('shares the debug load across panels and supports retry', async () => {
  const scope = effectScope();
  try {
    let attempts = 0;
    const debug = scope.run(() => useTropomiDebug(async () => {
      if (++attempts === 1) throw new Error('temporary');
      return [];
    }))!;
    const first = debug.load();
    expect(debug.load()).toBe(first);
    await first;
    expect(debug.state.status).toBe('error');
    await debug.load();
    await debug.load();
    expect(attempts).toBe(2);
    expect(debug.state.status).toBe('ready');
  } finally { scope.stop(); }
});
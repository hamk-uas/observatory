import { onScopeDispose, reactive } from 'vue';
import { buildDataFrom, DataCollection } from '@observatory/data';

export interface DebugAssetDatetimeEntry {
  assetDatetime: string;
  assetHref: string;
  assetKey: string;
  itemHref: string;
  itemLabel: string;
}

export interface TropomiDebugState {
  entries: DebugAssetDatetimeEntry[];
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string;
}

const collectionHref = 'https://lake.fmi.fi/hiket-stac/fmi/tropomi_stac/tropomi-l3-ch4/collection.json';

export async function loadTropomiAssetDatetimes(load = buildDataFrom): Promise<DebugAssetDatetimeEntry[]> {
  const collection = await load(collectionHref);
  if (!(collection instanceof DataCollection)) throw new Error(`Expected a data Collection at ${collectionHref}`);
  const entries: DebugAssetDatetimeEntry[] = [];
  for (const item of collection.itemNodes) {
    const match = new URL(item.href).pathname.match(/\/ch4-\d{4}\/ch4-\d{4}\.json$/);
    if (!match) continue;
    const feature = await item.get();
    for (const asset of feature.dataAssets) {
      const datetime = asset.properties.datetime;
      if (typeof datetime !== 'string' || !datetime) continue;
      entries.push({ assetDatetime: datetime, assetHref: asset.href, assetKey: asset.key,
        itemHref: item.href, itemLabel: match[0].slice(1) });
    }
  }
  return entries.sort((left, right) => left.assetDatetime.localeCompare(right.assetDatetime)
    || left.itemLabel.localeCompare(right.itemLabel) || left.assetKey.localeCompare(right.assetKey));
}

export function useTropomiDebug(loader = loadTropomiAssetDatetimes) {
  const state = reactive<TropomiDebugState>({ entries: [], status: 'idle', error: '' });
  let pending: Promise<void> | undefined;
  let disposed = false;
  function load(): Promise<void> {
    if (pending) return pending;
    if (disposed || state.status === 'ready') return Promise.resolve();
    state.status = 'loading';
    state.error = '';
    pending = loader().then(entries => {
      if (!disposed) { state.entries = entries; state.status = 'ready'; }
    }).catch(error => {
      if (!disposed) { state.error = error instanceof Error ? error.message : String(error); state.status = 'error'; }
    }).finally(() => { pending = undefined; });
    return pending;
  }
  onScopeDispose(() => { disposed = true; });
  return { state, load };
}
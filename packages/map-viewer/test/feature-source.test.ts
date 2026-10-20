import { afterEach, expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { createFeatureSource } from '../src/viewer/feature-source';

afterEach(() => vi.unstubAllGlobals());

const href = 'https://example.org/item.json';
const item = { type: 'Feature', stac_version: '1.1.0', id: 'item', geometry: null, properties: { datetime: '2020-01-01T00:00:00Z' }, links: [], assets: {} };

it('keeps a shared feature until its last holder forgets it', async () => {
  const fetch = vi.fn(async () => { throw new TypeError('offline'); });
  vi.stubGlobal('fetch', fetch);
  const source = createFeatureSource();
  const feature = new DataFeature(new STACFeature({ ...item, sourceHref: href }));
  source.rememberFeature(feature);
  source.retainFeature(href);
  source.retainFeature(href);
  source.forgetFeature(href);
  expect(await source.loadViewerFeature(href)).toBe(feature);
  source.forgetFeature(href);
  await expect(source.loadViewerFeature(href)).rejects.toThrow();
  expect(fetch).toHaveBeenCalled();
});

it('does not resurrect a feature forgotten while it was loading', async () => {
  let respond!: (response: Response) => void;
  const fetch = vi.fn(() => new Promise<Response>(resolve => { respond = resolve; }));
  vi.stubGlobal('fetch', fetch);
  const source = createFeatureSource();
  const loading = source.loadViewerFeature(href);
  await vi.waitFor(() => expect(fetch).toHaveBeenCalledOnce());
  source.forgetFeature(href);
  respond(new Response(JSON.stringify(item), { headers: { 'content-type': 'application/json' } }));
  expect((await loading).href).toBe(href);
  fetch.mockImplementation(async () => { throw new TypeError('offline'); });
  await expect(source.loadViewerFeature(href)).rejects.toThrow();
});

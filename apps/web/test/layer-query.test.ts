import { afterEach, expect, it, vi } from 'vitest';
import { buildDataFrom } from '@observatory/data';
import { createFeaturePathResolver } from '../src/viewer/resolve-feature-path';
import { featureViewerQuery, nextViewerAlias, parseLayerQuery, serializeLayerQuery } from '../src/viewer/layer-query';

afterEach(() => vi.unstubAllGlobals());

it('resolves IDs through links instead of filenames, retaining inherited properties', async () => {
  const documents: Record<string, unknown> = {
    'root.json': { stac_version: '1.1.0', type: 'Catalog', id: 'not-in-path', description: 'Root', links: [{ rel: 'child', href: 'different-file.json' }] },
    'different-file.json': { stac_version: '1.1.0', type: 'Collection', id: 'observations', description: 'Stations', license: 'proprietary',
      extent: { spatial: { bbox: [[24, 61, 24, 61]] }, temporal: { interval: [[null, null]] } },
      'table:columns': [{ name: 'NEE', unit: 'mol' }], links: [{ rel: 'item', href: 'item-file.json' }] },
    'item-file.json': { stac_version: '1.1.0', type: 'Feature', id: 'station', properties: { datetime: '2020-01-01T00:00:00Z' },
      geometry: { type: 'Point', coordinates: [24, 61] }, bbox: [24, 61, 24, 61], links: [], assets: {} },
  };
  const fetcher = vi.fn(async (href: string) => new Response(JSON.stringify(documents[href.split('/').at(-1)!])));
  vi.stubGlobal('fetch', fetcher);
  const resolve = createFeaturePathResolver(() => buildDataFrom('https://example.org/root.json'));
  const feature = await resolve(['observations', 'station']);
  expect(feature.href).toBe('https://example.org/item-file.json');
  expect(feature.effectiveProperties['table:columns']).toEqual([{ name: 'NEE', unit: 'mol' }]);
  await resolve(['observations', 'station']);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await expect(resolve(['different-file', 'item-file'])).rejects.toThrow('Unknown catalog ID');
  await expect(resolve(['observations', 'missing'])).rejects.toThrow('Unknown catalog ID');
  await expect(resolve(['observations'])).rejects.toThrow('not a catalog');
});

it('reads root-relative feature paths and layers in query order', () => {
  const query = { a: 'in-situ-observations.uh.inar-data-stac.smear-data.Hyytiala_2_flux', c: 'a.CO2', b: 'a.NEE' };
  const parsed = parseLayerQuery(query);
  expect(parsed.features[0]?.path).toEqual(['in-situ-observations', 'uh', 'inar-data-stac', 'smear-data', 'Hyytiala_2_flux']);
  expect(parsed.layers.map(layer => layer.variable)).toEqual(['CO2', 'NEE']);
  expect(serializeLayerQuery(parsed)).toEqual(query);
});

it('supports forward references and multiple features with the same variable name', () => {
  const parsed = parseLayerQuery({ b: 'a.NEE', d: 'c.NEE', a: 'observations.station-one', c: 'observations.station-two' });
  expect(parsed.layers.map(layer => layer.featureId)).toEqual(['a', 'c']);
  expect(parsed.features).toHaveLength(2);
});

it('round-trips literal dots, percent signs and Unicode within IDs and variables', () => {
  const path = ['observations', 'station.with.dots', '50%'];
  const query = featureViewerQuery(path, ['flux.mean', '\u00e4']);
  expect(parseLayerQuery(query).features[0]?.path).toEqual(path);
  expect(parseLayerQuery(query).layers.map(layer => layer.variable)).toEqual(['flux.mean', '\u00e4']);
});

it('rejects duplicate values, empty paths, malformed escapes and alias cycles', () => {
  for (const query of [{ a: ['one', 'two'] }, { a: 'one..two' }, { a: '%GG' }, { a: 'b.NEE', b: 'a.CO2' }]) expect(() => parseLayerQuery(query)).toThrow();
  expect(() => serializeLayerQuery({ features: [{ id: 'a', path: ['one'] }], layers: [{ id: 'a', featureId: 'a', variable: 'NEE' }] })).toThrow();
});

it('allocates one-letter then two-letter aliases and preserves an empty layer list', () => {
  expect(nextViewerAlias('abcdefghijklmnopqrstuvwxyz')).toBe('aa');
  expect(parseLayerQuery(featureViewerQuery(['station'], [])).layers).toEqual([]);
});
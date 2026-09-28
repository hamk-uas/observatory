import { effectScope, ref } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { useFeatureViewer } from '../src/viewer/useFeatureViewer';
import { createFeatureSource, forgetFeature } from '../src/viewer/feature-source';
import { useLayerViewer } from '../../../packages/map-viewer/src/viewer/useLayerViewer';
import type { ViewerFeature, ViewerLayer } from '../../../packages/map-viewer/src/viewer/layers';

const href = 'https://example.org/item.json';
afterEach(() => { forgetFeature(href); vi.unstubAllGlobals(); });

it('streams a first curve while another asset is pending, inherits companions and shares inspection, selections and retries', async () => {
  const second = Promise.withResolvers<Response>();
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'station', collection: 'measurements', bbox: [24, 61, 24, 61], geometry: { type: 'Point', coordinates: [24, 61] },
    properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-06-01T02:00:00Z' },
    links: [{ rel: 'collection', href: 'collection.json' }], assets: {
      jan: { href: 'jan.csv', type: 'text/csv', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T01:59:59Z' },
      feb: { href: 'feb.csv', type: 'text/csv', roles: ['data'], start_datetime: '2020-06-01T00:00:00Z', end_datetime: '2020-06-01T01:59:59Z' },
    } };
  const collection = { stac_version: '1.1.0', type: 'Collection', id: 'measurements', description: 'Measurements', license: 'proprietary', links: [],
    extent: { spatial: { bbox: [[24, 61, 24, 61]] }, temporal: { interval: [['2020-01-01T00:00:00Z', '2020-06-01T02:00:00Z']] } },
    'table:columns': [{ name: 'flux', unit: 'mol', 'obs:related': [{ column: 'flag', relation: 'quality_flag' }] }, { name: 'flag' }] };
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('item.json')) return new Response(JSON.stringify(item));
    if (url.endsWith('collection.json')) return new Response(JSON.stringify(collection));
    if (url.endsWith('feb.csv')) return second.promise;
    return new Response('TIMESTAMP_START,TIMESTAMP_END,flux,flag\n202001010000,202001010030,1,0\n202001010100,202001010130,3,2\n');
  });
  vi.stubGlobal('fetch', fetcher);
  const selection = ref({ node: href, variable: ['flux'] });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => selection.value.node, () => selection.value.variable, () => undefined))!;
  try {
    await vi.waitFor(() => expect(viewer.chunks.value, JSON.stringify({ status: viewer.status.value, error: viewer.error.value, failures: viewer.failures.value })).toHaveLength(1));
    expect(viewer.status.value).toBe('loading');
    expect(viewer.timeRange.value).toEqual(viewer.timeBounds.value);
    expect(viewer.timeRange.value[1]).toBeGreaterThan(Date.UTC(2020, 5, 1));
    expect(viewer.variables.value[0]?.metadata?.unit).toBe('mol');
    expect([...viewer.chunks.value[0]!.values.get('flux')!]).toEqual([1, NaN, 3, NaN]);
    expect(viewer.chunks.value[0]!.related.get('flux')).toEqual(['flag']);
    expect(viewer.warnings.value.filter(value => value.includes('UTC is assumed'))).toHaveLength(1);
    const otherScope = effectScope();
    const other = otherScope.run(() => useFeatureViewer(() => 'https://other.example/item.json', () => ['flux'], () => undefined))!;
    try {
      await vi.waitFor(() => expect(other.chunks.value).toHaveLength(1));
      expect(viewer.status.value).toBe('loading');
    } finally { otherScope.stop(); }
    selection.value = { node: href, variable: ['flux', 'flag'] };
    await vi.waitFor(() => expect(viewer.selected.value).toEqual(['flux', 'flag']));
    second.resolve(new Response('TIMESTAMP_START,TIMESTAMP_END,flux,flag\n202006010000,202006010030,5,1\n'));
    await vi.waitFor(() => expect(viewer.status.value).toBe('ready'));
    expect(viewer.chunks.value.map(chunk => chunk.id)).toEqual(['jan', 'feb']);
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith('https://example.org/') && String(url).endsWith('.csv')).map(([url]) => String(url))).toEqual(['https://example.org/jan.csv', 'https://example.org/feb.csv']);
    await viewer.retry();
    expect(viewer.chunks.value).toHaveLength(2);
    viewer.settings.offset = '0';
    await viewer.apply();
    expect(viewer.warnings.value.some(message => message.includes('UTC is assumed'))).toBe(false);
    expect(fetcher.mock.calls.filter(([url]) => String(url).startsWith('https://example.org/') && String(url).endsWith('.csv'))).toHaveLength(2);
    viewer.timeRange.value = [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 2)];
    await vi.waitFor(() => expect(viewer.expected.value).toBe(1));
    await vi.waitFor(() => expect(viewer.status.value).toBe('ready'));
    expect(viewer.chunks.value.map(chunk => chunk.id)).toEqual(['jan']);
    viewer.timeRange.value = viewer.timeBounds.value;
    viewer.cancel();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(viewer.expected.value).toBe(1);
    selection.value = { node: href, variable: ['missing'] };
    await vi.waitFor(() => expect(viewer.selected.value).toEqual([]));
    expect(viewer.warnings.value.some(message => message.includes('absent from the CSV'))).toBe(true);
  } finally { scope.stop(); second.resolve(new Response('')); }
});

it('can retry a failed feature preparation', async () => {
  const fetcher = vi.fn().mockRejectedValueOnce(new Error('Offline')).mockRejectedValue(new Error('Still offline'));
  vi.stubGlobal('fetch', fetcher);
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => undefined, () => undefined))!;
  try {
    await vi.waitFor(() => expect(viewer.error.value).toBe('Offline'));
    viewer.retry();
    await vi.waitFor(() => expect(viewer.error.value).toBe('Still offline'));
    expect(fetcher).toHaveBeenCalledTimes(2);
  } finally { scope.stop(); }
});

it('loads multiple features independently, groups CF series and preserves sessions through layer reordering', async () => {
  const fetcher = vi.fn(async (input: string | URL | Request) => {
    const url = String(input);
    if (url.endsWith('.csv')) return new Response(`TIMESTAMP_START,TIMESTAMP_END,flux\n202001010000,202001010030,${url.includes('first') ? 1 : 9}\n`);
    const id = url.includes('first') ? 'first' : 'second';
    return new Response(JSON.stringify({ stac_version: '1.1.0', type: 'Feature', id,
      bbox: [24, 61, 24, 61], geometry: { type: 'Point', coordinates: [24, 61] }, links: [],
      properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-02T00:00:00Z',
        'table:columns': [{ name: 'flux', 'cf:standard_name': 'surface_upward_mole_flux_of_carbon_dioxide', unit: 'mol' }] },
      assets: { data: { href: `${id}.csv`, type: 'text/csv', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: id === 'first' ? '2020-01-01T23:59:59Z' : '2020-01-02T23:59:59Z' } },
    }));
  });
  vi.stubGlobal('fetch', fetcher);
  const features = ref<ViewerFeature[]>([{ id: 'a', href: 'https://example.org/first.json' }, { id: 'c', href: 'https://example.org/second.json' }]);
  const layers = ref<ViewerLayer[]>([{ id: 'b', featureId: 'a', variable: 'flux' }, { id: 'd', featureId: 'c', variable: 'flux' }]);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => features.value, () => layers.value, value => value, createFeatureSource()))!;
  try {
    await vi.waitFor(() => expect(viewer.sessions.value.map(session => session.state.status)).toEqual(['ready', 'ready']));
    expect(viewer.timeRange.value).toEqual(viewer.timeBounds.value);
    expect(viewer.timeRange.value[1]).toBeGreaterThan(Date.UTC(2020, 0, 2));
    expect(viewer.charts.value).toHaveLength(1);
    expect(viewer.charts.value[0]?.layers.map(layer => layer.chunks[0]?.values.get('flux')?.[0])).toEqual([1, 9]);
    const original = viewer.sessions.value.map(session => session.state);
    const originalChunks = original.map(state => state.chunks);
    layers.value = [...layers.value].reverse();
    await vi.waitFor(() => expect(viewer.charts.value[0]?.layers.map(layer => layer.id)).toEqual(['d', 'b']));
    expect(viewer.mapRecords.value.map(record => record.key)).toEqual(['d', 'b']);
    expect(viewer.sessions.value.map(session => session.state)).toEqual(original);
    expect(viewer.sessions.value[0]?.state.chunks).toBe(originalChunks[0]);
    expect(viewer.sessions.value[1]?.state.chunks).toBe(originalChunks[1]);
    viewer.timeRange.value = [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1, 1)];
    await vi.waitFor(() => expect(viewer.sessions.value.every(session => session.state.timeRange[1] === viewer.timeRange.value[1])).toBe(true));
    features.value = features.value.slice(1);
    layers.value = layers.value.filter(layer => layer.featureId === 'c');
    await vi.waitFor(() => expect(viewer.sessions.value).toHaveLength(1));
    await vi.waitFor(() => expect(viewer.sessions.value[0]?.state.status).toBe('ready'));
    expect(viewer.sessions.value[0]?.state.chunks[0]?.values.get('flux')?.[0]).toBe(9);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('.csv'))).toHaveLength(2);
  } finally { scope.stop(); }
});
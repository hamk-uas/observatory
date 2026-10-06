import { effectScope, ref } from 'vue';
import { afterEach, expect, it, vi } from 'vitest';
import { useFeatureViewer } from '../src/viewer/useFeatureViewer';
import { createFeatureSource, forgetFeature } from '../src/viewer/feature-source';
import { resolveViewerHref } from '../src/viewer/asset-href';
import { useLayerViewer } from '../../../packages/map-viewer/src/viewer/useLayerViewer';
import { createSeriesClient, type SeriesClient } from '../../../packages/map-viewer/src/viewer/series-client';
import type { TimeRange } from '../../../packages/map-viewer/src/time-range';
import type { ViewerFeature, ViewerLayer } from '../../../packages/map-viewer/src/viewer/layers';

const href = 'https://example.org/item.json';
afterEach(() => { forgetFeature(href); vi.unstubAllGlobals(); });

it.each([
  { format: 'yyyy', step: 'P1Y', offset: 120, origin: '2020-01-01T00:40:00+02:00',
    labels: ['2020', '2021'], expected: ['2019-12-31T22:40:00.000Z', '2020-12-31T22:40:00.000Z'] },
  { format: 'yyyy-MM', step: 'P1M', offset: 345, origin: '2020-01-01T00:40:00+05:45',
    labels: ['2020-01', '2020-02', '2020-03'], expected: ['2019-12-31T18:55:00.000Z', '2020-01-31T18:55:00.000Z', '2020-02-29T18:55:00.000Z'] },
  { format: 'yyyyMMddHHmm', step: 'PT1H', offset: -300, origin: '2020-01-01T00:00:00-05:00',
    labels: ['202001010000', '202001010100'], expected: ['2020-01-01T05:00:00.000Z', '2020-01-01T06:00:00.000Z'] },
])('initializes $format source offsets from STAC and exports exact UTC samples', async ({ format, step, offset, origin, labels, expected }) => {
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'local-time', geometry: null, links: [],
    properties: { datetime: null, start_datetime: expected[0], end_datetime: expected.at(-1),
      'cube:dimensions': { time: { type: 'temporal', extent: [expected[0], expected.at(-1)], step,
        'obs:origin': origin, 'obs:timezone_offset': offset, 'obs:timestamp_column': 'sample',
        'obs:timestamp_format': format, 'obs:integration': 'instantaneous' } } },
    assets: { data: { href: 'local.csv', type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'v', type: 'number' }] } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => new Response(String(input).endsWith('.csv')
    ? `sample,v\n${labels.map((label, index) => `${label},${index + 1}`).join('\n')}` : JSON.stringify(item))));
  const series = createSeriesClient({ worker: false });
  const source = createFeatureSource();
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['v'], () => undefined, undefined, source, series))!;
  let handle: ReturnType<typeof chart> | undefined;
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value + JSON.stringify(viewer.failures.value)).toBe('ready'), { timeout: 5000 });
    expect(viewer.settings.offset).toBe(String(offset));
    expect(viewer.sampling.timezoneOffsetMinutes).toBe(offset);
    expect(viewer.warnings.value.join(' ')).not.toContain('UTC is assumed');
    handle = chart(series, viewer.timeBounds.value, [{ id: 'v', source: viewer.sourceId, variable: 'v' }]);
    const csv = await handle.exportCSV();
    expected.forEach((instant, index) => expect(csv).toContain(`${instant},${index + 1}`));
    await viewer.apply();
    expect(viewer.sampling.timezoneOffsetMinutes).toBe(offset);
    expect(viewer.failures.value).toEqual([]);
  } finally { handle?.dispose(); scope.stop(); series.dispose(); }
});

it('reads CORS-less Zenodo CSV assets through the API link and reports the session-only STAC fix', async () => {
  const download = 'https://zenodo.org/records/7850309/files/years.csv?download=1';
  const api = 'https://zenodo.org/api/records/7850309/files/years.csv/content';
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'zenodo-years', geometry: null, links: [],
    properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2021-12-31T23:59:59Z',
      'cube:dimensions': { time: { type: 'temporal', extent: ['2020', '2021'], 'obs:timezone_offset': 120 } } },
    assets: { data: { href: download, type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'v', type: 'number' }] } } };
  const before = JSON.stringify(item);
  const fetcher = vi.fn(async (input: string | URL | Request) => new Response(String(input) === api ? 'year,v\n2020,1\n2021,2\n' : JSON.stringify(item)));
  vi.stubGlobal('fetch', fetcher);
  const series = createSeriesClient({ worker: false });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['v'], () => undefined, resolveViewerHref, createFeatureSource(), series))!;
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value + JSON.stringify(viewer.failures.value)).toBe('ready'), { timeout: 5000 });
    const requested = fetcher.mock.calls.map(([input]) => String(input));
    expect(requested).toContain(api);
    expect(requested).not.toContain(download);
    const fixes = viewer.warnings.value.filter(message => message.includes('Emergency STAC link fix for this viewer session'));
    expect(fixes).toHaveLength(1);
    expect(fixes[0]).toContain(download);
    expect(fixes[0]).toContain(api);
    expect(viewer.feature.value!.stac.raw).toEqual(JSON.parse(before));
    expect(viewer.feature.value!.dataAssets[0]!.href).toBe(download);
  } finally { scope.stop(); series.dispose(); }
});

it('recomputes inferred yearly CSV coverage after a fixed-offset setting changes', async () => {
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'local-years', geometry: null, links: [],
    properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2021-12-31T23:59:59Z',
      'cube:dimensions': { time: { type: 'temporal', extent: ['2020', '2021'], 'obs:timezone_offset': 120 } } },
    assets: { data: { href: 'years.csv', type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'v', type: 'number' }] } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => new Response(String(input).endsWith('.csv')
    ? 'year,v\n2020,1\n2021,2\n' : JSON.stringify(item))));
  const series = createSeriesClient({ worker: false });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['v'], () => undefined, undefined, createFeatureSource(), series))!;
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value + JSON.stringify(viewer.failures.value)).toBe('ready'), { timeout: 5000 });
    expect(viewer.timeBounds.value).toEqual([Date.UTC(2019, 11, 31, 22), Date.UTC(2021, 11, 31, 22)]);
    viewer.settings.offset = '-300';
    await viewer.apply();
    expect(viewer.status.value).toBe('ready');
    expect(viewer.failures.value).toEqual([]);
    expect(viewer.timeBounds.value).toEqual([Date.UTC(2020, 0, 1, 5), Date.UTC(2022, 0, 1, 5)]);
  } finally { scope.stop(); series.dispose(); }
});

it.each([
  { step: 'P1M', format: 'yyyy-MM', stamps: ['2020-01', '2020-02', '2020-03'], irregular: false },
  { step: null, format: 'iso8601', stamps: ['2020-01-01T00:00:00Z', '2020-01-03T04:01:03Z', '2020-03-05T01:02:03Z'], irregular: true },
])('loads declared $format/$step CSV sampling without fixed-minute guesses', async ({ step, format, stamps, irregular }) => {
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'temporal', geometry: null, links: [],
    properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-03-31T23:59:59Z',
      'cube:dimensions': { time: { type: 'temporal', extent: [stamps[0], stamps.at(-1)], step,
        'obs:timestamp_column': 'sample', 'obs:timestamp_format': format,
        ...(!irregular ? { 'obs:origin': '2020-01-01T00:40:00Z', 'obs:integration': { start: { minutes: -40 }, end: { months: 1, minutes: -40 } } } : {}) } } },
    assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'flux', type: 'number' }] } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => new Response(String(input).endsWith('.csv')
    ? `sample,flux\n${stamps.map((stamp, index) => `${stamp},${index + 1}`).join('\n')}` : JSON.stringify(item))));
  const series = createSeriesClient({ worker: false });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['flux'], () => undefined, undefined, createFeatureSource(), series))!;
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value + JSON.stringify(viewer.failures.value)).toBe('ready'));
    expect(viewer.loaded.value).toBe(1);
    expect(viewer.settings.irregular).toBe(irregular);
    expect(viewer.settings.calendarStep).toBe(step ?? '');
    expect(viewer.warnings.value.join(' ')).not.toContain('Sampling period is not defined');
  } finally { scope.stop(); series.dispose(); }
});

function chart(series: SeriesClient, range: TimeRange, layers: { id: string; source: string; variable: string }[]) {
  const handle = series.chart();
  handle.update({ width: 300, height: 260, range, locale: 'en', scales: [{ key: 'mol', label: 'mol' }],
    layers: layers.map(layer => ({ ...layer, color: '#000000', scale: 'mol', title: '' })) });
  return handle;
}

it('preserves an explicit instantaneous declaration from STAC through annual CSV loading and chart rendering', async () => {
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'annual-points', geometry: null, links: [],
    properties: { datetime: null, start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2021-12-31T23:59:59Z',
      'cube:dimensions': { time: { type: 'temporal', extent: ['2020-01-01T00:40:00Z', '2021-01-01T00:40:00Z'], step: 'P1Y',
        'obs:origin': '2020-01-01T00:40:00Z', 'obs:timestamp_column': 'year', 'obs:timestamp_format': 'yyyy', 'obs:integration': 'instantaneous' } } },
    assets: { data: { href: 'points.csv', type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'v', type: 'number' }] } } };
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => new Response(String(input).endsWith('.csv')
    ? 'year,v\n2020,1\n2021,2\n' : JSON.stringify(item))));
  const series = createSeriesClient({ worker: false });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['v'], () => undefined, undefined, createFeatureSource(), series))!;
  const handle = series.chart();
  const frames: { samples: number; columns?: unknown[]; svg: string }[] = [];
  handle.onFrame(frame => frames.push(frame));
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value).toBe('ready'), { timeout: 5000 });
    expect(viewer.sampling.integration).toBe('instantaneous');
    handle.update({ width: 500, height: 250, range: viewer.timeBounds.value, locale: 'en', scales: [{ key: 's', label: '' }],
      layers: [{ id: 'v', source: viewer.sourceId, variable: 'v', color: '#123456', scale: 's', title: '' }] });
    await vi.waitFor(() => expect(frames.at(-1)?.samples).toBe(2));
    expect(frames.at(-1)?.columns).toHaveLength(0);
    expect(frames.at(-1)?.svg).toContain('<path class="series"');
    expect(await handle.exportCSV()).toContain('2020-01-01T00:40:00.000Z,1');
  } finally { handle.dispose(); scope.stop(); series.dispose(); }
});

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
  const csvRequests = () => fetcher.mock.calls.map(([url]) => String(url)).filter(url => url.startsWith('https://example.org/') && url.endsWith('.csv'));
  const series = createSeriesClient({ worker: false });
  const selection = ref({ node: href, variable: ['flux'] });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => selection.value.node, () => selection.value.variable, () => undefined, undefined, undefined, series))!;
  try {
    await vi.waitFor(() => expect(viewer.loaded.value, JSON.stringify({ status: viewer.status.value, error: viewer.error.value, failures: viewer.failures.value })).toBe(1));
    expect(viewer.status.value).toBe('loading');
    expect(viewer.expected.value).toBe(2);
    expect(viewer.timeRange.value).toEqual(viewer.timeBounds.value);
    expect(viewer.timeRange.value[1]).toBeGreaterThan(Date.UTC(2020, 5, 1));
    expect(viewer.variables.value[0]?.metadata?.unit).toBe('mol');
    const flux = chart(series, viewer.timeBounds.value, [{ id: 'flux', source: viewer.sourceId, variable: 'flux' }]);
    expect((await flux.exportCSV()).split('\r\n')).toEqual(['"time","flux","flag"', '2020-01-01T00:00:00.000Z,1,0', '2020-01-01T00:30:00.000Z,,', '2020-01-01T01:00:00.000Z,3,2', '2020-01-01T01:30:00.000Z,,']);
    expect((await flux.probe(Date.UTC(2020, 0, 1, 1))).layers).toMatchObject([{ id: 'flux', value: 3, quality: { flag: 2 } }]);
    flux.dispose();
    expect(viewer.warnings.value.filter(value => value.includes('UTC is assumed'))).toHaveLength(1);
    const otherScope = effectScope();
    const other = otherScope.run(() => useFeatureViewer(() => 'https://other.example/item.json', () => ['flux'], () => undefined))!;
    try {
      await vi.waitFor(() => expect(other.loaded.value).toBe(1));
      expect(other.sourceId).not.toBe(viewer.sourceId);
      expect(viewer.status.value).toBe('loading');
    } finally { otherScope.stop(); }
    selection.value = { node: href, variable: ['flux', 'flag'] };
    await vi.waitFor(() => expect(viewer.selected.value).toEqual(['flux', 'flag']));
    second.resolve(new Response('TIMESTAMP_START,TIMESTAMP_END,flux,flag\n202006010000,202006010030,5,1\n'));
    await vi.waitFor(() => expect(viewer.status.value).toBe('ready'));
    expect(viewer.loaded.value).toBe(2);
    expect(csvRequests()).toEqual(['https://example.org/jan.csv', 'https://example.org/feb.csv']);
    await viewer.retry();
    expect(viewer.status.value).toBe('ready');
    expect(viewer.loaded.value).toBe(2);
    expect(csvRequests()).toHaveLength(2);
    viewer.settings.offset = '0';
    await viewer.apply();
    expect(viewer.warnings.value.some(message => message.includes('UTC is assumed'))).toBe(false);
    // New sampling settings rebuild the cube; only the inspected document is handed over.
    expect(csvRequests()).toEqual(['https://example.org/jan.csv', 'https://example.org/feb.csv', 'https://example.org/feb.csv']);
    viewer.timeRange.value = [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 2)];
    await vi.waitFor(() => expect(viewer.expected.value).toBe(1));
    await vi.waitFor(() => expect(viewer.status.value).toBe('ready'));
    expect(viewer.loaded.value).toBe(1);
    viewer.timeRange.value = viewer.timeBounds.value;
    viewer.cancel();
    await new Promise(resolve => setTimeout(resolve, 150));
    expect(viewer.expected.value).toBe(1);
    selection.value = { node: href, variable: ['missing'] };
    await vi.waitFor(() => expect(viewer.selected.value).toEqual([]));
    expect(viewer.warnings.value.some(message => message.includes('absent from the CSV'))).toBe(true);
  } finally { scope.stop(); series.dispose(); second.resolve(new Response('')); }
});

it('loads year-only CSV data using actual coverage and calendar years without changing STAC or units', async () => {
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'annual', geometry: null, links: [],
    properties: { datetime: null, start_datetime: '2018-01-01T00:00:00Z', end_datetime: '2025-12-31T23:59:59Z' },
    assets: { annual: { href: 's3://bucket/annual.csv', type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'predicted_flux', type: 'double', unit: 'MtCO2 / day' }] } } };
  const fetcher = vi.fn(async (input: string | URL | Request) => String(input).endsWith('.json') ? new Response(JSON.stringify(item))
    : new Response('date,predicted_flux\n2019,1\n2020,2\n2021,3\n2022,4\n2023,5\n2024,6\n2025,7\n'));
  vi.stubGlobal('fetch', fetcher);
  const series = createSeriesClient({ worker: false });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['predicted_flux'], () => undefined,
    value => value.replace('s3://bucket/', 'https://example.org/'), createFeatureSource(), series))!;
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value).toBe('ready'));
    expect(viewer.loaded.value).toBe(1);
    expect(viewer.timeBounds.value).toEqual([Date.UTC(2019, 0, 1), Date.UTC(2026, 0, 1)]);
    expect(viewer.settings.calendarStep).toBe('P1Y');
    expect(viewer.settings.timestampFormat).toBe('yyyy');
    expect(viewer.warnings.value.join(' ')).toContain('Annual CSV sampling inferred');
    expect(viewer.warnings.value.join(' ')).toContain('Emergency sampling fix for this viewer session');
    expect(viewer.warnings.value.join(' ')).not.toContain('Authors:');
    expect(viewer.warnings.value.join(' ')).not.toContain('Sampling period is not defined');
    expect(viewer.feature.value!.stac.raw.assets).toEqual(item.assets);
    expect(viewer.feature.value!.stac.raw.properties).toEqual(item.properties);
    expect(viewer.variables.value[0]!.metadata?.unit).toBe('MtCO2 / day');
    const handle = chart(series, viewer.timeBounds.value, [{ id: 'flux', source: viewer.sourceId, variable: 'predicted_flux' }]);
    try {
      expect((await handle.exportCSV()).split('\r\n')).toEqual(['"time","predicted_flux"', ...[2019, 2020, 2021, 2022, 2023, 2024, 2025].map((year, index) => `${year}-01-01T00:00:00.000Z,${index + 1}`)]);
      expect((await handle.probe(Date.UTC(2024, 0, 1))).layers[0]?.value).toBe(6);
    } finally { handle.dispose(); }
    await viewer.retry();
    expect(viewer.loaded.value).toBe(1);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('.csv')).map(([url]) => url)).toEqual(['https://example.org/annual.csv']);
  } finally { scope.stop(); series.dispose(); }
});

it('loads consecutive daily CSV dates across leap day while preserving missing measurements and units', async () => {
  const item = { stac_version: '1.1.0', type: 'Feature', id: 'daily', geometry: null, links: [],
    properties: { datetime: null, start_datetime: '2020-02-28T00:00:00Z', end_datetime: '2020-03-02T23:59:59Z' },
    assets: { daily: { href: 's3://bucket/daily.csv', type: 'text/csv', roles: ['data'], 'table:columns': [{ name: 'predicted_flux', type: 'double', unit: 'MtCO2 / day' }] } } };
  const fetcher = vi.fn(async (input: string | URL | Request) => String(input).endsWith('.json') ? new Response(JSON.stringify(item))
    : new Response('date,predicted_flux\n2020-02-28,\n2020-02-29,2\n2020-03-01,-3\n2020-03-02,\n'));
  vi.stubGlobal('fetch', fetcher);
  const series = createSeriesClient({ worker: false });
  const scope = effectScope();
  const viewer = scope.run(() => useFeatureViewer(() => href, () => ['predicted_flux'], () => undefined,
    value => value.replace('s3://bucket/', 'https://example.org/'), createFeatureSource(), series))!;
  try {
    await vi.waitFor(() => expect(viewer.status.value, viewer.error.value).toBe('ready'));
    expect(viewer.loaded.value).toBe(1);
    expect(viewer.failures.value).toEqual([]);
    expect(viewer.settings.minutes).toBe(1440);
    expect(viewer.settings.calendarStep).toBe('');
    expect(viewer.warnings.value.join(' ')).toContain('Daily CSV sampling inferred');
    expect(viewer.warnings.value.join(' ')).not.toContain('Sampling period is not defined');
    expect(viewer.feature.value!.stac.raw.assets).toEqual(item.assets);
    expect(viewer.feature.value!.stac.raw.properties).toEqual(item.properties);
    expect(viewer.variables.value[0]!.metadata?.unit).toBe('MtCO2 / day');
    const handle = chart(series, viewer.timeBounds.value, [{ id: 'flux', source: viewer.sourceId, variable: 'predicted_flux' }]);
    try {
      expect((await handle.exportCSV()).split('\r\n')).toEqual(['"time","predicted_flux"', '2020-02-28T00:00:00.000Z,', '2020-02-29T00:00:00.000Z,2', '2020-03-01T00:00:00.000Z,-3', '2020-03-02T00:00:00.000Z,']);
      expect((await handle.probe(Date.UTC(2020, 1, 29))).layers[0]?.value).toBe(2);
    } finally { handle.dispose(); }
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('.csv'))).toHaveLength(1);
  } finally { scope.stop(); series.dispose(); }
});

it.each([
  ['2020-02-28', '2020-03-01'],
  ['2020-02-28', '2020-02-28'],
  ['2020-02-30', '2020-03-02'],
  ['2020-02-29', '2020-02-28'],
])('does not infer daily sampling from irregular, duplicate or invalid dates: %s, %s', async (first, second) => {
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => String(input).endsWith('.json') ? new Response(JSON.stringify({
    stac_version: '1.1.0', type: 'Feature', id: 'not-daily', geometry: null, links: [], properties: { datetime: '2020-01-01T00:00:00Z' },
    assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'] } },
  })) : new Response(`date,predicted_flux\n${first},1\n${second},2\n`)));
  const source = createFeatureSource();
  try {
    const inspection = await source.inspectFeatureCSV(await source.loadViewerFeature(href));
    expect(inspection.sampling.periodMilliseconds).toBe(0);
    expect(inspection.warnings.join(' ')).not.toContain('Daily CSV sampling inferred');
  } finally { source.forgetFeature(href); }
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
  const hidden = ref<string[]>([]);
  const scope = effectScope();
  const viewer = scope.run(() => useLayerViewer(() => features.value, () => layers.value, value => value, createFeatureSource(), () => hidden.value))!;
  const values = async () => {
    const handle = chart(viewer.series, viewer.timeRange.value, viewer.charts.value[0]!.layers);
    const result = await handle.probe(Date.UTC(2020, 0, 1));
    handle.dispose();
    return result.layers.map(layer => layer.value);
  };
  try {
    await vi.waitFor(() => expect(viewer.sessions.value.map(session => session.state.status)).toEqual(['ready', 'ready']));
    expect(viewer.timeRange.value).toEqual(viewer.timeBounds.value);
    expect(viewer.timeRange.value[1]).toBeGreaterThan(Date.UTC(2020, 0, 2));
    expect(viewer.charts.value).toHaveLength(1);
    expect(await values()).toEqual([1, 9]);
    const original = viewer.sessions.value.map(session => session.state);
    const sources = original.map(state => state.sourceId);
    const originalRange = viewer.timeRange.value;
    hidden.value = ['b'];
    expect(viewer.charts.value[0]!.layers.map(layer => layer.id)).toEqual(['d']);
    expect(viewer.mapRecords.value.map(record => record.key)).toEqual(['d']);
    expect(await values()).toEqual([9]);
    hidden.value = ['b', 'd'];
    expect(viewer.charts.value).toEqual([]);
    expect(viewer.mapRecords.value).toEqual([]);
    expect(viewer.visibleLayers.value).toEqual([]);
    expect(viewer.sessions.value.map(session => session.state)).toEqual(original);
    expect(viewer.timeRange.value).toEqual(originalRange);
    hidden.value = [];
    expect(await values()).toEqual([1, 9]);
    expect(viewer.sessions.value.map(session => session.state.sourceId)).toEqual(sources);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('.csv'))).toHaveLength(2);
    layers.value = [...layers.value].reverse();
    await vi.waitFor(() => expect(viewer.charts.value[0]?.layers.map(layer => layer.id)).toEqual(['d', 'b']));
    expect(viewer.mapRecords.value.map(record => record.key)).toEqual(['d', 'b']);
    expect(viewer.sessions.value.map(session => session.state)).toEqual(original);
    expect(viewer.sessions.value.map(session => session.state.sourceId)).toEqual(sources);
    expect(await values()).toEqual([9, 1]);
    viewer.timeRange.value = [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1, 1)];
    await vi.waitFor(() => expect(viewer.sessions.value.every(session => session.state.timeRange[1] === viewer.timeRange.value[1])).toBe(true));
    features.value = features.value.slice(1);
    layers.value = layers.value.filter(layer => layer.featureId === 'c');
    await vi.waitFor(() => expect(viewer.sessions.value).toHaveLength(1));
    await vi.waitFor(() => expect(viewer.sessions.value[0]?.state.status).toBe('ready'));
    expect(await values()).toEqual([9]);
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('.csv'))).toHaveLength(2);
  } finally { scope.stop(); }
});

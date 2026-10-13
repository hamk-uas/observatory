import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { cubeMetadata, inspectNetCDFFeature, rasterAssets } from '../src/viewer/netcdf-source';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import { metadataRewriteNotice, rasterSourceAdapters, rasterSourceAdaptersFor, registerRasterSourceAdapter, type RasterSourceAdapter } from '../src/viewer/source-adapters';

const disposers: (() => void)[] = [];
const register = (adapter: RasterSourceAdapter) => { disposers.push(registerRasterSourceAdapter(adapter)); };
afterEach(() => { disposers.splice(0).forEach(dispose => dispose()); vi.restoreAllMocks(); });

const info: NetCDFInfo = {
  coords: [
    { name: 'time', dim: 'time', values: new Float64Array([0, 1]), attrs: { units: 'hours since 2020-01-01' } },
    { name: 'lat', dim: 'lat', values: new Float64Array([60, 61]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: new Float64Array([24, 25]), attrs: { units: 'degrees_E' } },
  ], variables: [{ name: 'flux', dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'K' } }],
};

describe('raster source adapter registry', () => {
  it('keeps registration order, replaces adapters by name and unregisters them', () => {
    const first = { name: 'test:first' };
    const second = { name: 'test:second' };
    register(first);
    register(second);
    expect(rasterSourceAdapters().slice(-2)).toEqual([first, second]);
    const replacement = { name: 'test:first', appliesTo: () => false };
    register(replacement);
    expect(rasterSourceAdapters().slice(-2)).toEqual([replacement, second]);
    disposers.pop()!();
    expect(rasterSourceAdapters()).not.toContain(replacement);
    expect(() => registerRasterSourceAdapter({ name: ' ' })).toThrow('require a name');
  });

  it('shares adapters between copies of the package and filters feature-level hooks with appliesTo', () => {
    const adapter = { name: 'test:filtered', appliesTo: (feature: DataFeature) => feature.id === 'adapted' };
    register(adapter);
    const shared = (globalThis as Record<symbol, unknown>)[Symbol.for('@observatory/map-viewer/raster-source-adapters')];
    expect(shared).toContain(adapter);
    const feature = (id: string) => new DataFeature(new STACFeature({ id, sourceHref: 'https://example.org/item.json', properties: {}, assets: {} }));
    expect(rasterSourceAdaptersFor(feature('adapted'))).toContain(adapter);
    expect(rasterSourceAdaptersFor(feature('other'))).not.toContain(adapter);
    expect(rasterSourceAdaptersFor(undefined)).not.toContain(adapter);
  });

  it('creates reportable notices with JSON diffs', () => {
    const notice = metadataRewriteNotice('collection:item_assets', 'Templates were added.', 'collection.json', { item_assets: undefined }, { item_assets: { data: {} } });
    expect(notice).toMatchObject({ asset: 'collection:item_assets', message: 'Templates were added.' });
    expect(notice.diff).toContain('collection.json');
    expect(notice.diff).toContain('+  "item_assets": {');
  });
});

describe('raster source adapter hooks', () => {
  it('repairs, groups, opens and describes an adapted feature through its hooks, leaving other features unchanged', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const raw = (id: string) => ({ id, sourceHref: 'https://example.org/item.json', properties: {}, assets: {
      ...Object.fromEntries([2020, 2021].map(year => [`part-${year}`, { href: `https://data.example.org/{year}/data.nc`, type: 'application/netcdf', roles: ['data'],
        start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-12-31T23:59:59Z` }])),
      private: { href: 'https://data.example.org/private.nc', type: 'application/netcdf', roles: ['data'] },
    } });
    const native = (year: number): NetCDFInfo => ({ coords: info.coords.slice(1), variables: [{ ...info.variables[0]!, shape: [1, 2, 2] },
      ...['interval_start', 'interval_end'].map(name => ({ name, dims: ['time'], shape: [1], chunks: [1], nativeChunks: false, attrs: { units: `days since ${year}-03-01` } }))] });
    const groups: string[] = [];
    register({
      name: 'test:adapted', appliesTo: feature => feature.id === 'adapted',
      filterAssets: (assets, { session }) => session.apply({ asset: 'private', reason: 'The private asset is not public.' }, assets, draft => { delete draft.private; return draft; }),
      repairAssetHref: (asset, { feature }) => feature.id === 'adapted' && /\{year\}|%7Byear%7D/i.test(asset.href)
        ? { href: asset.href.replace(/\{year\}|%7Byear%7D/i, asset.key.slice(5)), reason: 'The {year} placeholder is the year of the asset key.' } : undefined,
      groupAsset: () => ({ id: 'series', label: 'SERIES (all years)' }),
      repairGroups: ({ groups: grouped }) => { groups.push(...grouped.keys()); },
      openOptions: () => ({ missing: [-1] }),
      async repairInfo(opened, { asset, client }) {
        const [start, end] = await Promise.all(['interval_start', 'interval_end'].map(name => client.chunk(asset.href, name, [0])));
        const units = String(opened.variables[1]!.attrs.units);
        const origin = Date.parse(`${units.slice(-10)}T00:00:00Z`);
        const from = Float64Array.from(start!.values, value => origin + value * 86400000);
        const until = Float64Array.from(end!.values, value => origin + value * 86400000);
        return { ...opened, variables: opened.variables.slice(0, 1), coords: [...opened.coords, { name: 'time', dim: 'time', values: from,
          attrs: { standard_name: 'time', units: 'milliseconds since 1970-01-01T00:00:00Z' }, cellBounds: { start: from, end: until } }] };
      },
      nativeMetadata: () => ({ timeCoverage: true, variables: true, label: 'Example' }),
      variableDefaults: name => name === 'flux' ? { 'viewer:color-range': [0, 5], unit: 'not used' } : undefined,
      variableMetadata: () => ({ 'viewer:color-scale': 'sequential' }),
      notice: () => 'Example stores keep their measurement interval in auxiliary variables.',
      resolveSelection: selection => selection.startsWith('part-2020::') ? `series::${selection.slice(11)}` : undefined,
    });
    const feature = new DataFeature(new STACFeature(raw('adapted')), { 'cube:variables': { flux: { type: 'data', dimensions: ['time', 'lat', 'lon'], unit: 'K' } } });
    const client = { open: vi.fn(async (href: string) => native(Number(/\/(\d{4})\//.exec(href)![1]))), dispose: vi.fn(),
      chunk: vi.fn(async (_href: string, name: string) => ({ values: new Float64Array([name === 'interval_start' ? 0 : 31]), shape: [1], origin: [0] })) };
    const report = vi.fn();
    expect(rasterAssets(feature).map(asset => asset.key)).toEqual(['part-2020', 'part-2021']);
    const source = await inspectNetCDFFeature(feature, href => href, client, report);
    expect(groups).toEqual(['series']);
    expect(source.groups.map(group => [group.id, group.label, group.assets.length])).toEqual([['series', 'SERIES (all years)', 2]]);
    expect(client.open).toHaveBeenCalledWith('https://data.example.org/2020/data.nc', { missing: [-1] });
    expect(source.groups[0]!.assets.map(asset => [asset.start, asset.end])).toEqual([
      [Date.UTC(2020, 2, 1), Date.UTC(2020, 3, 1)], [Date.UTC(2021, 2, 1), Date.UTC(2021, 3, 1)]]);
    expect(source.variables[0]).toMatchObject({ name: 'series::flux', metadata: { unit: 'K', 'viewer:color-range': [0, 5], 'viewer:color-scale': 'sequential', title: 'flux - SERIES (all years)' } });
    const messages = source.rewrites.map(rewrite => rewrite.message);
    expect(messages[0]).toContain('The private asset is not public.');
    expect(messages.filter(message => message.includes('The {year} placeholder'))).toHaveLength(2);
    expect(messages.some(message => message.includes('Example stores keep their measurement interval'))).toBe(true);
    expect(report).toHaveBeenCalledTimes(source.rewrites.length);
    expect(source.resolveSelection('part-2020::flux')).toBe('series::flux');
    expect(source.resolveSelection('other::flux')).toBe('other::flux');
    expect((await source.frame('part-2020::flux', Date.UTC(2021, 2, 15)))?.asset.key).toBe('part-2021');

    const plain = new DataFeature(new STACFeature(raw('plain')), { 'cube:variables': { flux: { type: 'data', dimensions: ['time', 'lat', 'lon'], unit: 'K' } } });
    expect(rasterAssets(plain).map(asset => asset.key)).toEqual(['part-2020', 'part-2021', 'private']);
    const untouched = await inspectNetCDFFeature(plain, href => href, { ...client, open: vi.fn(async () => info) }, vi.fn());
    expect(untouched.groups.map(group => group.id)).toEqual(['part-2020', 'part-2021', 'private']);
    expect(untouched.rewrites).toEqual([]);
    expect(untouched.variables[0]!.metadata?.['viewer:color-scale']).toBeUndefined();
  });

  it('verifies declared variables against native ones when native metadata is authoritative', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    register({ name: 'test:verify', nativeMetadata: () => ({ variables: true, label: 'Example' }) });
    const feature = new DataFeature(new STACFeature({ id: 'declared', sourceHref: 'https://example.org/item.json', properties: {}, assets: {
      data: { href: 'data.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z',
        'cube:variables': { missing: { type: 'data', dimensions: ['time', 'lat', 'lon'] } } } } }));
    const client = { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() };
    await expect(inspectNetCDFFeature(feature, href => href, client, vi.fn())).rejects.toThrow('Declared Example variable missing does not match a native band');
  });

  it('infers availability last, with access to the grouped assets and their reported rewrites', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    register({ name: 'test:availability', async inferAvailability({ groups, open, session, originalAssets, rewrittenAssets }) {
      const [first, second] = groups.get('hourly')!.assets;
      await open(first!);
      const metadata = session.apply({ asset: 'hourly', reason: 'Availability follows the first file.' }, originalAssets[second!.key], draft => ({ ...(draft as object), step: 'PT1H' }));
      second!.times = first!.times!.map(time => time + 366 * 86400000);
      rewrittenAssets[second!.key] = metadata;
    } });
    const feature = new DataFeature(new STACFeature({ id: 'hourly-model', sourceHref: 'https://example.org/item.json', properties: {}, assets: Object.fromEntries([2020, 2021].map(year => [`${year}-hourly`, {
      href: `${year}.nc`, type: 'application/netcdf', roles: ['data'], start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-12-31T23:59:59Z`, ...cubeMetadata(info),
    }])) }));
    const client = { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    expect(client.open).toHaveBeenCalledOnce();
    expect(source.groups[0]!.assets[1]!.times).toEqual([Date.UTC(2021, 0, 1), Date.UTC(2021, 0, 1, 1)]);
    expect(source.rewrittenAssets['2021-hourly']).toMatchObject({ step: 'PT1H' });
    expect(source.rewrites[0]!.message).toContain('Availability follows the first file.');
  });
});

import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { effectScope, ref } from 'vue';
import { useLayerViewer } from '../src/viewer/useLayerViewer';
import { createFeatureSource } from '../src/viewer/feature-source';
import NetCDFNotice from '../src/components/NetCDFNotice.vue';
import MapDataViewer from '../src/MapDataViewer.vue';
import { DataFeature, STACFeature } from '@observatory/data';
import DataTile from 'ol/DataTile';
import DataTileSource from 'ol/source/DataTile';
import TileLayer from 'ol/layer/Tile';
import TileGrid from 'ol/tilegrid/TileGrid';
import TileQueue from 'ol/TileQueue';
import TileState from 'ol/TileState';
import { get as getProjection } from 'ol/proj';
import { getUid } from 'ol/util';
import type { FrameState } from 'ol/Map';
import { cubeMetadata, inspectNetCDFFeature, nearestTimeIndex, netCDFTimes, rasterAssets, rasterAxes, validCubeVariables } from '../src/viewer/netcdf-source';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';
import { createRasterProbe, createRasterTileQueue, rasterLayout, rasterTilePixels, rasterVariableLabel, sequentialRasterColor, type RasterDisplay } from '../src/viewer/raster-tiles';
import type { NetCDFFrame } from '../src/viewer/netcdf-source';

const info: NetCDFInfo = {
  coords: [
    { name: 'time', dim: 'time', values: new Float64Array([0, 1]), attrs: { units: 'hours since 2020-1-1 00:00:00', calendar: 'proleptic_gregorian' } },
    { name: 'lat', dim: 'lat', values: new Float64Array([60, 61]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: new Float64Array([24, 25]), attrs: { units: 'degrees_E' } },
  ], variables: [{ name: 'flux', dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'mol m-2 s-1', long_name: 'Flux' } }],
};

describe('NetCDF metadata compatibility', () => {
  it('reads native time coordinates for every Zarr asset even when valid cube metadata already exists', async () => {
    const feature = new DataFeature(new STACFeature({ id: 'generic-zarr', sourceHref: 'https://example.org/item.json',
      properties: {}, assets: Object.fromEntries([2020, 2021].map(year => [String(year), {
        href: `https://example.org/${year}.zarr`, type: 'application/vnd+zarr', roles: ['data'],
        ...cubeMetadata(info),
        start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-12-31T23:59:59Z`,
      }])) }));
    const client = { open: vi.fn(async (href: string) => ({ ...info, coords: info.coords.map(coord => coord.name !== 'time' ? coord
      : { ...coord, attrs: { units: `hours since ${href.includes('2021') ? 2021 : 2020}-01-01` } }) })), chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    expect(client.open).toHaveBeenCalledTimes(2);
    expect(client.chunk).not.toHaveBeenCalled();
    expect(source.groups.map(group => group.assets[0]?.times)).toEqual([
      [Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1, 1)], [Date.UTC(2021, 0, 1), Date.UTC(2021, 0, 1, 1)],
    ]);
  });

  it('renders asymmetric sequential ranges, clips at the endpoints, and keeps nodata transparent', async () => {
    const client = { open: vi.fn(), dispose: vi.fn(), chunk: vi.fn(async () => ({
      values: new Float64Array([-10, 4, 20, NaN]), shape: [1, 2, 2], origin: [0, 0, 0],
    })) };
    const frame: NetCDFFrame = { info, variable: info.variables[0]!, axes: { x: 2, y: 1, time: 0 }, timeIndex: 0, times: [0, 1], selection: 'data::flux',
      asset: { key: 'data', href: 'https://example.org/a.nc', start: 0, end: 2, metadata: {} }, client };
    const pixels = await rasterTilePixels(frame, 0, 0, 10, -2);
    expect(Array.from(pixels.slice(0, 4))).toEqual([...sequentialRasterColor(1), 255]);
    expect(Array.from(pixels.slice(4, 8))).toEqual([0, 0, 0, 0]);
    expect(Array.from(pixels.slice(8, 12))).toEqual([...sequentialRasterColor(0), 255]);
    expect(Array.from(pixels.slice(12, 16))).toEqual([...sequentialRasterColor(0.5), 255]);
    await expect(rasterTilePixels(frame, 0, 0, 10, 10)).rejects.toThrow('Invalid raster color range');
    await expect(rasterTilePixels(frame, 0, 0, NaN, -2)).rejects.toThrow('Invalid raster color range');
  });

  it('rewrites TROPOMI Zarr URLs and legacy variables using native dimensions without changing published STAC', async () => {
    const raw = { type: 'Feature', id: 'co-2020', collection: 'tropomi-l3-co', sourceHref: 'https://example.org/item.json',
      properties: { datetime: '2020-01-01T00:00:00Z' }, assets: { data: { href: 'https://arctic-tropomi-co-l3.lake.fmi.fi/', type: 'application/vnd+zarr', roles: ['data'],
        alternate: { s3: { href: 's3://arctic-tropomi-co-l3/arctic_tropomi_co_l3_2020.zarr' } } } } };
    const feature = new DataFeature(new STACFeature(raw), { 'cube:variables': [{ name: 'flux', unit: 'original units', description: 'Published description' }] });
    const before = JSON.stringify(raw);
    const client = { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    expect(client.open).toHaveBeenCalledWith('https://arctic-tropomi-co-l3.lake.fmi.fi/arctic_tropomi_co_l3_2020.zarr', { format: 'zarr', variables: ['flux'], tropomi: true });
    expect(source.variables.map(variable => variable.name)).toEqual(['data::flux']);
    expect(source.variables[0]?.metadata).toMatchObject({ dimensions: ['time', 'lat', 'lon'], unit: 'original units', description: 'Published description', 'viewer:time-dependent': true });
    expect(source.rewrites).toHaveLength(2);
    expect(source.rewrites[1]?.message).toContain('Datacube v2.2.0 requires');
    expect(source.rewrittenAssets.data).toMatchObject({ href: 'https://arctic-tropomi-co-l3.lake.fmi.fi/arctic_tropomi_co_l3_2020.zarr' });
    expect(JSON.stringify(raw)).toBe(before);
    expect((await source.frame('data::flux', Date.UTC(2020, 0, 1, 1)))?.timeIndex).toBe(1);
  });

  it('expands monthly gzip URLs and recovers the native measurement interval', async () => {
    const feature = new DataFeature(new STACFeature({ id: 'co-2020-02', collection: 'tropomi-l3-co', sourceHref: 'https://example.org/item.json',
      properties: { datetime: '2020-02-01T00:00:00Z' }, assets: { data: { href: 'https://tropomi-co-l3.data.lit.fmi.fi/S5P_OFFL_L3_CO_monthlycomposite_{date}.nc.gz', roles: ['data'] } } }),
      { 'cube:variables': [{ name: 'flux', unit: 'K' }] });
    const native = { coords: info.coords.slice(1), variables: [{ ...info.variables[0]!, shape: [1, 2, 2] },
      ...['datetime_start', 'datetime_stop'].map(name => ({ name, dims: ['time'], shape: [1], chunks: [1], nativeChunks: false, attrs: { units: 'days since 2020-02-01' } }))] };
    const client = { open: vi.fn(async () => native), chunk: vi.fn(async (_href: string, name: string) => ({ values: new Float64Array([name === 'datetime_start' ? 0.5 : 29]), shape: [1], origin: [0] })), dispose: vi.fn() };
    expect(rasterAssets(feature)).toHaveLength(1);
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    expect(client.open).toHaveBeenCalledWith('https://tropomi-co-l3.data.lit.fmi.fi/S5P_OFFL_L3_CO_monthlycomposite_202002.nc.gz');
    expect(source.groups[0]?.assets[0]?.start).toBe(Date.UTC(2020, 1, 1, 12));
    expect(source.groups[0]?.assets[0]?.end).toBe(Date.UTC(2020, 2, 1));
    expect((await source.frame('data::flux', Date.UTC(2020, 1, 15)))?.timeIndex).toBe(0);
    expect(source.rewrites[1]?.message).toContain('complete download');
  });
  it('does not merge independent raster assets merely because their cadence matches', async () => {
    const make = (name: string) => ({ href: `${name}.nc`, type: 'application/netcdf', roles: ['data'],
      start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T01:59:59Z',
      'cube:dimensions': { time: { type: 'temporal', step: 'PT1H', extent: ['2020-01-01T00:00:00Z', '2020-01-01T01:00:00Z'] } },
      'cube:variables': { [name]: { type: 'data', dimensions: ['time', 'lat', 'lon'] } } });
    const feature = new DataFeature(new STACFeature({ id: 'independent', sourceHref: 'https://example.org/independent.json', properties: {},
      assets: { temperature: make('temperature'), humidity: make('humidity') } }));
    const client = { open: vi.fn(async (href: string) => ({ ...info, variables: [{ ...info.variables[0]!, name: href.includes('humidity') ? 'humidity' : 'temperature' }] })),
      chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    expect(source.groups).toHaveLength(2);
    expect(source.variables.map(variable => variable.name)).toEqual(['temperature::temperature', 'humidity::humidity']);
    const frame = await source.frame('humidity::humidity', Date.UTC(2020, 0, 1));
    expect(frame?.variable.name).toBe('humidity');
  });

  it('rejects incompatible native grids inside an explicit legacy partition group', async () => {
    const metadata = cubeMetadata(info);
    const feature = new DataFeature(new STACFeature({ id: 'partition-grid', sourceHref: 'https://example.org/grid.json', properties: {}, assets: Object.fromEntries([2020, 2021].map(year => [
      `${year}-hourly`, { href: `${year}.nc`, type: 'application/netcdf', roles: ['data'], ...metadata,
        start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-01-01T01:59:59Z` },
    ])) }));
    const client = { open: vi.fn(async (href: string): Promise<NetCDFInfo> => href.includes('2021') ? { ...info, coords: info.coords.map(coord => coord.name === 'lon'
      ? { ...coord, values: new Float64Array([30, 31]) } : coord.name === 'time' ? { ...coord, attrs: { ...coord.attrs, units: 'hours since 2021-01-01' } } : coord) } : info),
      chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    await source.frame('hourly::flux', Date.UTC(2020, 0, 1));
    await expect(source.frame('hourly::flux', Date.UTC(2021, 0, 1))).rejects.toThrow(/incompatible grids/);
  });

  it('selects raster integration support before its end label and keeps CF point variables independent', async () => {
    const begin = Date.UTC(2020, 0, 1);
    const native: NetCDFInfo = { ...info,
      coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, values: new Float64Array([1, 2]),
        cellBounds: { start: new Float64Array([begin, begin + 3600000]), end: new Float64Array([begin + 3600000, begin + 7200000]) } } : coord),
      variables: ['point', 'mean'].map(name => ({ ...info.variables[0]!, name, attrs: { units: 'K', cell_methods: `time: ${name}` } })) };
    const feature = new DataFeature(new STACFeature({ id: 'mixed', sourceHref: 'https://example.org/mixed.json', properties: {}, assets: {
      data: { href: 'mixed.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T01:00:00Z', end_datetime: '2020-01-01T02:00:00Z',
        'cube:dimensions': { time: { type: 'temporal', step: 'PT1H', extent: ['2020-01-01T01:00:00Z', '2020-01-01T02:00:00Z'], 'obs:integration': { start: { hours: -1 }, end: {} } } },
        'cube:variables': Object.fromEntries(['point', 'mean'].map(name => [name, { type: 'data', dimensions: ['time', 'lat', 'lon'] }])) },
    } }));
    const client = { open: vi.fn(async () => native), chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    expect((await source.frame('data::mean', begin + 1800000))?.timeIndex).toBe(0);
    expect(await source.frame('data::point', begin + 1800000)).toBeUndefined();
    const point = await source.frame('data::point', begin + 3600000);
    expect(point?.timeAxis?.integration).toBe('instantaneous');
    expect(point?.timeAxis?.bounds).toBeUndefined();
    expect(point?.timeAxis?.cellBounds).toBeDefined();
  });
  it('uses producer fixed-offset monthly sampling and integration without shifting decoded CF timestamps twice', async () => {
    const expected = ['2019-12-31T22:00:00Z', '2020-01-31T22:00:00Z', '2020-02-29T22:00:00Z'].map(Date.parse);
    const native: NetCDFInfo = { coords: info.coords.map(coord => coord.name === 'time'
      ? { ...coord, values: new Float64Array([0, 744, 1440]), attrs: { units: 'hours since 2020-01-01 00:00:00+02:00', calendar: 'proleptic_gregorian' } } : coord),
      variables: [{ ...info.variables[0]!, shape: [3, 2, 2] }] };
    const feature = new DataFeature(new STACFeature({ id: 'local-months', sourceHref: 'https://example.org/months.json', properties: {}, assets: {
      data: { href: 'months.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00+02:00', end_datetime: '2020-03-31T23:59:59+02:00',
        'cube:variables': { flux: { type: 'data', dimensions: ['time', 'lat', 'lon'] } },
        'cube:dimensions': { time: { type: 'temporal', extent: [new Date(expected[0]!).toISOString(), new Date(expected[2]!).toISOString()], step: 'P1M',
          'obs:origin': '2020-01-01T00:00:00+02:00', 'obs:timezone_offset': 120, 'obs:integration': { start: {}, end: { months: 1 } } } } },
    } }));
    const client = { open: vi.fn(async () => native), chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
    const frame = await source.frame(source.variables[0]!.name, expected[1]!);
    expect(frame?.times).toEqual(expected);
    expect(frame?.timeIndex).toBe(1);
    expect(frame?.asset.timeAxis?.timezoneOffsetMinutes).toBe(120);
    expect(Array.from(frame!.timeAxis!.bounds!.end)).toEqual([...expected.slice(1), Date.parse('2020-03-31T22:00:00Z')]);
  });
  it('preserves instantaneous raster metadata alongside shared native coordinate cells', async () => {
    const metadata = cubeMetadata(info);
    metadata['cube:dimensions'].time = { type: 'temporal', extent: ['2020-01-01T00:00:00Z', '2020-01-01T01:00:00Z'], step: 'PT1H', 'obs:integration': 'instantaneous' };
    const feature = new DataFeature(new STACFeature({ id: 'points', sourceHref: 'https://example.org/points.json', properties: {}, assets: {
      data: { href: 'points.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T01:59:59Z', ...metadata },
    } }));
    for (const bounded of [false, true]) {
      const native: NetCDFInfo = { ...info, coords: info.coords.map(coord => coord.name === 'time' && bounded
        ? { ...coord, cellBounds: { start: new Float64Array([Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1, 1)]), end: new Float64Array([Date.UTC(2020, 0, 1, 1), Date.UTC(2020, 0, 1, 2)]) } } : coord) };
      const client = { open: vi.fn(async () => native), chunk: vi.fn(), dispose: vi.fn() };
      const source = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
      const asset = source.groups[0]!.assets[0]!;
      const frame = await source.frame(source.variables[0]!.name, Date.UTC(2020, 0, 1));
      expect(frame?.timeAxis?.integration).toBe('instantaneous');
      expect(frame?.timeAxis?.bounds).toBeUndefined();
      expect(!!asset.timeAxis?.cellBounds).toBe(bounded);
    }
  });
  it('renders annual frames and their legend from nominal year dots despite offset native bounds', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const native = (year: number): NetCDFInfo => ({ coords: info.coords.map(coord => coord.name === 'time'
      ? { ...coord, values: new Float64Array([182.5 * 86400 + 600]), attrs: { units: `seconds since ${year}-01-01` },
        cellBounds: { start: new Float64Array([Date.UTC(year, 0, 1, 0, 40)]), end: new Float64Array([Date.UTC(year, 11, 31, 23, 40)]) } } : coord),
      variables: [{ ...info.variables[0]!, shape: [1, 2, 2], attrs: { units: 'mol m-2 year-1', cell_methods: 'time: sum' } }] });
    const feature = new DataFeature(new STACFeature({ id: 'annual-offset', sourceHref: 'https://example.org/annual.json', properties: {},
      assets: Object.fromEntries([2020, 2021].map(year => [`${year}-yearly`, { href: `${year}.nc`, type: 'application/netcdf', roles: ['data'],
        start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-12-31T23:59:59Z`, ...cubeMetadata(native(year)) }])) }));
    const client = { open: vi.fn(async (href: string) => native(href.endsWith('2021.nc') ? 2021 : 2020)), chunk: vi.fn(async () => ({
      values: new Float64Array([-5, 0, 5, NaN]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
    const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: [{ id: 'b', featureId: 'a', variable: 'yearly::flux' }], source },
      global: { stubs: { CatalogMap: true } } });
    try {
      const display = () => wrapper.getComponent({ name: 'RasterLegend' }).props('raster') as RasterDisplay;
      // The latest year's nominal dot is selected at once, so its raster, legend and compatibility notice appear without any interaction.
      await vi.waitFor(() => expect(wrapper.text()).toContain('Emergency STAC metadata fix applied'));
      await vi.waitFor(() => expect(wrapper.find('.raster-legend').exists()).toBe(true));
      expect((wrapper.get('.map-time-handle').element as HTMLInputElement).value).toBe(String(Date.UTC(2021, 0, 1)));
      expect(display().frame.asset.key).toBe('2021-yearly');
      expect(display().maximum).toBe(15);
      expect(Array.from(await rasterTilePixels(display().frame, 0, 0, 15)).filter((value, index) => index % 4 === 3 && value === 255)).toHaveLength(3);
      expect(display().frame.timeAxis!.bounds!.start[0]).toBe(Date.UTC(2021, 0, 1, 0, 40));
      await wrapper.setProps({ layers: [
        { id: 'b', featureId: 'a', variable: 'yearly::flux' },
        { id: 'c', compute: { kind: 'multiply', left: 'b', right: 'b' }, name: 'Squared flux' },
        { id: 'd', compute: { kind: 'multiply', left: 'c', right: 'b' }, name: 'Cubed flux' },
      ] });
      await vi.waitFor(() => expect(wrapper.findAll('.raster-legend')).toHaveLength(3));
      const timeLayers = () => wrapper.getComponent({ name: 'TimeRangeTimeline' }).props('mapTimeLayers') as { id: string; times: number[]; selected?: number }[];
      expect(timeLayers().map(layer => layer.selected)).toEqual(Array(3).fill(Date.UTC(2021, 0, 1)));
      expect(timeLayers().every(layer => layer.times.includes(layer.selected!))).toBe(true);
      const availability = timeLayers().map(layer => layer.times);
      await wrapper.get('[aria-label="Previous map frame"]').trigger('click');
      await vi.waitFor(() => expect(display().frame.asset.key).toBe('2020-yearly'));
      expect(timeLayers().map(layer => layer.selected)).toEqual(Array(3).fill(Date.UTC(2020, 0, 1)));
      expect(display().frame.timeAxis!.bounds!.start[0]).toBe(Date.UTC(2020, 0, 1, 0, 40));
      // Availability is reused across map-time steps (only the selection moves), so the timeline does not regroup it.
      timeLayers().forEach((layer, index) => expect(layer.times).toBe(availability[index]));
      expect(wrapper.find('.raster-legend').exists()).toBe(true);
      await wrapper.get('[aria-label="Next map frame"]').trigger('click');
      await vi.waitFor(() => expect(display().frame.asset.key).toBe('2021-yearly'));
      const raster = await inspectNetCDFFeature(feature, href => href, client, vi.fn());
      expect(await raster.frame('yearly::flux', Date.UTC(2020, 0, 1, 0, 20))).toBeUndefined();
      expect(await raster.frame('yearly::flux', Date.UTC(2022, 0, 1))).toBeUndefined();
      raster.groups[0]!.id = 'hourly';
      raster.groups[0]!.variables[0]!.name = 'hourly::flux';
      expect(await raster.frame('hourly::flux', Date.UTC(2020, 0, 1))).toBeUndefined();
    } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
  });
  it.each(['origin', 'instantaneous'] as const)('retains annual timestamps with explicit %s metadata instead of snapping to New Year midnight', async declaration => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const instant = Date.UTC(2020, 0, 1, 0, 40);
    const native: NetCDFInfo = { coords: info.coords.map(coord => coord.name === 'time'
      ? { ...coord, values: new Float64Array([2400]), attrs: { units: 'seconds since 2020-01-01', calendar: 'proleptic_gregorian' } } : coord),
      variables: [{ ...info.variables[0]!, shape: [1, 2, 2] }] };
    const metadata = cubeMetadata(native);
    metadata['cube:dimensions'].time = { type: 'temporal', extent: [new Date(instant).toISOString(), new Date(instant).toISOString()], step: 'P1Y',
      ...(declaration === 'origin' ? { 'obs:origin': new Date(instant).toISOString() } : { 'obs:integration': 'instantaneous' }) };
    const feature = new DataFeature(new STACFeature({ id: 'phase', sourceHref: 'https://example.org/phase.json', properties: {}, assets: {
      '2020-yearly': { href: '2020.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z', ...metadata },
    } }));
    const client = { open: vi.fn(async () => native), chunk: vi.fn(async () => ({ values: new Float64Array([1, 2, 3, 4]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
    const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: [
      { id: 'b', featureId: 'a', variable: 'yearly::flux' },
      { id: 'c', compute: { kind: 'multiply', left: 'b', right: 'b' } },
    ], source }, global: { stubs: { CatalogMap: true } } });
    try {
      await vi.waitFor(() => expect(wrapper.find('.map-time-label').text()).toContain('00:40:00 UTC'));
      expect((wrapper.get('.map-time-handle').element as HTMLInputElement).value).toBe(String(instant));
      expect(wrapper.getComponent({ name: 'TimeRangeTimeline' }).props('mapTimeLayers').map((layer: { selected?: number }) => layer.selected)).toEqual([instant, instant]);
    } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
  });
  it.each([
    { id: 'jsbach-himmeli-co2-flux', group: 'hourly', units: 'mol(CO2) m-2(grid box) s-1', maximum: 0.00001 },
    { id: 'other', group: 'hourly', units: 'mol(CO2) m-2(grid box) s-1', maximum: 1 },
    { id: 'jsbach-himmeli-co2-flux', group: 'hourly', units: 'gC m-2 hr-1', maximum: 1 },
    { id: 'jsbach-himmeli-co2-flux', group: 'yearly', units: 'mol m-2 year-1', maximum: 15 },
  ])('sets a stable scale for $id $group in $units and preserves manual overrides', async ({ id, group, units, maximum }) => {
    const native: NetCDFInfo = { ...info, variables: [{ ...info.variables[0]!, name: 'CO2_flux_net', attrs: { units } }] };
    const feature = new DataFeature(new STACFeature({ id, sourceHref: 'https://example.org/scale.json', properties: {}, assets: {
      [`2020-${group}`]: { href: '2020.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z', ...cubeMetadata(native) },
    } }));
    const client = { open: vi.fn(async () => native), chunk: vi.fn(async () => ({ values: new Float64Array([NaN, 0.0000001, -0.0000004, 0.0000011]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
    const scope = effectScope();
    try {
      const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href }], () => [{ id: 'b', featureId: 'a', variable: `${group}::CO2_flux_net` }], href => href, source))!;
      await vi.waitFor(() => expect(viewer.rasters.value[0]?.maximum).toBe(maximum));
      viewer.stepMapTime(1);
      await vi.waitFor(() => expect(viewer.rasters.value[0]?.frame.timeIndex).toBe(1));
      expect(viewer.rasters.value[0]!.maximum).toBe(maximum);
      viewer.colorMaximum.b = 0.00002;
      viewer.stepMapTime(-1);
      await vi.waitFor(() => expect(viewer.rasters.value[0]?.frame.timeIndex).toBe(0));
      expect(viewer.rasters.value[0]!.maximum).toBe(0.00002);
      expect(client.chunk).not.toHaveBeenCalled();
    } finally { scope.stop(); }
  });
  it('gives a layer id that switches to other data (via an empty view) that data\'s default scale, not the previous one', async () => {
    const make = (id: string, units: string) => {
      const native: NetCDFInfo = { ...info, variables: [{ ...info.variables[0]!, name: 'CO2_flux_net', attrs: { units } }] };
      const feature = new DataFeature(new STACFeature({ id, sourceHref: `https://example.org/${id}.json`, properties: {}, assets: {
        '2020-yearly': { href: `${id}.nc`, type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z', ...cubeMetadata(native) },
      } }));
      return { feature, native };
    };
    const first = make('jsbach-himmeli-co2-flux', 'mol m-2 year-1');
    const second = make('other', 'gC m-2 hr-1');
    const client = (native: NetCDFInfo) => ({ open: vi.fn(async () => native), chunk: vi.fn(async () => ({ values: new Float64Array([0, 1, 2, 3]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() });
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockImplementation(async href => href === first.feature.href ? first.feature : second.feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) =>
      inspectNetCDFFeature(feature, resolve, client(feature === first.feature ? first.native : second.native), report));
    const step = ref(0);
    const scope = effectScope();
    try {
      const viewer = scope.run(() => useLayerViewer(
        () => step.value === 0 ? [{ id: 'a', href: first.feature.href }] : step.value === 2 ? [{ id: 'c', href: second.feature.href }] : [],
        () => step.value === 0 ? [{ id: 'flux', featureId: 'a', variable: 'yearly::CO2_flux_net' }]
          : step.value === 2 ? [{ id: 'flux', featureId: 'c', variable: 'yearly::CO2_flux_net' }] : [],
        href => href, source))!;
      await vi.waitFor(() => expect(viewer.rasters.value[0]?.maximum).toBe(15));
      step.value = 1;
      await vi.waitFor(() => expect(viewer.rasters.value).toEqual([]));
      step.value = 2;
      await vi.waitFor(() => expect(viewer.rasters.value[0]?.frame.variable.attrs.units).toBe('gC m-2 hr-1'));
      expect(viewer.rasters.value[0]!.maximum).toBe(1);
      expect(viewer.colorDefaults.flux).toEqual({ maximum: 1, minimum: undefined });
    } finally { scope.stop(); }
  });
  it('shows Time for a lone dated raster without a time axis and keeps its date dot once its frame loads', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    // Like a single-band GeoTIFF: a dated asset (2017) whose raster has no time axis.
    const staticInfo = { ...info, coords: info.coords.slice(1), variables: [{ ...info.variables[0]!, dims: ['lat', 'lon'], shape: [2, 2], chunks: [2, 2] }] };
    const stock = new DataFeature(new STACFeature({ id: 'stock', sourceHref: 'https://example.org/stock.json', properties: {}, assets: {
      grid: { href: 'stock.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2017-01-01T00:00:00Z', end_datetime: '2017-12-31T00:00:01Z', ...cubeMetadata(staticInfo) },
    } }));
    const hourly = new DataFeature(new STACFeature({ id: 'hourly', sourceHref: 'https://example.org/hourly.json', properties: {}, assets: {
      '2020-hourly': { href: '2020.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T01:59:59Z', ...cubeMetadata(info) },
    } }));
    const client = { open: vi.fn(async (href: string) => href.endsWith('stock.nc') ? staticInfo : info),
      chunk: vi.fn(async (href: string) => href.endsWith('stock.nc') ? { values: new Float64Array([1, 2, 3, 4]), shape: [2, 2], origin: [0, 0] }
        : { values: new Float64Array([1, 2, 3, 4]), shape: [1, 2, 2], origin: [0, 0, 0] }), dispose: vi.fn() };
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockImplementation(async href => href === stock.href ? stock : hourly);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
    const stockLayer = { id: 'd', featureId: 's', variable: 'grid::flux' };
    const wrapper = mount(MapDataViewer, { props: { features: [{ id: 's', href: stock.href }], layers: [stockLayer], source }, global: { stubs: { CatalogMap: true } } });
    const timeLayers = () => wrapper.getComponent({ name: 'TimeRangeTimeline' }).props('mapTimeLayers') as { id: string; times: number[]; selected?: number }[];
    const year2017 = Date.UTC(2017, 0, 1);
    try {
      await vi.waitFor(() => expect(wrapper.find('.raster-legend').exists()).toBe(true));
      // The lone layer has a Time control with its date, selected at the dot rather than at the asset's end.
      expect(timeLayers()).toEqual([expect.objectContaining({ id: 'd', times: [year2017], selected: year2017 })]);
      expect((wrapper.get('.map-time-handle').element as HTMLInputElement).value).toBe(String(year2017));
      expect(wrapper.get('[aria-label="Next map frame"]').attributes('disabled')).toBeDefined();
      await wrapper.setProps({ features: [{ id: 's', href: stock.href }, { id: 'h', href: hourly.href }],
        layers: [stockLayer, { id: 'b', featureId: 'h', variable: 'hourly::flux' }] });
      await vi.waitFor(() => expect(timeLayers()).toHaveLength(2));
      const handle = wrapper.get('.map-time-handle');
      (handle.element as HTMLInputElement).value = String(year2017);
      await handle.trigger('input');
      // Selecting the stock's date loads its timeless frame; its availability dot must remain.
      await vi.waitFor(() => expect(timeLayers()[0]).toMatchObject({ id: 'd', selected: year2017 }));
      expect(timeLayers()[0]!.times).toEqual([year2017]);
    } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
  });
  it('uses the combined raster-only timeline and steps across gaps between subannual assets', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const laterInfo: NetCDFInfo = { ...info, coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, attrs: { ...coord.attrs, units: 'hours since 2022-01-01' } } : coord) };
    const feature = new DataFeature(new STACFeature({ id: 'gaps', sourceHref: 'https://example.org/gaps.json', properties: {}, assets: {
      '2020-hourly': { href: '2020.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T01:59:59Z', ...cubeMetadata(info) },
      '2022-hourly': { href: '2022.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2022-01-01T00:00:00Z', end_datetime: '2022-01-01T01:59:59Z', ...cubeMetadata(laterInfo) },
    } }));
    const client = { open: vi.fn(async (href: string) => href.endsWith('2022.nc') ? laterInfo : info), chunk: vi.fn(async () => ({ values: new Float64Array([1, 2, 3, 4]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
    const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: [{ id: 'b', featureId: 'a', variable: 'hourly::flux' }], source }, global: { stubs: { CatalogMap: true } } });
    const expectTime = async (time: number) => vi.waitFor(() => expect((wrapper.get('.map-time-handle').element as HTMLInputElement).value).toBe(String(time)));
    try {
      await vi.waitFor(() => expect(wrapper.find('.raster-legend').exists()).toBe(true));
      await expectTime(Date.UTC(2022, 0, 1, 1));
      expect(wrapper.find('.range-timeline.raster-only').exists()).toBe(true);
      expect(wrapper.findAll('.handle-date, .range-fill, .chart-handle-icon, .year-timeline, .map-instant, .frame-slider')).toHaveLength(0);
      expect(wrapper.get('[aria-label="Next map frame"]').attributes('disabled')).toBeDefined();
      const handle = wrapper.get('.map-time-handle');
      (handle.element as HTMLInputElement).value = String(Date.UTC(2020, 0, 1));
      await handle.trigger('input');
      await expectTime(Date.UTC(2020, 0, 1));
      // Wait until the 2020 frame is loaded so its native hourly availability is known before stepping.
      await vi.waitFor(() => expect(wrapper.getComponent({ name: 'TimeRangeTimeline' }).props('mapTimeLayers')[0].selected).toBe(Date.UTC(2020, 0, 1)));
      await wrapper.get('[aria-label="Next map frame"]').trigger('click');
      await expectTime(Date.UTC(2020, 0, 1, 1));
      expect(wrapper.get('.map-time-label').text()).toContain('01:00:00 UTC');
      await wrapper.get('[aria-label="Next map frame"]').trigger('click');
      await expectTime(Date.UTC(2022, 0, 1));
      await wrapper.get('[aria-label="Previous map frame"]').trigger('click');
      await expectTime(Date.UTC(2020, 0, 1, 1));
      await wrapper.get('[aria-label="Previous map frame"]').trigger('click');
      await expectTime(Date.UTC(2020, 0, 1));
      expect(wrapper.get('[aria-label="Previous map frame"]').attributes('disabled')).toBeDefined();
    } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
  });
  it('moves the map-time selector at once while frames load, and accumulates quick steps', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
    vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
    const laterInfo: NetCDFInfo = { ...info, coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, attrs: { ...coord.attrs, units: 'hours since 2022-01-01' } } : coord) };
    const feature = new DataFeature(new STACFeature({ id: 'slow', sourceHref: 'https://example.org/slow.json', properties: {}, assets: {
      '2020-hourly': { href: '2020.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-01-01T01:59:59Z', ...cubeMetadata(info) },
      '2022-hourly': { href: '2022.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2022-01-01T00:00:00Z', end_datetime: '2022-01-01T01:59:59Z', ...cubeMetadata(laterInfo) },
    } }));
    let release = () => {};
    const slow = new Promise<void>(resolve => { release = resolve; });
    const client = { open: vi.fn(async (href: string) => { if (href.endsWith('2022.nc')) return laterInfo; await slow; return info; }),
      chunk: vi.fn(async () => ({ values: new Float64Array([1, 2, 3, 4]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
    const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: [{ id: 'b', featureId: 'a', variable: 'hourly::flux' }], source }, global: { stubs: { CatalogMap: true } } });
    const handle = () => wrapper.get('.map-time-handle').element as HTMLInputElement;
    try {
      await vi.waitFor(() => expect(wrapper.find('.raster-legend').exists()).toBe(true));
      await vi.waitFor(() => expect(handle().value).toBe(String(Date.UTC(2022, 0, 1, 1))));
      const previous = wrapper.get('[aria-label="Previous map frame"]');
      await previous.trigger('click');
      await previous.trigger('click');
      // The 2020 file is still opening, yet both steps show at once; before it opens, its known availability is its start.
      expect(handle().value).toBe(String(Date.UTC(2020, 0, 1)));
      expect(wrapper.get('.map-time-label').text()).toContain('2020');
      handle().value = String(Date.UTC(2022, 0, 1, 0, 20));
      await wrapper.get('.map-time-handle').trigger('input');
      expect(handle().value).toBe(String(Date.UTC(2022, 0, 1)));
      expect(wrapper.get('.map-time-label').text()).toContain('00:00:00 UTC');
      expect(client.open.mock.calls.filter(([href]) => String(href).endsWith('2020.nc')).length).toBeLessThanOrEqual(1);
    } finally { release(); wrapper.unmount(); vi.unstubAllGlobals(); }
  });
  it('includes all CIF-FLEXPART yearly partitions in one monthly variable without inspecting NetCDF until rendering', async () => {
    const nativeForYear = (year: number): NetCDFInfo => ({ ...info, variables: [{ ...info.variables[0]!, name: 'Optimized_CO2_flux', shape: [12, 2, 2] }],
      coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, values: Float64Array.from({ length: 12 }, (_, month) => (Date.UTC(year, month, 1) - Date.UTC(year, 0, 1)) / 86400000), attrs: { units: `days since ${year}-01-01` } } : { ...coord, attrs: {} }) });
    const native = nativeForYear(2020);
    const years = [2024, 2020, 2021, 2019, 2023, 2022];
    const feature = new DataFeature(new STACFeature({ id: 'cif-flexpart-co2', sourceHref: 'https://example.org/collection.json', properties: {
      'cube:variables': [{ name: 'Optimized_CO2_flux', unit: 'gC m-2 hr-1', description: 'Optimized total CO2 flux from CIF-FLEXPART inversion' }],
      'cube:dimensions': { lat: { type: 'spatial', axis: 'y' }, lon: { type: 'spatial', axis: 'x' }, time: { type: 'temporal' } },
    }, assets: Object.fromEntries(years.map(year => [String(year), { href: `${year}.nc`, type: 'application/netcdf', roles: ['data'] }])) }));
    const before = JSON.stringify(feature.stac.raw);
    const client = { open: vi.fn(async (href: string) => nativeForYear(Number(/(\d{4})\.nc$/.exec(href)![1]))), chunk: vi.fn(async () => ({ values: new Float64Array([1, 2, 3, 4]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
    const report = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const scope = effectScope();
    try {
      const source = await inspectNetCDFFeature(feature, href => href, client, report);
      expect(client.open).not.toHaveBeenCalled();
      expect(client.chunk).not.toHaveBeenCalled();
      expect(source.groups).toHaveLength(1);
      expect(source.groups[0]!.assets.map(asset => asset.key)).toEqual(['2019', '2020', '2021', '2022', '2023', '2024']);
      expect(source.groups[0]!.assets.flatMap(asset => asset.times ?? [])).toHaveLength(72);
      for (const asset of source.groups[0]!.assets) {
        const expected = Array.from({ length: 12 }, (_, month) => Date.UTC(Number(asset.key), month, 1));
        expect(asset.times).toEqual(expected);
        expect(source.rewrittenAssets[asset.key]).toMatchObject({ 'cube:dimensions': {
          lat: { type: 'spatial', axis: 'y' }, lon: { type: 'spatial', axis: 'x' },
          time: { type: 'temporal', step: 'P1M', extent: [new Date(expected[0]!).toISOString(), new Date(expected[11]!).toISOString()], values: expected.map(time => new Date(time).toISOString()) },
        } });
      }
      expect(source.variables.map(variable => variable.name)).toEqual(['monthly::Optimized_CO2_flux']);
      expect(source.rewrites[1]!.message).toContain('All years are included together');
      expect(source.rewrites[1]!.diff).toContain('"P1M"');
      expect(source.rewrites[1]!.diff).toContain('2020-03-01T00:00:00.000Z');
      expect(source.variables[0]!.metadata).toMatchObject({ unit: 'gC m-2 hr-1', description: 'Optimized total CO2 flux from CIF-FLEXPART inversion', dimensions: ['lat', 'lon', 'time'] });
      expect(source.rewrites[0]!.message).toContain('No NetCDF metadata was read');
      expect(source.rewrites[0]!.message).toMatch(/^Emergency STAC metadata fix/);
      expect(source.rewrites[0]!.message).toContain('Published STAC and data values are unchanged');
      expect(source.rewrites[0]!.diff).toContain('"dimensions"');
      const api = createFeatureSource();
      vi.spyOn(api, 'loadViewerFeature').mockResolvedValue(feature);
      vi.spyOn(api, 'inspectFeatureNetCDF').mockResolvedValue(source);
      const viewer = scope.run(() => useLayerViewer(() => [{ id: 'a', href: feature.href }], () => [{ id: 'b', featureId: 'a', variable: '2020::Optimized_CO2_flux' }], href => href, api))!;
      await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(1));
      expect(viewer.rasterBounds.value).toEqual([Date.UTC(2019, 0, 1), Date.UTC(2025, 0, 1)]);
      expect(viewer.mapTime.value).toBe(Date.UTC(2024, 11, 1));
      expect(viewer.rasters.value[0]!.frame.asset.key).toBe('2024');
      expect(viewer.rasters.value[0]!.frame.timeIndex).toBe(11);
      expect(viewer.rasterLayers.value[0]!.variable).toBe('monthly::Optimized_CO2_flux');
      expect(viewer.sessions.value[0]!.state.selected).toEqual(['monthly::Optimized_CO2_flux']);
      viewer.stepMapTime(-1);
      await vi.waitFor(() => expect(viewer.rasters.value[0]?.frame.timeIndex).toBe(10));
      for (const year of [...years].sort()) {
        const frame = await source.frame('monthly::Optimized_CO2_flux', Date.UTC(year, 11, 31));
        expect(frame?.asset.key).toBe(String(year));
        expect(frame?.timeIndex).toBe(11);
        expect(frame?.axes).toEqual({ x: 2, y: 1, time: 0 });
      }
      expect(await source.frame('monthly::Optimized_CO2_flux', Date.UTC(2025, 0, 1))).toBeUndefined();
      expect((await source.frame('2019::Optimized_CO2_flux', Date.UTC(2024, 11, 1)))?.asset.key).toBe('2024');
      const dimensions = feature.effectiveProperties['cube:dimensions'] as Record<string, unknown>;
      expect(rasterAxes(native, native.variables[0]!, { ...dimensions, lon: { type: 'spatial', axis: 'x', reference_system: 3067 } })).toBeUndefined();
      expect(rasterAxes({ ...native, coords: native.coords.map(coord => coord.name === 'lat' ? { ...coord, attrs: { units: 'm' } } : coord) }, native.variables[0]!, dimensions)).toBeUndefined();
      expect(native.coords[1]!.attrs).toEqual({});
      expect(JSON.stringify(feature.stac.raw)).toBe(before);
    } finally { scope.stop(); warn.mockRestore(); }
  });
  it('prepopulates JSBACH hourly availability from the inspected cadence without opening other years', async () => {
    const native = { ...info, coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, attrs: { units: 'hours since 2019-01-01 00:40:00' } } : coord) };
    const later = { ...info, coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, values: new Float64Array([0, 2]), attrs: { units: 'hours since 2020-01-01 00:40:00' } } : coord) };
    const feature = new DataFeature(new STACFeature({ id: 'jsbach-himmeli-co2-flux', sourceHref: 'https://example.org/item.json', properties: {}, assets: Object.fromEntries([2019, 2020, 2021].map(year => [`${year}-hourly`, {
      href: `${year}.nc`, type: 'application/netcdf', roles: ['data'], start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-12-31T23:59:59Z`, ...cubeMetadata(native),
    }])) }));
    const before = JSON.stringify(feature.stac.raw);
    const client = { open: vi.fn(async (href: string) => href.endsWith('2020.nc') ? later : native), chunk: vi.fn(), dispose: vi.fn() };
    const report = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const source = await inspectNetCDFFeature(feature, href => href, client, report);
      expect(client.open).toHaveBeenCalledExactlyOnceWith('https://example.org/2019.nc');
      expect(client.chunk).not.toHaveBeenCalled();
      const assets = source.groups[0]!.assets;
      expect(assets[0]!.times).toEqual([Date.UTC(2019, 0, 1, 0, 40), Date.UTC(2019, 0, 1, 1, 40)]);
      expect(assets[1]!.times).toHaveLength(8784);
      expect(assets[1]!.times).toContain(Date.UTC(2020, 1, 29, 12, 40));
      expect(assets[1]!.times?.at(-1)).toBe(Date.UTC(2020, 11, 31, 23, 40));
      expect(assets[2]!.times).toHaveLength(8760);
      expect(source.rewrittenAssets['2020-hourly']).toMatchObject({ 'cube:dimensions': { time: { step: 'PT1H', extent: ['2020-01-01T00:40:00.000Z', '2020-12-31T23:40:00.000Z'] } } });
      expect(report).toHaveBeenCalledOnce();
      expect(source.rewrites[0]!.message).toContain('Emergency STAC metadata fix');
      expect(source.rewrites[0]!.diff).toContain('PT1H');
      await source.open(assets[1]!);
      expect(assets[1]!.times).toEqual([Date.UTC(2020, 0, 1, 0, 40), Date.UTC(2020, 0, 1, 2, 40)]);
      expect(JSON.stringify(feature.stac.raw)).toBe(before);
    } finally { warn.mockRestore(); }
  });
  it.each([
    { id: 'other-hourly-dataset', values: [0, 1] },
    { id: 'jsbach-himmeli-co2-flux', values: [0, 1, 3] },
    { id: 'jsbach-himmeli-co2-flux', values: [0, 2, 4] },
  ])('does not infer hourly availability for $id with reference coordinates $values', async ({ id, values }) => {
    const native = { ...info, coords: info.coords.map(coord => coord.name === 'time' ? { ...coord, values: new Float64Array(values) } : coord) };
    const feature = new DataFeature(new STACFeature({ id, sourceHref: 'https://example.org/item.json', properties: {}, assets: Object.fromEntries([2020, 2021].map(year => [`${year}-hourly`, {
      href: `${year}.nc`, type: 'application/netcdf', roles: ['data'], start_datetime: `${year}-01-01T00:00:00Z`, end_datetime: `${year}-12-31T23:59:59Z`, ...cubeMetadata(native),
    }])) }));
    const client = { open: vi.fn(async () => native), chunk: vi.fn(), dispose: vi.fn() };
    const report = vi.fn();
    const source = await inspectNetCDFFeature(feature, href => href, client, report);
    expect(source.groups[0]!.assets[1]!.times).toBeUndefined();
    expect(report).not.toHaveBeenCalled();
    if (id === 'other-hourly-dataset') expect(client.open).not.toHaveBeenCalled();
  });
  it('recovers invalid annual coverage from CF bounds before listing years without changing published STAC', async () => {
    const annual: NetCDFInfo = { coords: [{ name: 'time', dim: 'time', values: new Float64Array([182.5]), attrs: { units: 'days since 2018-01-01', bounds: 'time_bnds' } }, ...info.coords.slice(1)],
      variables: [info.variables[0]!, { name: 'time_bnds', dims: ['time', 'bnds'], shape: [1, 2], chunks: [1, 2], nativeChunks: true, attrs: {} }] };
    const feature = new DataFeature(new STACFeature({ id: 'annual', sourceHref: 'https://example.org/item.json', properties: {}, assets: {
      '2018-yearly': { href: '2018.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2018-01-01T00:00:00Z', end_datetime: '2015-18-31T23:59:59Z', ...cubeMetadata(annual) },
    } }));
    const before = JSON.stringify(feature.stac.raw);
    const client = { open: vi.fn(async () => annual), dispose: vi.fn(), chunk: vi.fn(async () => ({ values: new Float64Array([0, 365]), shape: [1, 2], origin: [0, 0] })) };
    const report = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const source = await inspectNetCDFFeature(feature, href => href, client, report);
      expect(source.groups[0]!.assets[0]!.end).toBe(Date.UTC(2019, 0, 1));
      expect((await source.frame('yearly::flux', Date.UTC(2018, 6, 1)))?.asset.key).toBe('2018-yearly');
      expect(client.chunk).toHaveBeenCalledExactlyOnceWith('https://example.org/2018.nc', 'time_bnds', [0, 0]);
      expect(report).toHaveBeenCalledOnce();
      expect(source.rewrites[0]!.message).toContain('invalid temporal coverage');
      expect(source.rewrites[0]!.message).toMatch(/^Emergency STAC metadata fix/);
      expect(source.rewrites[0]!.message).toContain('Published STAC and data values are unchanged');
      expect(source.rewrites[0]!.diff).toContain('2018-12-31T23:59:59.000Z');
      expect(JSON.stringify(feature.stac.raw)).toBe(before);
    } finally { warn.mockRestore(); }
  });
  it('uses human-readable variable labels with metadata and name fallbacks', () => {
    const frame: NetCDFFrame = { info, variable: { ...info.variables[0]!, attrs: { long_name: ' Total ecosystem flux ', description: 'Native description' } }, axes: { x: 2, y: 1, time: 0 }, timeIndex: 0, times: [], selection: 'data::flux',
      asset: { key: 'data', href: 'https://example.org/a.nc', start: 0, end: 1, metadata: { 'cube:variables': { flux: { description: 'Catalog description', title: 'Catalog title' } } } },
      client: { open: vi.fn(), chunk: vi.fn(), dispose: vi.fn() } };
    expect(rasterVariableLabel(frame)).toBe('Total ecosystem flux');
    frame.variable.attrs.long_name = ' ';
    expect(rasterVariableLabel(frame)).toBe('Native description');
    frame.variable.attrs.description = undefined;
    expect(rasterVariableLabel(frame)).toBe('Catalog description');
    frame.asset.metadata['cube:variables'] = { flux: { title: 'Catalog title' } };
    expect(rasterVariableLabel(frame)).toBe('Catalog title');
    frame.asset.metadata['cube:variables'] = [{ name: 'flux' }];
    expect(rasterVariableLabel(frame)).toBe('flux');
  });
  it('loads visible rasters despite a saturated basemap queue and drops stale queued tiles', async () => {
    const basemapResult = Promise.withResolvers<Uint8Array>();
    const basemap = Array.from({ length: 16 }, (_, index) => new DataTile({ tileCoord: [0, index, 0], loader: () => basemapResult.promise }));
    const shared = new TileQueue(() => 0, () => {});
    basemap.forEach(tile => { tile.key = 'basemap'; shared.enqueue([tile, 'basemap', [0, 0], 1]); });
    shared.loadMoreTiles(16, 16);
    expect(shared.getTilesLoading()).toBe(16);
    const pending = Array.from({ length: 6 }, () => Promise.withResolvers<Uint8Array>());
    const loader = vi.fn((_zoom: number, column: number) => pending[column]!.promise);
    const source = new DataTileSource({ projection: 'EPSG:4326', loader, tileGrid: new TileGrid({ origin: [0, 1], resolutions: [1], tileSize: 1, extent: [0, 0, 6, 1] }) });
    const layer = new TileLayer({ source });
    const projection = getProjection('EPSG:4326')!;
    const tiles = pending.map((_, index) => source.getTile(0, index, 0, 1, projection)!);
    tiles.forEach((tile, index) => layer.getRenderer().getTileCache().set(String(index), tile));
    const wanted = Object.fromEntries(tiles.map(tile => [tile.getKey(), true]));
    const frame = { wantedTiles: { [getUid(source)]: wanted }, viewState: { projection, center: [0, 0] } } as FrameState;
    const render = vi.fn();
    const queue = createRasterTileQueue(render);
    try {
      shared.enqueue([tiles[0]!, getUid(source), [0, 0], 1]);
      shared.loadMoreTiles(16, 16);
      expect(tiles[0]!.getState()).toBe(TileState.IDLE);
      queue.update(frame, [layer]);
      queue.update(frame, [layer]);
      expect(loader).toHaveBeenCalledTimes(4);
      expect(tiles.map(tile => tile.getState())).toEqual([1, 1, 1, 1, 0, 0]);
      expect(shared.getTilesLoading()).toBe(16);
      delete wanted[tiles[5]!.getKey()];
      pending[0]!.resolve(new Uint8Array([1]));
      await vi.waitFor(() => expect(tiles[0]!.getState()).toBe(TileState.LOADED));
      expect(render).toHaveBeenCalled();
      queue.update(frame, [layer]);
      expect(loader).toHaveBeenCalledTimes(5);
      pending[1]!.reject(new Error('Tile failed'));
      await vi.waitFor(() => expect(tiles[1]!.getState()).toBe(TileState.ERROR));
      queue.update(frame, [layer]);
      expect(loader).toHaveBeenCalledTimes(5);
      expect(tiles[5]!.getState()).toBe(TileState.IDLE);
      queue.dispose();
      render.mockClear();
      pending.forEach(result => result.resolve(new Uint8Array([1])));
      await vi.waitFor(() => expect(tiles[4]!.getState()).toBe(TileState.LOADED));
      expect(render).not.toHaveBeenCalled();
    } finally {
      queue.dispose(); basemapResult.resolve(new Uint8Array([1])); pending.forEach(result => result.resolve(new Uint8Array([1])));
      shared.clear(); basemap.forEach(tile => tile.dispose()); layer.dispose(); source.dispose();
    }
  });
  it('presents rewrites as emergency session fixes with diagnostic diffs, not publication advice', async () => {
    const wrapper = mount(NetCDFNotice, { props: { rewrites: [{ asset: '2020-yearly', message: 'Recovered metadata', diff: '+cube:variables' }], compatibility: true, compact: true, detailsHref: '/en/catalog/?node=ecosystem.flux' } });
    try {
      expect(wrapper.get('[role="alert"]').text()).toContain('Emergency STAC metadata fix');
      expect(wrapper.get('[role="alert"]').text()).toContain('Published STAC is unchanged');
      expect(wrapper.findAll('a')).toHaveLength(1);
      expect(wrapper.get('a').attributes('href')).toBe('/en/catalog/?node=ecosystem.flux');
      expect(wrapper.find('details').exists()).toBe(false);
      expect(wrapper.find('pre').exists()).toBe(false);
      await wrapper.setProps({ detailsHref: undefined, compact: false });
      expect(wrapper.get('.author-details').attributes('open')).toBeDefined();
      expect(wrapper.get('pre').text()).toContain('+cube:variables');
      expect(wrapper.text()).toContain('Emergency fix details and JSON diff');
      expect(wrapper.text()).toContain('Emergency grouping assumptions');
      expect(wrapper.text()).not.toMatch(/Authors:|Author instructions|author patch|Recommended STAC|Publish separate|update the published/);
      await wrapper.setProps({ rewrites: [] });
      expect(wrapper.get('.netcdf-notice > [role="alert"]').text()).toContain('Emergency aggregation fix');
    } finally { wrapper.unmount(); }
  });
  it('pads partial north/west chunks and indexes transposed spatial axes correctly', async () => {
    const edgeInfo: NetCDFInfo = { coords: [
      { name: 'lon', dim: 'lon', values: new Float64Array([26, 25, 24]), attrs: { units: 'degrees_E' } },
      { name: 'lat', dim: 'lat', values: new Float64Array([60, 61, 62]), attrs: { units: 'degrees_N' } },
    ], variables: [{ name: 'flux', dims: ['lon', 'lat'], shape: [3, 3], chunks: [2, 2], nativeChunks: true, attrs: {} }] };
    const client = { open: vi.fn(), dispose: vi.fn(), chunk: vi.fn(async () => ({ values: new Float64Array([5]), shape: [1, 1], origin: [2, 2] })) };
    const frame: NetCDFFrame = { info: edgeInfo, variable: edgeInfo.variables[0]!, axes: { x: 0, y: 1, time: -1 }, timeIndex: 0, times: [], selection: 'data::flux',
      asset: { key: 'data', href: 'https://example.org/a.nc', start: NaN, end: NaN, metadata: {} }, client };
    const layout = rasterLayout(frame);
    expect([layout.padLeft, layout.padTop]).toEqual([1, 1]);
    const pixels = await rasterTilePixels(frame, 0, 0, 3);
    expect(client.chunk).toHaveBeenCalledWith(frame.asset.href, 'flux', [1, 1]);
    expect([...pixels.slice(0, 12)]).toEqual(Array(12).fill(0));
    expect([...pixels.slice(12)]).toEqual([255, 214, 0, 255]);
    await rasterTilePixels(frame, -1, 0, 3);
    expect(client.chunk).toHaveBeenCalledTimes(1);
    expect(await createRasterProbe(frame)([24, 62])).toBe(5);
    expect(client.chunk).toHaveBeenLastCalledWith(frame.asset.href, 'flux', [1, 1]);
  });
  it('accepts float32 coordinate rounding and non-square SIF cells without changing probe indices', async () => {
    const native: NetCDFInfo = { coords: [
      { name: 'lat', dim: 'lat', values: Float64Array.from(new Float32Array([50.025, 50.075, 50.125])), attrs: { units: 'degrees_north' } },
      { name: 'lon', dim: 'lon', values: Float64Array.from(new Float32Array([-179.95, -179.85, -179.75])), attrs: { units: 'degrees_east' } },
    ], variables: [{ name: 'sif', dims: ['lat', 'lon'], shape: [3, 3], chunks: [3, 3], nativeChunks: true, attrs: {} }] };
    const frame: NetCDFFrame = { info: native, variable: native.variables[0]!, axes: { x: 1, y: 0, time: -1 }, timeIndex: 0, times: [], selection: 'data::sif',
      asset: { key: 'data', href: 'https://example.org/sif.zarr', start: NaN, end: NaN, metadata: {} },
      client: { open: vi.fn(), dispose: vi.fn(), chunk: vi.fn(async () => ({ values: new Float64Array([0, 1, 2, 3, 4, 5, 6, 7, 8]), shape: [3, 3], origin: [0, 0] })) } };
    expect(rasterLayout(frame).dx).toBeCloseTo(0.1);
    expect(rasterLayout(frame).dy).toBeCloseTo(0.05);
    expect(await createRasterProbe(frame)([-179.85, 50.075])).toBe(4);
    const warped = { ...frame, info: { ...native, coords: [native.coords[0]!, { ...native.coords[1]!, values: new Float64Array([-179.95, -179.8, -179.75]) }] } };
    expect(() => rasterLayout(warped)).toThrow('irregular');
  });
  it('preserves valid metadata without opening files and treats static rasters as timeless', async () => {
    const staticInfo = { ...info, coords: info.coords.slice(1), variables: [{ ...info.variables[0]!, dims: ['lat', 'lon'], shape: [2, 2], chunks: [2, 2] }] };
    const feature = new DataFeature(new STACFeature({ id: 'static', sourceHref: 'https://example.org/static.json', properties: {}, assets: {
      grid: { href: 'grid.nc', type: 'application/netcdf', roles: ['data'], ...cubeMetadata(staticInfo) },
    } }));
    const client = { open: vi.fn(async () => staticInfo), chunk: vi.fn(), dispose: vi.fn() };
    const report = vi.fn();
    const source = await inspectNetCDFFeature(feature, href => href, client, report);
    expect(client.open).not.toHaveBeenCalled();
    expect(report).not.toHaveBeenCalled();
    expect(source.variables[0]!.metadata!['viewer:time-dependent']).toBe(false);
    expect((await source.frame('grid::flux', Date.UTC(2040, 0, 1)))?.times).toEqual([]);
    expect(report).not.toHaveBeenCalled();
  });
  it('uses native chunk indices, flips north-up and leaves fill pixels transparent', async () => {
    const client = { open: vi.fn(), dispose: vi.fn(), chunk: vi.fn(async () => ({ values: new Float64Array([1, NaN, 3, 4]), shape: [1, 2, 2], origin: [1, 0, 0] })) };
    const frame: NetCDFFrame = { info, variable: info.variables[0]!, axes: { x: 2, y: 1, time: 0 }, timeIndex: 1, times: [0, 1], selection: 'hourly::flux',
      asset: { key: 'hourly', href: 'https://example.org/a.nc', start: 0, end: 2, metadata: {} }, client };
    expect(rasterLayout(frame).extent).toEqual([23.5, 59.5, 25.5, 61.5]);
    const pixels = await rasterTilePixels(frame, 0, 0, 3);
    expect(client.chunk).toHaveBeenCalledWith(frame.asset.href, 'flux', [1, 0, 0]);
    expect([...pixels.slice(0, 4)]).toEqual([255, 214, 0, 255]);
    expect(pixels[15]).toBe(0);
    expect(pixels[11]).toBe(255);
  });
  it('preserves CF time precision and rejects unsupported calendars', () => {
    expect(netCDFTimes(info.coords[0]!)).toEqual([Date.UTC(2020, 0, 1), Date.UTC(2020, 0, 1, 1)]);
    expect(nearestTimeIndex([0, 10, 20], 12)).toBe(1);
    expect(nearestTimeIndex([0, 10, 20], 15)).toBe(1);
    expect(nearestTimeIndex([0, 10, 20], 30)).toBe(2);
    expect(() => netCDFTimes({ ...info.coords[0]!, attrs: { ...info.coords[0]!.attrs, calendar: '360_day' } })).toThrow(/calendar/);
    expect(validCubeVariables([{ name: 'flux' }])).toBe(false);
    expect(validCubeVariables(cubeMetadata(info)['cube:variables'])).toBe(true);
  });
  it('probes native values with time offsets, caches the hovered chunk and ignores fill/outside cells', async () => {
    const client = { open: vi.fn(), dispose: vi.fn(), chunk: vi.fn(async () => ({ values: new Float64Array([9, 9, 9, 9, 1, NaN, 3, 4]), shape: [2, 2, 2], origin: [0, 0, 0] })) };
    const frame: NetCDFFrame = { info, variable: { ...info.variables[0]!, chunks: [2, 2, 2] }, axes: { x: 2, y: 1, time: 0 }, timeIndex: 1, times: [0, 1], selection: 'hourly::flux',
      asset: { key: 'hourly', href: 'https://example.org/a.nc', start: 0, end: 2, metadata: {} }, client };
    const probe = createRasterProbe(frame);
    expect(await probe([23, 60])).toBeUndefined();
    expect(await probe([25.5, 60])).toBeUndefined();
    expect(await probe([NaN, 60])).toBeUndefined();
    expect(client.chunk).not.toHaveBeenCalled();
    expect(await probe([24, 61])).toBe(3);
    expect(await probe([24.2, 60.2])).toBe(1);
    expect(await probe([25, 60])).toBeUndefined();
    expect(await probe([25, 61])).toBe(4);
    expect(client.chunk).toHaveBeenCalledExactlyOnceWith(frame.asset.href, 'flux', [0, 0, 0]);
  });
  it('rewrites only missing or invalid metadata and keeps aggregation selections distinct', async () => {
    const feature = new DataFeature(new STACFeature({ id: 'flux', sourceHref: 'https://example.org/item.json', properties: {}, assets: {
      '2020-hourly': { href: 'hour.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z' },
      '2020-yearly': { href: 'year.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z' },
    } }), { 'cube:variables': [{ name: 'flux' }] });
    const before = JSON.stringify(feature.stac.raw);
    const report = vi.fn();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const client = { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() };
    const source = await inspectNetCDFFeature(feature, href => href, client, report);
    expect(source.variables.map(variable => variable.name)).toEqual(['yearly::flux', 'hourly::flux']);
    expect(report).toHaveBeenCalledTimes(2);
    expect(report.mock.calls[0]![0].diff).toContain('+');
    expect(source.rewrittenAssets['2020-hourly']).toHaveProperty('cube:variables.flux.unit', 'mol m-2 s-1');
    expect(JSON.stringify(feature.stac.raw)).toBe(before);
    expect((await source.frame('hourly::flux', Date.UTC(2020, 0, 1, 1)))?.timeIndex).toBe(1);
    expect(await source.frame('hourly::flux', Date.UTC(2021, 0, 1))).toBeUndefined();
    warn.mockRestore();
  });
});
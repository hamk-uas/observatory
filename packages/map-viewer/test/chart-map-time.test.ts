import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { DataFeature, STACFeature } from '@observatory/data';
import MapDataViewer from '../src/MapDataViewer.vue';
import { createFeatureSource } from '../src/viewer/feature-source';
import { cubeMetadata, inspectNetCDFFeature } from '../src/viewer/netcdf-source';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';

vi.mock('../src/components/TimeSeriesChart.vue', () => ({ default: { name: 'ChartStub', props: ['series'], template: '<div />' } }));
beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

// Three daily frames, like the TROPOMI store: a chart column must select its own day, not the first frame of its year.
const daily: NetCDFInfo = {
  coords: [
    { name: 'time', dim: 'time', values: new Float64Array([0, 1, 2]), attrs: { units: 'days since 2021-07-01', calendar: 'proleptic_gregorian' } },
    { name: 'lat', dim: 'lat', values: new Float64Array([60, 61]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: new Float64Array([24, 25]), attrs: { units: 'degrees_E' } },
  ],
  variables: [{ name: 'flux', dims: ['time', 'lat', 'lon'], shape: [3, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'ppbv' } }],
};

it('moves the map to the time of a selected chart column', async () => {
  const raster = new DataFeature(new STACFeature({ id: 'daily', sourceHref: 'https://example.org/daily.json', properties: {}, assets: {
    data: { href: 'daily.nc', type: 'application/netcdf', roles: ['data'], start_datetime: '2021-07-01T00:00:00Z', end_datetime: '2021-07-03T23:59:59Z', ...cubeMetadata(daily) },
  } }));
  const station = new DataFeature(new STACFeature({ id: 'station', sourceHref: 'https://example.org/station.json', geometry: null, properties: {},
    assets: { data: { href: 'data.csv', type: 'text/csv', roles: ['data'] } } }));
  const client = { open: vi.fn(async () => daily), chunk: vi.fn(async () => ({ values: new Float64Array([1, 2, 3, 4]), shape: [1, 2, 2], origin: [0, 0, 0] })), dispose: vi.fn() };
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockImplementation(async href => href === station.href ? station : raster);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({ key: 'data', document: { header: ['time', 'flux'], rows: [] }, loadDocument: vi.fn(),
    variables: [{ name: 'flux', metadata: { unit: 'ppbv' } }], sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 86400000 }, warnings: [] });
  const wrapper = mount(MapDataViewer, { props: {
    features: [{ id: 'a', href: raster.href }, { id: 's', href: station.href }],
    layers: [{ id: 'b', featureId: 'a', variable: 'data::flux' }, { id: 'c', featureId: 's', variable: 'flux' }], source,
  }, global: { stubs: { CatalogMap: true } } });
  const mapTime = () => (wrapper.get('.map-time-handle').element as HTMLInputElement).value;
  try {
    await vi.waitFor(() => expect(wrapper.find('.map-time-handle').exists()).toBe(true));
    await vi.waitFor(() => expect(mapTime()).toBe(String(Date.UTC(2021, 6, 3))));
    await vi.waitFor(() => expect(wrapper.findComponent({ name: 'ChartStub' }).exists()).toBe(true));
    wrapper.getComponent({ name: 'ChartStub' }).vm.$emit('selectTime', Date.UTC(2021, 6, 2));
    await flushPromises();
    await vi.waitFor(() => expect(mapTime()).toBe(String(Date.UTC(2021, 6, 2))));
  } finally { wrapper.unmount(); }
});

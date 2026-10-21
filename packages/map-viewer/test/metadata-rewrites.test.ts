import { afterEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { DataFeature, STACFeature } from '@observatory/data';
import NetCDFNotice from '../src/components/NetCDFNotice.vue';
import { defaultMetadataFixLabels, formatLabel } from '../src/labels';
import MapDataViewer from '../src/MapDataViewer.vue';
import { createFeatureSource } from '../src/viewer/feature-source';
import { cubeMetadata, inspectNetCDFFeature } from '../src/viewer/netcdf-source';
import type { NetCDFInfo } from '../src/viewer/netcdf-client';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const cases = [
  { targets: [undefined], compatibility: false, label: 'STAC', plural: false },
  { targets: ['STAC'], compatibility: false, label: 'STAC', plural: false },
  { targets: ['Zarr'], compatibility: false, label: 'Zarr', plural: false },
  { targets: ['Zarr', 'STAC', 'Zarr'], compatibility: false, label: 'STAC and Zarr', plural: true },
  { targets: ['Zarr'], compatibility: true, label: 'STAC and Zarr', plural: true },
] as const;

it.each(cases)('names $label in source details (compatibility=$compatibility)', ({ targets, compatibility, label, plural }) => {
  const wrapper = mount(NetCDFNotice, { props: {
    rewrites: targets.map((target, index) => ({ target, asset: String(index), message: 'Recovered metadata', diff: '+metadata' })), compatibility,
  } });
  try {
    expect(wrapper.get('.netcdf-notice > p[role="alert"]').text()).toBe(
      `Emergency ${label} metadata ${plural ? 'fixes' : 'fix'} applied for this viewer session. Published ${label} ${plural ? 'are' : 'is'} unchanged.`);
    targets.forEach((target, index) => expect(wrapper.text()).toContain(`${target ?? 'STAC'}: ${index}: emergency fix and runtime diff`));
    expect(wrapper.text()).not.toContain('Please correct');
  } finally { wrapper.unmount(); }
});

it('renders supplied labels and inserts placeholder values literally', () => {
  const labels = { ...defaultMetadataFixLabels, region: 'Korjaukset', stac: 'STAC korjattu.', rewrite: '{asset} @ {target}' };
  const wrapper = mount(NetCDFNotice, { props: { rewrites: [{ asset: '$&asset', message: 'Recovered metadata', diff: '+metadata' }], labels } });
  try {
    expect(wrapper.get('.netcdf-notice').attributes('aria-label')).toBe('Korjaukset');
    expect(wrapper.get('.netcdf-notice > p[role="alert"]').text()).toBe('STAC korjattu.');
    expect(wrapper.text()).toContain('$&asset @ STAC');
  } finally { wrapper.unmount(); }
  expect(formatLabel('{a} {b} {a} {missing}', { a: '$1', b: 2 })).toBe('$1 2 $1 {missing}');
});

it.each(cases.filter(value => !value.compatibility))('names $label in the map warning after native rewrite propagation', async ({ targets, label, plural }) => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  const info: NetCDFInfo = {
    coords: [
      { name: 'latitude', dim: 'latitude', values: new Float64Array([60, 61]), attrs: { units: 'degrees_north' } },
      { name: 'longitude', dim: 'longitude', values: new Float64Array([24, 25]), attrs: { units: 'degrees_east' } },
    ],
    variables: [{ name: 'flux', dims: ['latitude', 'longitude'], shape: [2, 2], chunks: [2, 2], attrs: {} }],
    rewrites: targets.map((target, index) => ({ target, asset: String(index), message: 'Recovered metadata', diff: '+metadata' })),
  };
  const feature = new DataFeature(new STACFeature({ id: 'raster', sourceHref: 'https://example.org/item.json', properties: {},
    assets: { data: { href: 'https://example.org/data.zarr', type: 'application/vnd+zarr', roles: ['data'],
      start_datetime: '2020-01-01T00:00:00Z', end_datetime: '2020-12-31T23:59:59Z', ...cubeMetadata(info) } } }));
  const client = { open: vi.fn(async () => info), chunk: vi.fn(), dispose: vi.fn() };
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation((feature, resolve, report) => inspectNetCDFFeature(feature, resolve, client, report));
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'a', href: feature.href }], layers: [{ id: 'b', featureId: 'a', variable: 'data::flux' }], source },
    global: { stubs: { CatalogMap: true } } });
  try {
    await vi.waitFor(() => expect(wrapper.get('.source-notice').text()).toContain(
      `Emergency ${label} metadata ${plural ? 'fixes' : 'fix'} applied for this viewer session. Published ${label} ${plural ? 'are' : 'is'} unchanged.`));
    expect(wrapper.get('.viewer-notices').attributes('aria-label')).toBe('Data and metadata warnings');
  } finally { wrapper.unmount(); }
});

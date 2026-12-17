import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { fromArrayBuffer } from 'geotiff';
import { DataFeature, STACFeature } from '@observatory/data';
import { exportFrameGeoTIFF, geoTIFFFilename } from '../src/viewer/geotiff-export';
import { SpatialComputation } from '../src/viewer/spatial-computation';
import type { NetCDFFrame, NetCDFSource } from '../src/viewer/netcdf-source';
import type { ViewerLayer } from '../src/viewer/layers';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import MapDataViewer from '../src/MapDataViewer.vue';
import { createFeatureSource } from '../src/viewer/feature-source';
import { defaultViewerLabels } from '../src/labels';

vi.mock('../src/components/TimeSeriesChart.vue', () => ({ default: { name: 'ChartStub', template: '<div />' } }));

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function makeMultiTimeFrame(options: {
  projection?: string;
  lon?: number[];
  lat?: number[];
  times?: number[];
  timeIndex?: number;
  chunks?: [number, number, number];
  values: Float64Array;
  units?: string;
  longName?: string;
}): NetCDFFrame {
  const lon = Float64Array.from(options.lon ?? [20.5, 21.5, 22.5]);
  const lat = Float64Array.from(options.lat ?? [60.5, 61.5]);
  const times = options.times ?? [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 2)];
  const timeIndex = options.timeIndex ?? 1;
  const shape = [times.length, lat.length, lon.length];
  const chunks = options.chunks ?? [1, 1, 2];
  const variable = {
    name: 'flux',
    dims: ['time', 'y', 'x'],
    shape,
    chunks,
    attrs: {
      ...(options.units ? { units: options.units } : {}),
      ...(options.longName ? { long_name: options.longName } : {}),
    },
  };
  const info = {
    projection: options.projection,
    coords: [
      { name: 'time', dim: 'time', values: Float64Array.from(times), attrs: { axis: 'T', standard_name: 'time' } },
      { name: 'y', dim: 'y', values: lat, attrs: { axis: 'Y', units: options.projection ? 'm' : 'degrees_north' } },
      { name: 'x', dim: 'x', values: lon, attrs: { axis: 'X', units: options.projection ? 'm' : 'degrees_east' } },
    ],
    variables: [variable],
  };
  const readChunk = async (_href: string, _name: string, indices: readonly number[]) => {
    const origin = indices.map((index, axis) => index * chunks[axis]!);
    const chunkShape = shape.map((size, axis) => Math.min(chunks[axis]!, size - origin[axis]!));
    const out = new Float64Array(chunkShape[0]! * chunkShape[1]! * chunkShape[2]!);
    let cursor = 0;
    for (let t = 0; t < chunkShape[0]!; t++) {
      for (let y = 0; y < chunkShape[1]!; y++) {
        for (let x = 0; x < chunkShape[2]!; x++) {
          const idx = ((origin[0]! + t) * lat.length + (origin[1]! + y)) * lon.length + (origin[2]! + x);
          out[cursor++] = options.values[idx]!;
        }
      }
    }
    return { values: out, origin, shape: chunkShape };
  };
  return {
    asset: { key: 'data', href: 'https://example.org/data.zarr', start: times[0]!, end: times.at(-1)! + 86400000, metadata: {} },
    info,
    variable,
    axes: { x: 2, y: 1, time: 0 },
    timeIndex,
    times,
    timeAxis: undefined,
    selection: 'data::flux',
    client: { chunk: readChunk } as unknown as NetCDFFrame['client'],
  };
}

describe('GeoTIFF export', () => {
  it('exports only the selected time slice, flips south-to-north grids to north-up, and preserves CRS, nodata and GDAL metadata', async () => {
    // 2 times x 2 rows (lat 60.5 south, 61.5 north) x 3 cols (lon 20.5, 21.5, 22.5).
    const values = Float64Array.from([
      // t = 0 (must NOT be exported)
      100, 101, 102,
      103, 104, 105,
      // t = 1 (selected)
      1.5, NaN, 3.25,     // south row (lat = 60.5)
      4.5, 5.5, 6.75,     // north row (lat = 61.5)
    ]);
    const frame = makeMultiTimeFrame({ values, timeIndex: 1, units: 'g m-2 s-1', longName: 'Carbon flux' });

    const buffer = await exportFrameGeoTIFF(frame, { name: 'Converted flux' });
    const tiff = await fromArrayBuffer(buffer);
    const image = await tiff.getImage();

    expect(image.getWidth()).toBe(3);
    expect(image.getHeight()).toBe(2);
    expect(image.getSamplesPerPixel()).toBe(1);
    expect(image.getBitsPerSample()).toBe(64);
    expect(image.getOrigin()).toEqual([20, 62, 0]);
    expect(image.getResolution()).toEqual([1, -1, 0]);
    expect(image.getBoundingBox()).toEqual([20, 60, 23, 62]);
    expect(image.getGeoKeys()).toMatchObject({
      GTModelTypeGeoKey: 2,
      GTRasterTypeGeoKey: 1,
      GeographicTypeGeoKey: 4326,
    });
    expect(Number.isNaN(image.getGDALNoData())).toBe(true);
    const gdalMeta = await image.getGDALMetadata(0);
    expect(gdalMeta).toMatchObject({
      UNITTYPE: 'g m-2 s-1',
      DESCRIPTION: 'Converted flux',
    });
    expect(await image.getGDALMetadata(null)).toMatchObject({
      TIME: '2024-01-02T00:00:00.000Z',
    });

    const [band] = await image.readRasters();
    const pixels = Array.from(band as Float64Array);
    // North row first (lat = 61.5), then south row (lat = 60.5).
    expect(pixels[0]).toBe(4.5);
    expect(pixels[1]).toBe(5.5);
    expect(pixels[2]).toBe(6.75);
    expect(pixels[3]).toBe(1.5);
    expect(Number.isNaN(pixels[4])).toBe(true);
    expect(pixels[5]).toBe(3.25);
  });

  it('writes projected EPSG GeoKeys and preserves north-to-south grids without flipping', async () => {
    const values = Float64Array.from([
      10, 20, // north row (y = 7000050)
      30, 40, // south row (y = 6999950)
    ]);
    const frame = makeMultiTimeFrame({
      projection: 'EPSG:3067',
      lon: [400050, 400150],
      lat: [7000050, 6999950],
      times: [Date.UTC(2024, 5, 1)],
      timeIndex: 0,
      chunks: [1, 2, 2],
      values,
    });

    const buffer = await exportFrameGeoTIFF(frame);
    const tiff = await fromArrayBuffer(buffer);
    const image = await tiff.getImage();

    expect(image.getGeoKeys()).toMatchObject({
      GTModelTypeGeoKey: 1,
      GTRasterTypeGeoKey: 1,
      ProjectedCSTypeGeoKey: 3067,
    });
    expect(image.getOrigin()).toEqual([400000, 7000100, 0]);
    expect(image.getResolution()).toEqual([100, -100, 0]);
    expect(image.getBoundingBox()).toEqual([400000, 6999900, 400200, 7000100]);
    const [band] = await image.readRasters();
    expect(Array.from(band as Float64Array)).toEqual([10, 20, 30, 40]);
  });

  it('exports a SpatialComputation computed raster frame accurately', async () => {
    const values = Float64Array.from([
      1, 2,
      3, NaN,
      10, 20,
      30, 40,
    ]);
    const times = [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 2)];
    const source: NetCDFSource = {
      groups: [{ id: 'daily', label: 'daily', assets: [{ key: 'data', href: 'https://example.org/data.zarr', start: times[0]!, end: times[1]! + 86400000, metadata: {}, times }],
        variables: [{ name: 'daily::flux', metadata: { unit: 'kg', 'viewer:kind': 'raster', 'viewer:time-dependent': true } }] }],
      variables: [{ name: 'daily::flux', metadata: { unit: 'kg', 'viewer:kind': 'raster', 'viewer:time-dependent': true } }],
      rewrites: [],
      resolveSelection: (value: string) => value,
      frame: async (_selection: string, instant: number) => makeMultiTimeFrame({
        lon: [20.5, 21.5], lat: [60.5, 61.5], times, timeIndex: instant >= times[1]! ? 1 : 0, chunks: [1, 2, 2], values, units: 'kg',
      }),
    } as unknown as NetCDFSource;

    const layers: ViewerLayer[] = [
      { id: 'raw', featureId: 'f1', variable: 'daily::flux' },
      { id: 'grams', name: 'Flux in g', compute: { kind: 'convert', input: 'raw', fromUnit: 'kg', toValue: '1000', toUnit: 'g' } },
    ];
    const computation = new SpatialComputation(layers, new Map([['raw', { source, variable: 'daily::flux', sourceTitle: 'Flux' }]]));
    try {
      const frame = await computation.frame('grams', times[0]!);
      expect(frame).toBeDefined();
      const buffer = await exportFrameGeoTIFF(frame!, { name: 'Flux in g' });
      const image = await (await fromArrayBuffer(buffer)).getImage();
      const [band] = await image.readRasters();
      // South-to-north flipped to north-up: north row [3000, NaN], south row [1000, 2000].
      const pixels = Array.from(band as Float64Array);
      expect(pixels[0]).toBe(3000);
      expect(Number.isNaN(pixels[1])).toBe(true);
      expect(pixels[2]).toBe(1000);
      expect(pixels[3]).toBe(2000);
      expect(await image.getGDALMetadata(0)).toMatchObject({ UNITTYPE: 'g', DESCRIPTION: 'Flux in g' });
    } finally {
      computation.dispose();
    }
  });

  it('rejects rasters exceeding the byte budget', async () => {
    const frame = makeMultiTimeFrame({ values: new Float64Array(12) });
    await expect(exportFrameGeoTIFF(frame, { maxBytes: 16 })).rejects.toThrow(/too large/i);
  });

  it('formats filenames for daily, sub-daily, annual, and timeless frames', () => {
    const daily = makeMultiTimeFrame({ values: new Float64Array(12), times: [Date.UTC(2024, 5, 15)], timeIndex: 0 });
    expect(geoTIFFFilename('Masked Flux / FI', daily)).toBe('Masked_Flux_FI_2024-06-15.tif');
    expect(geoTIFFFilename('Masked Flux', daily, true)).toBe('Masked_Flux_2024.tif');

    const subdaily = makeMultiTimeFrame({ values: new Float64Array(12), times: [Date.UTC(2024, 5, 15, 12, 30, 0)], timeIndex: 0 });
    expect(geoTIFFFilename('Hourly', subdaily)).toBe('Hourly_2024-06-15T12-30-00Z.tif');

    const timeless = { ...daily, times: [], asset: { ...daily.asset, start: NaN, end: NaN } };
    expect(geoTIFFFilename('Cell area', timeless)).toBe('Cell_area.tif');
  });
});

describe('ViewerLayers download button', () => {
  const layers: ViewerLayer[] = [
    { id: 'raw-raster', featureId: 's1', variable: 'flux' },
    { id: 'raw-series', featureId: 's2', variable: 'temp' },
    { id: 'geom', geometry: 'builtin(region)', name: 'Region' },
    { id: 'computed-raster', name: 'Scaled flux', compute: { kind: 'convert', input: 'raw-raster', fromUnit: 'kg', toValue: '1000', toUnit: 'g' } },
    { id: 'computed-series', name: 'Mean flux', compute: { kind: 'mean', input: 'computed-raster' } },
  ];

  it('renders download buttons for source rasters, computed rasters, geometry rows, and univariate time-series rows in both editable and read-only modes', async () => {
    const wrapper = mount(ViewerLayers, {
      props: {
        editable: true,
        layers,
        rasters: ['raw-raster', 'computed-raster'],
        sources: [{ id: 's1', title: 'Raster source' }, { id: 's2', title: 'Series source' }],
        geometries: [{ id: 'geom', title: 'Region' }],
        label: 'Layers',
        removeLabel: 'Remove',
        downloadLabel: 'Download GeoTIFF',
        downloadGeometryLabel: 'Download GeoJSON',
        downloadable: ['raw-raster', 'geom', 'computed-raster', 'raw-series', 'computed-series'],
        addLabels: defaultViewerLabels.addLayer,
      },
    });
    try {
      await wrapper.get('.selector-toggle').trigger('click');
      const buttons = wrapper.findAll('.download-layer');
      expect(buttons.map(btn => btn.element.closest('[data-layer-id]')?.getAttribute('data-layer-id'))).toEqual([
        'raw-raster',
        'raw-series',
        'geom',
        'computed-raster',
        'computed-series',
      ]);
      const rawRasterBtn = wrapper.get('[data-layer-id="raw-raster"] .download-layer');
      expect(rawRasterBtn.attributes('aria-label')).toBe('Download GeoTIFF: flux');
      const geomBtn = wrapper.get('[data-layer-id="geom"] .download-layer');
      expect(geomBtn.attributes('aria-label')).toBe('Download GeoJSON: Region');
      const rasterBtn = wrapper.get('[data-layer-id="computed-raster"] .download-layer');
      expect(rasterBtn.attributes('aria-label')).toBe('Download GeoTIFF: Scaled flux');
      expect((rasterBtn.element as HTMLButtonElement).disabled).toBe(false);

      await rawRasterBtn.trigger('click');
      await geomBtn.trigger('click');
      await rasterBtn.trigger('click');
      expect(wrapper.emitted('download')).toEqual([['raw-raster'], ['geom'], ['computed-raster']]);

      await wrapper.get('[data-layer-id="computed-series"] .download-series-layer').trigger('click');
      expect(wrapper.find('.series-download-menu').exists()).toBe(true);
      expect(wrapper.get('.series-download-header .close-button').classes()).toEqual(expect.arrayContaining(['control-button', 'close-button']));
      await wrapper.get('.series-download-option[data-download-scope="full"]').trigger('click');
      expect(wrapper.emitted('download-series')).toEqual([['computed-series', 'full']]);

      await wrapper.setProps({ editable: false });
      expect(wrapper.findAll('.download-layer')).toHaveLength(5);

      await wrapper.setProps({ downloading: ['computed-raster'] });
      expect((wrapper.get('[data-layer-id="computed-raster"] .download-layer').element as HTMLButtonElement).disabled).toBe(true);
      expect(wrapper.get('[data-layer-id="computed-raster"] .download-layer').attributes('aria-busy')).toBe('true');

      await wrapper.setProps({ downloading: [], downloadable: [] });
      expect(wrapper.findAll('.download-layer').every(btn => (btn.element as HTMLButtonElement).disabled)).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });
});

describe('MapDataViewer source and computed raster GeoTIFF downloads', () => {
  it('downloads only the currently viewed time slice for both source and computed rasters (including hidden source rasters)', async () => {
    const times = [Date.UTC(2024, 0, 1), Date.UTC(2024, 0, 2)];
    const values = Float64Array.from([
      // t = 0
      1, 2,
      3, 4,
      // t = 1 (latest -> viewed by default)
      10, 20,
      30, NaN,
    ]);
    const feature = new DataFeature(new STACFeature({
      id: 'raster-item',
      sourceHref: 'https://example.org/raster-item.json',
      geometry: { type: 'Polygon', coordinates: [[[20, 60], [22, 60], [22, 62], [20, 62], [20, 60]]] },
      properties: { title: 'Flux Product', start_datetime: '2024-01-01T00:00:00Z', end_datetime: '2024-01-02T00:00:00Z' },
      assets: { data: { href: 'data.zarr', type: 'application/vnd+zarr', roles: ['data'] } },
    }));
    const rasterSource: NetCDFSource = {
      groups: [{
        id: 'daily', label: 'daily',
        assets: [{ key: 'data', href: 'https://example.org/data.zarr', start: times[0]!, end: times[1]! + 86400000, metadata: {}, times }],
        variables: [{ name: 'daily::flux', metadata: { unit: 'kg', 'viewer:kind': 'raster', 'viewer:time-dependent': true } }],
      }],
      variables: [{ name: 'daily::flux', metadata: { unit: 'kg', 'viewer:kind': 'raster', 'viewer:time-dependent': true } }],
      rewrites: [],
      resolveSelection: (value: string) => value,
      frame: async (_selection: string, instant: number) => makeMultiTimeFrame({
        lon: [20.5, 21.5], lat: [60.5, 61.5], times, timeIndex: instant >= times[1]! ? 1 : 0, chunks: [1, 2, 2], values, units: 'kg',
      }),
    } as unknown as NetCDFSource;

    const source = createFeatureSource();
    vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
    vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(rasterSource);

    let capturedBlob: Blob | undefined;
    let capturedFilename = '';
    vi.spyOn(URL, 'createObjectURL').mockImplementation(blob => {
      capturedBlob = blob as Blob;
      return 'blob:computed-geotiff';
    });
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      capturedFilename = this.download;
    });

    const layers: ViewerLayer[] = [
      { id: 'raw', featureId: 'f1', variable: 'daily::flux' },
      { id: 'scaled', name: 'Scaled Flux', compute: { kind: 'convert', input: 'raw', fromUnit: 'kg', toValue: '1000', toUnit: 'g' } },
    ];
    const wrapper = mount(MapDataViewer, {
      props: { features: [{ id: 'f1', href: feature.href }], layers, source },
      global: { stubs: { CatalogMap: true } },
    });
    try {
      await vi.waitFor(() => expect(wrapper.findComponent(ViewerLayers).exists()).toBe(true));
      await wrapper.getComponent(ViewerLayers).get('.selector-toggle').trigger('click');
      await vi.waitFor(() => {
        const rawBtn = wrapper.find('[data-layer-id="raw"] .download-layer');
        const scaledBtn = wrapper.find('[data-layer-id="scaled"] .download-layer');
        expect(rawBtn.exists()).toBe(true);
        expect(scaledBtn.exists()).toBe(true);
        expect((rawBtn.element as HTMLButtonElement).disabled).toBe(false);
        expect((scaledBtn.element as HTMLButtonElement).disabled).toBe(false);
      });

      // 1. Download source raster at currently viewed latest time (t = 1).
      await wrapper.get('[data-layer-id="raw"] .download-layer').trigger('click');
      await vi.waitFor(() => expect(capturedBlob).toBeDefined());
      await flushPromises();
      expect(capturedFilename).toBe('Flux_Product_daily_flux_2024-01-02.tif');
      expect(capturedBlob!.type).toBe('image/tiff');
      const rawImage = await (await fromArrayBuffer(await capturedBlob!.arrayBuffer())).getImage();
      const [rawBand] = await rawImage.readRasters();
      const rawPixels = Array.from(rawBand as Float64Array);
      expect(rawPixels[0]).toBe(30);
      expect(Number.isNaN(rawPixels[1])).toBe(true);
      expect(rawPixels[2]).toBe(10);
      expect(rawPixels[3]).toBe(20);

      // 2. Download computed raster at currently viewed time (t = 1).
      capturedBlob = undefined;
      await wrapper.get('[data-layer-id="scaled"] .download-layer').trigger('click');
      await vi.waitFor(() => expect(capturedBlob).toBeDefined());
      await flushPromises();

      expect(capturedFilename).toBe('Scaled_Flux_2024-01-02.tif');
      expect(capturedBlob!.type).toBe('image/tiff');
      const image = await (await fromArrayBuffer(await capturedBlob!.arrayBuffer())).getImage();
      const [band] = await image.readRasters();
      // Latest time (t = 1) converted kg -> g, flipped to north-up: north [30000, NaN], south [10000, 20000].
      const pixels = Array.from(band as Float64Array);
      expect(pixels[0]).toBe(30000);
      expect(Number.isNaN(pixels[1])).toBe(true);
      expect(pixels[2]).toBe(10000);
      expect(pixels[3]).toBe(20000);

      // 3. Standalone hidden source raster (with no compute layers) remains downloadable for the current time.
      capturedBlob = undefined;
      await wrapper.setProps({ layers: [{ id: 'raw', featureId: 'f1', variable: 'daily::flux', hidden: true }] });
      await vi.waitFor(() => {
        const rawBtn = wrapper.find('[data-layer-id="raw"] .download-layer');
        expect(rawBtn.exists()).toBe(true);
        expect((rawBtn.element as HTMLButtonElement).disabled).toBe(false);
      });
      await wrapper.get('[data-layer-id="raw"] .download-layer').trigger('click');
      await vi.waitFor(() => expect(capturedBlob).toBeDefined());
      await flushPromises();
      expect(capturedFilename).toBe('Flux_Product_daily_flux_2024-01-02.tif');
    } finally {
      wrapper.unmount();
    }
  });
});

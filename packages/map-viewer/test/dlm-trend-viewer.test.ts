import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { DataFeature, STACFeature } from '@observatory/data';
import * as dlmModule from '@observatory/data/dlm';
import { createTimeAxis } from '@observatory/data/temporal';
import MapDataViewer from '../src/MapDataViewer.vue';
import LayerInfoPanel from '../src/components/LayerInfoPanel.vue';
import TimeSeriesChart from '../src/components/TimeSeriesChart.vue';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import { createViewerContext } from '../src/viewer/context';
import { dlmTimeSeriesPlugin } from '../src/viewer/dlm-plugin';
import { createFeatureSource } from '../src/viewer/feature-source';
import type { NetCDFFrame, NetCDFSource } from '../src/viewer/netcdf-source';
import type { useLayerViewer } from '../src/viewer/useLayerViewer';

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class {
    #cb: ResizeObserverCallback;
    constructor(cb: ResizeObserverCallback) { this.#cb = cb; }
    observe(target: Element) {
      this.#cb([{ target, contentRect: { width: 480, height: 260 } } as unknown as ResizeObserverEntry], this);
    }
    unobserve() {}
    disconnect() {}
  });
});
afterEach(() => vi.unstubAllGlobals());

function makeDailyStationFeature() {
  const rows: string[][] = [];
  const t0 = Date.UTC(2024, 0, 1);
  for (let i = 0; i < 15; i++) {
    const iso = new Date(t0 + i * 86_400_000).toISOString();
    const val = i === 6 ? '' : String(1850 + i * 0.4 + (i % 2 === 0 ? 0.5 : -0.5));
    rows.push([iso, val]);
  }
  const feature = new DataFeature(new STACFeature({
    id: 'sodankyla-ch4',
    sourceHref: 'https://example.org/sodankyla.json',
    geometry: { type: 'Point', coordinates: [26.63, 67.37] },
    properties: { start_datetime: '2024-01-01T00:00:00Z', end_datetime: '2024-01-16T00:00:00Z' },
    assets: { data: { href: 'ch4.csv', type: 'text/csv', roles: ['data'], start_datetime: '2024-01-01T00:00:00Z', end_datetime: '2024-01-16T00:00:00Z' } },
  }));
  const document = { header: ['time', 'ch4'], rows };
  const variables = [{ name: 'ch4', metadata: { unit: 'ppbv', 'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane' } }];
  return { feature, document, variables };
}

it('computes a linear-trend layer over a 1D CSV series and plots trend + ±1σ uncertainty band in a separate chart', async () => {
  const { feature, document, variables } = makeDailyStationFeature();
  const context = createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin({ worker: false })] });
  const source = createFeatureSource(context);
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({
    key: 'data',
    document,
    loadDocument: vi.fn().mockResolvedValue(document),
    variables,
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 86_400_000 },
    warnings: [],
  });

  const wrapper = mount(MapDataViewer, {
    props: {
      features: [{ id: 'a', href: feature.href }],
      layers: [
        { id: 'b', featureId: 'a', variable: 'ch4' },
        { id: 'c', compute: { kind: 'linear-trend', input: 'b' }, name: 'CH4 linear trend' },
      ],
      source,
      context,
    },
    global: { stubs: { CatalogMap: true } },
  });

  try {
    await vi.waitFor(() => {
      const charts = wrapper.findAllComponents(TimeSeriesChart);
      expect(charts).toHaveLength(2);
      const trendHtml = charts[0]!.html() + charts[1]!.html();
      expect(trendHtml).toContain('series-uncertainty-band');
    }, { timeout: 10_000 });

    const viewer = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    expect(viewer.computationErrors.value).toEqual({});
    expect(viewer.charts.value.map(c => c.id)).toEqual(['cf:dry_atmosphere_mole_fraction_of_methane', 'layer:c']);
  } finally {
    wrapper.unmount();
    vi.restoreAllMocks();
  }
}, 20_000);

it('reports an explicit error when a URL contains linear-trend on an Observatory without the DLM plugin enabled', async () => {
  const { feature, document, variables } = makeDailyStationFeature();
  const defaultSource = createFeatureSource(); // no seriesPlugins registered
  vi.spyOn(defaultSource, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(defaultSource, 'inspectFeatureCSV').mockResolvedValue({
    key: 'data',
    document,
    loadDocument: vi.fn().mockResolvedValue(document),
    variables,
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 86_400_000 },
    warnings: [],
  });

  const wrapper = mount(MapDataViewer, {
    props: {
      features: [{ id: 'a', href: feature.href }],
      layers: [
        { id: 'b', featureId: 'a', variable: 'ch4' },
        { id: 'c', compute: { kind: 'linear-trend', input: 'b' }, name: 'CH4 linear trend' },
      ],
      source: defaultSource,
    },
    global: { stubs: { CatalogMap: true } },
  });

  try {
    const viewer = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    await vi.waitFor(() => {
      expect(viewer.computationErrors.value.c).toMatch(/not enabled/i);
    }, { timeout: 10_000 });
  } finally {
    wrapper.unmount();
    vi.restoreAllMocks();
  }
}, 15_000);

it('chains mask -> weighted-mean -> linear-trend on a gridded raster with declared uncertainty and rejects direct raster trend inputs', async () => {
  // Simulate Arctic TROPOMI CH4: chunk 0 is all-NaN polar night, and 2021-08-04 is omitted from the daily time coordinate!
  const dayOffsets = [0, 1, /* polar night chunk */ 212, 213, 214, /* 215 = Aug 4 omitted! */ 216, 217, 218];
  const nFrames = dayOffsets.length;
  const t0 = Date.UTC(2021, 0, 1);
  const times = dayOffsets.map(d => t0 + d * 86_400_000);
  const boundStarts = Float64Array.from(times);
  const boundEnds = Float64Array.from(times, t => t + 86_400_000);
  const timeAxis = createTimeAxis(times, {
    bounds: { start: boundStarts, end: boundEnds },
    cellBounds: { start: boundStarts, end: boundEnds },
  });
  const dataVar = {
    name: 'ch4',
    dims: ['time', 'lat', 'lon'],
    shape: [nFrames, 2, 2],
    chunks: [2, 2, 2],
    nativeChunks: true,
    attrs: { units: 'ppbv', ancillary_variables: 'ch4_unc', cell_methods: 'time: mean' },
  };
  const uncVar = {
    name: 'ch4_unc',
    dims: ['time', 'lat', 'lon'],
    shape: [nFrames, 2, 2],
    chunks: [2, 2, 2],
    nativeChunks: true,
    attrs: { units: 'ppbv', standard_name: 'dry_atmosphere_mole_fraction_of_methane standard_error' },
  };
  const info = {
    variables: [dataVar, uncVar],
    coords: [
      { name: 'time', dim: 'time', values: timeAxis.values, cellBounds: timeAxis.cellBounds, attrs: { axis: 'T', bounds: 'time_bnds' } },
      { name: 'lat', dim: 'lat', values: Float64Array.from([66, 67]), attrs: { units: 'degrees_N' } },
      { name: 'lon', dim: 'lon', values: Float64Array.from([26, 27]), attrs: { units: 'degrees_E' } },
    ],
  };
  const client = {
    open: vi.fn(async () => info),
    dispose: vi.fn(),
    chunk: vi.fn(async (_href: string, name: string, indices: number[]) => {
      const origin = [indices[0]! * 2, 0, 0];
      const lenT = Math.min(2, nFrames - origin[0]!);
      const shape = [lenT, 2, 2];
      const out = new Float64Array(lenT * 4);
      for (let t = 0; t < lenT; t++) {
        const frameIdx = origin[0]! + t;
        const day = dayOffsets[frameIdx]!;
        // First chunk (Jan 1..2) is all-NaN polar night.
        if (frameIdx < 2) {
          out.fill(NaN, t * 4, (t + 1) * 4);
        } else {
          for (let c = 0; c < 4; c++) {
            out[t * 4 + c] = name === 'ch4_unc' ? 2.5 : 1850 + day * 0.2;
          }
        }
      }
      return { values: out, shape, origin };
    }),
  };
  const asset = {
    key: 'data',
    href: 'https://example.org/arctic.zarr',
    start: t0,
    end: t0 + 219 * 86_400_000,
    metadata: {},
    timeAxis,
    times,
  };
  const frame: NetCDFFrame = {
    asset,
    info,
    variable: dataVar,
    axes: { x: 2, y: 1, time: 0 },
    times,
    timeAxis,
    timeIndex: 0,
    selection: 'data::ch4',
    client,
  };
  const rasterVariables = [
    { name: 'data::ch4', metadata: { 'viewer:time-dependent': true }, related: [{ column: 'data::ch4_unc', relation: 'standard_error' }] },
    { name: 'data::ch4_unc', metadata: { 'viewer:time-dependent': true } },
  ];
  const netcdfSource: NetCDFSource = {
    groups: [{ id: 'data', label: 'Data', assets: [asset], variables: rasterVariables }],
    variables: rasterVariables,
    client,
    open: client.open,
    rewrittenAssets: {},
    rewrites: [],
    compatibility: false,
    resolveSelection: value => value,
    frame: async (_sel, instant) => ({ ...frame, timeIndex: Math.max(0, times.findIndex(time => time >= instant)) }),
  };
  const rasterFeature = new DataFeature(new STACFeature({
    id: 'arctic-tropomi',
    sourceHref: 'https://example.org/arctic-item.json',
    geometry: { type: 'Polygon', coordinates: [[[25, 65], [28, 65], [28, 68], [25, 68], [25, 65]]] },
    properties: { datetime: '2024-01-01T00:00:00Z' },
    assets: { data: { href: 'https://example.org/arctic.zarr', type: 'application/vnd.zarr; version=3', roles: ['data'] } },
  }));

  const context = createViewerContext({
    geometries: {
      sodankyla_roi: {
        title: 'Sodankylä ROI',
        load: () => ({ type: 'Polygon', coordinates: [[[25.5, 65.5], [27.5, 65.5], [27.5, 67.5], [25.5, 67.5], [25.5, 65.5]]] }),
      },
    },
    seriesPlugins: [dlmTimeSeriesPlugin({ worker: false })],
  });
  const source = createFeatureSource(context);
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(rasterFeature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(netcdfSource);

  const wrapper = mount(MapDataViewer, {
    props: {
      features: [{ id: 'a', href: rasterFeature.href }],
      layers: [
        { id: 'r', featureId: 'a', variable: 'data::ch4', hidden: true },
        { id: 'g', geometry: 'builtin(sodankyla_roi)', hidden: true },
        { id: 'm', compute: { kind: 'mask', input: 'r', geometry: 'g' }, hidden: true },
        { id: 'w', compute: { kind: 'weighted-mean', input: 'm', spatialCorrelation: 'correlated' }, name: 'ROI XCH4' },
        { id: 't', compute: { kind: 'linear-trend', input: 'w' }, name: 'ROI linear trend' },
      ],
      source,
      context,
    },
    global: { stubs: { CatalogMap: true } },
  });

  try {
    await vi.waitFor(() => {
      const charts = wrapper.findAllComponents(TimeSeriesChart);
      expect(charts).toHaveLength(2);
      const trendChart = charts.find(c => c.text().includes('ROI linear trend'))!;
      const html = trendChart.html();
      expect(html).toContain('series-uncertainty-band');
      // Unbroken single-contour trendline and single-polygon uncertainty band across omitted 2021-08-04!
      const lineD = /class="series"[^>]* d="([^"]+)"/.exec(html)?.[1] ?? '';
      const bandD = /class="series-uncertainty-band"[^>]* d="([^"]+)"/.exec(html)?.[1] ?? '';
      expect(lineD.match(/M/g)).toHaveLength(1);
      expect(bandD.match(/M/g)).toHaveLength(1);
      expect(trendChart.text()).toContain('spatial 100% correlated');
      expect(trendChart.text()).toContain('temporal independent');
    }, { timeout: 10_000 });

    // Pointing linear-trend directly at a raster reports a clear error.
    await wrapper.setProps({
      layers: [
        { id: 'r', featureId: 'a', variable: 'data::ch4' },
        { id: 'bad', compute: { kind: 'linear-trend', input: 'r' }, name: 'Direct raster trend' },
      ],
    });
    const viewer = (wrapper.vm as unknown as { viewer: ReturnType<typeof useLayerViewer> }).viewer;
    await vi.waitFor(() => {
      expect(viewer.invalidComputationInputs.value.some(msg => msg.includes('not a 1D time series'))).toBe(true);
    }, { timeout: 5_000 });
  } finally {
    wrapper.unmount();
    vi.restoreAllMocks();
  }
}, 20_000);

it('shares a single DLM MLE fit across level and slope layers, renders forecast notice, and shows fit diagnostics in LayerInfoPanel', async () => {
  // 24 daily samples with trend + sinusoidal signal
  const rows: string[][] = [];
  const t0 = Date.UTC(2024, 0, 1);
  for (let i = 0; i < 24; i++) {
    const iso = new Date(t0 + i * 86_400_000).toISOString();
    const val = String(1860 + i * 0.25 + 2.5 * Math.cos((2 * Math.PI * i) / 12) + ((i % 3) - 1) * 0.2);
    rows.push([iso, val]);
  }
  const feature = new DataFeature(new STACFeature({
    id: 'station-dlm',
    sourceHref: 'https://example.org/station-dlm.json',
    geometry: { type: 'Point', coordinates: [26.63, 67.37] },
    properties: { start_datetime: '2024-01-01T00:00:00Z', end_datetime: '2024-01-25T00:00:00Z' },
    assets: { data: { href: 'ch4.csv', type: 'text/csv', roles: ['data'], start_datetime: '2024-01-01T00:00:00Z', end_datetime: '2024-01-25T00:00:00Z' } },
  }));
  const document = { header: ['time', 'ch4'], rows };
  const variables = [{ name: 'ch4', metadata: { unit: 'ppbv', 'cf:standard_name': 'dry_atmosphere_mole_fraction_of_methane' } }];

  const fitSpy = vi.spyOn(dlmModule, 'fitDlmModel');
  const context = createViewerContext({ seriesPlugins: [dlmTimeSeriesPlugin({ worker: false })] });
  const source = createFeatureSource(context);
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureCSV').mockResolvedValue({
    key: 'data',
    document,
    loadDocument: vi.fn().mockResolvedValue(document),
    variables,
    sampling: { startColumn: 'time', timestampFormat: 'iso8601', periodMilliseconds: 86_400_000 },
    warnings: [],
  });

  const wrapper = mount(MapDataViewer, {
    props: {
      features: [{ id: 'a', href: feature.href }],
      layers: [
        { id: 'b', featureId: 'a', variable: 'ch4' },
        { id: 'c', compute: { kind: 'dlm-trend', input: 'b', harmonics: 1, periodDays: 12, forecastDays: 5 }, name: 'DLM trend level' },
        { id: 'd', compute: { kind: 'dlm-trend', input: 'b', component: 'slope', harmonics: 1, periodDays: 12 }, name: 'DLM trend slope' },
      ],
      source,
      context,
    },
    global: { stubs: { CatalogMap: true } },
  });

  try {
    await vi.waitFor(() => {
      const charts = wrapper.findAllComponents(TimeSeriesChart);
      expect(charts).toHaveLength(3);
      const levelChart = charts.find(c => c.text().includes('DLM trend level'))!;
      const slopeChart = charts.find(c => c.text().includes('DLM trend slope'))!;
      expect(levelChart.html()).toContain('series-uncertainty-band');
      expect(slopeChart.html()).toContain('series-uncertainty-band');
      expect(slopeChart.text()).toContain('ppbv / year');
      expect(levelChart.text()).toContain('extrapolate the last estimated state dynamics');
    }, { timeout: 15_000 });

    // Both c (level + forecast) and d (slope) shared the exact same fitDlmModel call!
    expect(fitSpy).toHaveBeenCalledTimes(1);

    // Inspecting layer c opens LayerInfoPanel with fitted DLM diagnostics.
    const layersControl = wrapper.getComponent(ViewerLayers);
    layersControl.vm.inspectLayer('c');
    await vi.waitFor(() => {
      const info = wrapper.getComponent(LayerInfoPanel);
      expect(info.text()).toContain('Fitted trend diagnostics');
      expect(info.text()).toContain('AR(1)');
    }, { timeout: 5_000 });
  } finally {
    wrapper.unmount();
    vi.restoreAllMocks();
  }
}, 25_000);

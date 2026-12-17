import { expect, it, vi } from 'vitest';
import { createTimeAxis } from '@observatory/data/temporal';
import { BlockCache, SpatialComputation as ContextComputation, assertMatchingGrids, clearSharedComputationCaches, computationStats, resetComputationStats } from '../src/viewer/spatial-computation';
import type { BuiltinGeometry } from '../src/viewer/geometry';
import { createViewerContext } from '../src/viewer/context';
import { isSeriesLayer, validateLayerGraph, type ViewerLayer } from '../src/viewer/layers';
import type { NetCDFFrame, NetCDFSource } from '../src/viewer/netcdf-source';
import type { RasterSourceAdapter } from '../src/viewer/source-adapters';
import { createRasterProbe, createRasterUncertaintyProbe, rasterOverviewFrame, rasterVariableLabel, type RasterDisplay } from '../src/viewer/raster-tiles';
import { SeriesEngine } from '../src/viewer/series-engine';
import type { SeriesResponse } from '../src/viewer/series-protocol';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import WKB from 'ol/format/WKB';
import GeoJSON from 'ol/format/GeoJSON';
import Geometry from 'ol/geom/Geometry';
import { effectScope, ref } from 'vue';
import { DataFeature, STACFeature } from '@observatory/data';
import { createFeatureSource as createContextFeatureSource } from '../src/viewer/feature-source';
import { aggregationPeriodRange, computedSeriesPreview, useLayerViewer, type ComputedSeriesTransform } from '../src/viewer/useLayerViewer';
import { transform } from 'ol/proj';
import { createDataArray, multiplyArrays, sumSpatial } from '@observatory/data/ndarray';
import { mount } from '@vue/test-utils';
import MapDataViewer from '../src/MapDataViewer.vue';
import RasterLegend from '../src/components/RasterLegend.vue';
import { geographicCellArea } from '../src/viewer/raster-cell-area';
import * as cellArea from '../src/viewer/raster-cell-area';
import * as maskRaster from '../src/viewer/mask-raster';

// The tests define geometries as they go. Each definition creates a new viewer context, whose geometry library is told
// apart from earlier ones in shared cache keys, as a changed geometry must be.
const geometryDefinitions: Record<string, BuiltinGeometry> = {};
let viewerContext = createViewerContext();
function registerBuiltinGeometry(name: string, geometry: BuiltinGeometry) {
  geometryDefinitions[name] = geometry;
  viewerContext = createViewerContext({ geometries: { ...geometryDefinitions } });
}
class SpatialComputation extends ContextComputation {
  constructor(layers: readonly ViewerLayer[], rasters: ConstructorParameters<typeof ContextComputation>[1], options: ConstructorParameters<typeof ContextComputation>[2] = {}) {
    super(layers, rasters, { geometries: viewerContext.geometries, ...options });
  }
}
const createFeatureSource = (sourceAdapters: readonly RasterSourceAdapter[] = []) =>
  createContextFeatureSource(createViewerContext({ geometries: { ...geometryDefinitions }, sourceAdapters }));

function fixture(chunks = [2, 2, 2], values = Array.from({ length: 36 }, (_, i) => i + 1)) {
  const timeAxis = createTimeAxis([10, 20, 30], { bounds: { start: Float64Array.from([5, 15, 25]), end: Float64Array.from([15, 25, 35]) } });
  const variable = { name: 'v', dims: ['time', 'lat', 'lon'], shape: [3, 3, 4], chunks, nativeChunks: true, attrs: { units: 'mol', scale_factor: 2 } };
  const info = { variables: [variable], coords: [
    { name: 'time', dim: 'time', values: timeAxis.values, attrs: { axis: 'T' } },
    { name: 'lat', dim: 'lat', values: Float64Array.from([60, 61, 62]), attrs: { units: 'degrees_N' } },
    { name: 'lon', dim: 'lon', values: Float64Array.from([24, 25, 26, 27]), attrs: { units: 'degrees_E' } },
  ] };
  const client = { open: vi.fn(async () => info), dispose: vi.fn(), chunk: vi.fn(async (_href: string, _name: string, indices: number[]) => {
    const origin = indices.map((index, axis) => index * chunks[axis]!);
    const shape = chunks.map((size, axis) => Math.min(size, variable.shape[axis]! - origin[axis]!));
    const result: number[] = [];
    for (let t = 0; t < shape[0]!; t++) for (let y = 0; y < shape[1]!; y++) for (let x = 0; x < shape[2]!; x++) {
      result.push(values[(t + origin[0]!) * 12 + (y + origin[1]!) * 4 + x + origin[2]!]!);
    }
    return { values: Float64Array.from(result), shape, origin };
  }) };
  const asset = { key: 'data', href: 'https://example.org/data.nc', start: 5, end: 35, metadata: {}, timeAxis, times: [10, 20, 30] };
  const frame: NetCDFFrame = { asset, info, variable, axes: { x: 2, y: 1, time: 0 }, times: [10, 20, 30], timeAxis, timeIndex: 0, selection: 'data::v', client };
  const variables = [{ name: 'data::v', metadata: { 'viewer:time-dependent': true } }];
  const source: NetCDFSource = { groups: [{ id: 'data', label: 'Data', assets: [asset], variables }], variables, client,
    open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: value => value,
    frame: async (_selection, instant) => ({ ...frame, timeIndex: Math.max(0, frame.times.findIndex(time => time >= instant)) }) };
  return { frame, source, client, values };
}
const layers: ViewerLayer[] = [
  { id: 'a', featureId: 'f', variable: 'data::v' }, { id: 'b', featureId: 'f', variable: 'data::v' },
  { id: 'g', geometry: 'builtin(compute_test)' },
  { id: 'm', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
  { id: 'p', compute: { kind: 'multiply', left: 'm', right: 'b' } },
  { id: 's', compute: { kind: 'sum', input: 'p' } },
];
function runtime(left = fixture(), right = left, maxBytes?: number) {
  registerBuiltinGeometry('compute_test', { load: () => ({ type: 'Polygon', coordinates: [
    [[23.5, 59.5], [26.5, 59.5], [26.5, 62.5], [23.5, 62.5], [23.5, 59.5]],
    [[24.5, 60.5], [25.5, 60.5], [25.5, 61.5], [24.5, 61.5], [24.5, 60.5]],
  ] }) });
  return new SpatialComputation(layers, new Map([
    ['a', { source: left.source, variable: 'data::v', sourceTitle: 'Left' }],
    ['b', { source: right.source, variable: 'data::v', sourceTitle: 'Right' }],
  ]), { maxBytes });
}
async function collect(graph: SpatialComputation, range: readonly [number, number] = [5, 35], signal = new AbortController().signal) {
  const parts = [];
  for await (const part of graph.series('s', range, signal)) parts.push(part);
  return parts;
}

it.each(['sum', 'weighted-sum', 'weighted-mean'] as const)('reuses mask and cell areas across twelve yearly assets for %s without caching flux across years', async kind => {
  clearSharedComputationCaches();
  const data = fixture([1, 3, 4], Array(36).fill(1));
  data.frame.variable.shape[0] = 1;
  runtime(data).dispose();
  const frames = Array.from({ length: 12 }, (_, index) => {
    const time = Date.UTC(2015 + index, 0, 1), end = Date.UTC(2016 + index, 0, 1);
    const timeAxis = createTimeAxis([time], { bounds: { start: Float64Array.of(time), end: Float64Array.of(end) } });
    const asset = { ...data.frame.asset, href: `https://example.org/${index}.nc`, start: time, end, timeAxis, times: [time] };
    return { ...data.frame, asset, timeAxis, times: [time], info: { ...data.frame.info, coords: [
      { ...data.frame.info.coords[0]!, values: timeAxis.values }, ...data.frame.info.coords.slice(1),
    ] } };
  });
  data.source.groups[0]!.assets = frames.map(frame => frame.asset);
  data.source.frame = async (_selection, instant) => frames.find(frame => instant >= frame.asset.start && instant < frame.asset.end)!;
  const read = data.client.chunk.getMockImplementation()!;
  data.client.chunk.mockImplementation(async (href, name, indices) => {
    const chunk = await read(href, name, indices);
    const factor = frames.findIndex(frame => frame.asset.href === href) + 1;
    return { ...chunk, values: Float64Array.from(chunk.values, value => value * factor) };
  });
  const definitions: ViewerLayer[] = [...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 'area', compute: { kind: 'area', input: 'm' } },
    { id: 'weighted', compute: { kind: 'multiply', left: 'm', right: 'area' } },
    { id: 's', compute: { kind, input: kind === 'sum' ? 'weighted' : 'm' } },
  ];
  const graph = new SpatialComputation(definitions, new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  const intersects = vi.spyOn(maskRaster, 'rasterizePolygonMask');
  const areas = vi.fn<(column: number, row: number) => void>();
  const original = cellArea.rasterCellAreas;
  const areaFactory = vi.spyOn(cellArea, 'rasterCellAreas').mockImplementation(frame => {
    const result = original(frame);
    return { ...result, area: (column, row) => { areas(column, row); return result.area(column, row); } };
  });
  try {
    const series = graph.series('s', [frames[0]!.asset.start, frames.at(-1)!.asset.end], new AbortController().signal);
    const first = (await series.next()).value!;
    const maskCalls = intersects.mock.calls.length, areaCalls = areas.mock.calls.length;
    // One whole-grid block: the selection is rasterised once and reused for masking and cell areas.
    expect(maskCalls).toBe(1);
    expect(areaCalls).toBe(8);
    // Reads stay lazy: only the bounded look-ahead window of yearly chunks is requested before the first part.
    expect(data.client.chunk).toHaveBeenCalledTimes(8);
    const rest = [];
    for await (const part of series) rest.push(part);
    expect(rest).toHaveLength(11);
    rest.forEach((part, index) => expect(part.values[0]! / first.values[0]!).toBeCloseTo(index + 2, 12));
    expect(intersects).toHaveBeenCalledTimes(maskCalls);
    expect(areas).toHaveBeenCalledTimes(areaCalls);
    expect(areaFactory).toHaveBeenCalledTimes(1);
    expect(data.client.chunk).toHaveBeenCalledTimes(12);
    expect([first, ...rest].flatMap(part => [...part.axis.values])).toEqual(frames.map(frame => frame.asset.start));
  } finally { graph.dispose(); intersects.mockRestore(); areaFactory.mockRestore(); clearSharedComputationCaches(); }
});

it('recycles cell-area tiles across compatible rasters with different axes and chunk layouts, but not changed grids', async () => {
  clearSharedComputationCaches();
  const left = fixture(), right = fixture();
  left.frame.variable.shape[2] = 260;
  left.frame.variable.chunks = [2, 2, 100];
  left.frame.info.coords[2]!.values = Float64Array.from({ length: 260 }, (_, i) => 24 + i / 10);
  Object.assign(right.frame.variable, { dims: ['lon', 'time', 'lat'], shape: [260, 3, 3], chunks: [257, 1, 3] });
  right.frame.axes = { x: 0, y: 2, time: 1 };
  right.frame.info.coords[2]!.values = left.frame.info.coords[2]!.values.slice();
  right.frame.asset.href = 'https://example.org/compatible.nc';
  const definitions: ViewerLayer[] = [
    { id: 'a', featureId: 'f', variable: 'data::v' }, { id: 'b', featureId: 'f', variable: 'data::v' },
    { id: 'c', compute: { kind: 'area', input: 'a' } }, { id: 'd', compute: { kind: 'area', input: 'b' } },
  ];
  const build = () => new SpatialComputation(definitions, new Map([
    ['a', { source: left.source, variable: 'data::v', sourceTitle: 'Left' }],
    ['b', { source: right.source, variable: 'data::v', sourceTitle: 'Right' }],
  ]));
  const calculate = vi.fn();
  const original = cellArea.rasterCellAreas;
  const factory = vi.spyOn(cellArea, 'rasterCellAreas').mockImplementation(frame => {
    const result = original(frame);
    return { ...result, area: (column, row) => { calculate(column, row); return result.area(column, row); } };
  });
  const read = async (graph: SpatialComputation, id: string) => {
    const frame = await graph.frame(id, 10);
    const layout = frame.variable;
    for (let y = 0; y < Math.ceil(layout.shape[frame.axes.y]! / layout.chunks[frame.axes.y]!); y++) {
      for (let x = 0; x < Math.ceil(layout.shape[frame.axes.x]! / layout.chunks[frame.axes.x]!); x++) {
        const indices = layout.dims.map((_, axis) => axis === frame.axes.x ? x : axis === frame.axes.y ? y : 0);
        const chunk = await frame.client.chunk(frame.asset.href, id, indices);
        expect(chunk.values.every(value => Number.isFinite(value) && value > 0)).toBe(true);
      }
    }
  };
  const first = build();
  let second: SpatialComputation | undefined;
  try {
    await read(first, 'c');
    expect(calculate).toHaveBeenCalledTimes(780);
    first.dispose();
    second = build();
    await read(second, 'd');
    expect(calculate).toHaveBeenCalledTimes(780);
    expect(factory).toHaveBeenCalledTimes(1);
    expect(left.client.chunk).not.toHaveBeenCalled();
    expect(right.client.chunk).not.toHaveBeenCalled();
    second.dispose();
    right.frame.info.coords[1]!.values = Float64Array.of(60.001, 61.001, 62.001);
    second = build();
    await read(second, 'd');
    expect(calculate).toHaveBeenCalledTimes(1560);
    expect(factory).toHaveBeenCalledTimes(2);
  } finally { first.dispose(); second?.dispose(); factory.mockRestore(); clearSharedComputationCaches(); }
});

it('shares canonical grid factors and reduced totals between direct and step-by-step area weighting', async () => {
  clearSharedComputationCaches();
  resetComputationStats();
  const data = fixture([2, 2, 3]);
  runtime(data).dispose();
  const graph = new SpatialComputation([
    ...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 'area', compute: { kind: 'area', input: 'm' } },
    { id: 'all-area', compute: { kind: 'area', input: 'a' } },
    { id: 'p', compute: { kind: 'multiply', left: 'm', right: 'area' } },
    { id: 's', compute: { kind: 'sum', input: 'p' } },
    { id: 'direct', compute: { kind: 'weighted-sum', input: 'm' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  const calculate = vi.fn();
  const original = cellArea.rasterCellAreas;
  const factory = vi.spyOn(cellArea, 'rasterCellAreas').mockImplementation(frame => {
    const result = original(frame);
    return { ...result, area: (column, row) => { calculate(column, row); return result.area(column, row); } };
  });
  try {
    const frame = await graph.frame('area', 10);
    await frame.client.chunk(frame.asset.href, 'area', [0, 0, 0]);
    const expected = (await collect(graph)).flatMap(part => [...part.values]);
    const reads = data.client.chunk.mock.calls.length, kernels = computationStats().kernels;
    const direct = [];
    for await (const part of graph.series('direct', [5, 35], new AbortController().signal)) direct.push(...part.values);
    expect(direct).toEqual(expected);
    expect(data.client.chunk).toHaveBeenCalledTimes(reads);
    expect(computationStats().kernels).toBe(kernels);
    expect(calculate).toHaveBeenCalledTimes(8);
    const allArea = await graph.frame('all-area', 10);
    for (const indices of [[0, 0, 0], [0, 0, 1], [0, 1, 0], [0, 1, 1]]) {
      await allArea.client.chunk(allArea.asset.href, 'all-area', indices);
    }
    expect(calculate).toHaveBeenCalledTimes(12);
    expect(factory).toHaveBeenCalledTimes(1);
  } finally { graph.dispose(); factory.mockRestore(); clearSharedComputationCaches(); }
});

it.each(['mean', 'weighted-mean'] as const)('fuses %s over masked values without intermediate mask/product kernels', async kind => {
  clearSharedComputationCaches();
  resetComputationStats();
  const data = fixture();
  runtime(data).dispose();
  const graph = new SpatialComputation([
    ...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 's', compute: { kind, input: 'm' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    const parts = await collect(graph);
    expect(parts.flatMap(part => [...part.values])).toHaveLength(3);
    // Four spatial tiles and two native time chunks: one statistics kernel per block, not mask then statistics.
    expect(computationStats().kernels).toBe(8);
    const reads = data.client.chunk.mock.calls.length;
    await collect(graph);
    expect(computationStats().kernels).toBe(8);
    expect(data.client.chunk).toHaveBeenCalledTimes(reads);
  } finally { graph.dispose(); clearSharedComputationCaches(); }
});

it.each(['mean', 'weighted-mean'] as const)('keeps denominator weighting separate from factored input quantities for %s', async kind => {
  clearSharedComputationCaches();
  const data = fixture();
  const graph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::v' },
    { id: 'area', compute: { kind: 'area', input: 'a' } },
    { id: 'p', compute: { kind: 'multiply', left: 'a', right: 'area' } },
    { id: 'identity', compute: { kind: 'convert', input: 'p', fromUnit: 'mol m2', toValue: '1', toUnit: 'mol m2' } },
    { id: 's', compute: { kind, input: 'p' } },
    { id: 'fallback', compute: { kind, input: 'identity' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    const fused = (await collect(graph)).flatMap(part => [...part.values]);
    const fallback = [];
    for await (const part of graph.series('fallback', [5, 35], new AbortController().signal)) fallback.push(...part.values);
    fallback.forEach((value, index) => expect(value / fused[index]!).toBeCloseTo(1, 14));
  } finally { graph.dispose(); clearSharedComputationCaches(); }
});

it('generates masked cell areas lazily with singleton non-spatial axes and ignores source nodata', async () => {
  const data = fixture([2, 2, 2], Array(36).fill(NaN));
  data.frame.timeAxis = { ...data.frame.timeAxis!, nominalValues: Float64Array.from([5, 15, 25]) };
  Object.assign(data.frame.info.coords[0]!, { bounds: data.frame.timeAxis.bounds, nominalValues: data.frame.timeAxis.nominalValues,
    cellBounds: data.frame.timeAxis.bounds });
  runtime(data).dispose();
  const definitions: ViewerLayer[] = [...layers.filter(layer => layer.id !== 's'),
    { id: 'area', compute: { kind: 'area', input: 'm' } },
    { id: 's', compute: { kind: 'sum', input: 'area' } },
  ];
  const graph = new SpatialComputation(definitions, new Map([
    ['a', { source: data.source, variable: 'data::v', sourceTitle: 'Raster' }],
    ['b', { source: data.source, variable: 'data::v', sourceTitle: 'Raster' }],
  ]));
  try {
    const frame = await graph.frame('area', 10);
    expect(frame.variable.attrs).toMatchObject({ units: 'm^2', standard_name: 'cell_area', long_name: 'Cell area', 'viewer:color-scale': 'sequential' });
    expect(frame.variable.attrs.scale_factor).toBeUndefined();
    expect(frame.variable.shape).toEqual([1, 3, 4]);
    expect(frame.variable.chunks).toEqual([1, 2, 2]);
    expect(frame.times).toEqual([10]);
    expect(frame.timeIndex).toBe(0);
    expect([...frame.timeAxis!.values]).toEqual([10]);
    expect([...frame.timeAxis!.bounds!.start]).toEqual([5]);
    expect([...frame.timeAxis!.bounds!.end]).toEqual([35]);
    expect([...frame.info.coords.find(coord => coord.dim === 'time')!.values]).toEqual([10]);
    const time = frame.info.coords.find(coord => coord.dim === 'time')!;
    expect([...time.bounds!.start]).toEqual([5]);
    expect([...time.cellBounds!.end]).toEqual([35]);
    expect([...time.nominalValues!]).toEqual([5]);
    expect(frame.sourceAssetHref).toBe(data.frame.asset.href);
    expect(frame.footprint).toEqual([23.5, 59.5, 26.5, 62.5]);
    const chunk = await frame.client.chunk(frame.asset.href, 'area', [0, 0, 0]);
    const first = geographicCellArea(23.5, 59.5, 24.5, 60.5), second = geographicCellArea(23.5, 60.5, 24.5, 61.5);
    expect([...chunk.values]).toEqual([first, first, second, NaN]);
    expect(await frame.client.chunk(frame.asset.href, 'area', [0, 0, 0])).toBe(chunk);
    const edge = await frame.client.chunk(frame.asset.href, 'area', [0, 1, 1]);
    expect(edge.origin).toEqual([0, 2, 2]);
    expect(edge.shape).toEqual([1, 1, 2]);
    expect([...edge.values]).toEqual([geographicCellArea(25.5, 61.5, 26.5, 62.5), NaN]);
    const total = 3 * first + 2 * second + 3 * geographicCellArea(23.5, 61.5, 24.5, 62.5);
    const parts = await collect(graph);
    for (const value of parts.flatMap(part => [...part.values])) expect(value / total).toBeCloseTo(1, 14);
    expect(parts.flatMap(part => [...part.axis.nominalValues!])).toEqual([5]);
    expect(parts.every(part => part.attrs.units === 'm^2')).toBe(true);
    expect(data.client.chunk).not.toHaveBeenCalled();
    await expect(frame.client.chunk(frame.asset.href, 'area', [0, 9, 0])).rejects.toThrow('invalid chunk');
    graph.dispose();
    expect(() => frame.client.chunk(frame.asset.href, 'area', [0, 0, 0])).toThrow();
  } finally { graph.dispose(); }
});

it('keys static grid chunks by all coordinates and mask definitions, not just extent or chunk indices', async () => {
  const left = fixture([1, 3, 4]), right = fixture([1, 3, 4]);
  right.frame.asset.href = 'https://example.org/other.nc';
  right.frame.info.coords[1]!.values[1] += 1e-6;
  runtime(left, right).dispose();
  const definitions: ViewerLayer[] = [...layers,
    { id: 'area', compute: { kind: 'area', input: 'a' } },
    { id: 'other', compute: { kind: 'area', input: 'b' } },
    { id: 'maskedArea', compute: { kind: 'area', input: 'm' } },
  ];
  const graph = new SpatialComputation(definitions, new Map([
    ['a', { source: left.source, variable: 'data::v', sourceTitle: 'Left' }],
    ['b', { source: right.source, variable: 'data::v', sourceTitle: 'Right' }],
  ]));
  try {
    const read = async (id: string) => {
      const frame = await graph.frame(id, 10);
      return frame.client.chunk(frame.asset.href, id, [0, 0, 0]);
    };
    const [area, other, masked] = await Promise.all(['area', 'other', 'maskedArea'].map(read));
    expect(area!.values[4]).toBe(geographicCellArea(23.5, 60.5, 24.5, 61.5));
    expect(other!.values[4]).toBe(geographicCellArea(23.5, 60.5 + 1e-6, 24.5, 61.5 + 1e-6));
    expect(other!.values[4]).not.toBe(area!.values[4]);
    expect(masked!.values[5]).toBeNaN();
    expect(area!.values[5]).not.toBeNaN();
    expect(left.client.chunk).not.toHaveBeenCalled();
    expect(right.client.chunk).not.toHaveBeenCalled();
  } finally { graph.dispose(); }
});

it('keeps cache keys short for wide grids while sharing equal coordinates and separating changed ones', async () => {
  clearSharedComputationCaches();
  // Coordinates whose JSON exceeds V8's 16383-character content-hashing limit for string keys.
  const wide = (offset = 0) => {
    const data = fixture([1, 3, 4096], Array(3 * 3 * 4096).fill(2));
    data.frame.variable.shape[2] = 4096;
    data.frame.info.coords[2] = { ...data.frame.info.coords[2]!, values: Float64Array.from({ length: 4096 }, (_, i) => 20 + i * 0.0123456789 + offset) };
    return data;
  };
  const keys: string[] = [];
  const get = BlockCache.prototype.get;
  const spy = vi.spyOn(BlockCache.prototype, 'get').mockImplementation(function (this: BlockCache, key, ...rest) { keys.push(key); return get.call(this, key, ...rest); });
  const reduce = async (data: ReturnType<typeof fixture>) => {
    const graph = new SpatialComputation([{ id: 'a', featureId: 'f', variable: 'data::v' }, { id: 's', compute: { kind: 'weighted-mean', input: 'a' } }],
      new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Wide' }]]));
    try { return (await collect(graph)).flatMap(part => [...part.values]); } finally { graph.dispose(); }
  };
  try {
    expect(JSON.stringify(Array.from(wide().frame.info.coords[2]!.values)).length).toBeGreaterThan(16383);
    expect(await reduce(wide())).toEqual([2, 2, 2]);
    expect(Math.max(...keys.map(key => key.length))).toBeLessThan(1000);
    resetComputationStats();
    // Equal coordinates in new arrays (another asset or session) reuse the reduction and grid entries.
    expect(await reduce(wide())).toEqual([2, 2, 2]);
    expect(computationStats().reductions.misses).toBe(0);
    resetComputationStats();
    expect(await reduce(wide(1e-9))).toEqual([2, 2, 2]);
    expect(computationStats().reductions.misses).toBeGreaterThan(0);
    expect(computationStats().grid.misses).toBeGreaterThan(0);
  } finally { spy.mockRestore(); }
});

it.each([false, true])('broadcasts singleton area on either side (%s) and reduces native time chunks', async areaFirst => {
  const data = fixture();
  data.frame.variable.attrs.units = 'mol m-2';
  const definitions: ViewerLayer[] = [
    { id: 'a', featureId: 'f', variable: 'data::v' },
    { id: 'c', compute: { kind: 'area', input: 'a' } },
    { id: 'p', compute: { kind: 'multiply', left: areaFirst ? 'c' : 'a', right: areaFirst ? 'a' : 'c' } },
    { id: 's', compute: { kind: 'sum', input: 'p' } },
    { id: 'u', compute: { kind: 'area', input: 'a' }, unit: 'km2' },
  ];
  const graph = new SpatialComputation(definitions, new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    const frame = await graph.frame('p', 10);
    expect(frame.variable.shape).toEqual(data.frame.variable.shape);
    expect(frame.variable.chunks).toEqual(data.frame.variable.chunks);
    expect(frame.timeAxis).toEqual(data.frame.timeAxis);
    expect(frame.info.coords).toEqual(data.frame.info.coords);
    expect(frame.variable.attrs.units).toBe('mol');
    expect(frame.variable.attrs['viewer:color-range']).toBeUndefined();
    const parts = await collect(graph);
    const expected = [0, 1, 2].map(time => data.values.slice(time * 12, (time + 1) * 12).reduce((sum, value, index) =>
      sum + value * geographicCellArea(23.5, 59.5 + Math.floor(index / 4), 24.5, 60.5 + Math.floor(index / 4)), 0));
    parts.flatMap(part => [...part.values]).forEach((value, index) => expect(value / expected[index]!).toBeCloseTo(1, 14));
    const override = await graph.frame('u', 10);
    expect(override.variable.attrs.units).toBe('km^2');
    expect(await createRasterProbe(override)([24, 60])).toBe(geographicCellArea(23.5, 59.5, 24.5, 60.5));
  } finally { graph.dispose(); }
});

it.each(['mean', 'weighted-sum', 'weighted-mean'] as const)('reduces %s across uneven chunks using valid-cell denominators and native dates', async kind => {
  clearSharedComputationCaches();
  const data = fixture([2, 2, 3], Array.from({ length: 36 }, (_, i) => i >= 24 || [0, 3, 12, 14, 20].includes(i) ? NaN : i - 6));
  data.frame.variable.attrs.units = 'mol m-2';
  runtime(data).dispose();
  const definitions: ViewerLayer[] = [
    ...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 's', compute: { kind, input: 'm' } },
    { id: 'plain', compute: { kind: 'sum', input: 'm' } },
    { id: 'converted', compute: { kind: 'convert', input: 's',
      fromUnit: kind === 'weighted-sum' ? 'mol' : 'mol m-2', toValue: '2', toUnit: 'kg' } },
    { id: 'override', compute: { kind, input: 'm' }, unit: 'kg' },
  ];
  const graph = new SpatialComputation(definitions, new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    expect(isSeriesLayer(definitions.find(layer => layer.id === 's')!, definitions)).toBe(true);
    await expect(graph.frame('s', 10)).rejects.toThrow('not a raster');
    const parts = await collect(graph);
    const expected = [0, 1, 2].map(time => {
      let sum = 0, weights = 0;
      for (let row = 0; row < 3; row++) for (let column = 0; column < 3; column++) {
        if (row === 1 && column === 1) continue;
        const value = data.values[time * 12 + row * 4 + column]!;
        if (Number.isNaN(value)) continue;
        const weight = kind === 'mean' ? 1 : geographicCellArea(23.5 + column, 59.5 + row, 24.5 + column, 60.5 + row);
        sum += value * weight; weights += weight;
      }
      return weights ? sum / (kind === 'weighted-sum' ? 1 : weights) : NaN;
    });
    const actual = parts.flatMap(part => [...part.values]);
    actual.forEach((value, index) => Number.isNaN(expected[index]) ? expect(value).toBeNaN()
      : expect(value).toBeCloseTo(expected[index]!, kind === 'weighted-sum' ? 4 : 12));
    expect(parts.flatMap(part => [...part.axis.values])).toEqual([10, 20, 30]);
    expect(parts[0]!.axis.bounds!.start).toEqual(Float64Array.of(5, 15));
    expect(parts[0]!.attrs.units).toBe(kind === 'weighted-sum' ? 'mol' : 'mol m^-2');
    expect(parts[0]!.attrs.spatial_weighting).toBe(kind === 'mean' ? 'uniform' : 'cell-area');
    expect(parts[0]!.attrs.cell_methods).toBe(kind === 'weighted-sum' ? 'area: sum' : 'area: mean');
    expect(parts[0]!.attrs.scale_factor).toBeUndefined();
    const converted = [];
    for await (const part of graph.series('converted', [5, 35], new AbortController().signal)) converted.push(...part.values);
    converted.forEach((value, index) => Number.isNaN(actual[index]) ? expect(value).toBeNaN() : expect(value).toBe(actual[index]! * 2));
    for await (const part of graph.series('override', [5, 35], new AbortController().signal)) expect(part.attrs.units).toBe('kg');
    for await (const part of graph.series('plain', [5, 35], new AbortController().signal)) {
      expect(part.attrs.cell_methods).toBe('area: sum');
      expect(part.attrs.units).toBe('mol m^-2');
    }
  } finally { graph.dispose(); clearSharedComputationCaches(); }
});

it('area-weighted sum gives the same result for fused and elementwise inputs', async () => {
  clearSharedComputationCaches();
  const data = fixture([2, 2, 3]);
  const graph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::v' },
    { id: 'converted', compute: { kind: 'convert', input: 'a', fromUnit: 'mol', toValue: '1', toUnit: 'mol' } },
    { id: 's', compute: { kind: 'weighted-sum', input: 'a' } },
    { id: 'fallback', compute: { kind: 'weighted-sum', input: 'converted' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    const fused = (await collect(graph)).flatMap(part => [...part.values]);
    const fallback = [];
    for await (const part of graph.series('fallback', [5, 35], new AbortController().signal)) fallback.push(...part.values);
    expect(fallback).toEqual(fused);
  } finally { graph.dispose(); clearSharedComputationCaches(); }
});

it.each(['mean', 'weighted-sum', 'weighted-mean'] as const)('reduces %s with reversed coordinates and x/time/y axis order', async kind => {
  clearSharedComputationCaches();
  const data = fixture();
  Object.assign(data.frame.variable, { dims: ['lon', 'time', 'lat'], shape: [4, 3, 3], chunks: [3, 2, 2] });
  data.frame.axes = { x: 0, y: 2, time: 1 };
  data.frame.info.coords[1]!.values.set([62, 61, 60]);
  data.frame.info.coords[2]!.values.set([27, 26, 25, 24]);
  data.client.chunk.mockImplementation(async (_href, _name, indices) => {
    const origin = indices.map((index, axis) => index * data.frame.variable.chunks[axis]!);
    const shape = origin.map((start, axis) => Math.min(data.frame.variable.chunks[axis]!, data.frame.variable.shape[axis]! - start));
    const values = [];
    for (let x = 0; x < shape[0]!; x++) for (let t = 0; t < shape[1]!; t++) for (let y = 0; y < shape[2]!; y++) {
      values.push(x + origin[0]! === 0 && y + origin[2]! === 0 ? NaN : (t + origin[1]!) * 12 + (y + origin[2]!) * 4 + x + origin[0]! + 1);
    }
    return { origin, shape, values: Float64Array.from(values) };
  });
  const graph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::v' }, { id: 's', compute: { kind, input: 'a' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    const expected = [0, 1, 2].map(time => {
      let sum = 0, weights = 0;
      for (let y = 0; y < 3; y++) for (let x = 0; x < 4; x++) {
        if (!x && !y) continue;
        const area = kind === 'mean' ? 1 : geographicCellArea(26.5 - x, 61.5 - y, 27.5 - x, 62.5 - y);
        sum += (time * 12 + y * 4 + x + 1) * area; weights += area;
      }
      return sum / (kind === 'weighted-sum' ? 1 : weights);
    });
    (await collect(graph)).flatMap(part => [...part.values]).forEach((value, index) => expect(value / expected[index]!).toBeCloseTo(1, 14));
  } finally { graph.dispose(); clearSharedComputationCaches(); }
});

it('generates areas with reversed axes and nonstandard dimension order', async () => {
  const data = fixture();
  Object.assign(data.frame.variable, { dims: ['lon', 'time', 'lat'], shape: [4, 3, 3], chunks: [3, 2, 2] });
  data.frame.axes = { x: 0, y: 2, time: 1 };
  data.frame.info.coords[1]!.values.set([62, 61, 60]);
  data.frame.info.coords[2]!.values.set([27, 26, 25, 24]);
  const graph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::v' }, { id: 'c', compute: { kind: 'area', input: 'a' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Raster' }]]));
  try {
    const frame = await graph.frame('c', 20);
    const chunk = await frame.client.chunk(frame.asset.href, 'c', [1, 0, 0]);
    expect(chunk.shape).toEqual([1, 1, 2]);
    expect(chunk.origin).toEqual([3, 0, 0]);
    expect([...chunk.values]).toEqual([geographicCellArea(23.5, 61.5, 24.5, 62.5), geographicCellArea(23.5, 60.5, 24.5, 61.5)]);
    expect(data.client.chunk).not.toHaveBeenCalled();
  } finally { graph.dispose(); }
});

it('converts broadcast area-weighted flux before or after summation, preserving masks, units and dates', async () => {
  const data = fixture([2, 2, 2], Array.from({ length: 36 }, (_, index) => index === 0 ? NaN : index - 3));
  data.frame.variable.attrs.units = 'mol m-2 year-1';
  data.frame.timeAxis = { ...data.frame.timeAxis!, nominalValues: Float64Array.from([5, 15, 25]) };
  runtime(data).dispose();
  const conversion = { fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' };
  const definitions: ViewerLayer[] = [
    ...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 'area', compute: { kind: 'area', input: 'm' } },
    { id: 'p', compute: { kind: 'multiply', left: 'area', right: 'm' } },
    { id: 'c', compute: { kind: 'convert', input: 'p', ...conversion } },
    { id: 'sum-first', compute: { kind: 'sum', input: 'p' } },
    { id: 's', compute: { kind: 'sum', input: 'c' } },
    { id: 'converted-sum', compute: { kind: 'convert', input: 'sum-first', ...conversion } },
    { id: 'converted-twice', compute: { kind: 'convert', input: 'converted-sum', fromUnit: 'Mt / year', toValue: '1000000', toUnit: 't / year' } },
    { id: 'mismatch', compute: { kind: 'convert', input: 'a', ...conversion } },
    { id: 'sum-mismatch', compute: { kind: 'convert', input: 'sum-first', ...conversion, fromUnit: 'mol' } },
  ];
  const graph = new SpatialComputation(definitions, new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    await expect(graph.frame('mismatch', 10)).rejects.toThrow('requires');
    expect(data.client.chunk).not.toHaveBeenCalled();
    const frame = await graph.frame('c', 30);
    expect(frame.timeIndex).toBe(2);
    expect(frame.variable.attrs.units).toBe('Mt year^-1');
    expect(frame.footprint).toEqual([23.5, 59.5, 26.5, 62.5]);
    const output = await frame.client.chunk(frame.asset.href, 'c', [0, 0, 0]);
    expect(output.values[0]).toBeNaN();
    expect(output.values[1]).toBeCloseTo(-2 * geographicCellArea(23.5, 59.5, 24.5, 60.5) * 4.40095e-11, 12);
    expect(output.values[3]).toBeNaN();
    const before = await collect(graph);
    const after = [], twice = [];
    for await (const part of graph.series('converted-sum', [5, 35], new AbortController().signal)) after.push(part);
    for await (const part of graph.series('converted-twice', [5, 35], new AbortController().signal)) twice.push(part);
    expect(after.flatMap(part => [...part.axis.values])).toEqual([10, 20, 30]);
    expect(after.flatMap(part => [...part.axis.nominalValues!])).toEqual([5, 15, 25]);
    expect(after.flatMap(part => [...part.axis.bounds!.start])).toEqual([5, 15, 25]);
    const values = before.flatMap(part => [...part.values]);
    after.flatMap(part => [...part.values]).forEach((value, index) => expect(value).toBeCloseTo(values[index]!, 12));
    twice.flatMap(part => [...part.values]).forEach((value, index) => expect(value / 1e6).toBeCloseTo(values[index]!, 12));
    expect(after.every(part => part.attrs.units === 'Mt year^-1' && part.attrs.standard_name === undefined)).toBe(true);
    expect(after[0]!.attrs.bbox).toEqual(frame.footprint);
    await expect(graph.series('sum-mismatch', [5, 35], new AbortController().signal).next()).rejects.toThrow('requires');
  } finally { graph.dispose(); }
});

it('converts raster values with a separate scaled range and preserves unit metadata overrides', async () => {
  const data = fixture();
  Object.assign(data.frame.variable.attrs, { units: 'mol year-1', 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 10] });
  const graph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::v' },
    { id: 'c', unit: 'custom', compute: { kind: 'convert', input: 'a', fromUnit: 'year^-1 mol', toValue: '0.25', toUnit: 'Mt / year' } },
  ], new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    const frame = await graph.frame('c', 30);
    expect(frame.variable.attrs.units).toBe('custom');
    expect(frame.variable.attrs['viewer:color-range']).toEqual([0, 2.5]);
    expect(await createRasterProbe(frame)([24, 60])).toBe(25 * 0.25);
    expect(data.values[24]).toBe(25);
  } finally { graph.dispose(); }
});

it('the JAX reduction removes spatial dimensions in any axis order and sums float32 inputs in float64', async () => {
  const input = await createDataArray({ name: 'v', dims: ['y', 'time', 'x'], shape: [2, 2, 2],
    values: Float32Array.from([1e8, 1, NaN, NaN, -1e8, 2, NaN, NaN]),
    coords: [{ name: 'time', dim: 'time', values: Float64Array.from([10, 20]), attrs: {} }] });
  const result = await sumSpatial(input, [0, 2]);
  try {
    expect(result.dims).toEqual(['time']);
    expect(result.shape).toEqual([2]);
    expect(result.dtype).toBe('float64');
    expect([...result.coords.get('time')!.values]).toEqual([10, 20]);
    expect([...await result.toTypedArray()]).toEqual([3, NaN]);
    const squared = await multiplyArrays(input, input);
    try { expect((await input.toTypedArray())[0]).toBe(1e8); } finally { squared.dispose(); }
    await expect(sumSpatial(input, [-1])).rejects.toThrow('Invalid');
  } finally { result.dispose(); input.dispose(); }
});

it('plans without reading data; samples polygon centres and holes; shares demanded chunks and preserves source values', async () => {
  const source = fixture();
  const graph = runtime(source);
  try {
    const frame = await graph.frame('m', 10);
    expect(source.client.chunk).not.toHaveBeenCalled();
    expect(frame.footprint).toEqual([23.5, 59.5, 26.5, 62.5]);
    expect((await graph.frame('p', 10)).footprint).toEqual(frame.footprint);
    const chunk = await frame.client.chunk(frame.asset.href, 'm', [0, 0, 0]);
    expect([...chunk.values]).toEqual([1, 2, 5, NaN, 13, 14, 17, NaN]);
    await frame.client.chunk(frame.asset.href, 'm', [0, 0, 0]);
    expect(source.client.chunk).toHaveBeenCalledTimes(1);
    expect(source.values[5]).toBe(6);
    expect(await createRasterProbe(frame)([27, 60])).toBeUndefined();
    expect(frame.info.overviews).toBeUndefined();
    expect(frame.variable.attrs.scale_factor).toBeUndefined();
    expect(rasterVariableLabel(frame)).toBe(rasterVariableLabel(source.frame));
  } finally { graph.dispose(); }
});

it('preserves masked variable labels and propagates unit overrides without converting values', async () => {
  const data = fixture();
  Object.assign(data.frame.variable.attrs, { units: 'mol m-2', long_name: 'Net CO2 flux' });
  runtime(data).dispose();
  const definitions: ViewerLayer[] = layers.map(layer => layer.id === 'm' ? { ...layer, name: 'Model flux Finland', unit: 'kg / s' }
    : layer.id === 's' ? { ...layer, unit: 'kg / mol' } : layer);
  const graph = new SpatialComputation(definitions, new Map(['a', 'b'].map(id => [id, { source: data.source, variable: 'data::v', sourceTitle: 'Model flux' }])));
  try {
    const masked = await graph.frame('m', 10);
    expect(rasterVariableLabel(masked)).toBe('Net CO2 flux');
    expect(masked.variable.attrs.units).toBe('kg s^-1');
    expect(await createRasterProbe(masked)([25, 60])).toBe(2);
    const product = await graph.frame('p', 10);
    expect(product.variable.attrs.units).toBe('kg s^-1 mol m^-2');
    expect(await createRasterProbe(product)([25, 60])).toBe(4);
    const reduced = await collect(graph);
    expect(reduced.every(part => part.attrs.units === 'kg mol^-1')).toBe(true);
    expect([...reduced[0]!.values][0]).toBe([0, 1, 2, 4, 6, 8, 9, 10].reduce((sum, index) => sum + (index + 1) ** 2, 0));
  } finally { graph.dispose(); }
});

it('multiplies identical grids with different chunk layouts and reduces x/y while preserving native time bounds and gaps', async () => {
  const left = fixture(), right = fixture([1, 1, 3]);
  const graph = runtime(left, right);
  try {
    const result = await collect(graph, [16, 24]);
    expect(result).toHaveLength(1);
    expect(result[0]!.width).toBe(1);
    // The whole native time chunk containing the requested sample is emitted.
    expect([...result[0]!.axis.values]).toEqual([10, 20]);
    expect([...result[0]!.axis.bounds!.start]).toEqual([5, 15]);
    const selected = [0, 1, 2, 4, 6, 8, 9, 10];
    expect([...result[0]!.values]).toEqual([1, 13].map(offset => selected.reduce((sum, index) => sum + (offset + index) ** 2, 0)));
    expect(left.client.chunk.mock.calls.every(call => call[2][0] === 0)).toBe(true);
    expect(result[0]!.attrs.cell_methods).toBe('area: sum');
    expect(result[0]!.attrs.bbox).toEqual([23.5, 59.5, 26.5, 62.5]);
    const reads = left.client.chunk.mock.calls.length;
    await collect(graph, [16, 24]);
    expect(left.client.chunk).toHaveBeenCalledTimes(reads);
  } finally { graph.dispose(); }
});

it('keeps an all-missing reduction missing and finite zero totals zero', async () => {
  const source = fixture([1, 2, 2], [...Array(12).fill(NaN), ...Array(12).fill(0), ...Array(12).fill(2)]);
  const graph = runtime(source);
  try {
    const result = await collect(graph);
    expect(result.flatMap(part => [...part.values])).toEqual([NaN, 0, 32]);
  } finally { graph.dispose(); }
});

it('rejects grid, orientation and time mismatches before any numerical reads', async () => {
  const left = fixture(), right = fixture();
  right.frame.info.coords[2]!.values[0] = 23;
  expect(() => assertMatchingGrids(left.frame, right.frame)).toThrow();
  right.frame.info.coords[2]!.values.set([27, 26, 25, 24]);
  expect(() => assertMatchingGrids(left.frame, right.frame)).toThrow('coordinates');
  right.frame.info.coords[2]!.values.set([24, 25, 26, 27]);
  right.frame.times = [10, 20, 31];
  const graph = runtime(left, right);
  try {
    await expect(graph.frame('p', 10)).rejects.toThrow('time coordinates');
    expect(left.client.chunk).not.toHaveBeenCalled();
  } finally { graph.dispose(); }
});

it('bounds its completed cache, retries errors and stops scheduling after cancellation', async () => {
  const source = fixture();
  const graph = runtime(source, source, 1);
  try {
    const frame = await graph.frame('a', 10);
    source.client.chunk.mockRejectedValueOnce(new Error('offline'));
    await expect(frame.client.chunk(frame.asset.href, 'v', [0, 0, 0])).rejects.toThrow('offline');
    await frame.client.chunk(frame.asset.href, 'v', [0, 0, 0]);
    await frame.client.chunk(frame.asset.href, 'v', [0, 0, 0]);
    expect(source.client.chunk).toHaveBeenCalledTimes(3);
    const controller = new AbortController();
    controller.abort();
    await expect(collect(graph, [5, 35], controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(source.client.chunk).toHaveBeenCalledTimes(3);
  } finally { graph.dispose(); }
});

it('skips unselected blocks and shares masks and reductions across equivalent graphs until the geometry changes', async () => {
  clearSharedComputationCaches();
  const data = fixture();
  const corner = () => registerBuiltinGeometry('compute_corner', { load: () => ({ type: 'Polygon',
    coordinates: [[[23.5, 59.5], [25.5, 59.5], [25.5, 61.5], [23.5, 61.5], [23.5, 59.5]]] }) });
  corner();
  // Same structure, different layer ids: results are keyed by structure, not names.
  const build = ([a, g, m, s]: string[]) => new SpatialComputation([
    { id: a!, featureId: 'f', variable: 'data::v' }, { id: g!, geometry: 'builtin(compute_corner)' },
    { id: m!, compute: { kind: 'mask', input: a!, geometry: g! } }, { id: s!, compute: { kind: 'sum', input: m! } },
  ], new Map([[a!, { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  const read = async (graph: SpatialComputation, id: string) => {
    const parts = [];
    for await (const part of graph.series(id, [5, 35], new AbortController().signal)) parts.push(...part.values);
    return parts;
  };
  const intersects = vi.spyOn(maskRaster, 'rasterizePolygonMask');
  const first = build(['a', 'g', 'm', 's']);
  try {
    // Only the fully selected block [rows 0-1, columns 0-1] is read; the other three blocks are empty.
    expect(await read(first, 's')).toEqual([14, 62, 110]);
    expect(data.client.chunk.mock.calls.map(call => call[2])).toEqual([[0, 0, 0], [1, 0, 0]]);
    expect(intersects).toHaveBeenCalled();
    data.client.chunk.mockClear(); intersects.mockClear();
    first.dispose();
    const second = build(['p', 'q', 'r', 't']);
    expect(await read(second, 't')).toEqual([14, 62, 110]);
    expect(data.client.chunk).not.toHaveBeenCalled();
    expect(intersects).not.toHaveBeenCalled();
    second.dispose();
    corner();
    const third = build(['a', 'g', 'm', 's']);
    expect(await read(third, 's')).toEqual([14, 62, 110]);
    expect(data.client.chunk).toHaveBeenCalledTimes(2);
    expect(intersects).toHaveBeenCalled();
    third.dispose();
  } finally { first.dispose(); intersects.mockRestore(); }
});

it('retries shared work for other graphs when the graph that started it is cancelled', async () => {
  clearSharedComputationCaches();
  const data = fixture();
  runtime(data).dispose(); // Register the test geometry.
  const gate = Promise.withResolvers<void>();
  const read = data.client.chunk.getMockImplementation()!;
  data.client.chunk.mockImplementationOnce(async (...args) => { await gate.promise; return read(...args); });
  const build = () => new SpatialComputation(layers, new Map(['a', 'b'].map(id => [id, { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }])));
  const first = build(), second = build();
  try {
    const cancelled = first.series('s', [5, 35], new AbortController().signal).next();
    await vi.waitFor(() => expect(data.client.chunk).toHaveBeenCalled());
    const survivor = collect(second);
    first.dispose();
    gate.resolve();
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' });
    const expected = await collect(runtime(data));
    expect((await survivor).flatMap(part => [...part.values])).toEqual(expected.flatMap(part => [...part.values]));
  } finally { gate.resolve(); first.dispose(); second.dispose(); }
});

it.each(['sum', 'mean', 'weighted-sum', 'weighted-mean'] as const)('retries fused %s reductions left in flight by an aborted request of the same graph', async kind => {
  clearSharedComputationCaches();
  const data = fixture();
  runtime(data).dispose(); // Register the test geometry.
  const fusedLayers: ViewerLayer[] = [...layers, { id: 'r', compute: { kind, input: 'm' } }];
  const build = () => new SpatialComputation(fusedLayers, new Map(['a', 'b'].map(id => [id, { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }])));
  const expected: number[] = [];
  const reference = build();
  // One time chunk: its tile reductions leave free concurrency, so the second request joins the pending shared entries.
  const range = [5, 15] as const;
  try { for await (const part of reference.series('r', range, new AbortController().signal)) expected.push(...part.values); } finally { reference.dispose(); }
  clearSharedComputationCaches();
  const gate = Promise.withResolvers<void>();
  const read = data.client.chunk.getMockImplementation()!;
  data.client.chunk.mockImplementation(async (...args) => { await gate.promise; return read(...args); });
  const graph = build();
  try {
    // A range or aggregation change aborts the running request and starts another over the same chunks.
    const abandoned = new AbortController();
    const first = graph.series('r', range, abandoned.signal).next();
    await vi.waitFor(() => expect(data.client.chunk).toHaveBeenCalled());
    const values: number[] = [];
    const second = (async () => { for await (const part of graph.series('r', range, new AbortController().signal)) values.push(...part.values); })();
    await new Promise(resolve => setTimeout(resolve, 20));
    abandoned.abort();
    gate.resolve();
    await expect(first).rejects.toMatchObject({ name: 'AbortError' });
    await second;
    expect(values).toEqual(expected);
    expect(expected.length).toBeGreaterThan(0);
  } finally { gate.resolve(); graph.dispose(); }
});

it('reads reduction tiles concurrently within a bound and emits time chunks in order with identical totals', async () => {
  const baseline = fixture([1, 1, 1]);
  clearSharedComputationCaches();
  const expected = await collect(runtime(baseline));
  clearSharedComputationCaches();
  const delayed = fixture([1, 1, 1]);
  const read = delayed.client.chunk.getMockImplementation()!;
  let active = 0, peak = 0, call = 0;
  delayed.client.chunk.mockImplementation(async (...args) => {
    active++; peak = Math.max(peak, active);
    // Later requests finish first, so completion order differs from request order.
    await new Promise(resolve => setTimeout(resolve, 12 - call++ % 12));
    try { return await read(...args); } finally { active--; }
  });
  const graph = runtime(delayed);
  try {
    const parts = await collect(graph);
    expect(parts.map(part => [...part.axis.values])).toEqual([[10], [20], [30]]);
    expect(parts.map(part => [...part.values])).toEqual(expected.map(part => [...part.values]));
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(8);
  } finally { graph.dispose(); }
});

it('starts the reads of a batch group together, holds one slot per group and still emits every time chunk in order', async () => {
  const count = 40;
  const times = Array.from({ length: count }, (_, index) => index * 10 + 5);
  const timeAxis = createTimeAxis(times);
  // The source fetches four consecutive time chunks per request (small chunks of a Zarr shard).
  const variable = { name: 'v', dims: ['time', 'lat', 'lon'], shape: [count, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'mol' }, readGroup: [4, 1, 1] };
  const info = { variables: [variable], coords: [
    { name: 'time', dim: 'time', values: timeAxis.values, attrs: { axis: 'T' } },
    { name: 'lat', dim: 'lat', values: Float64Array.from([60, 61]), attrs: {} },
    { name: 'lon', dim: 'lon', values: Float64Array.from([24, 25]), attrs: {} },
  ] };
  const gate = Promise.withResolvers<void>();
  // Reads requested in one run of microtasks are what the worker client posts as one message.
  const bursts: number[][] = [];
  let burst: number[] | undefined;
  const client = { open: vi.fn(async () => info), dispose: vi.fn(), chunk: vi.fn(async (_href: string, _name: string, indices: number[]) => {
    if (!burst) { bursts.push(burst = []); queueMicrotask(() => { burst = undefined; }); }
    burst.push(indices[0]!);
    await gate.promise;
    return { values: new Float64Array(4).fill(indices[0]! + 1), shape: [1, 2, 2], origin: [indices[0]!, 0, 0] };
  }) };
  const asset = { key: 'data', href: 'https://example.org/batched.zarr', start: 0, end: count * 10, metadata: {}, timeAxis, times };
  const frame: NetCDFFrame = { asset, info, variable, axes: { x: 2, y: 1, time: 0 }, times, timeAxis, timeIndex: 0, selection: 'data::v', client };
  const variables = [{ name: 'data::v', metadata: { 'viewer:time-dependent': true } }];
  const source: NetCDFSource = { groups: [{ id: 'data', label: 'Data', assets: [asset], variables }], variables, client,
    open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: value => value,
    frame: async (_selection, instant) => ({ ...frame, timeIndex: Math.max(0, times.findIndex(time => time >= instant)) }) };
  clearSharedComputationCaches();
  const graph = new SpatialComputation([{ id: 'a', featureId: 'f', variable: 'data::v' }, { id: 's', compute: { kind: 'sum', input: 'a' } }],
    new Map([['a', { source, variable: 'data::v', sourceTitle: 'Data' }]]));
  try {
    // From the third chunk: a partial first group [2, 3], then whole groups.
    const collected = (async () => { const parts = []; for await (const part of graph.series('s', [20, count * 10], new AbortController().signal)) parts.push(part); return parts; })();
    await new Promise(resolve => setTimeout(resolve, 20));
    // Eight groups are in flight, not eight chunks, and the reads of each whole group were requested in one go.
    expect(bursts.flat()).toEqual(Array.from({ length: 30 }, (_, index) => index + 2));
    for (let group = 1; group < 8; group++) expect(bursts.find(burst => burst.includes(group * 4))).toEqual(expect.arrayContaining([0, 1, 2, 3].map(index => group * 4 + index)));
    gate.resolve();
    const parts = await collected;
    expect(bursts.flat().slice(30)).toEqual([32, 33, 34, 35, 36, 37, 38, 39]);
    expect(parts.flatMap(part => [...part.axis.values])).toEqual(times.slice(2));
    expect(parts.flatMap(part => [...part.values])).toEqual(times.slice(2).map((_, index) => 4 * (index + 3)));
  } finally { graph.dispose(); }
});

it.each([
  { areaFirst: false, transposed: false }, { areaFirst: true, transposed: false }, { areaFirst: false, transposed: true },
])('fuses masked, area-weighted reductions into one kernel per block with elementwise-equal totals (%o)', async ({ areaFirst, transposed }) => {
  clearSharedComputationCaches();
  const data = fixture();
  if (transposed) {
    // Same grid stored as [time, lon, lat]: the fused weights must follow the frame's axis order.
    const base = data.client.chunk.getMockImplementation()!;
    Object.assign(data.frame.variable, { dims: ['time', 'lon', 'lat'], shape: [3, 4, 3], chunks: [2, 2, 2] });
    data.frame.axes = { x: 1, y: 2, time: 0 };
    data.client.chunk.mockImplementation(async (href, name, indices) => {
      const origin = indices.map((index, axis) => index * 2);
      const shape = [Math.min(2, 3 - origin[0]!), Math.min(2, 4 - origin[1]!), Math.min(2, 3 - origin[2]!)];
      const rows = await Promise.all([0, 1].map(row => base(href, name, [indices[0]!, row, Math.floor(origin[1]! / 2)])));
      const values: number[] = [];
      for (let t = 0; t < shape[0]!; t++) for (let x = 0; x < shape[1]!; x++) for (let y = 0; y < shape[2]!; y++) {
        const latitude = origin[2]! + y, longitude = origin[1]! + x;
        const part = rows[Math.floor(latitude / 2)]!;
        values.push(part.values[t * part.shape[1]! * part.shape[2]! + (latitude - part.origin[1]!) * part.shape[2]! + longitude - part.origin[2]!]!);
      }
      return { values: Float64Array.from(values), shape, origin };
    });
  }
  runtime(data).dispose(); // Register the test geometry.
  const definitions: ViewerLayer[] = [...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 'area', compute: { kind: 'area', input: 'm' } },
    { id: 'weighted', compute: areaFirst ? { kind: 'multiply', left: 'area', right: 'm' } : { kind: 'multiply', left: 'm', right: 'area' } },
    { id: 's', compute: { kind: 'sum', input: 'weighted' } },
  ];
  const graph = new SpatialComputation(definitions, new Map([['a', { source: data.source, variable: 'data::v', sourceTitle: 'Flux' }]]));
  try {
    resetComputationStats();
    const parts = await collect(graph);
    // Two time chunks × four spatial blocks, one weighted-sum kernel each (the elementwise path needs three).
    expect(computationStats().kernels).toBe(8);
    const frame = await graph.frame('weighted', 10);
    const expected: number[] = [];
    for (const time of [0, 1]) {
      const totals = new Float64Array(time ? 1 : 2);
      for (const [a, b] of [[0, 0], [0, 1], [1, 0], [1, 1]]) {
        const chunk = await frame.client.chunk(frame.asset.href, 'weighted', [time, a!, b!]);
        const cells = chunk.values.length / totals.length;
        chunk.values.forEach((value, index) => { if (!Number.isNaN(value)) totals[Math.floor(index / cells)]! += value; });
      }
      expected.push(...totals);
    }
    const actual = parts.flatMap(part => [...part.values]);
    expect(actual).toHaveLength(3);
    actual.forEach((value, index) => expect(value / expected[index]!).toBeCloseTo(1, 12));
  } finally { graph.dispose(); }
});

it('validates missing inputs, cycles, and geometry/series misuse', () => {
  expect(() => validateLayerGraph(layers)).not.toThrow();
  expect(() => validateLayerGraph([{ id: 'a', compute: { kind: 'sum', input: 'missing' } }])).toThrow('Unknown');
  expect(() => validateLayerGraph([{ id: 'a', compute: { kind: 'sum', input: 'a' } }])).toThrow('cycle');
  expect(() => validateLayerGraph([...layers, { id: 'bad', compute: { kind: 'sum', input: 's' } }])).toThrow('Invalid inputs');
});

it('samples the built-in Finland geometry on a projected grid', async () => {
  const source = fixture();
  const point = transform([25, 62], 'EPSG:4326', 'EPSG:3067');
  source.frame.info.coords[1]!.values.set([point[1]!, point[1]! + 1000, point[1]! + 2000]);
  source.frame.info.coords[2]!.values.set([point[0]!, point[0]! + 1000, point[0]! + 2000, point[0]! + 3000]);
  source.frame.info.projection = 'EPSG:3067';
  registerBuiltinGeometry('finland_administrative', { load: async () => {
    const bytes = gunzipSync(await readFile(resolve('..', '..', 'packages', 'explorer', 'src', 'finland', 'boundaries-2025', 'country-FI.wkb.gz')));
    return new GeoJSON().writeGeometryObject(new WKB().readGeometry(bytes, { dataProjection: 'EPSG:3067', featureProjection: 'EPSG:4326' }));
  } });
  const graph = new SpatialComputation(layers.map(layer => layer.id === 'g' ? { id: 'g', geometry: 'builtin(finland_administrative)' } : layer),
    new Map([['a', { source: source.source, variable: 'data::v', sourceTitle: 'Finland' }]]));
  try {
    const frame = await graph.frame('m', 10);
    expect(await createRasterProbe(frame)([25, 62])).toBe(1);
  } finally { graph.dispose(); }
});

it('wires hidden inputs to visible computed rasters and reduced charts, with independent visibility and metadata', async () => {
  const data = fixture();
  Object.assign(data.source.variables[0]!.metadata!, { 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 5] });
  runtime(data).dispose(); // Register the test geometry.
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/item.json',
    properties: { description: 'Source model description.' }, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const hidden = ref(['a', 'b', 'g']);
  const definitions = ref(layers);
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }], () => definitions.value, href => href, source, () => hidden.value))!;
    await vi.waitFor(() => expect(viewer.charts.value).toHaveLength(1));
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    await vi.waitFor(() => expect(viewer.rasters.value.map(raster => raster.id)).toEqual(['m', 'p']));
    expect(viewer.colorMaximum.a).toBe(5);
    expect(viewer.colorMinimum.a).toBe(0);
    expect(viewer.computationErrors.value).toEqual({});
    expect(viewer.chartLayers.value[0]?.definition.metadata?.units).toBe('mol^2');
    expect(viewer.chartLayers.value[0]?.descriptions).toEqual([
      { text: 'Source model description.', baseHref: feature.href },
      { text: 'Source model description.', baseHref: feature.href },
    ]);
    expect(viewer.timeBounds.value).toEqual([5, 35]);
    expect(viewer.sessions.value).toHaveLength(1);
    expect(viewer.mapRecords.value.filter(record => ['m', 'p', 's'].includes(record.key)).map(record => record.record)).toEqual(
      Array(3).fill({ type: 'Feature', geometry: null, bbox: [23.5, 59.5, 26.5, 62.5], properties: {} }));
    // Toggling a raster layer or republishing equal definitions keeps the reduced chart's series running.
    const restarts = vi.spyOn(ContextComputation.prototype, 'series');
    hidden.value = ['a', 'b', 'g', 'm'];
    await vi.waitFor(() => expect(viewer.rasters.value.map(raster => raster.id)).toEqual(['p']));
    hidden.value = ['a', 'b', 'g'];
    await vi.waitFor(() => expect(viewer.rasters.value.map(raster => raster.id)).toEqual(['m', 'p']));
    definitions.value = layers.map(layer => ({ ...layer }));
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(restarts).not.toHaveBeenCalled();
    expect(viewer.computationLoading.value).toEqual([]);
    restarts.mockRestore();
    const rendered = viewer.rasters.value.map(raster => raster.frame.asset.href);
    definitions.value = layers.map(layer => ({ ...layer, hideFootprint: true }));
    await vi.waitFor(() => expect(viewer.mapRecords.value.every(record => record.hideFootprint)).toBe(true));
    expect(viewer.rasters.value.map(raster => raster.frame.asset.href)).toEqual(rendered);
    expect(viewer.charts.value).toHaveLength(1);
    const dispose = vi.spyOn(ContextComputation.prototype, 'dispose');
    definitions.value = layers.map(layer => ({ ...layer, hideFootprint: true, hideLabel: true, skipFit: true }));
    await vi.waitFor(() => expect(viewer.mapRecords.value.every(record => record.hideLabel && record.skipFit)).toBe(true));
    expect(dispose).not.toHaveBeenCalled();
    expect(viewer.rasters.value.map(raster => raster.frame.asset.href)).toEqual(rendered);
    dispose.mockRestore();
    viewer.colorMaximum.a = 10;
    definitions.value = layers.map(layer => layer.id === 'm' ? { ...layer, name: 'Renamed mask' } : layer);
    await vi.waitFor(() => expect(viewer.rasters.value[0]!.sourceTitle).toBe('Renamed mask'));
    expect(viewer.rasters.value[0]!.maximum).toBe(10);
    const oldHref = viewer.rasters.value[0]!.frame.asset.href;
    definitions.value = layers.map(layer => layer.id === 'm' ? { id: 'm', compute: { kind: 'multiply', left: 'a', right: 'b' } } : layer);
    await vi.waitFor(() => expect(viewer.rasters.value[0]!.frame.asset.href).not.toBe(oldHref));
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    expect(viewer.colorMaximum.m).toBe(1);
    expect(viewer.colorMinimum.m).toBeUndefined();
    expect(viewer.chartLayers.value[0]?.definition.metadata?.units).toBe('mol^3');
    // The map opens at the latest time step, not the first (where the product was 36).
    expect(await createRasterProbe(viewer.rasters.value[0]!.frame)([25, 61])).toBe(900);
    expect(viewer.computationErrors.value).toEqual({});
    hidden.value = ['a', 'b', 'g', 'm', 'p', 's'];
    await vi.waitFor(() => expect(viewer.charts.value).toEqual([]));
    expect(viewer.rasters.value).toEqual([]);
  } finally { scope.stop(); vi.restoreAllMocks(); }
});

it.each([true, false])('loads exact samples spread over the range first for long native series, then fills gaps once each (bounded=%s)', async bounded => {
  const count = 64;
  const times = Array.from({ length: count }, (_, index) => index * 10 + 5);
  // Instantaneous samples without cell bounds must still be found by the spread preview requests.
  const timeAxis = bounded ? createTimeAxis(times, { bounds: { start: Float64Array.from(times, time => time - 5), end: Float64Array.from(times, time => time + 5) } }) : createTimeAxis(times);
  const variable = { name: 'v', dims: ['time', 'lat', 'lon'], shape: [count, 2, 2], chunks: [1, 2, 2], nativeChunks: true, attrs: { units: 'mol' } };
  const info = { variables: [variable], coords: [
    { name: 'time', dim: 'time', values: timeAxis.values, attrs: { axis: 'T' } },
    { name: 'lat', dim: 'lat', values: Float64Array.from([60, 61]), attrs: {} },
    { name: 'lon', dim: 'lon', values: Float64Array.from([24, 25]), attrs: {} },
  ] };
  const client = { open: vi.fn(async () => info), dispose: vi.fn(), chunk: vi.fn(async (_href: string, _name: string, indices: number[]) =>
    ({ values: new Float64Array(4).fill(indices[0]! + 1), shape: [1, 2, 2], origin: [indices[0]!, 0, 0] })) };
  const asset = { key: 'data', href: 'https://example.org/long.nc', start: 0, end: count * 10, metadata: {}, timeAxis, times };
  const frame: NetCDFFrame = { asset, info, variable, axes: { x: 2, y: 1, time: 0 }, times, timeAxis, timeIndex: 0, selection: 'data::v', client };
  const variables = [{ name: 'data::v', metadata: { 'viewer:time-dependent': true } }];
  const source: NetCDFSource = { groups: [{ id: 'data', label: 'Data', assets: [asset], variables }], variables, client,
    open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: value => value,
    frame: async (_selection, instant) => ({ ...frame, timeIndex: Math.max(0, times.findIndex(time => time + 5 > instant)) }) };
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/long.json',
    properties: {}, assets: { data: { href: asset.href, type: 'application/netcdf', roles: ['data'] } } }));
  const features = createFeatureSource();
  vi.spyOn(features, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(features, 'inspectFeatureNetCDF').mockResolvedValue(source);
  clearSharedComputationCaches();
  const defaults = { ...computedSeriesPreview };
  Object.assign(computedSeriesPreview, { threshold: 16, points: 8, concurrency: 2, fillConcurrency: 2 });
  // Gap fills are the requests wider than a preview window (two sample spacings).
  const original = ContextComputation.prototype.series;
  let gapFills = 0, peakGapFills = 0;
  vi.spyOn(ContextComputation.prototype, 'series').mockImplementation(async function* (this: SpatialComputation, id, range, signal) {
    const gap = range[1] - range[0] > 20;
    if (gap) peakGapFills = Math.max(peakGapFills, ++gapFills);
    try { yield* original.call(this, id, range, signal); }
    finally { if (gap) gapFills--; }
  });
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }],
      () => [{ id: 'a', featureId: 'f', variable: 'data::v' }, { id: 's', compute: { kind: 'sum', input: 'a' } }], href => href, features, () => ['a']))!;
    const computed = vi.spyOn(viewer.series, 'computed');
    await vi.waitFor(() => expect(computed.mock.calls.some(call => call[2])).toBe(true));
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    const parts = computed.mock.calls.flatMap(call => call[2] ? [call[2]] : []);
    const emitted = parts.flatMap(part => [...part.axis.values]);
    // The first part comes from the middle of the range; the first eight are spread, not chronological.
    expect(Math.abs(emitted[0]! - count * 5)).toBeLessThanOrEqual(20);
    expect(emitted.slice(0, 8)).not.toEqual([...emitted.slice(0, 8)].sort((left, right) => left - right));
    expect(Math.max(...emitted.slice(0, 8)) - Math.min(...emitted.slice(0, 8))).toBeGreaterThan(count * 10 / 2);
    expect([...emitted].sort((left, right) => left - right)).toEqual(times);
    expect(parts.flatMap(part => [...part.values]).sort((left, right) => left - right)).toEqual(times.map((_, index) => 4 * (index + 1)));
    // Short gaps between preview samples are filled several at a time, so the read-ahead window stays in use.
    expect(peakGapFills).toBe(2);
  } finally { Object.assign(computedSeriesPreview, defaults); scope.stop(); vi.restoreAllMocks(); }
});

it('keeps computed series across chart range changes and computes only uncovered spans once the range settles', async () => {
  const data = fixture();
  runtime(data).dispose(); // Register the test geometry.
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/item.json',
    properties: {}, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const gate = Promise.withResolvers<void>();
  const original = ContextComputation.prototype.series;
  const ranges: number[][] = [];
  // The first job emits the first native time chunk, then stalls until a range change aborts it.
  vi.spyOn(ContextComputation.prototype, 'series').mockImplementation(async function* (this: SpatialComputation, id, range, signal) {
    ranges.push([...range]);
    let emitted = 0;
    for await (const part of original.call(this, id, range, signal)) {
      if (ranges.length === 1 && emitted++ === 1) await gate.promise;
      yield part;
    }
  });
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }], () => layers, href => href, source, () => ['a', 'b', 'g', 'm', 'p']))!;
    const computed = vi.spyOn(viewer.series, 'computed');
    await vi.waitFor(() => expect(computed.mock.calls.some(call => call[2]?.axis.values[0] === 10)).toBe(true));
    expect(ranges).toEqual([[5, 35]]);
    expect(viewer.computationLoading.value).toEqual(['compute:s']);
    viewer.timeRange.value = [5, 20];
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(ranges).toHaveLength(1);
    viewer.timeRange.value = [8, 30];
    viewer.timeRange.value = [10, 35];
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(ranges).toHaveLength(1);
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    expect(ranges).toEqual([[5, 35], [25, 35]]);
    gate.resolve();
    await new Promise(resolve => setTimeout(resolve, 50));
    const emitted = computed.mock.calls.flatMap(call => call[2] ? [...call[2].axis.values] : []);
    expect(emitted).toEqual([10, 20, 30]);
    const firstSample = computed.mock.calls.findIndex(call => call[2]);
    expect(computed.mock.calls.slice(firstSample).some(call => call[4] === true)).toBe(false);
    viewer.timeRange.value = [5, 35];
    await new Promise(resolve => setTimeout(resolve, 200));
    expect(ranges).toHaveLength(2);
  } finally { gate.resolve(); scope.stop(); vi.restoreAllMocks(); }
});

it('extends computed requests to whole periods of the selected chart aggregation and reports the final spans', async () => {
  const data = fixture();
  runtime(data).dispose(); // Register the test geometry.
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/item.json',
    properties: {}, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const original = ContextComputation.prototype.series;
  const ranges: number[][] = [];
  vi.spyOn(ContextComputation.prototype, 'series').mockImplementation(function (this: SpatialComputation, id, range, signal) {
    ranges.push([...range]);
    return original.call(this, id, range, signal);
  });
  const steps = ref<Record<string, string | undefined>>({});
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }], () => layers, href => href, source,
      () => ['a', 'b', 'g', 'm', 'p'], undefined, () => steps.value))!;
    const computed = vi.spyOn(viewer.series, 'computed');
    await vi.waitFor(() => expect(computed).toHaveBeenLastCalledWith('compute:s', expect.any(String), undefined, false, undefined, [[5, 35]]), { timeout: 5000 });
    expect(ranges).toEqual([[5, 35]]);
    // Parts arrive in time order, so the spans before each part are final while the fill continues.
    const progressive = computed.mock.calls.filter(call => call[2]).map(call => call[5]);
    expect(progressive.at(-1)).toEqual([[5, 35]]);
    expect(aggregationPeriodRange([5, 35], 'PT1S')).toEqual([0, 1000]);
    expect(aggregationPeriodRange([1000, 2000], 'PT1S')).toEqual([1000, 2000]);
    steps.value = { s: 'PT1S' };
    await vi.waitFor(() => expect(ranges).toEqual([[5, 35], [0, 5], [35, 1000]]), { timeout: 5000 });
    await vi.waitFor(() => expect(computed).toHaveBeenLastCalledWith('compute:s', expect.any(String), undefined, false, undefined, [[0, 1000]]), { timeout: 5000 });
    expect(computed.mock.calls.flatMap(call => call[2] ? [...call[2].axis.values] : [])).toEqual([10, 20, 30]);
  } finally { scope.stop(); vi.restoreAllMocks(); }
});

it.each([
  { id: 'annual-model', variable:  'yearly::CO2_flux_net', units: 'mol m-2 year-1', maximum: 15 },
  { id: 'adapted-model', variable: 'monthly::flux', units: 'gC m-2 hr-1', maximum: 0.25 },
  { id: 'another-model', variable: 'monthly::flux', units: 'gC m-2 hr-1', maximum: 1 },
  { id: 'adapted-model', variable: 'monthly::flux', units: 'gC m-2 day-1', maximum: 1 },
  { id: 'adapted-model', variable: 'monthly::flux', units: 'gC m-2 hr-1', maximum: 0.05, stored: [-0.05, 0.05] },
])('defaults $id ($units) to $maximum without changing data or overriding edits', async ({ id, variable, units, maximum, stored }) => {
  // A source adapter supplies a dataset-specific default scale; the stored range and other datasets keep their defaults.
  const adapter: RasterSourceAdapter = { name: 'test:default-scale', appliesTo: feature => feature.id === 'adapted-model',
    defaultColorRange: ({ selection, units, sequential }) => !sequential && selection === 'monthly::flux' && units === 'gC m-2 hr-1' ? { maximum: 0.25 } : undefined };
  const data = fixture();
  data.frame.variable.attrs.units = units;
  data.source.variables[0]!.name = variable;
  if (stored) Object.assign(data.source.variables[0]!.metadata!, { 'viewer:color-range': stored });
  const feature = new DataFeature(new STACFeature({ id, sourceHref: 'https://example.org/item.json',
    properties: {}, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource([adapter]);
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }],
      () => [{ id: 'flux', featureId: 'f', variable }], href => href, source))!;
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(1));
    expect(viewer.rasters.value[0]!.maximum).toBeCloseTo(maximum, 12);
    expect(viewer.rasters.value[0]!.frame.variable.attrs.units).toBe(units);
    viewer.mapTime.value = 20;
    await vi.waitFor(() => expect(viewer.rasters.value[0]!.frame.timeIndex).toBe(1));
    expect(viewer.rasters.value[0]!.maximum).toBe(maximum);
    viewer.colorMaximum.flux = 0.03;
    viewer.mapTime.value = 30;
    await vi.waitFor(() => expect(viewer.rasters.value[0]!.frame.timeIndex).toBe(2));
    expect(viewer.rasters.value[0]!.maximum).toBe(0.03);
    expect(data.client.chunk).not.toHaveBeenCalled();
    expect(viewer.rasterErrors.value).toEqual({});
  } finally { scope.stop(); vi.restoreAllMocks(); }
});

it('gives area an independent useful sequential scale and shares it with area masks, not flux', async () => {
  const data = fixture();
  Object.assign(data.source.variables[0]!.metadata!, { 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 5] });
  runtime(data).dispose();
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/item.json',
    properties: {}, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const definitions: ViewerLayer[] = [
    ...layers.filter(layer => ['a', 'g'].includes(layer.id)),
    { id: 'c', compute: { kind: 'area', input: 'a' } },
    { id: 'm', compute: { kind: 'mask', input: 'c', geometry: 'g' } },
  ];
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }], () => definitions, href => href, source, () => ['g']))!;
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(3));
    expect(viewer.colorMaximum.a).toBe(5);
    expect(viewer.colorMinimum.c).toBe(0);
    expect(viewer.colorMaximum.c).toBeGreaterThan(6e9);
    expect(viewer.colorMaximum.m).toBeUndefined();
    expect(viewer.rasters.value[1]!.maximum).toBe(viewer.rasters.value[2]!.maximum);
    expect(viewer.rasters.value[1]!.frame.variable.attrs.units).toBe('m^2');
    expect(viewer.rasterErrors.value).toEqual({});
    expect(data.client.chunk).not.toHaveBeenCalled();
    viewer.colorMaximum.c = 7e9;
    expect(viewer.rasters.value[2]!.maximum).toBe(7e9);
  } finally { scope.stop(); vi.restoreAllMocks(); }
});

it.each([false, true])('renders a hidden reduction with converted units and footprint (host transform=%s)', async transformed => {
  const data = fixture();
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/item.json',
    properties: {}, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const definitions: ViewerLayer[] = [
    { id: 'a', featureId: 'f', variable: 'data::v' },
    { id: 's', compute: { kind: 'sum', input: 'a' } },
    { id: 'c', name: 'Converted total', hideFootprint: true, compute: { kind: 'convert', input: 's', fromUnit: 'mol', toValue: '2', toUnit: 'kg' } },
  ];
  const scope = effectScope();
  const fail = ref(false);
  const transform: ComputedSeriesTransform = async function* (range, read) {
    if (fail.value) throw new Error('Invalid annual input');
    for await (const part of read(range)) yield { ...part, values: Float64Array.from(part.values, value => value / 1000),
      attrs: { ...part.attrs, units: 't' } };
  };
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }], () => definitions, href => href, source, () => ['a', 's'],
      () => transformed || fail.value ? { c: transform } : {}))!;
    const publish = vi.spyOn(viewer.series, 'computed');
    await vi.waitFor(() => expect(viewer.chartLayers.value[0]?.definition.metadata?.units).toBe(transformed ? 't' : 'kg'));
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    expect(viewer.charts.value).toHaveLength(1);
    expect(viewer.chartLayers.value[0]!.variable).toBe('Converted total');
    expect(viewer.rasters.value).toEqual([]);
    expect(viewer.timeBounds.value).toEqual([5, 35]);
    expect(viewer.mapRecords.value).toMatchObject([{ key: 'c', hideFootprint: true, raster: false, record: { bbox: [23.5, 59.5, 27.5, 62.5] } }]);
    expect(viewer.computationErrors.value).toEqual({});
    expect(viewer.invalidComputationInputs.value).toEqual([]);
    const values = publish.mock.calls.flatMap(call => Array.from(call[2]?.values ?? []));
    expect(values).toEqual([156, 444, 732].map(value => transformed ? value / 1000 : value));
    if (!transformed) {
      fail.value = true;
      await vi.waitFor(() => expect(viewer.computationErrors.value.c).toContain('Invalid annual input'));
      expect(publish).toHaveBeenLastCalledWith('compute:c', 'Converted total', undefined, false, true, []);
    }
  } finally { scope.stop(); vi.restoreAllMocks(); }
});

it('shares mask legends and live limits with their source across visibility, nesting and unit edits', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const data = fixture();
  Object.assign(data.source.variables[0]!.metadata!, { 'viewer:color-scale': 'sequential', 'viewer:color-range': [0, 5] });
  runtime(data).dispose();
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/item.json',
    properties: {}, assets: { data: { href: 'https://example.org/data.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockResolvedValue(data.source);
  const definitions: ViewerLayer[] = [
    ...layers.filter(layer => ['a', 'g', 'm'].includes(layer.id)),
    { id: 'n', compute: { kind: 'mask', input: 'm', geometry: 'g' } },
    { id: 'p', compute: { kind: 'multiply', left: 'a', right: 'a' } },
    { id: 'q', compute: { kind: 'mask', input: 'p', geometry: 'g' } },
  ];
  const wrapper = mount(MapDataViewer, { props: { features: [{ id: 'f', href: feature.href }], layers: definitions, source },
    global: { stubs: { CatalogMap: { name: 'CatalogMap', props: ['rasters'], template: '<div />' } } } });
  const legends = () => wrapper.findAllComponents(RasterLegend);
  const displayed = () => wrapper.getComponent({ name: 'CatalogMap' }).props('rasters') as RasterDisplay[];
  try {
    await vi.waitFor(() => expect(displayed()).toHaveLength(5));
    expect(legends()).toHaveLength(2);
    expect(legends().map(legend => legend.props('layerColors')?.length)).toEqual([3, 2]);
    await wrapper.setProps({ editControls: true });
    const initial = displayed().find(raster => raster.id === 'a')!;
    // Outside edit mode the scale can still be adjusted, for the session only (nothing is saved to the layers).
    expect(legends().every(legend => legend.find('input').exists())).toBe(true);
    expect(legends()[0]!.get('.legend-reset').attributes('disabled')).toBeDefined();
    await legends()[0]!.get('.legend-maximum').setValue('9');
    expect(displayed().find(raster => raster.id === 'a')!.maximum).toBe(9);
    expect(legends()[0]!.get('.legend-reset').attributes('disabled')).toBeUndefined();
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    await wrapper.get('.edit-layers').trigger('click');
    // Entering edit mode drops the session-only change.
    expect(displayed().find(raster => raster.id === 'a')!.maximum).toBe(initial.maximum);
    expect(legends().every(legend => legend.find('input').exists())).toBe(true);
    expect(legends()[0]!.get('.legend-reset').attributes('disabled')).toBeDefined();
    const saved = () => (wrapper.emitted('update:layers')?.at(-1)?.[0] as ViewerLayer[]).find(layer => layer.id === 'a');
    await legends()[0]!.get('.legend-maximum').setValue('12');
    expect(saved()).toMatchObject({ colorMaximum: 12 });
    await legends()[0]!.get('.legend-minimum').setValue('-2');
    expect(saved()).toMatchObject({ colorMinimum: -2, colorMaximum: 12 });
    await legends()[0]!.get('.legend-reset').trigger('click');
    expect(saved()).not.toHaveProperty('colorMaximum');
    expect(saved()).not.toHaveProperty('colorMinimum');
    expect(displayed().filter(raster => ['a', 'm', 'n'].includes(raster.id)).map(raster => [raster.minimum, raster.maximum]))
      .toEqual(Array(3).fill([initial.minimum, initial.maximum]));
    expect(legends()[0]!.get('.legend-reset').attributes('disabled')).toBeDefined();
    await legends()[0]!.get('.legend-maximum').setValue('12');
    expect(legends()[0]!.get('.legend-reset').attributes('disabled')).toBeUndefined();
    await legends()[0]!.get('.legend-minimum').setValue('-2');
    expect(displayed().filter(raster => ['a', 'm', 'n'].includes(raster.id)).map(raster => [raster.minimum, raster.maximum]))
      .toEqual([[-2, 12], [-2, 12], [-2, 12]]);
    expect(displayed().filter(raster => ['p', 'q'].includes(raster.id)).map(raster => raster.maximum)).toEqual([1, 1]);

    await wrapper.setProps({ layers: definitions.map(layer => layer.id === 'a' ? { ...layer, hidden: true } : layer) });
    await vi.waitFor(() => expect(displayed()).toHaveLength(4));
    expect(legends()).toHaveLength(2);
    expect(legends()[0]!.props('raster').maximum).toBe(12);
    expect(legends()[0]!.props('layerColors')).toHaveLength(2);
    await legends()[0]!.get('.legend-maximum').setValue('15');
    await wrapper.setProps({ layers: definitions.map(layer => ['m', 'n'].includes(layer.id) ? { ...layer, hidden: true } : layer) });
    await vi.waitFor(() => expect(displayed()).toHaveLength(3));
    expect(legends()[0]!.props('raster').maximum).toBe(15);
    expect(legends()[0]!.props('layerColors')).toHaveLength(1);

    await wrapper.setProps({ layers: definitions.map(layer => layer.id === 'm' ? { ...layer, unit: 'kg' } : layer) });
    await vi.waitFor(() => expect(displayed().find(raster => raster.id === 'm')?.frame.variable.attrs.units).toBe('kg'));
    expect(legends()).toHaveLength(3);
    expect(legends().map(legend => legend.props('layerColors')?.length)).toEqual([1, 2, 2]);
    await legends()[1]!.get('.legend-maximum').setValue('20');
    expect(displayed().filter(raster => ['m', 'n'].includes(raster.id)).map(raster => raster.maximum)).toEqual([20, 20]);
    expect(displayed().find(raster => raster.id === 'a')!.maximum).toBe(15);

    await wrapper.setProps({ layers: definitions });
    await vi.waitFor(() => expect(displayed().find(raster => raster.id === 'm')?.frame.variable.attrs.units).toBe('mol'));
    expect(legends()).toHaveLength(2);
    expect(displayed().filter(raster => ['a', 'm', 'n'].includes(raster.id)).map(raster => raster.maximum)).toEqual([15, 15, 15]);
    await wrapper.setProps({ layers: definitions.map(layer => ({ ...layer, hidden: true })) });
    await vi.waitFor(() => expect(legends()).toHaveLength(0));
  } finally { wrapper.unmount(); vi.restoreAllMocks(); vi.unstubAllGlobals(); }
});

it('separates original dates from cache identities and invalidates nested frames when mask inputs change', async () => {
  const data = fixture();
  const graph = runtime(data);
  registerBuiltinGeometry('compute_empty', { load: () => ({ type: 'Polygon', coordinates: [[[0, 0], [1, 0], [1, 1], [0, 0]]] }) });
  const edited = new SpatialComputation(layers.map(layer => layer.id === 'g' ? { id: 'g', geometry: 'builtin(compute_empty)' } : layer),
    new Map(['a', 'b'].map(id => [id, { source: data.source, variable: 'data::v', sourceTitle: 'Source' }])));
  try {
    const before = await graph.frame('p', 10);
    const after = await edited.frame('p', 10);
    expect(before.sourceAssetHref).toBe(data.frame.asset.href);
    expect(after.sourceAssetHref).toBe(before.sourceAssetHref);
    expect(after.timeAxis).toEqual(before.timeAxis);
    expect(after.asset.href).not.toBe(before.asset.href);
    expect(after.footprint).toBeNull();
    expect(await createRasterProbe(before)([24, 60])).toBe(1);
    expect(await createRasterProbe(after)([24, 60])).toBeUndefined();
  } finally { graph.dispose(); edited.dispose(); }
});

it('intersects mask cell selections, not just their boxes, and retains metadata boxes for unmasked reductions', async () => {
  const data = fixture();
  runtime(data).dispose();
  registerBuiltinGeometry('hole_only', { load: () => ({ type: 'Polygon', coordinates: [[[24.75, 60.75], [25.25, 60.75], [25.25, 61.25], [24.75, 61.25], [24.75, 60.75]]] }) });
  const graph = new SpatialComputation([...layers,
    { id: 'h', geometry: 'builtin(hole_only)' }, { id: 'n', compute: { kind: 'mask', input: 'b', geometry: 'h' } },
    { id: 'empty', compute: { kind: 'multiply', left: 'm', right: 'n' } },
    { id: 'raw-sum', compute: { kind: 'sum', input: 'a' } },
  ], new Map(['a', 'b'].map(id => [id, { source: data.source, variable: 'data::v', sourceTitle: 'Source', bbox: [20, 55, 30, 70] }])));
  try {
    expect((await graph.frame('n', 10)).footprint).toEqual([24.5, 60.5, 25.5, 61.5]);
    expect((await graph.frame('empty', 10)).footprint).toBeNull();
    expect(data.client.chunk).not.toHaveBeenCalled();
    for await (const part of graph.series('raw-sum', [5, 35], new AbortController().signal)) expect(part.attrs.bbox).toEqual([20, 55, 30, 70]);
  } finally { graph.dispose(); }
});

it('uses nominal annual reduction dates in chart columns and cursor probes while preserving native times and bounds', async () => {
  const data = fixture();
  const times = [2020, 2021, 2022].map(year => Date.UTC(year, 6, 1));
  const nominal = [2020, 2021, 2022].map(year => Date.UTC(year, 0, 1));
  const bounds = { start: Float64Array.from(nominal, time => time + 40 * 60000), end: Float64Array.from([2021, 2022, 2023], year => Date.UTC(year, 0, 1) - 20 * 60000) };
  const axis = createTimeAxis(times, { bounds });
  data.frame.times = times;
  data.frame.timeAxis = axis;
  Object.assign(data.frame.asset, { times, timeAxis: axis, start: nominal[0], end: Date.UTC(2023, 0, 1) });
  data.source.groups[0]!.id = 'yearly';
  const graph = runtime(data);
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  try {
    const parts = await collect(graph, [nominal[0]!, Date.UTC(2023, 0, 1)]);
    expect(parts.flatMap(part => [...part.axis.values])).toEqual(times);
    expect(parts.flatMap(part => [...part.axis.nominalValues!])).toEqual(nominal);
    expect(parts.flatMap(part => [...part.axis.bounds!.start])).toEqual([...bounds.start]);
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: { width: 400, height: 260, range: [nominal[0]!, Date.UTC(2023, 0, 1)], locale: 'en',
      layers: [{ id: 's', source: 'computed', variable: 'total', title: 'Sum', color: '#123456', scale: 'mol' }], scales: [{ key: 'mol', label: 'mol' }] } });
    for (const series of parts) engine.handle({ type: 'computed', source: 'computed', variable: 'total', series, pending: false });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.frame.samples === 3)).toBe(true));
    const frame = messages.findLast(message => message.type === 'frame');
    if (frame?.type !== 'frame') throw new Error('Missing frame');
    expect(frame.frame.columns.map(column => column.time)).toEqual(nominal);
    for (const requested of [nominal[0]!, times[0]!]) {
      engine.handle({ type: 'probe', id: 1, chart: 'c', time: requested });
      expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { time: nominal[0], layers: [{ id: 's', value: expect.any(Number) }] } });
    }
    engine.handle({ type: 'export', id: 2, chart: 'c' });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: expect.stringContaining(new Date(times[0]!).toISOString()) });
  } finally { graph.dispose(); engine.dispose(); }
});

it.each(['origin', 'instantaneous'] as const)('does not invent January reduction dates for explicit %s semantics', async declaration => {
  const data = fixture();
  data.source.groups[0]!.id = 'yearly';
  data.frame.asset.metadata = { 'cube:dimensions': { time: { type: 'temporal', step: 'P1Y',
    ...(declaration === 'origin' ? { 'obs:origin': '1970-01-01T00:00:00.010Z' } : { 'obs:integration': 'instantaneous' }) } } };
  const graph = runtime(data);
  try {
    const parts = await collect(graph);
    expect(parts.flatMap(part => [...part.axis.values])).toEqual([10, 20, 30]);
    expect(parts.every(part => part.axis.nominalValues === undefined && part.attrs['viewer:annual'] === false)).toBe(true);
  } finally { graph.dispose(); }
});

it('preserves explicitly supplied subannual nominal dates through reduction', async () => {
  const data = fixture();
  data.frame.timeAxis = { ...data.frame.timeAxis!, nominalValues: Float64Array.from([5, 15, 25]) };
  const graph = runtime(data);
  try {
    const parts = await collect(graph);
    expect(parts.flatMap(part => [...part.axis.nominalValues!])).toEqual([5, 15, 25]);
    expect(parts.flatMap(part => [...part.axis.values])).toEqual([10, 20, 30]);
  } finally { graph.dispose(); }
});

it('probes unbounded computed observations near their nominal coordinates', () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  try {
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: { width: 400, height: 260, range: [0, 30], locale: 'en',
      layers: [{ id: 's', source: 'computed', variable: 'total', title: 'Sum', color: '#123456', scale: 'mol' }], scales: [{ key: 'mol', label: 'mol' }] } });
    engine.handle({ type: 'computed', source: 'computed', variable: 'total', pending: false, series: {
      width: 1, axis: { values: Float64Array.from([100, 110]), nominalValues: Float64Array.from([10, 20]) }, values: Float64Array.from([2, 3]), attrs: {},
    } });
    engine.handle({ type: 'probe', id: 1, chart: 'c', time: 11 });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { time: 10, layers: [{ id: 's', value: 2 }] } });
  } finally { engine.dispose(); }
});

it('feeds reduced chunks to existing charts, probes and CSV export without a CSV source', async () => {
  const messages: SeriesResponse[] = [];
  const engine = new SeriesEngine(message => messages.push(message));
  const graph = runtime();
  try {
    engine.handle({ type: 'chart', chart: 'c', revision: 1, spec: { width: 400, height: 260, range: [5, 35], locale: 'en',
      layers: [{ id: 's', source: 'computed', variable: 'total', title: 'Sum', color: '#123456', scale: 'mol' }], scales: [{ key: 'mol', label: 'mol' }] } });
    for (const series of await collect(graph)) engine.handle({ type: 'computed', source: 'computed', variable: 'total', series, pending: true });
    engine.handle({ type: 'computed', source: 'computed', variable: 'total', pending: false });
    await vi.waitFor(() => expect(messages.some(message => message.type === 'frame' && message.frame.samples === 3 && !message.frame.pending)).toBe(true));
    engine.handle({ type: 'probe', id: 1, chart: 'c', time: 20 });
    expect(messages.at(-1)).toMatchObject({ type: 'probe', result: { time: 20, layers: [{ id: 's', value: expect.any(Number) }] } });
    engine.handle({ type: 'export', id: 2, chart: 'c' });
    expect(messages.at(-1)).toMatchObject({ type: 'export', csv: expect.stringContaining('total') });
  } finally { graph.dispose(); engine.dispose(); }
});

it('propagates TROPOMI-style CF standard_error and random/systematic slots through spatial reductions with mandatory correlation choice', async () => {
  clearSharedComputationCaches();
  const timeAxis = createTimeAxis([10, 20], { bounds: { start: Float64Array.from([5, 15]), end: Float64Array.from([15, 25]) } });
  const xch4 = {
    name: 'CH4_column_volume_mixing_ratio_dry_air',
    dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 1, 2], nativeChunks: true,
    attrs: {
      units: 'ppbv',
      standard_name: 'dry_atmosphere_mole_fraction_of_methane',
      ancillary_variables: 'CH4_column_volume_mixing_ratio_dry_air_uncertainty',
    },
  };
  const xch4Unc = {
    name: 'CH4_column_volume_mixing_ratio_dry_air_uncertainty',
    dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 1, 2], nativeChunks: true,
    attrs: {
      units: 'ppbv',
      standard_name: 'dry_atmosphere_mole_fraction_of_methane standard_error',
    },
  };
  const uRan = { name: 'u_ran', dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 1, 2], nativeChunks: true, attrs: { units: 'ppbv' } };
  const uSys = { name: 'u_sys', dims: ['time', 'lat', 'lon'], shape: [2, 2, 2], chunks: [1, 1, 2], nativeChunks: true, attrs: { units: 'ppbv' } };
  const info = {
    variables: [xch4, xch4Unc, uRan, uSys],
    coords: [
      { name: 'time', dim: 'time', values: timeAxis.values, attrs: { axis: 'T' } },
      { name: 'lat', dim: 'lat', values: Float64Array.from([60, 61]), attrs: { units: 'degrees_north' } },
      { name: 'lon', dim: 'lon', values: Float64Array.from([24, 25]), attrs: { units: 'degrees_east' } },
    ],
  };
  const client = {
    open: vi.fn(async () => info),
    dispose: vi.fn(),
    chunk: vi.fn(async (_href: string, name: string, indices: number[]) => {
      const origin = [indices[0]!, indices[1]!, 0];
      const shape = [1, 1, 2];
      const fill = name === xch4.name ? 1860 + indices[0]! * 10 : name === xch4Unc.name ? 8 : name === 'u_ran' ? 4 : 3;
      return { values: new Float64Array(2).fill(fill), shape, origin };
    }),
  };
  const asset = { key: 'data', href: 'https://example.org/tropomi.zarr', start: 5, end: 25, metadata: {}, timeAxis, times: [10, 20] };
  const makeFrame = (varDef: typeof xch4): NetCDFFrame => ({
    asset, info, variable: varDef, axes: { x: 2, y: 1, time: 0 }, times: [10, 20], timeAxis, timeIndex: 0, selection: `data::${varDef.name}`, client,
  });
  const variables = [xch4, xch4Unc, uRan, uSys].map(v => ({ name: `data::${v.name}`, metadata: { 'viewer:time-dependent': true } }));
  const source: NetCDFSource = {
    groups: [{ id: 'data', label: 'Data', assets: [asset], variables }],
    variables, client, open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: v => v,
    frame: async (sel, instant) => {
      const found = [xch4, xch4Unc, uRan, uSys].find(v => sel.endsWith(v.name))!;
      return { ...makeFrame(found), timeIndex: instant >= 15 ? 1 : 0 };
    },
  };

  // 1. Auto-discovered CF standard_error without spatialCorrelation must reject at library level.
  const missingCorr = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: `data::${xch4.name}` },
    { id: 'm', compute: { kind: 'mean', input: 'a' } },
  ], new Map([['a', { source, variable: `data::${xch4.name}`, sourceTitle: 'TROPOMI' }]]));
  try {
    await expect((async () => { for await (const _ of missingCorr.series('m', [5, 25], new AbortController().signal)) { /* empty */ } })())
      .rejects.toThrow(/explicit correlation assumption/);
  } finally { missingCorr.dispose(); }

  // 2. Spatial mean over 4 equal-weight cells with u = 8: independent -> 8 / sqrt(4) = 4; correlated -> 8; unit conversion scales both.
  for (const [spatialCorrelation, expectedUnc] of [['independent', 4], ['correlated', 8]] as const) {
    const graph = new SpatialComputation([
      { id: 'a', featureId: 'f', variable: `data::${xch4.name}` },
      { id: 'm', compute: { kind: 'mean', input: 'a', spatialCorrelation } },
      { id: 'c', compute: { kind: 'convert', input: 'm', fromUnit: 'ppbv', toValue: '0.001', toUnit: 'ppmv' } },
    ], new Map([['a', { source, variable: `data::${xch4.name}`, sourceTitle: 'TROPOMI' }]]));
    try {
      const parts = [];
      for await (const part of graph.series('c', [5, 25], new AbortController().signal)) parts.push(part);
      expect(parts.map(p => p.values[0])).toEqual([1.86, 1.87]);
      expect(parts.map(p => p.uncertainty!.slots[0]!.values[0])).toEqual([expectedUnc * 0.001, expectedUnc * 0.001]);
      expect(parts[0]!.uncertainty!.slots[0]!.assumptions).toEqual({ space: spatialCorrelation });
    } finally { graph.dispose(); }
  }

  // 3. Separate random (u=4 -> 4/sqrt(4)=2) and systematic (u=3 -> 3) bindings propagate independently without needing spatialCorrelation.
  const splitGraph = new SpatialComputation([
    {
      id: 'a', featureId: 'f', variable: `data::${xch4.name}`,
      uncertainty: [{ variable: 'data::u_ran', role: 'random' }, { variable: 'data::u_sys', role: 'systematic' }],
    },
    { id: 'm', compute: { kind: 'mean', input: 'a' } },
  ], new Map([['a', { source, variable: `data::${xch4.name}`, sourceTitle: 'TROPOMI' }]]));
  try {
    const parts = [];
    for await (const part of splitGraph.series('m', [5, 25], new AbortController().signal)) parts.push(part);
    const slots = parts[0]!.uncertainty!.slots;
    expect(slots.map(s => [s.role, s.values[0]])).toEqual([['random', 2], ['systematic', 3]]);
    const splitFrame = await splitGraph.frame('a', 10);
    expect(await createRasterProbe(splitFrame!)([24, 60])).toBe(1860);
    expect(await createRasterUncertaintyProbe(splitFrame!)!([24, 60])).toEqual({ uncertainty: 5, components: { u_ran: 4, u_sys: 3 } });
  } finally { splitGraph.dispose(); }

  // 4. Standalone DataLayer rasters and computed rasters in useLayerViewer carry uncertainty probes on hover.
  const feature = new DataFeature(new STACFeature({ id: 'f', sourceHref: 'https://example.org/tropomi.json',
    properties: {}, assets: { data: { href: asset.href, type: 'application/vnd.zarr+json', roles: ['data'] } } }));
  const features = createFeatureSource();
  vi.spyOn(features, 'loadViewerFeature').mockResolvedValue(feature);
  vi.spyOn(features, 'inspectFeatureNetCDF').mockResolvedValue(source);
  const viewerLayers = ref<ViewerLayer[]>([
    { id: 'a', featureId: 'f', variable: `data::${xch4.name}` },
    { id: 'conv', compute: { kind: 'convert', input: 'a', fromUnit: 'ppbv', toValue: '0.001', toUnit: 'ppmv' } },
  ]);
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(() => [{ id: 'f', href: feature.href }], () => viewerLayers.value, href => href, features))!;
    await vi.waitFor(() => expect(viewer.rasters.value).toHaveLength(2));
    const rawDisplay = viewer.rasters.value.find(r => r.id === 'a')!;
    const convDisplay = viewer.rasters.value.find(r => r.id === 'conv')!;
    client.chunk.mockClear();
    expect(await createRasterProbe(rawDisplay.frame)([24, 60])).toBe(1870);
    expect(await createRasterUncertaintyProbe(rawDisplay.frame)!([24, 60])).toEqual({ uncertainty: 8 });
    // Memoized chunk client avoids reading the data chunk twice when probing value + uncertainty at the same cell.
    expect(client.chunk.mock.calls.filter(c => c[1] === xch4.name)).toHaveLength(1);
    expect(await createRasterProbe(convDisplay.frame)([24, 60])).toBeCloseTo(1.87, 10);
    expect((await createRasterUncertaintyProbe(convDisplay.frame)!([24, 60]))?.uncertainty).toBeCloseTo(0.008, 10);
  } finally { scope.stop(); vi.restoreAllMocks(); }
});


it('renders no computed raster, rather than an error, when an input has no frame at the requested time', async () => {
  const data = fixture();
  const covered = data.source.frame;
  data.source.frame = async (selection, instant) => instant < 35 ? covered(selection, instant) : undefined;
  const graph = runtime(data);
  try {
    expect(await graph.frame('a', 40)).toBeUndefined();
    expect(await graph.frame('m', 40)).toBeUndefined();
    expect(await graph.frame('p', 40)).toBeUndefined();
    expect((await graph.frame('p', 10))?.timeIndex).toBe(0);
    data.source.frames = async () => [data.frame, data.frame];
    await expect(graph.frame('b', 20)).rejects.toThrow('mosaics are not supported');
  } finally { graph.dispose(); }
});

it('batches companion uncertainty chunk reads in the same microtask as data reads and skips unselected tiles on polar-night frames', async () => {
  clearSharedComputationCaches();
  const count = 8;
  const times = Array.from({ length: count }, (_, i) => (i + 1) * 10);
  const timeAxis = createTimeAxis(times);
  // Two spatial tiles along lon: tile 0 ([0..1], lon 10..11, outside ROI) has sunlit values; tile 1 ([2..3], lon 24..25, inside ROI) is NaN on polar-night frames 0..3.
  const ch4 = {
    name: 'ch4',
    dims: ['time', 'lat', 'lon'],
    shape: [count, 2, 4],
    chunks: [1, 2, 2],
    shards: [4, 2, 2],
    readGroup: [4, 1, 1],
    nativeChunks: true,
    attrs: { units: 'ppbv', standard_name: 'dry_atmosphere_mole_fraction_of_methane', ancillary_variables: 'ch4_unc' },
  };
  const ch4Unc = {
    name: 'ch4_unc',
    dims: ['time', 'lat', 'lon'],
    shape: [count, 2, 4],
    chunks: [1, 2, 2],
    shards: [4, 2, 2],
    readGroup: [4, 1, 1],
    nativeChunks: true,
    attrs: { units: 'ppbv', standard_name: 'dry_atmosphere_mole_fraction_of_methane standard_error' },
  };
  const info = {
    variables: [ch4, ch4Unc],
    coords: [
      { name: 'time', dim: 'time', values: timeAxis.values, attrs: { axis: 'T' } },
      { name: 'lat', dim: 'lat', values: Float64Array.from([66, 67]), attrs: { standard_name: 'latitude', units: 'degrees_north' } },
      { name: 'lon', dim: 'lon', values: Float64Array.from([22, 23, 24, 25]), attrs: { standard_name: 'longitude', units: 'degrees_east' } },
    ],
  };
  const bursts: string[][] = [];
  let burst: string[] | undefined;
  const client = {
    open: vi.fn(async () => info),
    dispose: vi.fn(),
    chunk: vi.fn(async (_href: string, name: string, indices: number[]) => {
      if (!burst) {
        bursts.push(burst = []);
        queueMicrotask(() => { burst = undefined; });
      }
      burst.push(`${name}:${indices.join(',')}`);
      await new Promise(resolve => setTimeout(resolve, 5));
      const [t, , xTile] = indices as [number, number, number];
      const polarNightInRoi = xTile === 1 && t < 4;
      const fill = polarNightInRoi ? NaN : (name === 'ch4' ? 1850 + t : 4);
      return { values: new Float64Array(4).fill(fill), shape: [1, 2, 2], origin: [t, 0, xTile * 2] };
    }),
  };
  const asset = { key: 'data', href: 'https://example.org/polar.zarr', start: 5, end: 85, metadata: {}, timeAxis, times };
  const variables = [ch4, ch4Unc].map(v => ({ name: `data::${v.name}`, metadata: { 'viewer:time-dependent': true } }));
  const source: NetCDFSource = {
    groups: [{ id: 'data', label: 'Data', assets: [asset], variables }],
    variables, client, open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: v => v,
    frame: async (sel, instant) => {
      const v = sel.endsWith('ch4_unc') ? ch4Unc : ch4;
      return { asset, info, variable: v, axes: { x: 2, y: 1, time: 0 }, times, timeAxis, timeIndex: Math.max(0, times.findIndex(t => t >= instant)), selection: `data::${v.name}`, client };
    },
  };
  const geometries = {
    roi: {
      title: 'ROI',
      load: () => ({ type: 'Polygon' as const, coordinates: [[[23.5, 65.5], [25.5, 65.5], [25.5, 67.5], [23.5, 67.5], [23.5, 65.5]]] }),
    },
  };
  // Missing spatialCorrelation still fails immediately from metadata even on polar-night-only windows, without reading tile 0.
  const invalidGraph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::ch4' },
    { id: 'g', geometry: 'builtin(roi)' },
    { id: 'm', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
    { id: 'r', compute: { kind: 'mean', input: 'm' } },
  ], new Map([['a', { source, variable: 'data::ch4', sourceTitle: 'CH4' }]]), { geometries: createViewerContext({ geometries }).geometries });
  try {
    await expect((async () => { for await (const _ of invalidGraph.series('r', [5, 45], new AbortController().signal)) { /* empty */ } })())
      .rejects.toThrow(/explicit correlation assumption/);
    expect(client.chunk).not.toHaveBeenCalled();
  } finally { invalidGraph.dispose(); }

  const validGraph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::ch4' },
    { id: 'g', geometry: 'builtin(roi)' },
    { id: 'm', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
    { id: 'r', compute: { kind: 'mean', input: 'm', spatialCorrelation: 'correlated' } },
  ], new Map([['a', { source, variable: 'data::ch4', sourceTitle: 'CH4' }]]), { geometries: createViewerContext({ geometries }).geometries });
  try {
    resetComputationStats();
    const parts = [];
    for await (const part of validGraph.series('r', [5, 85], new AbortController().signal)) parts.push(part);
    // Unselected spatial tile xTile=0 was NEVER read, even for polar-night frames 0..3.
    expect(client.chunk.mock.calls.some(call => call[2][2] === 0)).toBe(false);
    // Each ch4 chunk in xTile=1 was read once (8 total, never duplicated by uncertaintyChunk), and polar-night frames 0..3 skipped WASM kernels.
    expect(client.chunk.mock.calls.filter(call => call[1] === 'ch4')).toHaveLength(8);
    expect(computationStats().kernels).toBe(4);
    // Sunlit sharded readGroup [4..7] co-scheduled all 4 ch4 chunks and all 4 ch4_unc chunks in the same microtask burst.
    const sunlitBurst = bursts.find(b => b.includes('ch4:4,0,1'))!;
    expect(sunlitBurst).toEqual(expect.arrayContaining([
      'ch4:4,0,1', 'ch4:5,0,1', 'ch4:6,0,1', 'ch4:7,0,1',
      'ch4_unc:4,0,1', 'ch4_unc:5,0,1', 'ch4_unc:6,0,1', 'ch4_unc:7,0,1',
    ]));
    expect(parts.slice(0, 4).every(p => Number.isNaN(p.values[0]!))).toBe(true);
    expect(parts.slice(4).map(p => p.values[0])).toEqual([1854, 1855, 1856, 1857]);
    expect(parts.slice(4).map(p => p.uncertainty!.slots[0]!.values[0])).toEqual([4, 4, 4, 4]);
  } finally { validGraph.dispose(); }

  // Unsharded sources check `allSelectedMissing` before requesting companion uncertainty chunks, so polar-night frames 0..3 read 0 uncertainty chunks.
  clearSharedComputationCaches();
  client.chunk.mockClear();
  const unshardedCh4 = { ...ch4, shards: undefined, readGroup: undefined };
  const unshardedUnc = { ...ch4Unc, shards: undefined, readGroup: undefined };
  const unshardedInfo = { ...info, variables: [unshardedCh4, unshardedUnc] };
  const unshardedSource: NetCDFSource = {
    ...source,
    open: vi.fn(async () => unshardedInfo),
    frame: async (sel, instant) => {
      const v = sel.endsWith('ch4_unc') ? unshardedUnc : unshardedCh4;
      return { asset, info: unshardedInfo, variable: v, axes: { x: 2, y: 1, time: 0 }, times, timeAxis, timeIndex: Math.max(0, times.findIndex(t => t >= instant)), selection: `data::${v.name}`, client };
    },
  };
  const unshardedGraph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::ch4' },
    { id: 'g', geometry: 'builtin(roi)' },
    { id: 'm', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
    { id: 'r', compute: { kind: 'mean', input: 'm', spatialCorrelation: 'correlated' } },
  ], new Map([['a', { source: unshardedSource, variable: 'data::ch4', sourceTitle: 'CH4' }]]), { geometries: createViewerContext({ geometries }).geometries });
  try {
    const parts = [];
    for await (const part of unshardedGraph.series('r', [5, 85], new AbortController().signal)) parts.push(part);
    const uncCalls = client.chunk.mock.calls.filter(call => call[1] === 'ch4_unc').map(call => call[2][0]);
    expect(uncCalls.sort()).toEqual([4, 5, 6, 7]);
    expect(parts.slice(4).map(p => p.uncertainty!.slots[0]!.values[0])).toEqual([4, 4, 4, 4]);
  } finally { unshardedGraph.dispose(); }
});

it('propagates multiscale overviews across convert/multiply, requires explicit multiscaleLevel for mask/series/area, and fuses masked reductions at the chosen level', async () => {
  clearSharedComputationCaches();
  const times = [10, 20];
  const timeAxis = createTimeAxis(times);
  // 2-level pyramid: level 0 = 4×4 (0.05° over [24..24.2, 60..60.2]), level 1 = 2×2 (0.10° over [24..24.2, 60..60.2], time chunk 2).
  const makeLevel = (level: number, height: number, width: number, step: number, tChunk: number) => {
    const ch4 = {
      name: 'ch4',
      dims: ['time', 'lat', 'lon'],
      shape: [2, height, width],
      chunks: [tChunk, height, width],
      nativeChunks: true,
      attrs: { units: 'ppbv', ancillary_variables: 'ch4_unc' },
    };
    const ch4Unc = {
      name: 'ch4_unc',
      dims: ['time', 'lat', 'lon'],
      shape: [2, height, width],
      chunks: [tChunk, height, width],
      nativeChunks: true,
      attrs: { units: 'ppbv', standard_name: 'dry_atmosphere_mole_fraction_of_methane standard_error' },
    };
    return {
      projection: 'EPSG:4326',
      levelId: String(level),
      scale: [4 / height, 4 / width] as const,
      gridStep: [step, step] as const,
      variables: [ch4, ch4Unc],
      coords: [
        { name: 'time', dim: 'time', values: timeAxis.values, attrs: { axis: 'T' } },
        { name: 'lat', dim: 'lat', values: Float64Array.from({ length: height }, (_, i) => 60 + (i + 0.5) * step), attrs: { standard_name: 'latitude', units: 'degrees_north' } },
        { name: 'lon', dim: 'lon', values: Float64Array.from({ length: width }, (_, i) => 24 + (i + 0.5) * step), attrs: { standard_name: 'longitude', units: 'degrees_east' } },
      ],
    };
  };
  const level0 = makeLevel(0, 4, 4, 0.05, 1);
  const level1 = makeLevel(1, 2, 2, 0.10, 2);
  const info = { ...level0, overviews: [level1] };

  const client = {
    open: vi.fn(async () => info),
    dispose: vi.fn(),
    chunk: vi.fn(async (_href: string, name: string, indices: number[], level = 0) => {
      if (level === 0) {
        const t = indices[0]!;
        const val = name === 'ch4' ? 1800 + t * 10 : 8;
        return { values: new Float64Array(16).fill(val), shape: [1, 4, 4], origin: [t, 0, 0] };
      }
      if (level === 1) {
        // Coarse level 1 has distinct values (1900, 1920) and halved uncertainty (4) in a 2-step time chunk [2, 2, 2].
        const vals = name === 'ch4'
          ? Float64Array.from([...new Array(4).fill(1900), ...new Array(4).fill(1920)])
          : new Float64Array(8).fill(4);
        return { values: vals, shape: [2, 2, 2], origin: [0, 0, 0] };
      }
      throw new Error(`Unexpected level ${level}`);
    }),
  };
  const asset = { key: 'data', href: 'https://example.org/ms.zarr', start: 5, end: 25, metadata: {}, timeAxis, times };
  const variables = level0.variables.map(v => ({ name: `data::${v.name}`, metadata: { 'viewer:time-dependent': true } }));
  const source: NetCDFSource = {
    groups: [{ id: 'data', label: 'Data', assets: [asset], variables }],
    variables, client, open: client.open, rewrittenAssets: {}, rewrites: [], compatibility: false, resolveSelection: v => v,
    frame: async (sel, instant) => {
      const v = sel.endsWith('ch4_unc') ? level0.variables[1]! : level0.variables[0]!;
      return { asset, info, variable: v, axes: { x: 2, y: 1, time: 0 }, times, timeAxis, timeIndex: instant >= 15 ? 1 : 0, selection: `data::${v.name}`, client };
    },
  };
  const geometries = {
    eastHalf: {
      title: 'East half',
      // Selects lon in [24.10..24.20] (2 of 4 columns at level 0, 1 of 2 columns at level 1).
      load: () => ({ type: 'Polygon' as const, coordinates: [[[24.10, 59.95], [24.25, 59.95], [24.25, 60.25], [24.10, 60.25], [24.10, 59.95]]] }),
    },
  };
  const ctxGeometries = createViewerContext({ geometries }).geometries;

  // 1. `convert` and matching-pyramid `multiply` preserve multiscale overviews and level-specific uncertainty probes.
  const passGraph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::ch4' },
    { id: 'conv', compute: { kind: 'convert', input: 'a', fromUnit: 'ppbv', toValue: '0.001', toUnit: 'ppmv' } },
    { id: 'prod', compute: { kind: 'multiply', left: 'a', right: 'conv' } },
  ], new Map([['a', { source, variable: 'data::ch4', sourceTitle: 'CH4' }]]), { geometries: ctxGeometries });
  try {
    const convFrame = (await passGraph.frame('conv', 10))!;
    expect(convFrame.info.overviews).toHaveLength(1);
    const convLv1 = rasterOverviewFrame(convFrame, 1);
    expect(await createRasterProbe(convLv1)([24.05, 60.05])).toBeCloseTo(1.9, 10);
    expect((await createRasterUncertaintyProbe(convLv1)!([24.05, 60.05]))?.uncertainty).toBeCloseTo(0.004, 10);

    const prodFrame = (await passGraph.frame('prod', 10))!;
    expect(prodFrame.info.overviews).toHaveLength(1);
    const prodLv1 = rasterOverviewFrame(prodFrame, 1);
    expect(await createRasterProbe(prodLv1)([24.05, 60.05])).toBeCloseTo(1900 * 1.9, 6);
  } finally { passGraph.dispose(); }

  // 2. Omitting multiscaleLevel on `mask`, `area`, or spatial reduction over a multiscale raster rejects explicitly.
  const missingLevelGraph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::ch4' },
    { id: 'g', geometry: 'builtin(eastHalf)' },
    { id: 'mBad', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
    { id: 'aBad', compute: { kind: 'area', input: 'a' } },
    { id: 'rBad', compute: { kind: 'mean', input: 'a', spatialCorrelation: 'independent' } },
  ], new Map([['a', { source, variable: 'data::ch4', sourceTitle: 'CH4' }]]), { geometries: ctxGeometries });
  try {
    await expect(missingLevelGraph.frame('mBad', 10)).rejects.toThrow(/requires selecting a multiscale level/);
    await expect(missingLevelGraph.frame('aBad', 10)).rejects.toThrow(/requires selecting a multiscale level/);
    await expect((async () => { for await (const _ of missingLevelGraph.series('rBad', [5, 25], new AbortController().signal)) { /* empty */ } })())
      .rejects.toThrow(/requires selecting a multiscale level/);
  } finally { missingLevelGraph.dispose(); }

  // 3. Explicit `multiscaleLevel: 1` on `mask` fixes a single-scale 2×2 grid, and downstream `mean` fuses directly at level 1 without needing another level choice.
  client.chunk.mockClear();
  const chosenGraph = new SpatialComputation([
    { id: 'a', featureId: 'f', variable: 'data::ch4' },
    { id: 'g', geometry: 'builtin(eastHalf)' },
    { id: 'm1', compute: { kind: 'mask', input: 'a', geometry: 'g', multiscaleLevel: 1 } },
    { id: 's1', compute: { kind: 'mean', input: 'm1', spatialCorrelation: 'independent' } },
    { id: 'direct1', compute: { kind: 'mean', input: 'a', spatialCorrelation: 'independent', multiscaleLevel: 1 } },
  ], new Map([['a', { source, variable: 'data::ch4', sourceTitle: 'CH4' }]]), { geometries: ctxGeometries });
  try {
    const maskedFrame = (await chosenGraph.frame('m1', 10))!;
    expect(maskedFrame.info.overviews).toBeUndefined();
    expect(maskedFrame.variable.shape).toEqual([2, 2, 2]);
    // West column (24.05) is masked out; east column (24.15) retains level-1 value 1900.
    expect(await createRasterProbe(maskedFrame)([24.05, 60.05])).toBeUndefined();
    expect(await createRasterProbe(maskedFrame)([24.15, 60.05])).toBe(1900);

    client.chunk.mockClear();
    const maskedSeries = [];
    for await (const part of chosenGraph.series('s1', [5, 25], new AbortController().signal)) maskedSeries.push(part);
    // Level 1 never touched level 0 chunks! East half has 2 valid cells (2 rows × 1 col) with u = 4 -> independent mean u = 4 / sqrt(2).
    expect(client.chunk.mock.calls.every(call => call[3] === 1)).toBe(true);
    expect(Array.from(maskedSeries[0]!.values)).toEqual([1900, 1920]);
    expect(maskedSeries[0]!.uncertainty!.slots[0]!.values[0]).toBeCloseTo(4 / Math.SQRT2, 10);

    const directSeries = [];
    for await (const part of chosenGraph.series('direct1', [5, 25], new AbortController().signal)) directSeries.push(part);
    // Unmasked level 1 has 4 valid cells (2×2) with u = 4 -> independent mean u = 4 / sqrt(4) = 2.
    expect(Array.from(directSeries[0]!.values)).toEqual([1900, 1920]);
    expect(directSeries[0]!.uncertainty!.slots[0]!.values[0]).toBeCloseTo(2, 10);
  } finally { chosenGraph.dispose(); }
});

it('replays parked stream and derived series without rereading chunks when switching structural keys back and forth', async () => {
  clearSharedComputationCaches();
  const dataA = fixture();
  const dataB = fixture();
  dataB.frame.asset.href = 'https://example.org/b.nc';
  const featA = new DataFeature(new STACFeature({ id: 'fa', sourceHref: 'https://example.org/a.json',
    properties: {}, assets: { data: { href: 'https://example.org/a.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const featB = new DataFeature(new STACFeature({ id: 'fb', sourceHref: 'https://example.org/b.json',
    properties: {}, assets: { data: { href: 'https://example.org/b.nc', type: 'application/netcdf', roles: ['data'] } } }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockImplementation(async href => href === featA.href ? featA : featB);
  vi.spyOn(source, 'inspectFeatureNetCDF').mockImplementation(async f => f.href === featA.href ? dataA.source : dataB.source);
  source.rememberFeature(featA); source.retainFeature(featA.href);
  source.rememberFeature(featB); source.retainFeature(featB.href);

  const active = ref<'fa' | 'fb'>('fa');
  const scope = effectScope();
  try {
    const viewer = scope.run(() => useLayerViewer(
      () => [active.value === 'fa' ? { id: 'fa', href: featA.href, feature: featA } : { id: 'fb', href: featB.href, feature: featB }],
      () => [
        { id: 'flux', featureId: active.value, variable: 'data::v' },
        { id: 'total', compute: { kind: 'sum', input: 'flux' }, hidden: true },
        { id: 'mass', name: `Total ${active.value}`, compute: { kind: 'convert', input: 'total', fromUnit: 'mol', toValue: '2', toUnit: 'kg' } },
      ],
      href => href,
      source,
      () => ['flux', 'total'],
    ))!;
    const publish = vi.spyOn(viewer.series, 'computed');
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    await vi.waitFor(() => expect(viewer.chartLayers.value[0]?.definition.name).toBe('Total fa'));
    expect(dataA.client.chunk).toHaveBeenCalled();

    publish.mockClear();
    active.value = 'fb';
    await vi.waitFor(() => expect(publish.mock.calls.some(call => call[1] === 'Total fb' && call[2] !== undefined)).toBe(true));
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    expect(dataB.client.chunk).toHaveBeenCalled();

    // Switching back to `fa` replays parked `total` and `mass` immediately with zero chunk reads on `dataA`,
    // even if the lower-level spatial reduction cache was evicted in the meantime.
    clearSharedComputationCaches();
    dataA.client.chunk.mockClear();
    publish.mockClear();
    active.value = 'fa';
    await vi.waitFor(() => expect(publish.mock.calls.some(call => call[1] === 'Total fa' && call[2] !== undefined)).toBe(true));
    await vi.waitFor(() => expect(viewer.computationLoading.value).toEqual([]));
    expect(dataA.client.chunk).not.toHaveBeenCalled();
    const replayed = publish.mock.calls.flatMap(call => Array.from(call[2]?.values ?? []));
    expect(replayed).toEqual([156, 444, 732]);
  } finally {
    scope.stop();
    source.forgetFeature(featA.href);
    source.forgetFeature(featB.href);
    vi.restoreAllMocks();
  }
});


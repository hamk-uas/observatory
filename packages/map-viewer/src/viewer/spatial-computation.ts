import GeoJSON from 'ol/format/GeoJSON';
import type Geometry from 'ol/geom/Geometry';
import { transformExtent } from 'ol/proj';
import { createTimeAxis, type TimeAxis } from '@observatory/data/temporal';
import type { TemporalSeries } from '@observatory/data/computation';
import type { NdDataArray } from '@observatory/data/ndarray';
import { loadGeometry } from './geometry';
import { computeInputs, isComputeLayer, isDataLayer, isGeometryLayer, validateLayerGraph, type ViewerLayer } from './layers';
import { isAnnualRasterGroup, sourceAssetHref, type NetCDFFrame, type NetCDFSource } from './netcdf-source';
import { rasterLayout, rasterVariableLabel } from './raster-tiles';
import { computedUnit } from './computed-unit';
import { rasterCellAreas } from './raster-cell-area';
import { conversionFactor } from './unit-conversion';
import { ndarray } from './ndarray';
import '../catalog/spatial';

type Chunk = Awaited<ReturnType<NetCDFFrame['client']['chunk']>>;
export interface ComputationRaster { source: NetCDFSource; variable: string; sourceTitle: string; bbox?: number[] }
const product = (shape: readonly number[]) => shape.reduce((a, b) => a * b, 1);
const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));

function spatialGridKey(frame: NetCDFFrame): string {
  return JSON.stringify([frame.info.projection ?? 'EPSG:4326', ...[frame.axes.x, frame.axes.y].map(axis =>
    Array.from(frame.info.coords.find(coord => coord.dim === frame.variable.dims[axis])!.values))]);
}

/** Spatial axes match exactly; singleton non-spatial axes may broadcast without coordinate alignment. */
export function assertMatchingGrids(left: NetCDFFrame, right: NetCDFFrame): void {
  rasterLayout(left); rasterLayout(right);
  if ((left.info.projection ?? 'EPSG:4326') !== (right.info.projection ?? 'EPSG:4326')
    || left.variable.dims.length !== right.variable.dims.length
    || left.axes.x !== right.axes.x || left.axes.y !== right.axes.y || left.axes.time !== right.axes.time
    || left.variable.dims.some((dim, axis) => dim !== right.variable.dims[axis] || (left.variable.shape[axis] !== right.variable.shape[axis]
      && (axis === left.axes.x || axis === left.axes.y || (left.variable.shape[axis] !== 1 && right.variable.shape[axis] !== 1))))) {
    throw new Error('Computation requires identical grid projections, dimensions and shapes');
  }
  for (const dim of left.variable.dims) {
    const axis = left.variable.dims.indexOf(dim);
    if (left.variable.shape[axis] !== right.variable.shape[axis]) continue;
    const a = left.info.coords.find(coord => coord.dim === dim), b = right.info.coords.find(coord => coord.dim === dim);
    if (!!a !== !!b || (a && b && (a.values.length !== b.values.length || a.values.some((value, index) => value !== b.values[index])))) {
      throw new Error(`Computation requires identical coordinates: ${dim}`);
    }
  }
  const broadcastTime = left.axes.time >= 0 && left.variable.shape[left.axes.time] !== right.variable.shape[right.axes.time];
  if (!broadcastTime && (JSON.stringify(left.times) !== JSON.stringify(right.times) || left.timeIndex !== right.timeIndex
    || JSON.stringify(left.timeAxis?.bounds) !== JSON.stringify(right.timeAxis?.bounds)
    || JSON.stringify(left.timeAxis?.integration) !== JSON.stringify(right.timeAxis?.integration))) throw new Error('Computation requires identical time coordinates and support');
}

/** Reads a rectangular block without assuming the two inputs share a storage chunk layout. */
async function readBlock(frame: NetCDFFrame, origin: readonly number[], shape: readonly number[], signal: AbortSignal): Promise<Chunk> {
  origin = origin.map((value, axis) => frame.variable.shape[axis] === 1 ? 0 : value);
  shape = shape.map((value, axis) => frame.variable.shape[axis] === 1 ? 1 : value);
  const chunks = frame.variable.chunks;
  const first = origin.map((start, axis) => Math.floor(start / chunks[axis]!));
  const last = origin.map((start, axis) => Math.floor((start + shape[axis]! - 1) / chunks[axis]!));
  const indices = [...first];
  const values = new Float64Array(product(shape));
  const visit = async (axis: number): Promise<void> => {
    if (axis < indices.length) {
      for (let index = first[axis]!; index <= last[axis]!; index++) { indices[axis] = index; await visit(axis + 1); }
      return;
    }
    signal.throwIfAborted();
    const chunk = await frame.client.chunk(frame.asset.href, frame.variable.name, [...indices]);
    signal.throwIfAborted();
    for (let offset = 0; offset < values.length; offset++) {
      let remainder = offset, sourceOffset = 0, stride = 1, inside = true;
      for (let dim = shape.length - 1; dim >= 0; dim--) {
        const cell = remainder % shape[dim]! + origin[dim]! - chunk.origin[dim]!;
        remainder = Math.floor(remainder / shape[dim]!);
        if (cell < 0 || cell >= chunk.shape[dim]!) { inside = false; break; }
        sourceOffset += cell * stride; stride *= chunk.shape[dim]!;
      }
      if (inside) values[offset] = chunk.values[sourceOffset]!;
    }
  };
  await visit(0);
  return { values, shape, origin };
}

/** A lazy DAG over native raster chunks. Completed buffers use a bounded LRU; promises share in-flight work. */
export class SpatialComputation {
  readonly #layers: Map<string, ViewerLayer>;
  readonly #rasters: ReadonlyMap<string, ComputationRaster>;
  readonly #controller = new AbortController();
  readonly #cache = new Map<string, { promise: Promise<Chunk>; bytes: number }>();
  readonly #geometry = new Map<string, Promise<Geometry[]>>();
  readonly #frames = new Map<string, Promise<NetCDFFrame>>();
  readonly #footprints = new Map<string, Promise<number[] | null>>();
  #bytes = 0;
  constructor(layers: readonly ViewerLayer[], rasters: ReadonlyMap<string, ComputationRaster>, readonly maxBytes = 32 * 1024 * 1024) {
    validateLayerGraph(layers);
    this.#layers = new Map(layers.map(layer => [layer.id, layer]));
    this.#rasters = rasters;
  }
  dispose(): void {
    this.#controller.abort(); this.#cache.clear(); this.#frames.clear(); this.#geometry.clear(); this.#footprints.clear(); this.#bytes = 0;
  }
  source(id: string): ComputationRaster {
    const layer = this.#layers.get(id);
    if (!layer) throw new Error(`Unknown layer: ${id}`);
    if (isComputeLayer(layer)) return this.source(computeInputs(layer.compute)[0]!);
    const raster = this.#rasters.get(id);
    if (!raster) throw new Error(`Layer ${id} is not an available raster`);
    return raster;
  }
  dependenciesReady(id: string): boolean {
    const layer = this.#layers.get(id);
    if (!layer) return false;
    if (isComputeLayer(layer)) return computeInputs(layer.compute).every(input => this.dependenciesReady(input));
    return isGeometryLayer(layer) || this.#rasters.has(id);
  }
  #masks(id: string): string[] {
    const layer = this.#layers.get(id);
    if (!layer || !isComputeLayer(layer)) return [];
    if (layer.compute.kind === 'mask') {
      const geometry = this.#layers.get(layer.compute.geometry);
      return [...this.#masks(layer.compute.input), ...(geometry && isGeometryLayer(geometry) ? [geometry.geometry] : [])];
    }
    return computeInputs(layer.compute).flatMap(input => this.#masks(input));
  }
  async footprint(id: string, frame: NetCDFFrame): Promise<number[] | null> {
    const masks = [...new Set(this.#masks(id))].sort();
    if (!masks.length && frame.footprint !== undefined) return frame.footprint;
    const { extent, dx, dy, width, height, tileWidth, tileHeight } = rasterLayout(frame);
    const projection = frame.info.projection ?? 'EPSG:4326';
    const key = JSON.stringify([masks, spatialGridKey(frame)]);
    let pending = this.#footprints.get(key);
    if (!pending) {
      pending = (async () => {
        if (!masks.length) return transformExtent(extent, projection, 'EPSG:4326', 32);
        const x = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.x])!.values;
        const y = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.y])!.values;
        const selected = [Infinity, Infinity, -Infinity, -Infinity];
        for (let row = 0; row < height; row += tileHeight) for (let column = 0; column < width; column += tileWidth) {
          this.#controller.signal.throwIfAborted();
          const blockWidth = Math.min(tileWidth, width - column), blockHeight = Math.min(tileHeight, height - row);
          const mask = await this.#mask(frame, masks, column, row, blockWidth, blockHeight);
          for (let iy = 0; iy < blockHeight; iy++) for (let ix = 0; ix < blockWidth; ix++) {
            if (!mask.values[iy * blockWidth + ix]) continue;
            const px = x[column + ix]!, py = y[row + iy]!;
            selected[0] = Math.min(selected[0]!, px); selected[1] = Math.min(selected[1]!, py);
            selected[2] = Math.max(selected[2]!, px); selected[3] = Math.max(selected[3]!, py);
          }
        }
        if (!Number.isFinite(selected[0])) return null;
        const edges = [selected[0]! - Math.abs(dx) / 2, selected[1]! - Math.abs(dy) / 2,
          selected[2]! + Math.abs(dx) / 2, selected[3]! + Math.abs(dy) / 2];
        return transformExtent(edges, projection, 'EPSG:4326', 32);
      })();
      this.#footprints.set(key, pending);
      pending.catch(() => this.#footprints.delete(key));
    }
    return pending;
  }
  #cached(key: string, run: () => Promise<Chunk>): Promise<Chunk> {
    this.#controller.signal.throwIfAborted();
    const existing = this.#cache.get(key);
    if (existing) { this.#cache.delete(key); this.#cache.set(key, existing); return existing.promise; }
    const entry = { promise: Promise.resolve().then(run), bytes: 0 };
    this.#cache.set(key, entry);
    entry.promise.then(chunk => {
      if (this.#cache.get(key) !== entry) return;
      entry.bytes = chunk.values.byteLength; this.#bytes += entry.bytes;
      for (const [oldKey, old] of this.#cache) {
        if (this.#bytes <= this.maxBytes) break;
        if (old.bytes) { this.#cache.delete(oldKey); this.#bytes -= old.bytes; }
      }
    }, () => { if (this.#cache.get(key) === entry) this.#cache.delete(key); });
    return entry.promise;
  }
  async #polygons(definition: string, projection: string): Promise<Geometry[]> {
    const key = JSON.stringify([definition, projection]);
    let pending = this.#geometry.get(key);
    if (!pending) {
      pending = loadGeometry(definition).then(result => new GeoJSON().readFeatures({ type: 'FeatureCollection', features: result.features },
        { dataProjection: 'EPSG:4326', featureProjection: projection }).map(feature => {
          const geometry = feature.getGeometry();
          if (!geometry || !['Polygon', 'MultiPolygon'].includes(geometry.getType())) throw new Error('Binary masking requires polygon or multipolygon geometry');
          return geometry;
        }));
      this.#geometry.set(key, pending);
      pending.catch(() => this.#geometry.delete(key));
    }
    return pending;
  }
  #mask(frame: NetCDFFrame, definitions: readonly string[], column: number, row: number, width: number, height: number): Promise<Chunk> {
    const masks = [...new Set(definitions)].sort();
    const key = JSON.stringify(['mask', spatialGridKey(frame), masks, column, row, width, height]);
    return this.#cached(key, async () => {
      const groups = await Promise.all(masks.map(mask => this.#polygons(mask, frame.info.projection ?? 'EPSG:4326')));
      const boxes = groups.map(group => group.map(polygon => polygon.getExtent()));
      const x = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.x])!.values;
      const y = frame.info.coords.find(coord => coord.dim === frame.variable.dims[frame.axes.y])!.values;
      const values = new Float64Array(width * height);
      for (let iy = 0; iy < height; iy++) {
        for (let ix = 0; ix < width; ix++) {
          const point = [x[column + ix]!, y[row + iy]!];
          values[iy * width + ix] = Number(groups.every((group, index) => group.some((polygon, at) => {
            const box = boxes[index]![at]!;
            return point[0]! >= box[0]! && point[0]! <= box[2]! && point[1]! >= box[1]! && point[1]! <= box[3]!
              && polygon.intersectsCoordinate(point);
          })));
        }
        if (iy % 32 === 0) { await yieldTask(); this.#controller.signal.throwIfAborted(); }
      }
      return { values, origin: [], shape: [height, width] };
    });
  }
  frame(id: string, instant: number): Promise<NetCDFFrame> {
    const key = JSON.stringify([id, instant]);
    let pending = this.#frames.get(key);
    if (!pending) {
      pending = this.#frame(id, instant);
      this.#frames.set(key, pending);
      if (this.#frames.size > 64) this.#frames.delete(this.#frames.keys().next().value!);
      pending.catch(() => { if (this.#frames.get(key) === pending) this.#frames.delete(key); });
    }
    return pending;
  }
  async #frame(id: string, instant: number): Promise<NetCDFFrame> {
    this.#controller.signal.throwIfAborted();
    const layer = this.#layers.get(id);
    if (!layer) throw new Error(`Unknown layer: ${id}`);
    if (isDataLayer(layer)) {
      const { source, variable, bbox } = this.source(id);
      const frames = source.frames ? await source.frames(variable, instant) : [await source.frame(variable, instant)];
      if (frames.length !== 1 || !frames[0]) throw new Error(`Layer ${id}: computation requires one grid covering the requested time (mosaics are not supported)`);
      const frame: NetCDFFrame = frames[0];
      rasterLayout(frame);
      const metadata = source.variables.find(value => value.name === variable)?.metadata;
      const attrs = { ...frame.variable.attrs };
      const colorScale = metadata?.['viewer:color-scale'], colorRange = metadata?.['viewer:color-range'];
      if (colorScale !== undefined) {
        if (typeof colorScale !== 'string') throw new Error('Invalid stored viewer:color-scale');
        attrs['viewer:color-scale'] = colorScale;
      }
      if (colorRange !== undefined) {
        if (!Array.isArray(colorRange) || colorRange.length !== 2 || !colorRange.every(value => typeof value === 'number' && Number.isFinite(value)) || colorRange[0] >= colorRange[1]) {
          throw new Error('Invalid stored viewer:color-range: expected ordered finite bounds.');
        }
        attrs['viewer:color-range'] = colorRange;
      }
      return { ...frame, variable: { ...frame.variable, attrs }, footprint: bbox ?? frame.footprint, client: { ...frame.client, chunk: (href, name, indices) =>
        this.#cached(JSON.stringify(['source', id, href, name, indices]), () => frame.client.chunk(href, name, indices)) } };
    }
    if (!isComputeLayer(layer) || layer.compute.kind === 'sum') throw new Error(`Layer ${id} is not a raster`);
    const op = layer.compute;
    const left = await this.frame(op.kind === 'multiply' ? op.left : op.input, instant);
    const right = op.kind === 'multiply' ? await this.frame(op.right, instant) : undefined;
    if (right) assertMatchingGrids(left, right);
    const geometry = op.kind === 'mask' ? this.#layers.get(op.geometry) : undefined;
    const cellAreas = op.kind === 'area' ? rasterCellAreas(left) : undefined;
    const factor = op.kind === 'convert' ? conversionFactor(op, left.variable.attrs.units) : undefined;
    const areaMasks = cellAreas ? [...new Set(this.#masks(id))].sort() : [];
    const attrs = { ...left.variable.attrs };
    for (const key of ['_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'standard_name', 'valid_min', 'valid_max', 'valid_range']) delete attrs[key];
    const units = computedUnit(layer.unit, op.kind === 'convert' ? op.toUnit : cellAreas ? 'm2' : left.variable.attrs.units, right?.variable.attrs.units, !!right);
    if (units === undefined) delete attrs.units; else attrs.units = units;
    if (right || cellAreas) {
      delete attrs.cell_methods;
      delete attrs['viewer:color-scale'];
      delete attrs['viewer:color-range'];
    }
    if (factor !== undefined) {
      delete attrs.standard_name;
      delete attrs['cf:standard_name'];
      const range = attrs['viewer:color-range'];
      if (Array.isArray(range) && range.every(value => typeof value === 'number')) attrs['viewer:color-range'] = range.map(value => value * factor);
    }
    attrs.long_name = cellAreas ? 'Cell area' : right ? `${rasterVariableLabel(left)} * ${rasterVariableLabel(right)}` : rasterVariableLabel(left);
    attrs.description = attrs.long_name;
    if (cellAreas) {
      attrs.standard_name = 'cell_area';
      attrs['viewer:color-scale'] = 'sequential';
      attrs['viewer:color-range'] = [0, cellAreas.maximum];
      attrs.description = 'WGS84 ellipsoidal cell area; geometry masks retained, source missing values ignored. No terrain correction.';
    }
    const variable = { ...left.variable, name: id, attrs,
      shape: left.variable.shape.map((size, axis) => cellAreas && axis !== left.axes.x && axis !== left.axes.y ? 1 : Math.max(size, right?.variable.shape[axis] ?? size)),
      chunks: left.variable.chunks.map((size, axis) => cellAreas && axis !== left.axes.x && axis !== left.axes.y ? 1
        : left.variable.shape[axis] === 1 && right ? right.variable.chunks[axis]! : size) };
    const temporal = right && left.axes.time >= 0 && left.variable.shape[left.axes.time] === 1 ? right : left;
    const timeAxis = cellAreas && left.timeAxis ? { ...left.timeAxis, values: left.timeAxis.values.slice(0, 1),
      nominalValues: left.timeAxis.nominalValues?.slice(0, 1),
      bounds: left.timeAxis.bounds && { start: left.timeAxis.bounds.start.slice(0, 1), end: left.timeAxis.bounds.end.slice(-1) },
      cellBounds: left.timeAxis.cellBounds && { start: left.timeAxis.cellBounds.start.slice(0, 1), end: left.timeAxis.cellBounds.end.slice(-1) } } : temporal.timeAxis;
    const coords = left.info.coords.map(coord => {
      const axis = variable.dims.indexOf(coord.dim);
      if (cellAreas && axis >= 0 && axis !== left.axes.x && axis !== left.axes.y) return { ...coord, values: coord.values.slice(0, 1),
        nominalValues: coord.nominalValues?.slice(0, 1),
        bounds: coord.bounds && { start: coord.bounds.start.slice(0, 1), end: coord.bounds.end.slice(-1) },
        cellBounds: coord.cellBounds && { start: coord.cellBounds.start.slice(0, 1), end: coord.cellBounds.end.slice(-1) } };
      return right && axis >= 0 && left.variable.shape[axis] === 1 ? right.info.coords.find(other => other.dim === coord.dim) ?? coord : coord;
    });
    const href = JSON.stringify([id, op, layer.unit, geometry, left.asset.href, left.variable.name, right?.asset.href, right?.variable.name]);
    const footprint = await this.footprint(id, left);
    return { ...temporal, variable, selection: id, footprint, sourceAssetHref: sourceAssetHref(temporal), asset: { ...temporal.asset, href },
      times: cellAreas ? left.times.slice(0, 1) : temporal.times, timeAxis, timeIndex: cellAreas ? 0 : temporal.timeIndex,
      info: { ...left.info, coords, variables: [variable], overviews: undefined },
      client: { ...left.client, chunk: (_href, _name, indices, level) => {
        if (level) return Promise.reject(new Error('Computed rasters use native resolution only'));
        return this.#cached(JSON.stringify([href, indices]), async () => {
          const signal = this.#controller.signal;
          if (cellAreas) {
            const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
            const shape = variable.shape.map((size, axis) => Math.min(variable.chunks[axis]!, size - origin[axis]!));
            if (indices.length !== variable.shape.length || indices.some((index, axis) => !Number.isInteger(index) || index < 0 || shape[axis]! <= 0)) {
              throw new Error('Cell area: invalid chunk indices');
            }
            const width = shape[left.axes.x]!, height = shape[left.axes.y]!;
            // Cell areas and masks depend on the grid, not the asset's year or data values.
            const spatialKey = JSON.stringify(['area', spatialGridKey(left), areaMasks, origin[left.axes.x], origin[left.axes.y], width, height]);
            const spatial = await this.#cached(spatialKey, async () => {
              const mask = areaMasks.length ? await this.#mask(left, areaMasks, origin[left.axes.x]!, origin[left.axes.y]!, width, height) : undefined;
              const values = new Float64Array(width * height);
              for (let row = 0; row < height; row++) {
                for (let column = 0; column < width; column++) {
                  const ix = origin[left.axes.x]! + column, iy = origin[left.axes.y]! + row;
                  values[row * width + column] = !mask || mask.values[row * width + column] ? cellAreas.area(ix, iy) : NaN;
                }
                if (row % 32 === 0) { await yieldTask(); signal.throwIfAborted(); }
              }
              return { values, origin: [], shape: [height, width] };
            });
            signal.throwIfAborted();
            const strides = shape.map((_, axis) => product(shape.slice(axis + 1)));
            const values = Float64Array.from({ length: product(shape) }, (_, offset) =>
              spatial.values[Math.floor(offset / strides[left.axes.y]!) % height * width + Math.floor(offset / strides[left.axes.x]!) % width]!);
            return { values, origin, shape };
          }
          const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
          const shape = variable.shape.map((size, axis) => Math.min(variable.chunks[axis]!, size - origin[axis]!));
          const chunk = right ? await readBlock(left, origin, shape, signal) : await left.client.chunk(left.asset.href, left.variable.name, indices);
          signal.throwIfAborted();
          const api = await ndarray();
          const arrays: NdDataArray[] = [];
          try {
            const input = await api.createDataArray({ name: id, values: Float64Array.from(chunk.values), shape: chunk.shape, dims: variable.dims });
            arrays.push(input);
            let operand: Float64Array;
            let operandShape = chunk.shape;
            if (right) {
              const block = await readBlock(right, origin, shape, signal);
              operand = block.values; operandShape = block.shape;
            }
            else if (factor !== undefined) { operand = Float64Array.of(factor); operandShape = variable.dims.map(() => 1); }
            else {
              const width = chunk.shape[left.axes.x]!, height = chunk.shape[left.axes.y]!;
              if (!geometry || !isGeometryLayer(geometry)) throw new Error('Binary masking requires a geometry layer');
              const { values: mask } = await this.#mask(left, [geometry.geometry], chunk.origin[left.axes.x]!, chunk.origin[left.axes.y]!, width, height);
              const strides = chunk.shape.map((_, axis) => product(chunk.shape.slice(axis + 1)));
              operand = Float64Array.from({ length: chunk.values.length }, (_, offset) =>
                mask[Math.floor(offset / strides[left.axes.y]!) % height * width + Math.floor(offset / strides[left.axes.x]!) % width]!);
            }
            const other = await api.createDataArray({ name: 'operand', values: Float64Array.from(operand), shape: operandShape, dims: variable.dims });
            arrays.push(other);
            const result = right || factor !== undefined ? await api.multiplyArrays(input, other, true) : await api.maskArray(input, other);
            arrays.push(result);
            return { origin, shape: result.shape, values: Float64Array.from(await result.toTypedArray()) };
          } finally { arrays.forEach(array => array.dispose()); }
        });
      } } };
  }

  /** Reduces x/y only, one native time chunk at a time; never materializes the full raster cube. */
  async *series(id: string, range: readonly [number, number], signal: AbortSignal): AsyncGenerator<TemporalSeries> {
    const layer = this.#layers.get(id);
    if (layer && isComputeLayer(layer) && layer.compute.kind === 'convert') {
      for await (const part of this.series(layer.compute.input, range, signal)) {
        signal.throwIfAborted(); this.#controller.signal.throwIfAborted();
        const factor = conversionFactor(layer.compute, part.attrs.units);
        const attrs: Record<string, unknown> = { ...part.attrs, units: computedUnit(layer.unit, layer.compute.toUnit) };
        delete attrs.standard_name;
        delete attrs['cf:standard_name'];
        delete attrs['viewer:color-scale'];
        delete attrs['viewer:color-range'];
        yield { ...part, attrs, values: Float64Array.from(part.values, value => value * factor) };
      }
      return;
    }
    if (!layer || !isComputeLayer(layer) || layer.compute.kind !== 'sum') throw new Error(`${id} is not a spatial reduction`);
    const input = layer.compute.input;
    const { source, variable } = this.source(input);
    const groups = source.groups.filter(group => group.variables.some(value => value.name === variable));
    const seen = new Set<string>();
    for (const asset of groups.flatMap(group => group.assets)) {
      signal.throwIfAborted();
      if (Number.isFinite(asset.start) && Number.isFinite(asset.end) && (asset.end <= range[0] || asset.start >= range[1])) continue;
      await source.open(asset);
      signal.throwIfAborted();
      const native = asset.timeAxes?.get(variable.slice(variable.indexOf('::') + 2)) ?? asset.timeAxis;
      const times = native?.values ?? asset.times;
      const first = times && Array.from(times).findIndex((time, i) => native?.bounds
        ? native.bounds.start[i]! < range[1] && native.bounds.end[i]! > range[0] : time >= range[0] && time < range[1]);
      if (first === -1) continue;
      const instant = times && first !== undefined ? times[first]! : Math.max(range[0], Number.isFinite(asset.start) ? asset.start : range[0]);
      const frame = await this.frame(input, instant);
      const axis = frame.timeAxis ?? createTimeAxis([frame.asset.start]);
      const annual = groups.some(group => isAnnualRasterGroup(group) && group.assets.some(asset => asset.href === sourceAssetHref(frame)));
      const nominal = annual ? Float64Array.from(axis.values, time => Date.UTC(new Date(time).getUTCFullYear(), 0, 1)) : axis.nominalValues;
      const footprint = frame.footprint === undefined ? await this.footprint(input, frame) : frame.footprint;
      if (!axis.values.length) throw new Error(`${id}: a spatial time series requires time coordinates or a dated asset`);
      const timeAxis = frame.axes.time;
      const size = timeAxis < 0 ? 1 : frame.variable.chunks[timeAxis]!;
      const { columns, rows } = rasterLayout(frame);
      for (let start = 0; start < axis.values.length; start += size) {
        const end = Math.min(start + size, axis.values.length);
        const picks = Array.from({ length: end - start }, (_, i) => start + i).filter(i =>
          axis.bounds ? axis.bounds.start[i]! < range[1] && axis.bounds.end[i]! > range[0] : axis.values[i]! >= range[0] && axis.values[i]! < range[1]);
        if (!picks.length) continue;
        const key = JSON.stringify([frame.asset.href, start]);
        if (seen.has(key)) continue;
        seen.add(key);
        const sums = new Float64Array(end - start), correction = new Float64Array(end - start), valid = new Uint8Array(end - start);
        for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
          signal.throwIfAborted(); this.#controller.signal.throwIfAborted();
          const indices = frame.variable.dims.map((_, dim) => dim === frame.axes.x ? column : dim === frame.axes.y ? row : dim === timeAxis ? start / size : 0);
          const reduced = await this.#cached(JSON.stringify(['sum', frame.asset.href, frame.variable.name, indices]), async () => {
            const chunk = await frame.client.chunk(frame.asset.href, frame.variable.name, indices);
            const api = await ndarray();
            const array = await api.createDataArray({ name: id, values: Float64Array.from(chunk.values), shape: chunk.shape, dims: frame.variable.dims });
            let result: NdDataArray | undefined;
            try {
              result = await api.sumSpatial(array, [frame.axes.x, frame.axes.y]);
              return { values: Float64Array.from(await result.toTypedArray()), shape: result.shape, origin: [] };
            } finally { result?.dispose(); array.dispose(); }
          });
          signal.throwIfAborted();
          for (let i = 0; i < sums.length; i++) {
            const value = reduced.values[i]!;
            if (Number.isNaN(value)) continue;
            const adjusted = value - correction[i]!, total = sums[i]! + adjusted;
            correction[i] = Number.isFinite(total) ? total - sums[i]! - adjusted : 0;
            sums[i] = total; valid[i] = 1;
          }
          await yieldTask();
        }
        const pick = (values: Float64Array) => Float64Array.from(picks, i => values[i]!);
        const name = layer.name ?? `sum(${input})`;
        const attrs: Record<string, unknown> = { ...frame.variable.attrs, long_name: name, description: name,
          bbox: footprint, 'viewer:annual': annual,
          cell_methods: `${String(frame.variable.attrs.cell_methods ?? '').replace(/\barea:\s*\w+/g, '').trim()} area: sum`.trim() };
        const units = computedUnit(layer.unit, frame.variable.attrs.units);
        if (units === undefined) delete attrs.units; else attrs.units = units;
        for (const key of ['_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'valid_min', 'valid_max', 'valid_range']) delete attrs[key];
        yield { width: 1, axis: { ...axis, values: pick(axis.values), nominalValues: nominal && pick(nominal),
          bounds: axis.bounds && { start: pick(axis.bounds.start), end: pick(axis.bounds.end) },
          cellBounds: axis.cellBounds && { start: pick(axis.cellBounds.start), end: pick(axis.cellBounds.end) } },
          values: Float64Array.from(picks, i => valid[i - start] ? sums[i - start]! : NaN),
          attrs };
      }
    }
  }
}

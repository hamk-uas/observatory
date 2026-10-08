import { openZarrStore, type ZarrStore } from '@observatory/data/zarr';
import { applyCFPacking, cfValueType, type NdAttributes, type NdCoordinate, type NetCDFVariable } from '@observatory/data/ndarray';
import { createTimeAxis, decodeCFTime } from '@observatory/data/temporal';
import { MetadataRewriteSession } from '@observatory/data/metadata';
import type { NetCDFInfo, RasterOpenOptions } from './netcdf-client';
import { tropomiZarrRewrite } from './tropomi-metadata';
type ZarrArray = Awaited<ReturnType<ZarrStore['array']>>;

function attributes(values: Record<string, unknown>): NdAttributes {
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, NdAttributes[string]] => {
    const value = entry[1];
    return ['string', 'number', 'boolean'].includes(typeof value)
      || Array.isArray(value) && (value.every(item => typeof item === 'number') || value.every(item => typeof item === 'string'));
  }));
}

async function chunk(array: ZarrArray, indices: readonly number[]) {
  if (!array.is('number') && !array.is('bigint')) throw new Error('Only numeric Zarr rasters are supported');
  if (indices.length !== array.shape.length || indices.some((index, axis) => !Number.isSafeInteger(index) || index < 0 || index * array.chunks[axis]! >= array.shape[axis]!)) throw new Error('Invalid Zarr chunk indices');
  const origin = indices.map((index, axis) => index * array.chunks[axis]!);
  const shape = origin.map((start, axis) => Math.min(array.chunks[axis]!, array.shape[axis]! - start));
  const decoded = await array.getChunk([...indices]);
  const attrs = attributes(array.attrs);
  const length = shape.reduce((size, length) => size * length, 1);
  const values = cfValueType(decoded.data as ArrayLike<number>, attrs) === 'float32' ? new Float32Array(length) : new Float64Array(length);
  for (let element = 0; element < length; element++) {
    let offset = 0;
    for (let axis = shape.length - 1, index = element; axis >= 0; axis--) {
      offset += index % shape[axis]! * decoded.stride[axis]!;
      index = Math.floor(index / shape[axis]!);
    }
    const value = decoded.data[offset];
    if (typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'boolean') throw new Error('Only numeric Zarr rasters are supported');
    if (typeof value === 'bigint' && (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))) throw new Error('Zarr integer exceeds exact numeric precision');
    values[element] = Number(value);
  }
  applyCFPacking(values, attrs);
  return { values, origin, shape };
}

async function all(array: ZarrArray) {
  const values = new Float64Array(array.shape.reduce((size, length) => size * length, 1));
  await eachChunk(array, part => {
    for (let index = 0; index < part.values.length; index++) {
      let remainder = index; let offset = 0; let stride = 1;
      for (let axis = part.shape.length - 1; axis >= 0; axis--) {
        offset += (part.origin[axis]! + remainder % part.shape[axis]!) * stride;
        remainder = Math.floor(remainder / part.shape[axis]!); stride *= array.shape[axis]!;
      }
      values[offset] = part.values[index]!;
    }
  });
  return values;
}

async function eachChunk(array: ZarrArray, visit: (part: Awaited<ReturnType<typeof chunk>>) => void) {
  const counts = array.shape.map((size, axis) => Math.ceil(size / array.chunks[axis]!));
  for (let index = 0; index < counts.reduce((size, count) => size * count, 1); index++) {
    let remainder = index;
    const indices = counts.map(() => 0);
    for (let axis = counts.length - 1; axis >= 0; axis--) { indices[axis] = remainder % counts[axis]!; remainder = Math.floor(remainder / counts[axis]!); }
    visit(await chunk(array, indices));
  }
}

export async function openZarrRaster(href: string, options: RasterOpenOptions = {}, cachedInfo?: NetCDFInfo) {
  if (cachedInfo) {
    let pending: Promise<ZarrStore> | undefined;
    return raster(cachedInfo, async name => {
      const array = await (await (pending ??= openZarrStore(href).catch(error => { pending = undefined; throw error; }))).array(name);
      const variable = cachedInfo.variables.find(variable => variable.name === name)!;
      if (JSON.stringify(array.shape) !== JSON.stringify(variable.shape) || JSON.stringify(array.chunks) !== JSON.stringify(variable.chunks)) throw new Error(`${name}: Zarr layout changed since inspection; reload the source`);
      return array;
    });
  }
  const store = await openZarrStore(href);
  const paths = options.variables?.length ? options.variables : store.nodes?.filter(node => node.kind === 'array').map(node => node.path);
  if (!paths?.length) throw new Error('Zarr variable discovery requires consolidated metadata or STAC cube:variables');
  const arrays = new Map<string, ZarrArray>();
  const variables: NetCDFVariable[] = [];
  const coords: NdCoordinate[] = [];
  const rewriteSession = new MetadataRewriteSession(href, 'Zarr');
  const rewrites = rewriteSession.rewrites;
  const rewrite = options.tropomi ? tropomiZarrRewrite(href) : undefined;
  const opened: ZarrArray[] = [];
  for (let offset = 0; offset < paths.length; offset += 4) opened.push(...await Promise.all(paths.slice(offset, offset + 4).map(name => store.array(name))));
  for (const [index, name] of paths.entries()) {
    const array = opened[index]!;
    const legacy = array.attrs._ARRAY_DIMENSIONS;
    const dims = array.dimensionNames ?? (Array.isArray(legacy) && legacy.every(value => typeof value === 'string') ? legacy : undefined)
      ?? (options.tropomi ? ['time', 'latitude', 'longitude'] : undefined);
    if (!dims || dims.length !== array.shape.length || dims.some(dim => typeof dim !== 'string' || !dim)) throw new Error(`${name}: Zarr dimension names are missing or invalid`);
    arrays.set(name, array);
    variables.push({ name, dims: dims.map(dim => { if (typeof dim !== 'string') throw new Error(`${name}: unnamed dimension`); return dim; }), shape: array.shape, chunks: array.chunks, nativeChunks: true, attrs: attributes(array.attrs) });
  }
  if (rewrite) {
    for (const attributes of [store.attributes, ...opened.map(array => array.attrs)]) {
      if (attributes['spatial:transform_type'] !== undefined && attributes['spatial:transform_type'] !== 'affine') throw new Error('Native spatial:transform_type conflicts with the verified TROPOMI grid');
      for (const key of ['proj:code', 'spatial:shape', 'spatial:transform', 'spatial:dimensions', 'spatial:registration', 'spatial:bbox'] as const) {
        if (attributes[key] !== undefined && JSON.stringify(attributes[key]) !== JSON.stringify(rewrite.attributes[key])) throw new Error(`Native ${key} conflicts with the verified TROPOMI grid; update the rewrite`);
      }
    }
    for (const variable of variables) {
      if (JSON.stringify(variable.dims) !== JSON.stringify(rewrite.dimensions)
        || JSON.stringify(variable.shape.slice(1)) !== JSON.stringify(rewrite.attributes['spatial:shape'])) throw new Error(`${variable.name}: native Zarr shape/dimensions disagree with the verified TROPOMI grid`);
    }
  }
  if (!options.tropomi) {
    const bounds = new Set(variables.map(variable => variable.attrs.bounds).filter((name): name is string => typeof name === 'string'));
    for (let index = variables.length - 1; index >= 0; index--) if (bounds.has(variables[index]!.name)) variables.splice(index, 1);
  }
  if (options.tropomi) {
    const dates = await store.array('date');
    if (dates.shape.length !== 2 || dates.shape[1] !== 3) throw new Error('TROPOMI date must contain [year, month, day] rows');
    const mismatched = variables.find(variable => variable.shape[0] !== dates.shape[0]);
    if (mismatched) throw new Error(`Invalid TROPOMI Zarr time axis: ${dates.shape[0]} date rows but ${mismatched.name} has ${mismatched.shape[0]} frames. The date-to-frame mapping is ambiguous; correct the source store.`);
    const raw = await all(dates);
    const times = Float64Array.from({ length: dates.shape[0]! }, (_, index) => {
      const year = raw[index * 3]!; const month = raw[index * 3 + 1]!; const day = raw[index * 3 + 2]!;
      const time = Date.UTC(year, month - 1, day); const date = new Date(time);
      if (![year, month, day].every(Number.isInteger) || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error('Invalid TROPOMI date row');
      return time;
    });
    const duplicate = times.findIndex((time, index) => times.indexOf(time) !== index);
    if (duplicate >= 0) throw new Error(`Invalid TROPOMI Zarr time axis: ${times.length} date rows; duplicate date ${new Date(times[duplicate]!).toISOString().slice(0, 10)} at rows ${times.indexOf(times[duplicate]!)} and ${duplicate}. The date-to-frame mapping is ambiguous; the viewer will not drop or remap frames. Correct the source store.`);
    createTimeAxis(times);
    coords.push({ name: 'time', dim: 'time', values: times, attrs: { standard_name: 'time', units: 'milliseconds since 1970-01-01T00:00:00Z' } });
    if (rewrite) {
      const before = { attributes: store.attributes, arrays: Object.fromEntries(paths.map((name, index) => [name, { dimension_names: opened[index]!.dimensionNames }])) };
      const metadata = rewriteSession.apply({ asset: 'zarr.json', reason: 'TROPOMI uses an orthogonal EPSG:4326 pixel grid, 50-90 N and -180-180 E, using spatial/proj conventions and generated cell centers. Every native mesh cell in the 2018-2026 stores was verified on 2026-10-05 within float32 precision. No latitude/longitude arrays are fetched. Dates still come from validated native date chunks, preserving gaps and frame indices.' },
        before, draft => ({ attributes: { ...draft.attributes, ...rewrite.attributes },
          arrays: Object.fromEntries(paths.map(name => [name, { dimension_names: rewrite.dimensions }])) }));
      const transform = metadata.attributes['spatial:transform'];
      for (const [name, axis, units] of [['latitude', 0, 'degrees_north'], ['longitude', 1, 'degrees_east']] as const) {
        const step = transform[axis === 0 ? 4 : 0]!;
        const origin = transform[axis === 0 ? 5 : 2]!;
        coords.push({ name, dim: name, values: Float64Array.from({ length: metadata.attributes['spatial:shape'][axis]! }, (_, index) => origin + (index + 0.5) * step),
          attrs: { standard_name: name, units } });
      }
    } else {
      for (const [name, axis, units] of [['latitude', 1, 'degrees_north'], ['longitude', 2, 'degrees_east']] as const) {
        const array = await store.array(name);
        if (array.shape.length !== 3 || array.shape[0] !== 1) throw new Error(`TROPOMI ${name} must be a singleton-time coordinate mesh`);
        const values = new Float64Array(array.shape[axis]!).fill(NaN);
        await eachChunk(array, part => {
          for (let row = 0; row < part.shape[1]!; row++) for (let col = 0; col < part.shape[2]!; col++) {
            const index = axis === 1 ? part.origin[1]! + row : part.origin[2]! + col;
            const value = part.values[row * part.shape[2]! + col]!;
            if (!Number.isFinite(value)) throw new Error(`Invalid TROPOMI ${name} coordinate`);
            if (Number.isFinite(values[index]) && Math.abs(values[index]! - value) > Math.max(1, Math.abs(value)) * 2 ** -22) throw new Error(`TROPOMI ${name} is not rectilinear`);
            values[index] = value;
          }
        });
        coords.push({ name, dim: name, values, attrs: { standard_name: name, units } });
      }
    }
  } else {
    for (const dim of new Set(variables.flatMap(variable => [...variable.dims]))) {
      const array = await store.array(dim);
      if (array.shape.length !== 1) throw new Error(`${dim}: only one-dimensional Zarr coordinates are supported`);
      const attrs = attributes(array.attrs);
      const coordinate: NdCoordinate = { name: dim, dim, values: await all(array), attrs };
      if (typeof attrs.bounds === 'string' && / since /i.test(String(attrs.units))) {
        const bounds = await store.array(attrs.bounds);
        if (bounds.shape.length !== 2 || bounds.shape[0] !== coordinate.values.length || bounds.shape[1] !== 2) throw new Error(`${dim}: Zarr time bounds must have shape (time, 2)`);
        const decoded = decodeCFTime(await all(bounds), String(bounds.attrs.units ?? attrs.units), String(bounds.attrs.calendar ?? attrs.calendar ?? 'standard'));
        coords.push({ ...coordinate, cellBounds: { start: decoded.filter((_, index) => index % 2 === 0), end: decoded.filter((_, index) => index % 2 === 1) } });
      } else coords.push(coordinate);
    }
  }
  for (const variable of variables) for (let axis = 0; axis < variable.dims.length; axis++) {
    if (coords.find(coord => coord.dim === variable.dims[axis])?.values.length !== variable.shape[axis]) throw new Error(`${variable.name}: coordinate length disagrees with Zarr shape`);
  }
  const info: NetCDFInfo = { variables: variables.filter(variable => !(variable.dims.length === 1 && variable.name === variable.dims[0])), coords, ...(rewrites.length ? { rewrites } : {}) };
  return raster(info, async name => arrays.get(name)!, () => arrays.clear());
}

function raster(info: NetCDFInfo, array: (name: string) => Promise<ZarrArray>, release = () => {}) {
  let disposed = false;
  return {
    info,
    async readChunk(name: string, indices: readonly number[]) {
      if (disposed) throw new Error('Zarr session disposed');
      if (!info.variables.some(variable => variable.name === name)) throw new Error(`Unknown Zarr variable: ${name}`);
      const source = await array(name);
      if (disposed) throw new Error('Zarr session disposed');
      return chunk(source, indices);
    },
    dispose() { disposed = true; release(); },
  };
}

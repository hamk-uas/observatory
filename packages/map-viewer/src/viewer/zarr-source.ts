import { openZarrStore, type ZarrStore } from '@observatory/data/zarr';
import { applyCFPacking, type NdAttributes, type NdCoordinate, type NetCDFVariable } from '@observatory/data/ndarray';
import { createTimeAxis, decodeCFTime } from '@observatory/data/temporal';
import type { NetCDFInfo, RasterOpenOptions } from './netcdf-client';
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
  const values = Float64Array.from({ length: shape.reduce((size, length) => size * length, 1) }, (_, index) => {
    let offset = 0;
    for (let axis = shape.length - 1; axis >= 0; axis--) {
      offset += index % shape[axis]! * decoded.stride[axis]!;
      index = Math.floor(index / shape[axis]!);
    }
    const value = decoded.data[offset];
    if (typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'boolean') throw new Error('Only numeric Zarr rasters are supported');
    if (typeof value === 'bigint' && (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))) throw new Error('Zarr integer exceeds exact numeric precision');
    return Number(value);
  });
  applyCFPacking(values, attributes(array.attrs));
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

export async function openZarrRaster(href: string, options: RasterOpenOptions = {}) {
  const store = await openZarrStore(href);
  const paths = options.variables?.length ? options.variables : store.nodes?.filter(node => node.kind === 'array').map(node => node.path);
  if (!paths?.length) throw new Error('Zarr variable discovery requires consolidated metadata or STAC cube:variables');
  const arrays = new Map<string, ZarrArray>();
  const variables: NetCDFVariable[] = [];
  const coords: NdCoordinate[] = [];
  for (const name of paths) {
    const array = await store.array(name);
    const legacy = array.attrs._ARRAY_DIMENSIONS;
    const dims = array.dimensionNames ?? (Array.isArray(legacy) && legacy.every(value => typeof value === 'string') ? legacy : undefined)
      ?? (options.tropomi ? ['time', 'latitude', 'longitude'] : undefined);
    if (!dims || dims.length !== array.shape.length || dims.some(dim => typeof dim !== 'string' || !dim)) throw new Error(`${name}: Zarr dimension names are missing or invalid`);
    arrays.set(name, array);
    variables.push({ name, dims: dims.map(dim => { if (typeof dim !== 'string') throw new Error(`${name}: unnamed dimension`); return dim; }), shape: array.shape, chunks: array.chunks, nativeChunks: true, attrs: attributes(array.attrs) });
  }
  if (!options.tropomi) {
    const bounds = new Set(variables.map(variable => variable.attrs.bounds).filter((name): name is string => typeof name === 'string'));
    for (let index = variables.length - 1; index >= 0; index--) if (bounds.has(variables[index]!.name)) variables.splice(index, 1);
  }
  if (options.tropomi) {
    const dates = await store.array('date');
    if (dates.shape.length !== 2 || dates.shape[1] !== 3) throw new Error('TROPOMI date must contain [year, month, day] rows');
    const raw = await all(dates);
    const times = Float64Array.from({ length: dates.shape[0]! }, (_, index) => {
      const year = raw[index * 3]!; const month = raw[index * 3 + 1]!; const day = raw[index * 3 + 2]!;
      const time = Date.UTC(year, month - 1, day); const date = new Date(time);
      if (![year, month, day].every(Number.isInteger) || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error('Invalid TROPOMI date row');
      return time;
    });
    const duplicate = times.findIndex((time, index) => times.indexOf(time) !== index);
    const mismatched = variables.find(variable => variable.shape[0] !== times.length);
    if (duplicate >= 0 || mismatched) throw new Error(`Invalid TROPOMI Zarr time axis: ${times.length} date rows${mismatched ? ` but ${mismatched.name} has ${mismatched.shape[0]} frames` : ''}${duplicate >= 0 ? `; duplicate date ${new Date(times[duplicate]!).toISOString().slice(0, 10)} at rows ${times.indexOf(times[duplicate]!)} and ${duplicate}` : ''}. The date-to-frame mapping is ambiguous; the viewer will not drop or remap frames. Correct the source store.`);
    createTimeAxis(times);
    coords.push({ name: 'time', dim: 'time', values: times, attrs: { standard_name: 'time', units: 'milliseconds since 1970-01-01T00:00:00Z' } });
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
  const info: NetCDFInfo = { variables: variables.filter(variable => !(variable.dims.length === 1 && variable.name === variable.dims[0])), coords };
  let disposed = false;
  return {
    info,
    async readChunk(name: string, indices: readonly number[]) {
      if (disposed) throw new Error('Zarr session disposed');
      const array = arrays.get(name);
      if (!array) throw new Error(`Unknown Zarr variable: ${name}`);
      return chunk(array, indices);
    },
    dispose() { disposed = true; arrays.clear(); },
  };
}

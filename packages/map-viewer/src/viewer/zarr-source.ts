import { openZarrStore, readZarrGrid, readZarrMultiscales, readZarrRegion, zarrItemSize, type ZarrGrid, type ZarrStore } from '@observatory/data/zarr';
import {
  applyCFPacking, cfRuntimeDType, cfValueType, h5DTypeToStorageDType, normalizeCRSCode,
  parseGridMappingAttribute, resolveNetCDFGridMappings, resolveVariableCRS,
  type NdAttributes, type NdCoordinate, type NetCDFVariable,
} from '@observatory/data/ndarray';
import { createTimeAxis, decodeCFTime } from '@observatory/data/temporal';
import { MetadataRewriteSession } from '@observatory/data/metadata';
import type { NetCDFInfo, RasterOpenOptions } from './netcdf-client';
type ZarrArray = Awaited<ReturnType<ZarrStore['array']>>;

/** Channel dimensions up to this length are split into one raster variable per channel. */
const maximumChannels = 1024;
/** Multiscales levels whose axes exceed this are skipped: their generated coordinates would cost tens of megabytes. */
const maximumPyramidAxis = 1 << 18;
/**
 * Raster reads cover at least this many cells along each spatial axis. Smaller storage chunks (such as 32 × 32 inner
 * chunks of a shard) are read in windows of several, so a view needs hundreds rather than thousands of tiles and the
 * byte ranges of a window coalesce into a few requests.
 */
const minimumWindow = 256;
/**
 * Decoded size of the read windows of a shard that are worth reading together. It equals the store's default limit for
 * one merged range request, so a batch fits one request whatever its compression. Larger windows are read one by one.
 */
const batchBytes = 2 * 1024 * 1024;

/**
 * How many consecutive read windows along each axis form one batch: last axis first, within one shard, while the
 * batch decodes to at most {@link batchBytes}. `undefined` for unsharded arrays (every chunk is its own object) and for
 * windows too large to share a request.
 */
export function readGroup(array: ZarrArray, window: readonly number[], shards: readonly number[] | undefined): number[] | undefined {
  if (!shards || shards.length !== window.length) return undefined;
  // Cells that exist: a storage chunk extending past the array's edge is padding, which compresses to almost nothing.
  const bytes = (zarrItemSize(array.dtype) ?? 8) * window.reduce((size, length, axis) => size * Math.min(length, array.shape[axis]!), 1);
  let budget = Math.floor(batchBytes / bytes);
  const group = window.map(() => 1);
  for (let axis = window.length - 1; axis >= 0 && budget > 1; axis--) {
    const count = Math.min(budget, Math.max(1, Math.floor(shards[axis]! / window[axis]!)), Math.ceil(array.shape[axis]! / window[axis]!));
    group[axis] = count;
    budget = Math.floor(budget / count);
  }
  return group.some(count => count > 1) ? group : undefined;
}

/** The read window of an array: its storage chunks, widened along `spatial` axes to at least {@link minimumWindow} cells. */
function readWindow(array: ZarrArray, spatial: readonly number[]) {
  return array.chunks.map((size, axis) => spatial.includes(axis) && size < minimumWindow
    ? Math.min(size * Math.ceil(minimumWindow / size), Math.ceil(array.shape[axis]! / size) * size) : size);
}

/** Decoded bytes of the storage chunks one window read decodes: whole chunks, every channel included. */
function windowBytes(array: ZarrArray, window: readonly number[]) {
  return (zarrItemSize(array.dtype) ?? 8) * window.reduce((size, length) => size * length, 1);
}

function attributes(values: Record<string, unknown>): NdAttributes {
  return Object.fromEntries(Object.entries(values).filter((entry): entry is [string, NdAttributes[string]] => {
    const value = entry[1];
    return ['string', 'number', 'boolean'].includes(typeof value)
      || Array.isArray(value) && (value.every(item => typeof item === 'number') || value.every(item => typeof item === 'string'));
  }));
}

function isContiguousNumericView(data: unknown, shape: readonly number[], strides: readonly number[], length: number): data is ArrayLike<number> {
  if (!(ArrayBuffer.isView(data) && !(data instanceof DataView) && !(data instanceof BigInt64Array) && !(data instanceof BigUint64Array))) return false;
  const view = data as unknown as ArrayLike<number>;
  if (view.length !== length) return false;
  let expected = 1;
  for (let axis = shape.length - 1; axis >= 0; axis--) {
    if (shape[axis]! > 1 && strides[axis] !== expected) return false;
    expected *= shape[axis]!;
  }
  return true;
}

/** One channel of a variable: the position along a split dimension. */
interface Channel { axis: number; index: number }

/**
 * Decodes the window at `indices` to numbers. `window` and `indices` exclude the `channel` axis, whose single plane is
 * read. A window equal to one storage chunk is decoded directly; others are read as a region of their storage chunks.
 */
async function chunk(array: ZarrArray, indices: readonly number[], channel?: Channel, window: readonly number[] = array.chunks) {
  if (!array.is('number') && !array.is('bigint')) throw new Error('Only numeric Zarr rasters are supported');
  const axes = array.shape.map((_, axis) => axis).filter(axis => axis !== channel?.axis);
  if (window.length !== axes.length || indices.length !== axes.length || indices.some((index, position) => !Number.isSafeInteger(index) || index < 0 || index * window[position]! >= array.shape[axes[position]!]!)) throw new Error('Invalid Zarr chunk indices');
  const origin = indices.map((index, position) => index * window[position]!);
  const shape = origin.map((start, position) => Math.min(window[position]!, array.shape[axes[position]!]! - start));
  const decoded = !channel && window.every((size, axis) => size === array.chunks[axis])
    ? await array.getChunk([...indices])
    : await readZarrRegion(array, array.shape.map((_, axis) => {
      if (axis === channel?.axis) return channel.index;
      const position = axes.indexOf(axis);
      return [origin[position]!, origin[position]! + shape[position]!] as const;
    }));
  const attrs = attributes(array.attrs);
  const strides = decoded.stride;
  const length = shape.reduce((size, length) => size * length, 1);
  const values = cfValueType(decoded.data as ArrayLike<number>, attrs) === 'float32' ? new Float32Array(length) : new Float64Array(length);
  if (isContiguousNumericView(decoded.data, shape, strides, length)) {
    values.set(decoded.data);
  } else {
    for (let element = 0; element < length; element++) {
      let offset = 0;
      for (let axis = shape.length - 1, index = element; axis >= 0; axis--) {
        offset += index % shape[axis]! * strides[axis]!;
        index = Math.floor(index / shape[axis]!);
      }
      const value = decoded.data[offset];
      if (typeof value !== 'number' && typeof value !== 'bigint' && typeof value !== 'boolean') throw new Error('Only numeric Zarr rasters are supported');
      if (typeof value === 'bigint' && (value > BigInt(Number.MAX_SAFE_INTEGER) || value < BigInt(Number.MIN_SAFE_INTEGER))) throw new Error('Zarr integer exceeds exact numeric precision');
      values[element] = Number(value);
    }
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

/**
 * CF time values of a small array in milliseconds since the epoch. 64-bit integer offsets (for example nanoseconds) are
 * scaled exactly before conversion, since they exceed double precision.
 */
async function cfTimes(array: ZarrArray, units: string, calendar: string): Promise<Float64Array> {
  const match = /^\s*(nanoseconds?|microseconds?)\s+since\s+(.+)$/i.exec(units);
  if (!match || array.dtype !== 'int64' && array.dtype !== 'uint64') return decodeCFTime(await all(array), units, calendar);
  const divisor = /^nano/i.test(match[1]!) ? 1_000_000n : 1_000n;
  const values = new Float64Array(array.shape.reduce((size, length) => size * length, 1));
  const counts = array.shape.map((size, axis) => Math.ceil(size / array.chunks[axis]!));
  for (let index = 0; index < counts.reduce((size, count) => size * count, 1); index++) {
    let remainder = index;
    const indices = counts.map(() => 0);
    for (let axis = counts.length - 1; axis >= 0; axis--) { indices[axis] = remainder % counts[axis]!; remainder = Math.floor(remainder / counts[axis]!); }
    const decoded = await array.getChunk(indices);
    const origin = indices.map((value, axis) => value * array.chunks[axis]!);
    const shape = origin.map((start, axis) => Math.min(array.chunks[axis]!, array.shape[axis]! - start));
    for (let element = 0; element < shape.reduce((size, length) => size * length, 1); element++) {
      let source = 0; let target = 0; let stride = 1;
      for (let axis = shape.length - 1, rest = element; axis >= 0; axis--) {
        const position = rest % shape[axis]!;
        source += position * decoded.stride[axis]!; target += (origin[axis]! + position) * stride;
        stride *= array.shape[axis]!; rest = Math.floor(rest / shape[axis]!);
      }
      values[target] = Number(BigInt((decoded.data as ArrayLike<bigint>)[source]!) / divisor);
    }
  }
  return decodeCFTime(values, `milliseconds since ${match[2]}`, calendar);
}

async function optionalArray(store: ZarrStore, path: string): Promise<ZarrArray | undefined> {
  try { return await store.array(path); } catch { return undefined; }
}

/** Generated cell centres of a `spatial:` grid; projected axes carry `axis: X/Y`, geographic ones CF longitude/latitude. */
function gridCoordinates(grid: ZarrGrid, geographic: boolean): NdCoordinate[] {
  const [a, b, c, d, e, f] = grid.transform;
  if (b || d) throw new Error('Rotated or sheared spatial:transform grids are not supported');
  const offset = grid.registration === 'pixel' ? 0.5 : 0;
  const [yDim, xDim] = grid.dimensions;
  return [
    { name: yDim, dim: yDim, values: Float64Array.from({ length: grid.shape[0] }, (_, index) => f + (index + offset) * e),
      attrs: geographic ? { standard_name: 'latitude', units: 'degrees_north' } : { axis: 'Y' } },
    { name: xDim, dim: xDim, values: Float64Array.from({ length: grid.shape[1] }, (_, index) => c + (index + offset) * a),
      attrs: geographic ? { standard_name: 'longitude', units: 'degrees_east' } : { axis: 'X' } },
  ];
}

function gridProjection(grid: ZarrGrid): string {
  if (!grid.crs) {
    if (/^lat/i.test(grid.dimensions[0]) && /^lon/i.test(grid.dimensions[1])) return 'EPSG:4326';
    throw new Error('Zarr spatial:transform lacks proj:code; the coordinate reference system is unknown');
  }
  const normalized = normalizeCRSCode(grid.crs);
  if (!normalized) throw new Error(`Unsupported Zarr proj:code ${grid.crs}`);
  return normalized;
}

function isGeographicZarrGrid(grid: ZarrGrid, projection: string): boolean {
  return projection === 'EPSG:4326' || projection === 'EPSG:4258';
}

const isSpatialCoordinate = (coord: NdCoordinate) => coord.attrs.axis === 'X' || coord.attrs.axis === 'Y'
  || coord.attrs.standard_name === 'projection_x_coordinate' || coord.attrs.standard_name === 'projection_y_coordinate'
  || coord.attrs.standard_name === 'latitude' || coord.attrs.standard_name === 'longitude' || /^degrees?_(?:e|n)/i.test(String(coord.attrs.units));
const isTimeCoordinate = (coord: NdCoordinate) => coord.attrs.axis === 'T' || coord.attrs.standard_name === 'time' || / since /i.test(String(coord.attrs.units));

const channelName = (name: string, dim: string, index: number) => `${name}[${dim}=${index}]`;
function parseChannelName(name: string): { parent: string; dim: string; index: number } | undefined {
  const match = /^(.*)\[([^\]=]+)=(\d+)\]$/.exec(name);
  return match ? { parent: match[1]!, dim: match[2]!, index: Number(match[3]) } : undefined;
}

/** Names the arrays of a variable at each pyramid level, and the channel it selects. */
interface Layout { paths: string[]; channel?: Channel }

/**
 * Opens a Zarr v3 group as a raster source. Georeferencing comes from the zarr-conventions `spatial:` and `proj:`
 * attributes when present (generated cell centres, any EPSG projection, `multiscales` pyramids as overviews), otherwise
 * from 1-D coordinate arrays. Variables with one extra dimension besides space and time (bands, embedding dimensions) are
 * offered per channel as `name[dim=index]`. A time dimension without CF units is read from CF bounds (`time_bnds`) or,
 * for integer years, as calendar years, each reported as a session metadata fix.
 */
export async function openZarrRaster(href: string, options: RasterOpenOptions = {}, cachedInfo?: NetCDFInfo) {
  if (cachedInfo) return reopen(href, cachedInfo);
  // Like GeoTIFF sessions, a failed open or a disposed session aborts its outstanding metadata, coordinate and chunk reads.
  const controller = new AbortController();
  try { return await openZarrSession(href, options, controller); }
  catch (error) { controller.abort(); throw error; }
}

async function openZarrSession(href: string, options: RasterOpenOptions, controller: AbortController) {
  const store = await openZarrStore(href, { signal: controller.signal });
  const rewriteSession = new MetadataRewriteSession(href, 'Zarr');
  const rewrites = rewriteSession.rewrites;
  const rewrite = options.zarrRewrite;
  const multiscales = store.attributes.multiscales && typeof store.attributes.multiscales === 'object' ? await readZarrMultiscales(store) : undefined;
  const levels = multiscales?.levels.filter(level => Math.max(...level.shape) <= maximumPyramidAxis).reverse() ?? [];
  if (multiscales && !levels.length) levels.push(multiscales.levels[0]!);
  const prefix = levels[0] ? `${levels[0].path}/` : '';
  const knownNodes = new Set(store.nodes?.filter(node => node.kind === 'array' && (!prefix || node.path.startsWith(prefix)) && !node.path.slice(prefix.length).includes('/')).map(node => node.path.slice(prefix.length)) ?? []);
  const names = [...(options.variables?.length ? options.variables : knownNodes)];
  if (!names.length) throw new Error('Zarr variable discovery requires consolidated metadata or STAC cube:variables');
  const opened: ZarrArray[] = [];
  for (let offset = 0; offset < names.length; offset += 4) opened.push(...await Promise.all(names.slice(offset, offset + 4).map(name => store.array(`${prefix}${name}`))));
  // Include embedded companion uncertainty or CF grid_mapping arrays when present in the store.
  const gridMappingCandidates = new Set<string>();
  for (const array of opened) {
    for (const ref of parseGridMappingAttribute(array.attrs.grid_mapping)) gridMappingCandidates.add(ref);
  }
  if (knownNodes.size) {
    const extraNames: string[] = [];
    for (const array of opened) {
      for (const key of ['uncertainty_variables', 'unc_comps', 'ancillary_variables']) {
        const raw = array.attrs[key];
        const refs = typeof raw === 'string' ? raw.trim().split(/\s+/).filter(Boolean)
          : Array.isArray(raw) ? raw.filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean) : [];
        for (const ref of refs) if (knownNodes.has(ref) && !names.includes(ref) && !extraNames.includes(ref)) extraNames.push(ref);
      }
    }
    for (const ref of gridMappingCandidates) {
      if (knownNodes.has(ref) && !names.includes(ref) && !extraNames.includes(ref)) extraNames.push(ref);
    }
    for (let offset = 0; offset < extraNames.length; offset += 4) {
      const batch = extraNames.slice(offset, offset + 4);
      opened.push(...await Promise.all(batch.map(name => store.array(`${prefix}${name}`))));
      names.push(...batch);
    }
  } else if (gridMappingCandidates.size) {
    for (const ref of gridMappingCandidates) {
      if (names.includes(ref)) continue;
      const gm = await optionalArray(store, `${prefix}${ref}`);
      if (gm) { opened.push(gm); names.push(ref); }
    }
  }
  const arrays = new Map<string, ZarrArray>();
  const allArrayAttrs = new Map<string, NdAttributes>();
  let variables: NetCDFVariable[] = [];
  for (const [index, name] of names.entries()) {
    const array = opened[index]!;
    const varAttrs = attributes(array.attrs);
    allArrayAttrs.set(name, varAttrs);
    // 0-D CF grid_mapping dummy arrays carry CRS attributes only and are not raster data variables.
    if (array.shape.length === 0 && (gridMappingCandidates.has(name) || typeof varAttrs.grid_mapping_name === 'string')) continue;
    const legacy = array.attrs._ARRAY_DIMENSIONS;
    const dims = array.dimensionNames ?? (Array.isArray(legacy) && legacy.every(value => typeof value === 'string') ? legacy : undefined)
      ?? rewrite?.dimensions ?? options.defaultDimensions;
    if (!dims || dims.length !== array.shape.length || dims.some(dim => typeof dim !== 'string' || !dim)) throw new Error(`${name}: Zarr dimension names are missing or invalid`);
    const storageDtype = h5DTypeToStorageDType(array.dtype);
    const dtype = cfRuntimeDType(storageDtype, varAttrs);
    arrays.set(name, array);
    variables.push({
      name,
      dims: dims.map(dim => { if (typeof dim !== 'string') throw new Error(`${name}: unnamed dimension`); return dim; }),
      shape: array.shape,
      chunks: array.chunks,
      nativeChunks: true,
      dtype,
      ...(storageDtype ? { storageDtype } : {}),
      attrs: varAttrs,
    });
  }
  if (rewrite) {
    for (const attributes of [store.attributes, ...opened.map(array => array.attrs)]) {
      if (attributes['spatial:transform_type'] !== undefined && attributes['spatial:transform_type'] !== 'affine') throw new Error('Native spatial:transform_type conflicts with the verified Zarr metadata rewrite');
      for (const [key, value] of Object.entries(rewrite.attributes ?? {})) {
        if (key !== 'zarr_conventions' && attributes[key] !== undefined && JSON.stringify(attributes[key]) !== JSON.stringify(value)) throw new Error(`Native ${key} conflicts with the verified Zarr metadata rewrite; update the rewrite`);
      }
    }
    for (const variable of variables) {
      const shape = rewrite.attributes?.['spatial:shape'];
      if ((rewrite.dimensions && JSON.stringify(variable.dims) !== JSON.stringify(rewrite.dimensions))
        || (shape !== undefined && JSON.stringify(variable.shape.slice(-2)) !== JSON.stringify(shape))) throw new Error(`${variable.name}: native Zarr shape/dimensions disagree with the verified Zarr metadata rewrite`);
    }
  }
  if (!options.dateRows) {
    const bounds = new Set(variables.map(variable => variable.attrs.bounds).filter((name): name is string => typeof name === 'string'));
    variables = variables.filter(variable => !bounds.has(variable.name));
  }
  let groupAttributes = store.attributes;
  if (rewrite) {
    const before = { attributes: store.attributes, arrays: Object.fromEntries(names.map((name, index) => [name, { dimension_names: opened[index]!.dimensionNames }])) };
    const metadata = rewriteSession.apply({ asset: 'zarr.json', reason: rewrite.reason },
      before, draft => ({ attributes: { ...draft.attributes, ...rewrite.attributes },
        arrays: Object.fromEntries(names.map(name => [name, { dimension_names: rewrite.dimensions ?? draft.arrays[name]?.dimension_names }])) }));
    groupAttributes = metadata.attributes;
  }
  const coords: NdCoordinate[] = [];
  const registration = multiscales?.registration ?? (groupAttributes['spatial:registration'] === 'node' ? 'node' : 'pixel');
  const grids: ZarrGrid[] = levels.length
    ? levels.map(level => ({ crs: multiscales!.crs, dimensions: multiscales!.dimensions, transform: level.transform, shape: level.shape, registration }))
    : [readZarrGrid(groupAttributes)].filter((grid): grid is ZarrGrid => !!grid);
  const gridProj = grids[0] ? gridProjection(grids[0]) : undefined;
  if (options.dateRows) {
    const dates = await store.array(options.dateRows);
    if (dates.shape.length !== 2 || dates.shape[1] !== 3) throw new Error(`${options.dateRows} must contain [year, month, day] rows`);
    const mismatched = variables.find(variable => variable.shape[0] !== dates.shape[0]);
    if (mismatched) throw new Error(`Invalid Zarr time axis: ${dates.shape[0]} date rows but ${mismatched.name} has ${mismatched.shape[0]} frames. The date-to-frame mapping is ambiguous; correct the source store.`);
    const raw = await all(dates);
    const times = Float64Array.from({ length: dates.shape[0]! }, (_, index) => {
      const year = raw[index * 3]!; const month = raw[index * 3 + 1]!; const day = raw[index * 3 + 2]!;
      const time = Date.UTC(year, month - 1, day); const date = new Date(time);
      if (![year, month, day].every(Number.isInteger) || date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) throw new Error('Invalid [year, month, day] date row');
      return time;
    });
    const duplicate = times.findIndex((time, index) => times.indexOf(time) !== index);
    if (duplicate >= 0) throw new Error(`Invalid Zarr time axis: ${times.length} date rows; duplicate date ${new Date(times[duplicate]!).toISOString().slice(0, 10)} at rows ${times.indexOf(times[duplicate]!)} and ${duplicate}. The date-to-frame mapping is ambiguous; the viewer will not drop or remap frames. Correct the source store.`);
    createTimeAxis(times);
    coords.push({ name: 'time', dim: 'time', values: times, attrs: { standard_name: 'time', units: 'milliseconds since 1970-01-01T00:00:00Z' } });
  }
  if (grids[0] && gridProj) coords.push(...gridCoordinates(grids[0], isGeographicZarrGrid(grids[0], gridProj)));
  else if (options.meshCoordinates) {
    for (const [name, axis, units] of [['latitude', 1, 'degrees_north'], ['longitude', 2, 'degrees_east']] as const) {
      const array = await store.array(name);
      if (array.shape.length !== 3 || array.shape[0] !== 1) throw new Error(`${name} must be a singleton-time coordinate mesh`);
      const values = new Float64Array(array.shape[axis]!).fill(NaN);
      await eachChunk(array, part => {
        for (let row = 0; row < part.shape[1]!; row++) for (let col = 0; col < part.shape[2]!; col++) {
          const index = axis === 1 ? part.origin[1]! + row : part.origin[2]! + col;
          const value = part.values[row * part.shape[2]! + col]!;
          if (!Number.isFinite(value)) throw new Error(`Invalid ${name} coordinate`);
          if (Number.isFinite(values[index]) && Math.abs(values[index]! - value) > Math.max(1, Math.abs(value)) * 2 ** -22) throw new Error(`${name} is not rectilinear`);
          values[index] = value;
        }
      });
      coords.push({ name, dim: name, values, attrs: { standard_name: name, units } });
    }
  }
  for (const dim of new Set(variables.flatMap(variable => [...variable.dims]))) {
    if (coords.some(coord => coord.dim === dim)) continue;
    const length = variables.find(variable => variable.dims.includes(dim))!.shape[variables.find(variable => variable.dims.includes(dim))!.dims.indexOf(dim)]!;
    const array = await (grids[0] || options.meshCoordinates ? optionalArray(store, `${prefix}${dim}`) : store.array(`${prefix}${dim}`));
    if (!array) { coords.push({ name: dim, dim, values: Float64Array.from({ length }, (_, index) => index), attrs: {} }); continue; }
    if (array.shape.length !== 1) throw new Error(`${dim}: only one-dimensional Zarr coordinates are supported`);
    const attrs = attributes(array.attrs);
    const coordinate: NdCoordinate = { name: dim, dim, values: await all(array), attrs };
    if (typeof attrs.bounds === 'string' && / since /i.test(String(attrs.units))) {
      const bounds = await store.array(`${prefix}${attrs.bounds}`);
      if (bounds.shape.length !== 2 || bounds.shape[0] !== coordinate.values.length || bounds.shape[1] !== 2) throw new Error(`${dim}: Zarr time bounds must have shape (time, 2)`);
      const decoded = await cfTimes(bounds, String(bounds.attrs.units ?? attrs.units), String(bounds.attrs.calendar ?? attrs.calendar ?? 'standard'));
      coords.push({ ...coordinate, cellBounds: { start: decoded.filter((_, index) => index % 2 === 0), end: decoded.filter((_, index) => index % 2 === 1) } });
    } else if (attrs.units === undefined && attrs.standard_name === undefined && /^(?:time|years?)$/i.test(dim)) {
      coords.push(await unitlessTime(store, prefix, dim, coordinate, rewriteSession));
    } else coords.push(coordinate);
  }
  for (const variable of variables) for (let axis = 0; axis < variable.dims.length; axis++) {
    if (coords.find(coord => coord.dim === variable.dims[axis])?.values.length !== variable.shape[axis]) throw new Error(`${variable.name}: coordinate length disagrees with Zarr shape`);
  }
  const coordMap = new Map(coords.map(coord => [coord.dim, coord]));
  const cfMappings = !gridProj
    ? resolveNetCDFGridMappings(allArrayAttrs, coordMap, attributes(groupAttributes))
    : undefined;
  const projection = gridProj ?? cfMappings?.primary?.crs
    ?? (coords.some(c => c.attrs.standard_name === 'longitude' || /^degrees?_e(?:ast)?$/i.test(String(c.attrs.units)))
      && coords.some(c => c.attrs.standard_name === 'latitude' || /^degrees?_n(?:orth)?$/i.test(String(c.attrs.units)))
      ? 'EPSG:4326' : undefined);
  const proj4Defs = cfMappings && Object.keys(cfMappings.proj4Defs).length ? cfMappings.proj4Defs : undefined;
  const spatialAxes = (dims: readonly string[]) => dims.flatMap((dim, axis) => isSpatialCoordinate(coords.find(coord => coord.dim === dim)!) ? [axis] : []);
  const windowed = (variable: NetCDFVariable, array: ZarrArray, shards: readonly number[] | undefined): NetCDFVariable => {
    const window = readWindow(array, spatialAxes(variable.dims));
    const group = readGroup(array, window, shards);
    const varCrs = gridProj ?? (cfMappings ? resolveVariableCRS(variable.attrs, variable.dims, coordMap, cfMappings)?.crs : undefined) ?? projection;
    return {
      ...variable,
      ...(varCrs ? { crs: varCrs } : {}),
      shape: array.shape,
      chunks: window,
      readBytes: windowBytes(array, window),
      ...(group ? { readGroup: group } : {}),
      ...(shards ? { shards } : {}),
    };
  };
  const shardShapes = new Map(await Promise.all(names.map(async name => [name, await store.shards(`${prefix}${name}`)] as const)));
  variables = variables.map(variable => arrays.has(variable.name) ? windowed(variable, arrays.get(variable.name)!, shardShapes.get(variable.name)) : variable);
  const layouts = new Map<string, Layout>();
  const base = levels[0]?.path;
  for (const variable of variables) layouts.set(variable.name, { paths: levels.length ? levels.map(level => `${level.path}/${variable.name}`) : [variable.name] });
  variables = variables.filter(variable => !(variable.dims.length === 1 && variable.name === variable.dims[0])).flatMap(variable => {
    const extra = variable.dims.map((dim, axis) => ({ dim, axis })).filter(({ dim }) => {
      const coord = coords.find(candidate => candidate.dim === dim)!;
      return !isSpatialCoordinate(coord) && !isTimeCoordinate(coord);
    });
    const channel = extra.length === 1 ? extra[0]! : undefined;
    const length = channel ? variable.shape[channel.axis]! : 0;
    const spatial = variable.dims.filter(dim => isSpatialCoordinate(coords.find(coord => coord.dim === dim)!)).length === 2;
    if (!channel || !spatial || length < 2 || length > maximumChannels) return [variable];
    const coordinate = coords.find(coord => coord.dim === channel.dim)!;
    const parent = layouts.get(variable.name)!;
    return Array.from({ length }, (_, index) => {
      const name = channelName(variable.name, channel.dim, index);
      layouts.set(name, { paths: parent.paths, channel: { axis: channel.axis, index } });
      const label = coordinate.values[index] === index ? `${channel.dim} ${index}` : `${channel.dim} ${index} (${coordinate.values[index]})`;
      return { ...variable, name, dims: variable.dims.filter((_, axis) => axis !== channel.axis), shape: variable.shape.filter((_, axis) => axis !== channel.axis),
        chunks: variable.chunks.filter((_, axis) => axis !== channel.axis),
        ...(variable.readGroup ? { readGroup: variable.readGroup.filter((_, axis) => axis !== channel.axis) } : {}),
        ...(variable.shards ? { shards: variable.shards.filter((_, axis) => axis !== channel.axis) } : {}),
        attrs: { ...variable.attrs, long_name: `${typeof variable.attrs.long_name === 'string' ? variable.attrs.long_name : variable.name}, ${label}` } };
    });
  });
  const levelArrays = new Map<string, Promise<ZarrArray>>();
  const arrayAt = (path: string) => {
    if (base && path.startsWith(`${base}/`) && arrays.has(path.slice(base.length + 1))) return Promise.resolve(arrays.get(path.slice(base.length + 1))!);
    if (!base && arrays.has(path)) return Promise.resolve(arrays.get(path)!);
    let pending = levelArrays.get(path);
    if (!pending) levelArrays.set(path, pending = store.array(path).catch(error => { levelArrays.delete(path); throw error; }));
    return pending;
  };
  const overviews: NetCDFInfo[] = [];
  for (const [level, grid] of grids.entries()) {
    if (!level) continue;
    const levelEntry = levels[level];
    const levelCoords = [...coords.filter(coord => !grid.dimensions.includes(coord.dim)), ...gridCoordinates(grid, isGeographicZarrGrid(grid, projection ?? 'EPSG:4326'))];
    const levelVariables = await Promise.all(variables.map(async variable => {
      const layout = layouts.get(variable.name)!;
      const array = await arrayAt(layout.paths[level]!);
      const keep = (_: unknown, axis: number) => axis !== layout.channel?.axis;
      const parentDims = [...variable.dims];
      if (layout.channel) parentDims.splice(layout.channel.axis, 0, array.dimensionNames?.[layout.channel.axis] ?? '');
      const window = readWindow(array, spatialAxes(parentDims));
      const levelShards = await store.shards(layout.paths[level]!);
      const group = readGroup(array, window, levelShards);
      const levelStorageDtype = h5DTypeToStorageDType(array.dtype);
      const rawLevelAttrs = attributes(array.attrs);
      const levelDtype = cfRuntimeDType(levelStorageDtype, rawLevelAttrs);
      const levelAttrs = layout.channel && typeof variable.attrs.long_name === 'string'
        ? { ...variable.attrs, ...rawLevelAttrs, long_name: variable.attrs.long_name }
        : { ...variable.attrs, ...rawLevelAttrs };
      const { readGroup: _base, shards: _baseShards, storageDtype: _baseStorage, ...rest } = variable;
      return {
        ...rest,
        dtype: levelDtype,
        ...(levelStorageDtype ? { storageDtype: levelStorageDtype } : {}),
        attrs: levelAttrs,
        shape: array.shape.filter(keep),
        chunks: window.filter(keep),
        readBytes: windowBytes(array, window),
        ...(group ? { readGroup: group.filter(keep) } : {}),
        ...(levelShards ? { shards: levelShards.filter(keep) } : {}),
      };
    }));
    overviews.push({
      variables: levelVariables,
      coords: levelCoords,
      ...(projection ? { projection } : {}),
      ...(proj4Defs ? { proj4Defs } : {}),
      gridStep: [grid.transform[0], grid.transform[4]],
      ...(levelEntry?.path ? { levelId: levelEntry.path } : {}),
      ...(levelEntry?.scale ? { scale: levelEntry.scale } : {}),
      ...(levelEntry?.resamplingMethod ? { resamplingMethod: levelEntry.resamplingMethod } : {}),
    });
  }
  const baseLevelEntry = levels[0];
  const info: NetCDFInfo = {
    variables,
    coords,
    ...(projection ? { projection } : {}),
    ...(proj4Defs ? { proj4Defs } : {}),
    ...(grids[0] ? { gridStep: [grids[0].transform[0], grids[0].transform[4]] as const } : {}),
    ...(baseLevelEntry?.path ? { levelId: baseLevelEntry.path } : {}),
    ...(baseLevelEntry?.scale ? { scale: baseLevelEntry.scale } : {}),
    ...(baseLevelEntry?.resamplingMethod ? { resamplingMethod: baseLevelEntry.resamplingMethod } : {}),
    ...(overviews.length ? { overviews } : {}),
    ...(rewrites.length ? { rewrites } : {}),
  };
  return raster(info, async (name, level) => {
    const layout = layouts.get(name);
    if (!layout) throw new Error(`Unknown Zarr variable: ${name}`);
    const path = layout.paths[level];
    if (!path) throw new Error(`Unknown Zarr overview level ${level} of ${name}`);
    return { array: await arrayAt(path), channel: layout.channel };
  }, () => { controller.abort(); arrays.clear(); levelArrays.clear(); });
}

/**
 * Coordinates of a time dimension without CF units, as a reported metadata fix: start times and cells from a CF bounds
 * array (`<dim>_bnds`, `<dim>_bounds`), or calendar years from increasing integer values.
 */
async function unitlessTime(store: ZarrStore, prefix: string, dim: string, coordinate: NdCoordinate, session: MetadataRewriteSession): Promise<NdCoordinate> {
  const attrs = { standard_name: 'time', units: 'milliseconds since 1970-01-01T00:00:00Z' };
  for (const name of [`${dim}_bnds`, `${dim}_bounds`]) {
    const bounds = await optionalArray(store, `${prefix}${name}`);
    const units = bounds?.attrs.units;
    if (!bounds || typeof units !== 'string' || !/ since /i.test(units) || bounds.shape.length !== 2 || bounds.shape[0] !== coordinate.values.length || bounds.shape[1] !== 2) continue;
    const decoded = await cfTimes(bounds, units, String(bounds.attrs.calendar ?? 'standard'));
    const start = decoded.filter((_, index) => index % 2 === 0), end = decoded.filter((_, index) => index % 2 === 1);
    session.apply({ asset: `${dim}/zarr.json`, reason: `The ${dim} coordinate has no CF units and no bounds attribute, but the companion array ${name} holds CF time bounds (${units}). Frame times are the bound starts and cells span the bounds; the coordinate's own values (${Array.from(coordinate.values.slice(0, 3)).join(', ')}${coordinate.values.length > 3 ? ', ...' : ''}) are not used.` },
      { attributes: coordinate.attrs }, () => ({ attributes: { ...coordinate.attrs, bounds: name, units: String(units) } }));
    return { ...coordinate, values: start, attrs, cellBounds: { start, end } };
  }
  const years = Array.from(coordinate.values);
  if (years.length && years.every((year, index) => Number.isInteger(year) && year >= 1 && year <= 9999 && (!index || year > years[index - 1]!))) {
    const start = Float64Array.from(years, year => Date.UTC(year, 0, 1)), end = Float64Array.from(years, year => Date.UTC(year + 1, 0, 1));
    session.apply({ asset: `${dim}/zarr.json`, reason: `The ${dim} coordinate has no CF units; its increasing integer values (${years[0]}–${years.at(-1)}) are read as calendar years, each frame covering its whole year in UTC.` },
      { attributes: coordinate.attrs }, () => ({ attributes: { ...coordinate.attrs, units: 'calendar years (session interpretation)' } }));
    return { ...coordinate, values: start, attrs, cellBounds: { start, end } };
  }
  return coordinate;
}

/** A session from cached (rewritten) metadata: arrays reopen by layout without reading coordinates again. */
function reopen(href: string, info: NetCDFInfo) {
  const controller = new AbortController();
  let pending: Promise<ZarrStore> | undefined;
  let levels: Promise<string[]> | undefined;
  const store = () => pending ??= openZarrStore(href, { signal: controller.signal }).catch(error => { pending = undefined; throw error; });
  return raster(info, async (name, level) => {
    const variable = (level ? info.overviews?.[level - 1] : info)?.variables.find(variable => variable.name === name);
    if (!variable) throw new Error(`Unknown Zarr variable: ${name}`);
    const opened = await store();
    levels ??= opened.attributes.multiscales ? readZarrMultiscales(opened).then(pyramid => {
      const filtered = pyramid.levels.filter(entry => Math.max(...entry.shape) <= maximumPyramidAxis).reverse();
      if (!filtered.length && pyramid.levels.length) filtered.push(pyramid.levels[0]!);
      return filtered.map(entry => entry.path);
    }) : Promise.resolve([]);
    const paths = await levels;
    const channel = parseChannelName(name);
    const arrayName = channel?.parent ?? name;
    const array = await opened.array(paths.length ? `${paths[level] ?? paths[0]}/${arrayName}` : arrayName);
    const dims = array.dimensionNames;
    const axis = channel ? (dims?.indexOf(channel.dim) ?? -1) : -1;
    if (channel && axis < 0) throw new Error(`${name}: Zarr layout changed since inspection; reload the source`);
    const keep = (_: unknown, index: number) => index !== axis;
    const parentDims = [...variable.dims];
    if (channel) parentDims.splice(axis, 0, channel.dim);
    const spatial = parentDims.flatMap((dim, index) => { const coord = info.coords.find(candidate => candidate.dim === dim); return coord && isSpatialCoordinate(coord) ? [index] : []; });
    if (JSON.stringify(array.shape.filter(keep)) !== JSON.stringify(variable.shape) || JSON.stringify(readWindow(array, spatial).filter(keep)) !== JSON.stringify(variable.chunks)) throw new Error(`${name}: Zarr layout changed since inspection; reload the source`);
    return { array, channel: channel ? { axis, index: channel.index } : undefined };
  }, () => controller.abort());
}

function raster(info: NetCDFInfo, source: (name: string, level: number) => Promise<{ array: ZarrArray; channel?: Channel }>, release = () => {}) {
  let disposed = false;
  return {
    info,
    async readChunk(name: string, indices: readonly number[], level = 0) {
      if (disposed) throw new Error('Zarr session disposed');
      if (!info.variables.some(variable => variable.name === name)) throw new Error(`Unknown Zarr variable: ${name}`);
      const variable = (level ? info.overviews?.[level - 1] : info)?.variables.find(variable => variable.name === name);
      if (!variable) throw new Error(`Unknown Zarr overview level ${level} of ${name}`);
      const { array, channel } = await source(name, level);
      if (disposed) throw new Error('Zarr session disposed');
      return chunk(array, indices, channel, variable.chunks);
    },
    dispose() { disposed = true; release(); },
  };
}

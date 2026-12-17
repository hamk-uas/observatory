import '../dispose-polyfill.js';
import { decodeAttributes } from 'stac-schema-explorer/readers';
import type { NdAttributes, NdAttributeValue, NdCoordinate, NdDataArray, NdDataset, NdDType, NdTypedArray } from './types.js';
import { createDataArray, createDataset } from './data-array.js';
import { createTimeAxis, decodeCFTime, readVariableTemporalMetadata } from '../temporal.js';
import {
    cfRuntimeDType, h5DTypeToStorageDType, parseCFGridMapping, parseGridMappingAttribute,
    type ResolvedCRS, type StorageDType,
} from '../crs.js';

/** Attribute shape as exposed by h5wasm: an empty attribute (HDF5 null dataspace) has `value` and `shape` `null`. */
export interface H5Attribute {
    value: unknown;
    shape: number[] | null;
    dtype: string;
    /** HDF5 type class (`type`: 3 string, …). */
    metadata?: { type?: number };
}

/** Subset of the h5wasm `Dataset` surface used here. */
export interface H5Dataset {
    shape: number[];
    dtype: string;
    attrs: Record<string, H5Attribute>;
    value: unknown;
    /** HDF5 type class (`type`: 0 integer, 1 float, 3 string, …), element size, signedness, chunking and maximum shape. */
    metadata?: { chunks: number[] | null; type?: number; size?: number; signed?: boolean; vlen?: boolean; maxshape?: (number | null)[] | null };
    filters?: { id: number; name: string; cd_values: number[] }[];
    slice(ranges: number[][]): unknown;
    get_attached_scales?(axis: number): string[];
}

/** Subset of the h5wasm `Group` (and `File`) surface used here. */
export interface H5Group {
    attrs: Record<string, H5Attribute>;
    keys(): string[];
    get(path: string): unknown;
}

/** Subset of the h5wasm `File` surface used here. */
export interface H5File extends H5Group {
    close(): void;
}

/** Subset of the h5wasm module surface used here; lets tests inject `h5wasm/node`. */
export interface H5Module {
    ready: Promise<{ FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void;
        createLazyFile?(parent: string, name: string, url: string, read: boolean, write: boolean): { contents: unknown; stream_ops?: Record<string, unknown> } } }>;
    File: new (path: string, mode: 'r') => H5File;
    Dataset: abstract new (...args: never[]) => object;
    Group?: abstract new (...args: never[]) => object;
}

export interface LoadNetCDFOptions {
    signal?: AbortSignal;
    /** Worker-only HTTP range access. Requires Content-Length and byte-range responses, never falls back to a full download. */
    rangeRequests?: boolean;
    /** Restrict decoding to these variables (coordinates are always decoded). */
    variables?: readonly string[];
    /** Fetch implementation used when `source` is a URL. */
    fetch?: typeof fetch;
    /** h5wasm module; defaults to the bundled browser build. */
    h5?: H5Module;
    /** Directory inside the h5wasm filesystem for the scratch copy of the file. */
    scratchDir?: string;
}

const DIMENSION_PLACEHOLDER = 'This is a netCDF dimension but not a netCDF variable.';

let defaultH5: Promise<H5Module> | undefined;
let scratchCounter = 0;

function loadDefaultH5(): Promise<H5Module> {
    defaultH5 ??= import('h5wasm').then(module => module.default as unknown as H5Module);
    return defaultH5;
}

/**
 * Decodes a NetCDF4 (HDF5) file fully into memory.
 *
 * `source` is either the file bytes or a URL to fetch. Every variable is materialised as a
 * backend array with CF `_FillValue`/`missing_value` mapped to NaN and `scale_factor`/`add_offset`
 * applied. Dimension names come from the NetCDF4 dimension-scale metadata.
 */
export async function loadNetCDF(source: ArrayBuffer | Uint8Array | string, options: LoadNetCDFOptions = {}): Promise<NdDataset> {
    const bytes = await decodeNetCDFBytes(typeof source === 'string' ? await fetchBytes(source, options.fetch ?? fetch, options.signal) : toUint8Array(source));
    if (isClassicNetCDF(bytes)) {
        const session = await openNetCDF(bytes, options);
        const variables = [];
        try {
            for (const variable of session.variables.values()) {
                const { readClassicArray } = await import('./netcdf-classic.js');
                variables.push(await readClassicArray(bytes, variable.name, session.coords));
            }
            return createDataset({ variables, attrs: session.attrs });
        } catch (error) { variables.forEach(variable => variable.dispose()); throw error; }
        finally { session.dispose(); }
    }
    const h5 = options.h5 ?? await loadDefaultH5();
    const { FS } = await h5.ready;
    const scratchPath = `${(options.scratchDir ?? '').replace(/\/$/, '')}/observatory-${Date.now()}-${scratchCounter++}.nc`;
    FS.writeFile(scratchPath, bytes);
    let file: H5File | undefined;
    try {
        file = new h5.File(scratchPath, 'r');
        return await decodeFile(file, h5, options.variables);
    } finally {
        file?.close();
        try { FS.unlink(scratchPath); } catch { /* scratch file already gone */ }
    }
}

async function fetchBytes(url: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<Uint8Array> {
    let response: Response;
    try { response = await fetchImpl(url, { signal }); }
    catch (cause) {
        if (!(cause instanceof TypeError) || signal?.aborted) throw cause;
        throw new Error(`Failed to fetch NetCDF asset ${url}. Check network access and the server's CORS Access-Control-Allow-Origin policy.`, { cause });
    }
    if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
    return new Uint8Array(await response.arrayBuffer());
}

function toUint8Array(source: ArrayBuffer | Uint8Array): Uint8Array {
    return source instanceof Uint8Array ? source : new Uint8Array(source);
}

const isClassicNetCDF = (bytes: Uint8Array) => bytes[0] === 67 && bytes[1] === 68 && bytes[2] === 70;

async function decodeNetCDFBytes(bytes: Uint8Array): Promise<Uint8Array> {
    if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('gzip'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** A netCDF dimension: its name, length and netCDF-4 dimension id. */
interface DimensionInfo {
    name: string;
    length: number;
    dimid?: number;
    coordinate?: NdCoordinate;
}

async function decodeFile(file: H5File, h5: H5Module, only?: readonly string[]): Promise<NdDataset> {
    const datasets = new Map<string, H5Dataset>();
    for (const key of file.keys()) {
        const node = file.get(key);
        if (node instanceof h5.Dataset) datasets.set(key, node as unknown as H5Dataset);
    }

    const dimensions: DimensionInfo[] = [];
    for (const [name, dataset] of datasets) {
        const attrs = decodeAttributes(dataset.attrs);
        if (attrs.CLASS !== 'DIMENSION_SCALE') continue;
        const dimid = typeof attrs._Netcdf4Dimid === 'number' ? attrs._Netcdf4Dimid : undefined;
        const isPlaceholder = typeof attrs.NAME === 'string' && attrs.NAME.startsWith(DIMENSION_PLACEHOLDER);
        const info: DimensionInfo = { name, length: dataset.shape[0] ?? 0, dimid };
        if (!isPlaceholder && dataset.shape.length === 1 && isNumericDtype(dataset.dtype)) {
            const values = Float64Array.from(numericValues(dataset));
            applyCFPacking(values, attrs);
            info.coordinate = { name, dim: name, values, attrs: publicAttributes(attrs) };
        }
        dimensions.push(info);
    }

    const coords = new Map<string, NdCoordinate>();
    for (const dim of dimensions) if (dim.coordinate) coords.set(dim.name, dim.coordinate);
    attachTimeBounds(coords, datasets, dimensions);

    const allAttrs = new Map<string, NdAttributes>();
    for (const [name, dataset] of datasets) allAttrs.set(name, publicAttributes(decodeAttributes(dataset.attrs)));
    const fileAttrs = publicAttributes(decodeAttributes(file.attrs));
    const resolvedGridMappings = resolveNetCDFGridMappings(allAttrs, coords, fileAttrs);

    const variables = new Map<string, NdDataArray>();
    const created: NdDataArray[] = [];
    try {
        for (const [name, dataset] of datasets) {
            const attrs = decodeAttributes(dataset.attrs);
            if (attrs.CLASS === 'DIMENSION_SCALE') continue;
            if (resolvedGridMappings.mappingNames.has(name) && dataset.shape.length === 0) continue;
            if (only && !only.includes(name)) continue;
            if (!isNumericDtype(dataset.dtype)) continue;
            const dims = resolveDims(dataset, attrs, dimensions);
            const crs = resolveVariableCRS(attrs, dims, coords, resolvedGridMappings)?.crs;
            const enrichedAttrs = crs && attrs.crs === undefined ? { ...attrs, crs } : attrs;
            const array = await toDataArray(name, dataset, enrichedAttrs, dims, coords);
            created.push(array);
            variables.set(name, array);
        }
    } catch (error) {
        for (const array of created) array.dispose();
        throw error;
    }

    const datasetAttrs = resolvedGridMappings.primary?.crs && fileAttrs.crs === undefined
        ? { ...fileAttrs, crs: resolvedGridMappings.primary.crs } : fileAttrs;
    return createDataset({ attrs: datasetAttrs, variables: created, coords: coords.values() });
}

function attachTimeBounds(coords: Map<string, NdCoordinate>, datasets: Map<string, H5Dataset>, dimensions: DimensionInfo[]): void {
    for (const [name, coordinate] of coords) {
        if (!/ since /i.test(String(coordinate.attrs.units)) || coordinate.attrs.bounds === undefined) continue;
        const dataset = datasets.get(String(coordinate.attrs.bounds));
        if (!dataset || !isNumericDtype(dataset.dtype)) throw new Error(`Missing numeric CF time bounds: ${coordinate.attrs.bounds}`);
        const attrs = decodeAttributes(dataset.attrs);
        const dims = resolveDims(dataset, attrs, dimensions, true);
        const axis = dims.indexOf(coordinate.dim);
        if (dataset.shape.length !== 2 || axis < 0 || dataset.shape[1 - axis] !== 2 || dataset.shape[axis] !== coordinate.values.length) throw new Error('CF time bounds must have shape (time, 2) or (2, time)');
        const raw = Float64Array.from(numericValues(dataset));
        applyCFPacking(raw, attrs);
        const decoded = decodeCFTime(raw, String(attrs.units ?? coordinate.attrs.units), String(attrs.calendar ?? coordinate.attrs.calendar ?? 'standard'));
        const count = coordinate.values.length;
        const bounds = { start: Float64Array.from({ length: count }, (_, index) => decoded[axis === 0 ? index * 2 : index]!),
            end: Float64Array.from({ length: count }, (_, index) => decoded[axis === 0 ? index * 2 + 1 : count + index]!) };
        createTimeAxis(decodeCFTime(coordinate.values, String(coordinate.attrs.units), String(coordinate.attrs.calendar ?? 'standard')), { cellBounds: bounds });
        coords.set(name, { ...coordinate, cellBounds: bounds });
    }
}

function resolveDims(dataset: H5Dataset, attrs: NdAttributes, dimensions: DimensionInfo[], strict = false): string[] {
    const byDimid = attrs._Netcdf4Coordinates;
    const ids = typeof byDimid === 'number' ? [byDimid] : byDimid;
    if (Array.isArray(ids) && ids.length === dataset.shape.length) {
        const names = ids.map(id => dimensions.find(dim => dim.dimid === id)?.name);
        if (names.every((name): name is string => name !== undefined)) return names;
    }
    const attached = dataset.shape.map((_, axis) => dataset.get_attached_scales?.(axis)?.[0]?.replace(/^\//, ''));
    if (attached.every((name): name is string => !!name && dimensions.some(dim => dim.name === name))) return attached;
    // Fall back to matching dimension lengths in axis order.
    const remaining = [...dimensions];
    return dataset.shape.map((length, axis) => {
        if (strict && remaining.filter(dim => dim.length === length).length !== 1) throw new Error(`Ambiguous NetCDF dimension on axis ${axis}; dimension-scale identities are required`);
        const index = remaining.findIndex(dim => dim.length === length);
        if (index === -1) return `dim_${axis}`;
        return remaining.splice(index, 1)[0]!.name;
    });
}

async function toDataArray(name: string, dataset: H5Dataset, attrs: NdAttributes, dims: string[], coords: ReadonlyMap<string, NdCoordinate>): Promise<NdDataArray> {
    const dtype: NdDType = dataset.dtype.endsWith('d') ? 'float64' : 'float32';
    const raw = numericValues(dataset);
    const buffer: NdTypedArray = dtype === 'float64' ? Float64Array.from(raw) : Float32Array.from(raw);
    applyCFPacking(buffer, attrs);
    return createDataArray({ name, values: buffer, shape: [...dataset.shape], dims, attrs: publicAttributes(attrs),
        coords: [...coords.values()].filter(coordinate => dims.includes(coordinate.dim)).map(coordinate => variableTimeCoordinate(coordinate, attrs)) });
}

function variableTimeCoordinate(coordinate: NdCoordinate, attrs: NdAttributes): NdCoordinate {
    if (!/ since /i.test(String(coordinate.attrs.units))) return coordinate;
    const semantics = readVariableTemporalMetadata(attrs, coordinate.dim);
    const axis = createTimeAxis(decodeCFTime(coordinate.values, String(coordinate.attrs.units), String(coordinate.attrs.calendar ?? 'standard')),
        { cellBounds: coordinate.cellBounds, ...semantics });
    return { ...coordinate, bounds: axis.bounds, integration: axis.integration };
}

/** Maps fill/missing values to NaN and applies `scale_factor`/`add_offset` in place. */
export function applyCFPacking(buffer: NdTypedArray, attrs: NdAttributes): void {
    const fills = [attrs._FillValue, attrs.missing_value].flatMap(value => typeof value === 'number' ? [value] : Array.isArray(value) ? value.filter((entry): entry is number => typeof entry === 'number') : []);
    const { scale, offset, packed } = cfScaling(attrs);
    if (!fills.length && !packed) return;
    for (let index = 0; index < buffer.length; index++) {
        const value = buffer[index]!;
        if (fills.some(fill => isFill(value, fill))) buffer[index] = Number.NaN;
        else if (packed) buffer[index] = value * scale + offset;
    }
}

function cfScaling(attrs: NdAttributes) {
    const scale = typeof attrs.scale_factor === 'number' ? attrs.scale_factor : 1;
    const offset = typeof attrs.add_offset === 'number' ? attrs.add_offset : 0;
    return { scale, offset, packed: scale !== 1 || offset !== 0 };
}

/**
 * Element type for decoded CF values: float32 sources and small integers (exactly representable in float32)
 * without `scale_factor`/`add_offset` stay float32, halving memory; packed and other data decode as float64.
 */
export function cfValueType(raw: ArrayLike<number>, attrs: NdAttributes): 'float32' | 'float64' {
    const compact = raw instanceof Float32Array || raw instanceof Int8Array || raw instanceof Uint8Array || raw instanceof Uint8ClampedArray
        || raw instanceof Int16Array || raw instanceof Uint16Array;
    return compact && !cfScaling(attrs).packed ? 'float32' : 'float64';
}

/**
 * Decodes raw values with `applyCFPacking` into the element type chosen by `cfValueType`. With `owned`, a
 * raw array of that type spanning its whole buffer is decoded in place instead of copied.
 */
export function decodeCFValues(raw: ArrayLike<number>, attrs: NdAttributes, owned = false): NdTypedArray {
    const type = cfValueType(raw, attrs) === 'float32' ? Float32Array : Float64Array;
    const values: NdTypedArray = owned && raw instanceof type && raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
        // `SharedArrayBuffer` is undefined on pages without cross-origin isolation.
        && !(typeof SharedArrayBuffer !== 'undefined' && raw.buffer instanceof SharedArrayBuffer)
        ? raw as NdTypedArray : type.from(raw);
    applyCFPacking(values, attrs);
    return values;
}

function isFill(value: number, fill: number): boolean {
    if (value === fill) return true;
    // Fill values pass through float32 rounding on the way in; tolerate that.
    return Math.abs(value - fill) <= Math.abs(fill) * 1e-6;
}

function isNumericDtype(dtype: string): boolean {
    return /^[<>|=]?[fdbBhHiIlLqQ]\d*$/.test(dtype);
}

function numericValues(dataset: Pick<H5Dataset, 'value' | 'dtype'>): ArrayLike<number> {
    const value = dataset.value;
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        if (value instanceof BigInt64Array || value instanceof BigUint64Array) return Array.from(value, Number);
        return value as unknown as ArrayLike<number>;
    }
    if (Array.isArray(value)) return value.flat(Infinity).map(Number);
    if (typeof value === 'number') return [value];
    throw new Error(`Unsupported dataset value for dtype ${dataset.dtype}`);
}

/** Drops HDF5/NetCDF4 bookkeeping attributes from the public attribute record. */
function publicAttributes(attrs: NdAttributes): NdAttributes {
    const result: Record<string, NdAttributeValue> = {};
    for (const [key, value] of Object.entries(attrs)) {
        if (key === 'CLASS' || key === 'NAME' || key === 'REFERENCE_LIST' || key === 'DIMENSION_LIST' || key.startsWith('_Netcdf4') || key === '_NCProperties') continue;
        result[key] = value;
    }
    return result;
}

export interface NetCDFGridMappings {
    readonly mappingNames: ReadonlySet<string>;
    readonly byName: ReadonlyMap<string, ResolvedCRS>;
    readonly global?: ResolvedCRS;
    readonly primary?: ResolvedCRS;
    readonly proj4Defs: Readonly<Record<string, string>>;
}

export function resolveNetCDFGridMappings(
    allAttrs: ReadonlyMap<string, NdAttributes>,
    coords: ReadonlyMap<string, NdCoordinate>,
    fileAttrs: NdAttributes,
): NetCDFGridMappings {
    let xUnit: string | undefined;
    let yUnit: string | undefined;
    for (const coord of coords.values()) {
        if (!xUnit && (coord.attrs.standard_name === 'projection_x_coordinate' || coord.attrs.axis === 'X') && typeof coord.attrs.units === 'string') {
            xUnit = coord.attrs.units;
        }
        if (!yUnit && (coord.attrs.standard_name === 'projection_y_coordinate' || coord.attrs.axis === 'Y') && typeof coord.attrs.units === 'string') {
            yUnit = coord.attrs.units;
        }
    }
    const axisUnits = { x: xUnit, y: yUnit };
    const mappingNames = new Set<string>();
    for (const [name, attrs] of allAttrs) {
        for (const ref of parseGridMappingAttribute(attrs.grid_mapping)) mappingNames.add(ref);
        if (typeof attrs.grid_mapping_name === 'string') mappingNames.add(name);
    }
    const byName = new Map<string, ResolvedCRS>();
    const proj4Defs: Record<string, string> = {};
    const recordDef = (resolved: ResolvedCRS | undefined) => {
        if (!resolved) return;
        const def = resolved.proj4 ?? resolved.wkt;
        if (def && resolved.crs !== 'EPSG:4326' && resolved.crs !== 'EPSG:3857') proj4Defs[resolved.crs] = def;
    };
    for (const name of mappingNames) {
        const gmAttrs = allAttrs.get(name);
        if (!gmAttrs) continue;
        const resolved = parseCFGridMapping(gmAttrs, axisUnits);
        if (resolved) {
            byName.set(name, resolved);
            recordDef(resolved);
        }
    }
    const global = parseCFGridMapping(fileAttrs, axisUnits);
    recordDef(global);
    const unique = [...new Map([...byName.values()].map(item => [item.crs, item])).values()];
    const primary = unique.length === 1 ? unique[0] : unique.length === 0 ? global : undefined;
    return { mappingNames, byName, global, primary, proj4Defs };
}

export function resolveVariableCRS(
    attrs: NdAttributes,
    dims: readonly string[],
    coords: ReadonlyMap<string, NdCoordinate>,
    mappings: NetCDFGridMappings,
): ResolvedCRS | undefined {
    for (const ref of parseGridMappingAttribute(attrs.grid_mapping)) {
        const found = mappings.byName.get(ref);
        if (found) return found;
    }
    const inline = parseCFGridMapping(attrs);
    if (inline) return inline;
    const hasProjectedAxis = dims.some(dim => {
        const coord = coords.get(dim);
        return coord && (coord.attrs.standard_name === 'projection_x_coordinate' || coord.attrs.standard_name === 'projection_y_coordinate'
            || coord.attrs.axis === 'X' || coord.attrs.axis === 'Y');
    });
    if (hasProjectedAxis && mappings.primary) return mappings.primary;
    const hasLon = dims.some(dim => {
        const coord = coords.get(dim);
        return coord && (coord.attrs.standard_name === 'longitude' || /^degrees?_e(?:ast)?$/i.test(String(coord.attrs.units)));
    });
    const hasLat = dims.some(dim => {
        const coord = coords.get(dim);
        return coord && (coord.attrs.standard_name === 'latitude' || /^degrees?_n(?:orth)?$/i.test(String(coord.attrs.units)));
    });
    if (hasLon && hasLat) return mappings.global ?? { crs: 'EPSG:4326', geographic: true };
    return mappings.global;
}

export interface NetCDFVariable {
    readonly name: string;
    readonly dims: readonly string[];
    readonly shape: readonly number[];
    readonly chunks: readonly number[];
    readonly nativeChunks: boolean;
    /** Runtime decoded numeric element type (`float32` or `float64`). */
    readonly dtype?: NdDType;
    /** On-disk / encoded storage element type (e.g. `int16`, `float32`, `uint8`). */
    readonly storageDtype?: StorageDType;
    /** Resolved CRS identifier for this variable (e.g. `EPSG:3067`, `EPSG:4326`, or `CF:...`). */
    readonly crs?: string;
    /**
     * Decoded bytes of the storage chunks one chunk read decodes, when it differs from the chunk's own cells, e.g. when
     * every channel of an interleaved storage chunk is decoded to read one. Renderers budget their reads with it.
     */
    readonly readBytes?: number;
    /**
     * Zarr shards: how many consecutive chunks along each axis are worth requesting together, because their byte
     * ranges can share requests. Pools route such a group to one reader and schedulers count it as one unit of work.
     */
    readonly readGroup?: readonly number[];
    /**
     * Zarr outer shard shape in elements (for `sharding_indexed` arrays). Worker pools route all inner chunks of one
     * shard to the same worker so its shard-index cache and range batcher are shared across the entire shard.
     */
    readonly shards?: readonly number[];
    readonly attrs: NdAttributes;
}

export interface NetCDFChunk {
    readonly origin: readonly number[];
    readonly data: NdDataArray;
}

/**
 * A decoded hyperslab as a plain typed array (CF fill/scale/offset applied), without a jax-js backend array.
 * Unpacked float32 and small-integer variables are returned as `Float32Array`, other data as `Float64Array`.
 */
export interface NetCDFChunkValues {
    readonly origin: readonly number[];
    readonly shape: readonly number[];
    readonly values: NdTypedArray;
}

export interface LazyNetCDF {
    readonly variables: ReadonlyMap<string, NetCDFVariable>;
    readonly coords: ReadonlyMap<string, NdCoordinate>;
    readonly attrs: NdAttributes;
    /** Primary CRS of the dataset when resolved from CF `grid_mapping` or global CRS attributes. */
    readonly crs?: string;
    /** PROJ.4 or WKT definitions keyed by CRS code for non-EPSG or pre-resolved CF grid mappings. */
    readonly proj4Defs?: Readonly<Record<string, string>>;
    /** Chunk indices, not element offsets. Returned data is owned by the caller. */
    readChunk(name: string, indices: readonly number[], signal?: AbortSignal): Promise<NetCDFChunk>;
    /** Like `readChunk`, but returns caller-owned values without copying them through the array backend. */
    readChunkValues(name: string, indices: readonly number[], signal?: AbortSignal): Promise<NetCDFChunkValues>;
    dispose(): void;
}

const cacheHint = 'A browser-cached copy without CORS headers (for example from a request made without an Origin) can cause this; clear the browser cache for this host.';

/** Starts a full GET only to learn Content-Length; the caller cancels its body. A failure is retried once bypassing the HTTP cache, which also replaces a cached response lacking CORS headers. */
async function probeRangeSource(source: string, fetchImpl: typeof fetch, signal?: AbortSignal): Promise<Response> {
    try { return await fetchImpl(source, { signal }); }
    catch (cause) {
        if (!(cause instanceof TypeError) || signal?.aborted) throw cause;
    }
    try { return await fetchImpl(source, { signal, cache: 'reload' }); }
    catch (cause) {
        if (!(cause instanceof TypeError) || signal?.aborted) throw cause;
        throw new Error(`Failed to fetch NetCDF asset ${source}, also when bypassing the browser cache. Check network access and the server's CORS Access-Control-Allow-Origin policy. ${cacheHint}`, { cause });
    }
}

/** Synchronous range read for the HDF5 virtual file; a network failure is retried once with `Cache-Control: no-cache`, the only cache control a synchronous XHR has. */
function readRangeBlock(source: string, start: number, end: number): XMLHttpRequest {
    const send = (revalidate: boolean) => {
        const request = new XMLHttpRequest();
        request.open('GET', source, false);
        request.setRequestHeader('Range', `bytes=${start}-${end}`);
        if (revalidate) request.setRequestHeader('Cache-Control', 'no-cache');
        request.responseType = 'arraybuffer';
        request.send();
        return request;
    };
    try { return send(false); }
    catch { /* retried below, bypassing cached responses */ }
    try { return send(true); }
    catch (cause) {
        throw new Error(`NetCDF range request failed for ${source}, also when bypassing the browser cache. ${cacheHint}`, { cause });
    }
}

/** An opened netCDF source: a classic file's bytes (read with netcdfjs), or an HDF5 file in h5wasm's filesystem. */
type OpenedNetCDF =  { readonly classic: Uint8Array } | { readonly h5: H5Module; readonly file: H5File; dispose(): void };

/**
 * Opens a netCDF source: downloads it (decompressing `.gz`), or with `rangeRequests` in a worker maps it as a lazy
 * file read by HTTP range requests. The caller disposes an HDF5 file.
 */
async function openNetCDFSource(source: ArrayBuffer | Uint8Array | string, options: LoadNetCDFOptions = {}): Promise<OpenedNetCDF> {
    if (typeof source !== 'string' || !options.rangeRequests || /\.nc(?:4)?\.gz(?:[?#]|$)/i.test(source)) {
        const bytes = await decodeNetCDFBytes(typeof source === 'string' ? await fetchBytes(source, options.fetch ?? fetch, options.signal) : toUint8Array(source));
        options.signal?.throwIfAborted();
        if (isClassicNetCDF(bytes)) return { classic: bytes };
        source = bytes;
    }
    const h5 = options.h5 ?? await loadDefaultH5();
    const { FS } = await h5.ready;
    options.signal?.throwIfAborted();
    const path = `${(options.scratchDir ?? '').replace(/\/$/, '')}/observatory-lazy-${Date.now()}-${scratchCounter++}.nc`;
    if (options.rangeRequests && typeof source === 'string') {
        if (typeof document !== 'undefined' || typeof XMLHttpRequest === 'undefined' || !FS.createLazyFile) throw new Error('NetCDF HTTP range access requires a browser worker');
        const response = await probeRangeSource(source, options.fetch ?? fetch, options.signal);
        const length = Number(response.headers.get('content-length'));
        const modified = response.headers.get('last-modified');
        await response.body?.cancel();
        if (!response.ok || !Number.isSafeInteger(length) || length <= 0) throw new Error('NetCDF range access requires an exposed Content-Length header');
        const node = FS.createLazyFile(path.slice(0, path.lastIndexOf('/')) || '/', path.slice(path.lastIndexOf('/') + 1), source, true, false);
        const blocks = new Map<number, Uint8Array>();
        const blockSize = 256 * 1024;
        let recentIndex = -1;
        let recentBlock: Uint8Array | undefined;
        const block = (blockIndex: number): Uint8Array => {
            if (blockIndex === recentIndex) return recentBlock!;
            let cached = blocks.get(blockIndex);
            if (!cached) {
                const start = blockIndex * blockSize;
                const end = Math.min(length, start + blockSize) - 1;
                const request = readRangeBlock(source, start, end);
                if (request.status !== 206 || !(request.response instanceof ArrayBuffer) || request.response.byteLength !== end - start + 1) throw new Error('NetCDF server must return the requested byte range (HTTP 206)');
                if (modified && request.getResponseHeader('last-modified') && request.getResponseHeader('last-modified') !== modified) throw new Error('NetCDF asset changed during range loading; reopen the source');
                cached = new Uint8Array(request.response);
            }
            blocks.delete(blockIndex); blocks.set(blockIndex, cached);
            if (blocks.size > 32) blocks.delete(blocks.keys().next().value!);
            recentIndex = blockIndex; recentBlock = cached;
            return cached;
        };
        node.contents = { length, get: (index: number) => block(Math.floor(index / blockSize))[index % blockSize] };
        // Emscripten's lazy file copies one byte per JS callback; copy whole block segments into the wasm heap instead.
        if (node.stream_ops) node.stream_ops = { ...node.stream_ops, read(_stream: unknown, buffer: Int8Array, offset: number, count: number, position: number) {
            if (position >= length) return 0;
            const size = Math.min(length - position, count);
            const target = new Uint8Array(buffer.buffer, buffer.byteOffset + offset, size);
            for (let copied = 0; copied < size;) {
                const at = position + copied, within = at % blockSize;
                const segment = block(Math.floor(at / blockSize)).subarray(within, within + size - copied);
                target.set(segment, copied);
                copied += segment.length;
            }
            return size;
        } };
    } else {
        const bytes = typeof source === 'string' ? await fetchBytes(source, options.fetch ?? fetch, options.signal) : toUint8Array(source);
        options.signal?.throwIfAborted();
        FS.writeFile(path, bytes);
    }
    let file: H5File | undefined;
    let closed = false;
    const dispose = () => {
        if (closed) return;
        closed = true;
        file?.close();
        FS.unlink(path);
    };
    try {
        file = new h5.File(path, 'r');
        return { h5, file, dispose };
    } catch (error) { dispose(); throw error; }
}

/** Downloads once; decodes native HDF5 hyperslabs on demand into jax-backed arrays. */
export async function openNetCDF(source: ArrayBuffer | Uint8Array | string, options: LoadNetCDFOptions = {}): Promise<LazyNetCDF> {
    const opened = await openNetCDFSource(source, options);
    if ('classic' in opened) return (await import('./netcdf-classic.js')).openClassicNetCDF(opened.classic, options);
    const { h5, file } = opened;
    let disposed = false;
    const dispose = () => {
        if (disposed) return;
        disposed = true;
        opened.dispose();
    };
    try {
        const datasets = new Map<string, H5Dataset>();
        for (const name of file.keys()) {
            const node = file.get(name);
            if (node instanceof h5.Dataset) datasets.set(name, node as unknown as H5Dataset);
        }
        const dimensions: DimensionInfo[] = [];
        const coords = new Map<string, NdCoordinate>();
        for (const [name, dataset] of datasets) {
            const attrs = decodeAttributes(dataset.attrs);
            if (attrs.CLASS !== 'DIMENSION_SCALE') continue;
            dimensions.push({ name, length: dataset.shape[0] ?? 0, dimid: typeof attrs._Netcdf4Dimid === 'number' ? attrs._Netcdf4Dimid : undefined });
            if (dataset.shape.length === 1 && isNumericDtype(dataset.dtype) && !String(attrs.NAME).startsWith(DIMENSION_PLACEHOLDER)) {
                const values = Float64Array.from(numericValues(dataset));
                applyCFPacking(values, attrs);
                coords.set(name, { name, dim: name, values, attrs: publicAttributes(attrs) });
            }
        }
        attachTimeBounds(coords, datasets, dimensions);
        const allAttrs = new Map<string, NdAttributes>();
        for (const [name, dataset] of datasets) allAttrs.set(name, publicAttributes(decodeAttributes(dataset.attrs)));
        const fileAttrs = publicAttributes(decodeAttributes(file.attrs));
        const resolvedGridMappings = resolveNetCDFGridMappings(allAttrs, coords, fileAttrs);
        const variables = new Map<string, NetCDFVariable>();
        for (const [name, dataset] of datasets) {
            const attrs = decodeAttributes(dataset.attrs);
            if (attrs.CLASS === 'DIMENSION_SCALE' || !isNumericDtype(dataset.dtype)) continue;
            if (resolvedGridMappings.mappingNames.has(name) && dataset.shape.length === 0) continue;
            if (options.variables && !options.variables.includes(name)) continue;
            const dims = resolveDims(dataset, attrs, dimensions, true);
            const native = dataset.metadata?.chunks;
            const chunks = native ?? dataset.shape.map((length, axis) => coords.get(dims[axis]!)?.attrs.axis === 'T' || /time/i.test(dims[axis]!) ? 1 : Math.min(length, 256));
            const pubAttrs = publicAttributes(attrs);
            const storageDtype = h5DTypeToStorageDType(dataset.dtype, dataset.metadata);
            const dtype = cfRuntimeDType(storageDtype, pubAttrs);
            const resolvedCrs = resolveVariableCRS(pubAttrs, dims, coords, resolvedGridMappings);
            const varAttrs = resolvedCrs?.crs && pubAttrs.crs === undefined ? { ...pubAttrs, crs: resolvedCrs.crs } : pubAttrs;
            variables.set(name, {
                name, dims, shape: [...dataset.shape], chunks: [...chunks], nativeChunks: !!native,
                dtype, ...(storageDtype ? { storageDtype } : {}), ...(resolvedCrs?.crs ? { crs: resolvedCrs.crs } : {}),
                attrs: varAttrs,
            });
        }
        const spatialVarCrs = [...new Set([...variables.values()].map(v => v.crs).filter((c): c is string => !!c))];
        const datasetCrs = resolvedGridMappings.primary?.crs ?? (spatialVarCrs.length === 1 ? spatialVarCrs[0] : undefined);
        const hyperslab = (name: string, indices: readonly number[], signal?: AbortSignal) => {
            signal?.throwIfAborted();
            if (disposed) throw new Error('NetCDF session disposed');
            const variable = variables.get(name);
            if (!variable) throw new Error(`Unknown NetCDF variable: ${name}`);
            if (indices.length !== variable.shape.length || indices.some((index, axis) => !Number.isSafeInteger(index) || index < 0 || index * variable.chunks[axis]! >= variable.shape[axis]!)) throw new Error('Invalid NetCDF chunk indices');
            const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
            const shape = origin.map((start, axis) => Math.min(variable.chunks[axis]!, variable.shape[axis]! - start));
            const dataset = datasets.get(name)!;
            const raw = numericValues({ dtype: dataset.dtype, value: dataset.slice(origin.map((start, axis) => [start, start + shape[axis]!])) });
            // h5wasm returns a fresh copy of the hyperslab, so it can be decoded in place.
            const values = decodeCFValues(raw, variable.attrs, true);
            return { variable, origin, shape, values };
        };
        return {
            variables, coords, attrs: datasetCrs && fileAttrs.crs === undefined ? { ...fileAttrs, crs: datasetCrs } : fileAttrs,
            ...(datasetCrs ? { crs: datasetCrs } : {}),
            ...(Object.keys(resolvedGridMappings.proj4Defs).length ? { proj4Defs: resolvedGridMappings.proj4Defs } : {}),
            dispose,
            async readChunkValues(name, indices, signal) {
                const { origin, shape, values } = hyperslab(name, indices, signal);
                return { origin, shape, values };
            },
            async readChunk(name, indices, signal) {
                const { variable, origin, shape, values: decoded } = hyperslab(name, indices, signal);
                // Backend arrays keep their float64 contract; only plain value reads use the compact type.
                const values = decoded instanceof Float64Array ? decoded : Float64Array.from(decoded);
                const chunkCoords = variable.dims.flatMap((dim, axis) => {
                    const coordinate = coords.get(dim);
                    const start = origin[axis]!, end = start + shape[axis]!;
                    return coordinate ? [variableTimeCoordinate({ ...coordinate, values: coordinate.values.slice(start, end),
                        ...(coordinate.cellBounds ? { cellBounds: { start: coordinate.cellBounds.start.slice(start, end), end: coordinate.cellBounds.end.slice(start, end) } } : {}) }, variable.attrs)] : [];
                });
                const data = await createDataArray({ name, dims: variable.dims, shape, values, coords: chunkCoords, attrs: variable.attrs });
                if (disposed || signal?.aborted) { data.dispose(); throw signal?.reason ?? new Error('NetCDF session disposed'); }
                return { origin, data };
            },
        };
    } catch (error) { dispose(); throw error; }
}

import type { NdAttributes, NdAttributeValue, NdCoordinate, NdDataArray, NdDataset, NdDType, NdTypedArray } from './types.js';
import { createBackendArray } from './backend.js';

/** Attribute shape as exposed by h5wasm. */
interface H5Attribute {
    value: unknown;
    shape: readonly number[];
    dtype: string;
}

/** Subset of the h5wasm `Dataset` surface used here. */
interface H5Dataset {
    shape: number[];
    dtype: string;
    attrs: Record<string, H5Attribute>;
    value: unknown;
}

/** Subset of the h5wasm `File` surface used here. */
interface H5File {
    attrs: Record<string, H5Attribute>;
    keys(): string[];
    get(path: string): unknown;
    close(): void;
}

/** Subset of the h5wasm module surface used here; lets tests inject `h5wasm/node`. */
export interface H5Module {
    ready: Promise<{ FS: { writeFile(path: string, data: Uint8Array): void; unlink(path: string): void } }>;
    File: new (path: string, mode: 'r') => H5File;
    Dataset: abstract new (...args: never[]) => object;
}

export interface LoadNetCDFOptions {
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
    const bytes = typeof source === 'string' ? await fetchBytes(source, options.fetch ?? fetch) : toUint8Array(source);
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

async function fetchBytes(url: string, fetchImpl: typeof fetch): Promise<Uint8Array> {
    const response = await fetchImpl(url);
    if (!response.ok) throw new Error(`Failed to fetch ${url}: ${response.status} ${response.statusText}`);
    return new Uint8Array(await response.arrayBuffer());
}

function toUint8Array(source: ArrayBuffer | Uint8Array): Uint8Array {
    return source instanceof Uint8Array ? source : new Uint8Array(source);
}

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
            info.coordinate = { name, dim: name, values: Float64Array.from(numericValues(dataset)), attrs: publicAttributes(attrs) };
        }
        dimensions.push(info);
    }

    const coords = new Map<string, NdCoordinate>();
    for (const dim of dimensions) if (dim.coordinate) coords.set(dim.name, dim.coordinate);

    const variables = new Map<string, NdDataArray>();
    const created: NdDataArray[] = [];
    try {
        for (const [name, dataset] of datasets) {
            const attrs = decodeAttributes(dataset.attrs);
            if (attrs.CLASS === 'DIMENSION_SCALE') continue;
            if (only && !only.includes(name)) continue;
            if (!isNumericDtype(dataset.dtype)) continue;
            const dims = resolveDims(dataset, attrs, dimensions);
            const array = await createDataArray(name, dataset, attrs, dims, coords);
            created.push(array);
            variables.set(name, array);
        }
    } catch (error) {
        for (const array of created) array.dispose();
        throw error;
    }

    return {
        attrs: publicAttributes(decodeAttributes(file.attrs)),
        variables,
        coords,
        dispose() { for (const array of variables.values()) array.dispose(); },
    };
}

function resolveDims(dataset: H5Dataset, attrs: NdAttributes, dimensions: DimensionInfo[]): string[] {
    const byDimid = attrs._Netcdf4Coordinates;
    if (Array.isArray(byDimid) && byDimid.length === dataset.shape.length) {
        const names = byDimid.map(id => dimensions.find(dim => dim.dimid === id)?.name);
        if (names.every((name): name is string => name !== undefined)) return names;
    }
    // Fall back to matching dimension lengths in axis order.
    const remaining = [...dimensions];
    return dataset.shape.map((length, axis) => {
        const index = remaining.findIndex(dim => dim.length === length);
        if (index === -1) return `dim_${axis}`;
        return remaining.splice(index, 1)[0]!.name;
    });
}

async function createDataArray(name: string, dataset: H5Dataset, attrs: NdAttributes, dims: string[], allCoords: ReadonlyMap<string, NdCoordinate>): Promise<NdDataArray> {
    const dtype: NdDType = dataset.dtype.endsWith('d') ? 'float64' : 'float32';
    const raw = numericValues(dataset);
    const buffer = dtype === 'float64' ? Float64Array.from(raw) : Float32Array.from(raw);
    applyCFPacking(buffer, attrs);
    const shape = [...dataset.shape];
    const values = await createBackendArray(buffer, shape, dtype);
    const coords = new Map<string, NdCoordinate>();
    for (const dim of dims) {
        const coord = allCoords.get(dim);
        if (coord) coords.set(dim, coord);
    }
    let disposed = false;
    return {
        name,
        dims,
        shape,
        dtype,
        attrs: publicAttributes(attrs),
        coords,
        values,
        toTypedArray: () => values.data(),
        dispose() {
            if (disposed) return;
            disposed = true;
            values.dispose();
        },
    };
}

/** Maps fill/missing values to NaN and applies `scale_factor`/`add_offset` in place. */
function applyCFPacking(buffer: NdTypedArray, attrs: NdAttributes): void {
    const fills = [attrs._FillValue, attrs.missing_value].flatMap(value => typeof value === 'number' ? [value] : Array.isArray(value) ? value.filter((entry): entry is number => typeof entry === 'number') : []);
    const scale = typeof attrs.scale_factor === 'number' ? attrs.scale_factor : 1;
    const offset = typeof attrs.add_offset === 'number' ? attrs.add_offset : 0;
    const packed = scale !== 1 || offset !== 0;
    if (!fills.length && !packed) return;
    for (let index = 0; index < buffer.length; index++) {
        const value = buffer[index]!;
        if (fills.some(fill => isFill(value, fill))) buffer[index] = Number.NaN;
        else if (packed) buffer[index] = value * scale + offset;
    }
}

function isFill(value: number, fill: number): boolean {
    if (value === fill) return true;
    // Fill values pass through float32 rounding on the way in; tolerate that.
    return Math.abs(value - fill) <= Math.abs(fill) * 1e-6;
}

function isNumericDtype(dtype: string): boolean {
    return /^[<>|=]?[fdbBhHiIlLqQ]\d*$/.test(dtype);
}

function numericValues(dataset: H5Dataset): ArrayLike<number> {
    const value = dataset.value;
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        if (value instanceof BigInt64Array || value instanceof BigUint64Array) return Array.from(value, Number);
        return value as unknown as ArrayLike<number>;
    }
    if (Array.isArray(value)) return value.flat(Infinity).map(Number);
    if (typeof value === 'number') return [value];
    throw new Error(`Unsupported dataset value for dtype ${dataset.dtype}`);
}

function decodeAttributes(attrs: Record<string, H5Attribute>): NdAttributes {
    const result: Record<string, NdAttributeValue> = {};
    for (const [key, attr] of Object.entries(attrs)) {
        const decoded = decodeAttributeValue(attr.value);
        if (decoded !== undefined) result[key] = decoded;
    }
    return result;
}

function decodeAttributeValue(value: unknown): NdAttributeValue | undefined {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value;
    if (typeof value === 'bigint') return Number(value);
    if (ArrayBuffer.isView(value) && !(value instanceof DataView)) {
        const numbers = Array.from(value as unknown as ArrayLike<number | bigint>, Number);
        return numbers.length === 1 ? numbers[0] : numbers;
    }
    if (Array.isArray(value)) {
        if (value.every(entry => typeof entry === 'string')) return value.length === 1 ? value[0] : value as string[];
        const numbers = value.flat(Infinity).map(Number);
        return numbers.length === 1 ? numbers[0] : numbers;
    }
    return undefined;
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

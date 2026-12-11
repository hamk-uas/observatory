import { NetCDFReader } from 'netcdfjs';
import { createDataArray } from './data-array.js';
import {
    applyCFPacking, resolveNetCDFGridMappings, resolveVariableCRS,
    type LazyNetCDF, type LoadNetCDFOptions, type NetCDFVariable,
} from './netcdf.js';
import { h5DTypeToStorageDType } from '../crs.js';
import type { NdAttributes, NdCoordinate } from './types.js';

function describe(reader: NetCDFReader, name: string): NetCDFVariable {
    const variable = reader.variables.find(variable => variable.name === name);
    if (!variable) throw new Error(`Unknown NetCDF variable: ${name}`);
    const dims = variable.dimensions.map(index => reader.dimensions[index]!.name);
    const shape = variable.dimensions.map(index => index === reader.recordDimension.id ? reader.recordDimension.length : reader.dimensions[index]!.size);
    const attrs: NdAttributes = Object.fromEntries(variable.attributes.map((attribute: { name: string; value: number | string }) => [attribute.name, attribute.value]));
    const storageDtype = h5DTypeToStorageDType(variable.type);
    return {
        name, dims, shape, attrs, nativeChunks: false,
        dtype: 'float64',
        ...(storageDtype ? { storageDtype } : {}),
        chunks: shape.map((size, axis) => /time/i.test(dims[axis]!) ? 1 : Math.min(size, 256)),
    };
}

function read(reader: NetCDFReader, bytes: Uint8Array, variable: NetCDFVariable, origin: readonly number[], shape: readonly number[]) {
    const declaration = reader.variables.find(candidate => candidate.name === variable.name)!;
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const types = {
        byte: [1, (offset: number) => view.getInt8(offset)],
        short: [2, (offset: number) => view.getInt16(offset)],
        int: [4, (offset: number) => view.getInt32(offset)],
        float: [4, (offset: number) => view.getFloat32(offset)],
        double: [8, (offset: number) => view.getFloat64(offset)],
    } satisfies Record<string, [number, (offset: number) => number]>;
    if (!(declaration.type in types)) throw new Error(`Unsupported NetCDF type: ${declaration.type}`);
    const [size, value] = types[declaration.type as keyof typeof types];
    const strides = variable.shape.map((_, axis) => variable.shape.slice(axis + 1).reduce((total, length) => total * length, 1));
    const result = Float64Array.from({ length: shape.reduce((total, length) => total * length, 1) }, (_, index) => {
        let offset = declaration.offset;
        for (let axis = shape.length - 1; axis >= 0; axis--) {
            const coordinate = origin[axis]! + index % shape[axis]!;
            index = Math.floor(index / shape[axis]!);
            offset += coordinate * (declaration.record && axis === 0 ? reader.recordDimension.recordStep! : strides[axis]! * size);
        }
        return value(offset);
    });
    applyCFPacking(result, variable.attrs);
    return result;
}

export async function readClassicArray(bytes: Uint8Array, name: string, coords: ReadonlyMap<string, NdCoordinate>) {
    const reader = new NetCDFReader(bytes);
    const variable = describe(reader, name);
    return createDataArray({ ...variable, values: read(reader, bytes, variable, variable.shape.map(() => 0), variable.shape), coords: [...coords.values()] });
}

export function openClassicNetCDF(bytes: Uint8Array, options: LoadNetCDFOptions): LazyNetCDF {
    const reader = new NetCDFReader(bytes);
    const coords = new Map<string, NdCoordinate>();
    const allAttrs = new Map<string, NdAttributes>();
    for (const declaration of reader.variables) {
        const attrs: NdAttributes = Object.fromEntries(declaration.attributes.map((attribute: { name: string; value: number | string }) => [attribute.name, attribute.value]));
        allAttrs.set(declaration.name, attrs);
        if (declaration.type === 'char') continue;
        const variable = describe(reader, declaration.name);
        if (variable.dims.length === 1 && variable.dims[0] === variable.name) {
            coords.set(variable.name, { name: variable.name, dim: variable.name, attrs: variable.attrs, values: read(reader, bytes, variable, [0], variable.shape) });
        }
    }
    const fileAttrs: NdAttributes = Object.fromEntries(reader.globalAttributes.map(attribute => [attribute.name, attribute.value]));
    const resolvedGridMappings = resolveNetCDFGridMappings(allAttrs, coords, fileAttrs);
    const variables = new Map<string, NetCDFVariable>();
    for (const declaration of reader.variables) {
        if (declaration.type === 'char') continue;
        const variable = describe(reader, declaration.name);
        if (variable.dims.length === 1 && variable.dims[0] === variable.name) continue;
        if (resolvedGridMappings.mappingNames.has(variable.name) && variable.shape.length === 0) continue;
        if (options.variables && !options.variables.includes(variable.name)) continue;
        const resolvedCrs = resolveVariableCRS(variable.attrs, variable.dims, coords, resolvedGridMappings);
        const varAttrs = resolvedCrs?.crs && variable.attrs.crs === undefined ? { ...variable.attrs, crs: resolvedCrs.crs } : variable.attrs;
        variables.set(variable.name, { ...variable, ...(resolvedCrs?.crs ? { crs: resolvedCrs.crs } : {}), attrs: varAttrs });
    }
    const spatialVarCrs = [...new Set([...variables.values()].map(v => v.crs).filter((c): c is string => !!c))];
    const datasetCrs = resolvedGridMappings.primary?.crs ?? (spatialVarCrs.length === 1 ? spatialVarCrs[0] : undefined);
    let disposed = false;
    const hyperslab = (name: string, indices: readonly number[], signal?: AbortSignal) => {
        signal?.throwIfAborted();
        if (disposed) throw new Error('NetCDF session disposed');
        const variable = variables.get(name);
        if (!variable) throw new Error(`Unknown NetCDF variable: ${name}`);
        if (indices.length !== variable.shape.length || indices.some((index, axis) => !Number.isSafeInteger(index) || index < 0 || index * variable.chunks[axis]! >= variable.shape[axis]!)) throw new Error('Invalid NetCDF chunk indices');
        const origin = indices.map((index, axis) => index * variable.chunks[axis]!);
        const shape = origin.map((start, axis) => Math.min(variable.chunks[axis]!, variable.shape[axis]! - start));
        return { variable, origin, shape, values: read(reader, bytes, variable, origin, shape) };
    };
    return {
        variables, coords, attrs: datasetCrs && fileAttrs.crs === undefined ? { ...fileAttrs, crs: datasetCrs } : fileAttrs,
        ...(datasetCrs ? { crs: datasetCrs } : {}),
        ...(Object.keys(resolvedGridMappings.proj4Defs).length ? { proj4Defs: resolvedGridMappings.proj4Defs } : {}),
        dispose() { disposed = true; },
        async readChunkValues(name, indices, signal) {
            const { origin, shape, values } = hyperslab(name, indices, signal);
            return { origin, shape, values };
        },
        async readChunk(name, indices, signal) {
            const { variable, origin, shape, values } = hyperslab(name, indices, signal);
            const chunkCoords = variable.dims.flatMap((dim, axis) => {
                const coordinate = coords.get(dim);
                return coordinate ? [{ ...coordinate, values: coordinate.values.slice(origin[axis], origin[axis]! + shape[axis]!) }] : [];
            });
            const data = await createDataArray({ name, dims: variable.dims, shape, values, coords: chunkCoords, attrs: variable.attrs });
            if (disposed || signal?.aborted) { data.dispose(); throw signal?.reason ?? new Error('NetCDF session disposed'); }
            return { origin, data };
        },
    };
}

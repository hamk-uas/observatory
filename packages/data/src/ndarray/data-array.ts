import type { NdAttributes, NdBackendArray, NdCoordinate, NdDataArray, NdDataset, NdDType, NdTypedArray } from './types.js';
import { createBackendArray } from './backend.js';

export interface DataArraySpec {
    name: string;
    /** Flat row-major values; `Float64Array` yields a float64 array, anything else float32. */
    values: NdTypedArray;
    shape: readonly number[];
    dims: readonly string[];
    attrs?: NdAttributes;
    /** Candidate coordinates; only those labelling one of `dims` are attached. */
    coords?: Iterable<NdCoordinate>;
    temporalAggregation?: NdDataArray['temporalAggregation'];
}

export interface BackendArraySpec {
    name: string;
    /** Backend buffer whose ownership passes to the returned array. */
    values: NdBackendArray;
    dims: readonly string[];
    dtype: NdDType;
    attrs?: NdAttributes;
    coords?: Iterable<NdCoordinate>;
    temporalAggregation?: NdDataArray['temporalAggregation'];
}

export interface DatasetSpec {
    attrs?: NdAttributes;
    variables: readonly NdDataArray[];
    /** Dataset-level coordinates; defaults to the union of the variables' coordinates. */
    coords?: Iterable<NdCoordinate>;
}

/** Uploads a typed array to the backend and labels it. */
export async function createDataArray(spec: DataArraySpec): Promise<NdDataArray> {
    const size = spec.shape.reduce((product, length) => product * length, 1);
    if (size !== spec.values.length) throw new Error(`Shape [${spec.shape.join(', ')}] does not match ${spec.values.length} values`);
    const dtype: NdDType = spec.values instanceof Float64Array ? 'float64' : 'float32';
    const values = await createBackendArray(spec.values, spec.shape, dtype);
    return wrapBackendArray({ name: spec.name, values, dims: spec.dims, dtype, attrs: spec.attrs, coords: spec.coords, temporalAggregation: spec.temporalAggregation });
}

/** Labels an existing backend array; the returned array disposes it. */
export function wrapBackendArray(spec: BackendArraySpec): NdDataArray {
    const shape = [...spec.values.shape];
    if (shape.length !== spec.dims.length) throw new Error(`Dims [${spec.dims.join(', ')}] do not match shape [${shape.join(', ')}]`);
    const coords = new Map<string, NdCoordinate>();
    for (const coord of spec.coords ?? []) {
        if (spec.dims.includes(coord.dim)) coords.set(coord.dim, coord);
    }
    const { values } = spec;
    let disposed = false;
    return {
        name: spec.name,
        dims: [...spec.dims],
        shape,
        dtype: spec.dtype,
        attrs: spec.attrs ?? {},
        coords,
        ...(spec.temporalAggregation ? { temporalAggregation: spec.temporalAggregation } : {}),
        values,
        toTypedArray: () => values.data(),
        dispose() {
            if (disposed) return;
            disposed = true;
            values.dispose();
        },
    };
}

/** Groups arrays into a dataset that disposes them together. */
export function createDataset(spec: DatasetSpec): NdDataset {
    const variables = new Map<string, NdDataArray>();
    for (const array of spec.variables) variables.set(array.name, array);
    const coords = new Map<string, NdCoordinate>();
    for (const coord of spec.coords ?? spec.variables.flatMap(array => [...array.coords.values()])) coords.set(coord.dim, coord);
    return {
        attrs: spec.attrs ?? {},
        variables,
        coords,
        dispose() { for (const array of variables.values()) array.dispose(); },
    };
}

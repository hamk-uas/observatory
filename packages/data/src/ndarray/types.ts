/** Element type of an in-memory array buffer. */
export type NdDType = 'float32' | 'float64';

/** Flat typed array matching an {@link NdDType}. */
export type NdTypedArray = Float32Array<ArrayBuffer> | Float64Array<ArrayBuffer>;

/** Attribute values as decoded from NetCDF/HDF5 metadata (scalars unwrapped, arrays kept). */
export type NdAttributeValue = string | number | boolean | readonly number[] | readonly string[];

/** Attribute record for datasets, variables and coordinates. */
export type NdAttributes = Readonly<Record<string, NdAttributeValue>>;

/**
 * Minimal surface of a backend array buffer (a jax-js `np.Array` on the wasm device).
 * Only the members used by this package are declared; the object is the real jax-js array.
 */
export interface NdBackendArray {
    readonly shape: readonly number[];
    /** Reads the buffer asynchronously as a flat typed array. */
    data(): Promise<NdTypedArray>;
    /** Reads the buffer synchronously as a flat typed array. */
    dataSync(): NdTypedArray;
    /** Frees the backend buffer. Idempotent. */
    dispose(): void;
}

/** One-dimensional coordinate variable labelling a dimension. */
export interface NdCoordinate {
    readonly name: string;
    readonly dim: string;
    readonly values: Float64Array;
    readonly attrs: NdAttributes;
}

/** Labelled N-dimensional array: dims, coords and attrs alongside a backend buffer. */
export interface NdDataArray {
    readonly name: string;
    readonly dims: readonly string[];
    readonly shape: readonly number[];
    readonly dtype: NdDType;
    readonly attrs: NdAttributes;
    /** Coordinates keyed by dimension name; dimensions without a coordinate variable are absent. */
    readonly coords: ReadonlyMap<string, NdCoordinate>;
    /** Backing buffer in row-major order; fill values are already NaN, scale/offset applied. */
    readonly values: NdBackendArray;
    /** Copies the buffer out of the backend as a flat typed array. */
    toTypedArray(): Promise<NdTypedArray>;
    /** Frees the backend buffer. */
    dispose(): void;
}

/** In-memory collection of variables that share dimensions and coordinates. */
export interface NdDataset {
    readonly attrs: NdAttributes;
    readonly variables: ReadonlyMap<string, NdDataArray>;
    readonly coords: ReadonlyMap<string, NdCoordinate>;
    /** Frees every variable buffer. */
    dispose(): void;
}

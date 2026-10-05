import './runtime-globals.js';
import { numpy as np, type Array as JaxArray } from '@hamk-uas/jax-js-nonconsuming';
import type { NdAttributes, NdAttributeValue, NdBackendArray, NdCoordinate, NdDataArray } from './types.js';
import { ensureArrayBackend } from './backend.js';
import { wrapBackendArray } from './data-array.js';
import { multiplyUnitExpressions } from '../units.js';

/** Molar mass of CO2 in g/mol. */
export const MOLAR_MASS_CO2 = 44.0095;
const GRAMS_PER_MEGATONNE = 1e12;
/** Attributes that describe the stored encoding rather than the quantity, so derived arrays drop them. */
const ENCODING_ATTRIBUTES = new Set(['_FillValue', 'missing_value', 'scale_factor', 'add_offset']);

function backend(array: NdDataArray): JaxArray {
    return array.values as unknown as JaxArray;
}

function owned(array: JaxArray): NdBackendArray {
    return array as unknown as NdBackendArray;
}

function derivedAttributes(attrs: NdAttributes, overrides: Record<string, NdAttributeValue>): NdAttributes {
    const result: Record<string, NdAttributeValue> = {};
    for (const [key, value] of Object.entries(attrs)) if (!ENCODING_ATTRIBUTES.has(key)) result[key] = value;
    return { ...result, ...overrides };
}

function orientation(source: NdCoordinate | undefined, target: NdCoordinate | undefined, dim: string): 'same' | 'reversed' {
    if (!source || !target) return 'same';
    const length = source.values.length;
    const span = Math.abs(source.values[length - 1]! - source.values[0]!);
    const tolerance = (length > 1 ? span / (length - 1) : Math.max(1, Math.abs(source.values[0]!))) * 1e-3;
    const matches = (index: (i: number) => number) => source.values.every((value, i) => Math.abs(value - target.values[index(i)]!) <= tolerance);
    if (matches(i => i)) return 'same';
    if (matches(i => length - 1 - i)) return 'reversed';
    throw new Error(`Coordinates of ${dim} differ between grids`);
}

/**
 * Re-orients `source` to broadcast against `target`: axes whose coordinates run the opposite way
 * are flipped, axes are ordered as in `target`, and length-1 axes stand in for target dims that
 * `source` lacks. The caller disposes the result.
 */
export function alignGrid(source: NdDataArray, target: NdDataArray): JaxArray {
    for (const dim of source.dims) if (!target.dims.includes(dim)) throw new Error(`Dimension ${dim} is not among target dims [${target.dims.join(', ')}]`);
    const perm: number[] = [];
    const flips: number[] = [];
    const shape: number[] = [];
    for (const [axis, dim] of target.dims.entries()) {
        const sourceAxis = source.dims.indexOf(dim);
        if (sourceAxis === -1) {
            shape.push(1);
            continue;
        }
        const length = source.shape[sourceAxis]!;
        if (length !== target.shape[axis]) throw new Error(`Dimension ${dim} has length ${length} in source but ${target.shape[axis]} in target`);
        if (orientation(source.coords.get(dim), target.coords.get(dim), dim) === 'reversed') flips.push(sourceAxis);
        perm.push(sourceAxis);
        shape.push(length);
    }

    const owned: JaxArray[] = [];
    let current = backend(source);
    const step = (next: JaxArray) => { owned.push(next); current = next; };
    try {
        if (flips.length) step(np.flip(current, flips));
        if (perm.some((axis, index) => axis !== index)) step(current.transpose(perm));
        step(current.reshape(shape));
        return owned.pop()!;
    } finally {
        for (const array of owned) array.dispose();
    }
}

/**
 * Converts an areal CO2 flux (mol m-2 a-1) into a mass flux per cell (Mt a-1) using a matching
 * cell-area grid (m2). NaN cells stay NaN.
 */
export async function co2MassRaster(flux: NdDataArray, pixelArea: NdDataArray): Promise<NdDataArray> {
    await ensureArrayBackend();
    const area = alignGrid(pixelArea, flux);
    let product: JaxArray | undefined;
    try {
        product = np.multiply(backend(flux), area);
        const mass = np.multiply(product, MOLAR_MASS_CO2 / GRAMS_PER_MEGATONNE);
        return wrapBackendArray({
            name: `${flux.name}_mass`,
            values: owned(mass),
            dims: flux.dims,
            dtype: flux.dtype === 'float64' || pixelArea.dtype === 'float64' ? 'float64' : 'float32',
            attrs: derivedAttributes(flux.attrs, { units: 'Mt a-1' }),
            coords: flux.coords.values(),
        });
    } finally {
        product?.dispose();
        area.dispose();
    }
}

/**
 * Multiplies `array` by `mask` and sums over the mask's dimensions, treating NaN as 0.
 * The remaining dimensions (e.g. time) and their coordinates are kept; the result is float64.
 */
export async function sumMasked(array: NdDataArray, mask: NdDataArray): Promise<NdDataArray> {
    await ensureArrayBackend();
    const intermediates: JaxArray[] = [alignGrid(mask, array)];
    const axes = mask.dims.map(dim => array.dims.indexOf(dim));
    try {
        const missing = np.isnan(backend(array));
        intermediates.push(missing);
        const filled = np.where(missing, 0, backend(array));
        intermediates.push(filled);
        const wide = np.astype(filled, np.float64);
        intermediates.push(wide);
        const masked = np.multiply(wide, intermediates[0]!);
        intermediates.push(masked);
        const total = np.sum(masked, axes);
        return wrapBackendArray({
            name: array.name,
            values: owned(total),
            dims: array.dims.filter((_, axis) => !axes.includes(axis)),
            dtype: 'float64',
            attrs: derivedAttributes(array.attrs, {}),
            coords: array.coords.values(),
        });
    } finally {
        for (const value of intermediates) value.dispose();
    }
}

/** Elementwise product on identically shaped, labelled chunks. No broadcasting or regridding. */
export async function multiplyArrays(left: NdDataArray, right: NdDataArray): Promise<NdDataArray> {
    if (left.dims.some((dim, i) => dim !== right.dims[i] || left.shape[i] !== right.shape[i]) || left.dims.length !== right.dims.length) {
        throw new Error('Multiplication requires matching dimensions and shapes');
    }
    const attrs = { ...derivedAttributes(left.attrs, {}) };
    const units = multiplyUnitExpressions(left.attrs.units, right.attrs.units);
    if (units === undefined) delete attrs.units; else attrs.units = units;
    await ensureArrayBackend();
    return wrapBackendArray({ name: left.name, values: owned(np.multiply(backend(left), backend(right))),
        dims: left.dims, dtype: left.dtype === 'float64' || right.dtype === 'float64' ? 'float64' : 'float32', attrs, coords: left.coords.values() });
}

/** Binary selection: excluded cells are missing, not zero (and remain transparent on maps). */
export async function maskArray(array: NdDataArray, mask: NdDataArray): Promise<NdDataArray> {
    if (array.shape.length !== mask.shape.length || array.shape.some((size, i) => size !== mask.shape[i])) throw new Error('Mask shape must match the chunk');
    await ensureArrayBackend();
    const selected = np.equal(backend(mask), 1);
    try {
        return wrapBackendArray({ name: array.name, values: owned(np.where(selected, backend(array), NaN)),
            dims: array.dims, dtype: array.dtype, attrs: derivedAttributes(array.attrs, {}), coords: array.coords.values() });
    } finally { selected.dispose(); }
}

/** Removes the selected dimensions; missing cells are skipped, all-missing slices stay missing. */
export async function sumSpatial(array: NdDataArray, axes: readonly number[]): Promise<NdDataArray> {
    if (!axes.length || new Set(axes).size !== axes.length || axes.some(axis => !Number.isInteger(axis) || axis < 0 || axis >= array.dims.length)) throw new Error('Invalid spatial reduction axes');
    await ensureArrayBackend();
    const temporaries: JaxArray[] = [];
    const keep = (value: JaxArray) => { temporaries.push(value); return value; };
    try {
        const missing = keep(np.isnan(backend(array)));
        const values = keep(np.where(missing, 0, backend(array)));
        const counts = keep(np.sum(keep(np.where(missing, 0, 1)), [...axes]));
        const wide = array.dtype === 'float64' ? values : keep(np.astype(values, np.float64));
        const sums = keep(np.sum(wide, [...axes]));
        const result = np.where(keep(np.greater(counts, 0)), sums, NaN);
        return wrapBackendArray({ name: array.name, values: owned(result), dtype: 'float64',
            dims: array.dims.filter((_, axis) => !axes.includes(axis)), attrs: derivedAttributes(array.attrs, {}), coords: array.coords.values() });
    } finally { temporaries.forEach(value => value.dispose()); }
}

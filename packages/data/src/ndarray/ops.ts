import './runtime-globals.js';
import { jit, numpy as np, type Array as JaxArray } from '@hamk-uas/jax-js-nonconsuming';
import type { NdAttributes, NdAttributeValue, NdBackendArray, NdCoordinate, NdDataArray } from './types.js';
import { ensureArrayBackend } from './backend.js';
import { wrapBackendArray, createDataArray } from './data-array.js';
import { geographicCellArea, WGS84, type Ellipsoid } from '../geodesy.js';
import { normalizeCRSCode } from '../crs.js';
import { multiplyUnitExpressions } from '../units.js';
import { REGULAR_AXIS_TOLERANCE, regularAxisStep, regularAxisTolerance } from '../utils.js';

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
    const step = length > 1 ? (source.values[length - 1]! - source.values[0]!) / (length - 1) : 0;
    const tolerance = (value: number) => length > 1 ? regularAxisTolerance(step, value) : Math.max(1, Math.abs(value)) * REGULAR_AXIS_TOLERANCE;
    const matches = (index: (i: number) => number) => source.values.every((value, i) => Math.abs(value - target.values[index(i)]!) <= tolerance(value));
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
 * Converts an areal CO2 flux (mol m-2 a-1) into a mass flux per cell (Mt a-1), using ellipsoidal
 * cell areas (WGS 84 by default) derived from the flux's own geographic grid. NaN cells stay NaN.
 */
export async function co2MassRaster(flux: NdDataArray, ellipsoid: Ellipsoid = WGS84): Promise<NdDataArray> {
    await ensureArrayBackend();
    // Areas are pre-scaled to Mt per mol and share the flux's precision.
    const cellArea = await cellAreas(flux, MOLAR_MASS_CO2 / GRAMS_PER_MEGATONNE, flux.dtype, ellipsoid);
    let area: JaxArray | undefined;
    try {
        area = alignGrid(cellArea, flux);
        const mass = np.multiply(backend(flux), area);
        return wrapBackendArray({
            name: `${flux.name}_mass`,
            values: owned(mass),
            dims: flux.dims,
            dtype: flux.dtype === 'float64' ? 'float64' : 'float32',
            attrs: derivedAttributes(flux.attrs, { units: 'Mt a-1' }),
            coords: flux.coords.values(),
        });
    } finally {
        area?.dispose();
        cellArea.dispose();
    }
}

const LATITUDE_DIMS = ['lat', 'latitude'];
const LONGITUDE_DIMS = ['lon', 'longitude'];

/** Ellipsoidal cell areas (m2) of the regular lat/lon grid of `template`, as a `[lat, lon]` array. Defaults to WGS 84. */
export function cellAreaRaster(template: NdDataArray, ellipsoid: Ellipsoid = WGS84): Promise<NdDataArray> {
    return cellAreas(template, 1, 'float64', ellipsoid);
}

async function cellAreas(template: NdDataArray, scale: number, dtype: NdDataArray['dtype'], ellipsoid: Ellipsoid): Promise<NdDataArray> {
    const latDim = template.dims.find(dim => LATITUDE_DIMS.includes(dim));
    const lonDim = template.dims.find(dim => LONGITUDE_DIMS.includes(dim));
    const latitude = latDim && template.coords.get(latDim);
    const longitude = lonDim && template.coords.get(lonDim);
    if (!latDim || !lonDim || !latitude || !longitude) throw new Error('Cell area requires latitude and longitude coordinates');
    const step = (coord: NdCoordinate) => Math.abs(regularAxisStep(coord.values, coord.dim));
    const halfLat = step(latitude) / 2, halfLon = step(longitude) / 2;
    const values = dtype === 'float64' ? new Float64Array(latitude.values.length * longitude.values.length) : new Float32Array(latitude.values.length * longitude.values.length);
    for (const [row, centre] of latitude.values.entries()) {
        if (!Number.isFinite(centre) || Math.abs(centre) > 90 + 1e-6) throw new Error('Cell area requires valid geographic cell edges');
        const south = Math.max(-90, Math.min(90, centre - halfLat));
        const north = Math.max(-90, Math.min(90, centre + halfLat));
        const area = geographicCellArea(0, south, 2 * halfLon, north, ellipsoid) * scale;
        values.fill(area, row * longitude.values.length, (row + 1) * longitude.values.length);
    }
    const crsAttr: Record<string, NdAttributeValue> = typeof template.attrs.crs === 'string' ? { crs: template.attrs.crs } : {};
    return createDataArray({ name: 'cell_area', dims: [latDim, lonDim], shape: [latitude.values.length, longitude.values.length], values,
        attrs: scale === 1 ? { units: 'm2', standard_name: 'cell_area', ...crsAttr } : { units: 'Mt mol-1 m-2', ...crsAttr }, coords: [latitude, longitude] });
}

function assertCompatibleArrayCRS(left: NdDataArray, right: NdDataArray, operation: string): string | undefined {
    const leftCrs = typeof left.attrs.crs === 'string' ? (normalizeCRSCode(left.attrs.crs) ?? left.attrs.crs) : undefined;
    const rightCrs = typeof right.attrs.crs === 'string' ? (normalizeCRSCode(right.attrs.crs) ?? right.attrs.crs) : undefined;
    if (leftCrs && rightCrs && leftCrs !== rightCrs) {
        throw new Error(`${operation} requires matching grid CRSs (${leftCrs} vs ${rightCrs})`);
    }
    return leftCrs ?? rightCrs;
}

/**
 * Multiplies `array` by `mask` and sums over the mask's dimensions, treating NaN as 0.
 * The remaining dimensions (e.g. time) and their coordinates are kept; the result is float64.
 */
export async function sumMasked(array: NdDataArray, mask: NdDataArray): Promise<NdDataArray> {
    const crs = assertCompatibleArrayCRS(array, mask, 'Masking');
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
            attrs: derivedAttributes(array.attrs, crs ? { crs } : {}),
            coords: array.coords.values(),
        });
    } finally {
        for (const value of intermediates) value.dispose();
    }
}

/** Elementwise product on matching labelled axes; optionally broadcasts length-1 axes. Never regrids. */
export async function multiplyArrays(left: NdDataArray, right: NdDataArray, broadcast = false): Promise<NdDataArray> {
    if (left.dims.some((dim, i) => dim !== right.dims[i] || (left.shape[i] !== right.shape[i]
        && !(broadcast && (left.shape[i] === 1 || right.shape[i] === 1)))) || left.dims.length !== right.dims.length) {
        throw new Error('Multiplication requires matching dimensions and shapes');
    }
    const crs = assertCompatibleArrayCRS(left, right, 'Multiplication');
    const attrs = { ...derivedAttributes(left.attrs, crs ? { crs } : {}) };
    const units = multiplyUnitExpressions(left.attrs.units, right.attrs.units);
    if (units === undefined) delete attrs.units; else attrs.units = units;
    await ensureArrayBackend();
    return wrapBackendArray({ name: left.name, values: owned(np.multiply(backend(left), backend(right))),
        dims: left.dims, dtype: left.dtype === 'float64' || right.dtype === 'float64' ? 'float64' : 'float32', attrs,
        coords: left.dims.flatMap((dim, axis) => {
            const coord = (left.shape[axis] === 1 && right.shape[axis] !== 1 ? right : left).coords.get(dim);
            return coord ? [coord] : [];
        }) });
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
    validateAxes(array, axes);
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

function validateAxes(array: NdDataArray, axes: readonly number[]): void {
    if (!axes.length || new Set(axes).size !== axes.length || axes.some(axis => !Number.isInteger(axis) || axis < 0 || axis >= array.dims.length)) throw new Error('Invalid spatial reduction axes');
}

type SpatialMeanProgram = (values: JaxArray, weights?: JaxArray, inputFactors?: JaxArray) => { sums: JaxArray; weights: JaxArray };
const spatialMeans = new Map<string, SpatialMeanProgram>();
function spatialMeanProgram(axes: readonly number[]): SpatialMeanProgram {
    const key = axes.join(',');
    let program = spatialMeans.get(key);
    if (!program) {
        program = jit((values: JaxArray, weights?: JaxArray, inputFactors?: JaxArray) => {
            const input = inputFactors ? np.multiply(values, inputFactors) : values;
            const products = weights ? np.multiply(input, weights) : input;
            const missing = np.isnan(products);
            return {
                sums: np.sum(np.where(missing, 0, products), [...axes]),
                weights: np.sum(np.where(missing, 0, weights ?? 1), [...axes]),
            };
        });
        spatialMeans.set(key, program);
    }
    return program;
}

/** Additive, compiled statistics for spatial means. Input factors affect values, not denominator weights. */
export async function spatialMeanStatistics(array: NdDataArray, axes: readonly number[], weights?: NdDataArray, inputFactors?: NdDataArray): Promise<{ sums: NdDataArray; weights: NdDataArray }> {
    validateAxes(array, axes);
    if ([weights, inputFactors].some(factors => factors && (array.dims.length !== factors.dims.length || array.dims.some((dim, i) => dim !== factors.dims[i]
        || (array.shape[i] !== factors.shape[i] && factors.shape[i] !== 1))))) {
        throw new Error('Weighted reduction requires matching dimensions and broadcastable weight shapes');
    }
    await ensureArrayBackend();
    const temporaries: JaxArray[] = [];
    const keep = (value: JaxArray) => { temporaries.push(value); return value; };
    let result: ReturnType<SpatialMeanProgram> | undefined;
    try {
        const wide = (value: NdDataArray) => value.dtype === 'float64' ? backend(value) : keep(np.astype(backend(value), np.float64));
        const attrs = { ...derivedAttributes(array.attrs, {}) };
        for (const factors of [inputFactors, weights]) if (factors) {
            const units = multiplyUnitExpressions(attrs.units, factors.attrs.units);
            if (units === undefined) delete attrs.units; else attrs.units = units;
        }
        const spec = { name: array.name, dtype: 'float64' as const, dims: array.dims.filter((_, axis) => !axes.includes(axis)),
            attrs, coords: [...array.coords.values()] };
        result = spatialMeanProgram(axes)(wide(array), weights && wide(weights), inputFactors && wide(inputFactors));
        const sums = wrapBackendArray({ ...spec, values: owned(result.sums) });
        const totals = wrapBackendArray({ ...spec, name: 'spatial_weights', attrs: { units: weights?.attrs.units ?? '1' },
            values: owned(result.weights) });
        return { sums, weights: totals };
    } catch (error) {
        result?.sums.dispose(); result?.weights.dispose();
        throw error;
    } finally { temporaries.forEach(value => value.dispose()); }
}

// One traced program per reduction-axes set; jax-js caches compiled kernels per input shape inside it.
const weightedSums = new Map<string, (values: JaxArray, weights: JaxArray) => JaxArray>();
function weightedSum(axes: readonly number[]) {
    const key = axes.join(',');
    let program = weightedSums.get(key);
    if (!program) {
        program = jit((values: JaxArray, weights: JaxArray) => {
            const product = np.multiply(values, weights);
            const missing = np.isnan(product);
            const counts = np.sum(np.where(missing, 0, 1), [...axes]);
            const sums = np.sum(np.where(missing, 0, product), [...axes]);
            return np.where(np.greater(counts, 0), sums, NaN);
        }) as unknown as (values: JaxArray, weights: JaxArray) => JaxArray;
        weightedSums.set(key, program);
    }
    return program;
}

/**
 * `sumSpatial(multiplyArrays(array, weights, true), axes)` as one fused, compiled program: identical results
 * (the same float64 products and missing-value rules) without dispatching and hashing each operation separately.
 * `weights` may broadcast along length-1 axes. Non-float64 inputs use the two-step path.
 */
export async function weightedSumSpatial(array: NdDataArray, weights: NdDataArray, axes: readonly number[]): Promise<NdDataArray> {
    validateAxes(array, axes);
    if (array.dtype !== 'float64' || weights.dtype !== 'float64') {
        const product = await multiplyArrays(array, weights, true);
        try { return await sumSpatial(product, axes); } finally { product.dispose(); }
    }
    if (array.dims.length !== weights.dims.length || array.dims.some((dim, i) => dim !== weights.dims[i] || (array.shape[i] !== weights.shape[i] && weights.shape[i] !== 1))) {
        throw new Error('Weighted reduction requires matching dimensions and broadcastable weight shapes');
    }
    await ensureArrayBackend();
    const attrs = { ...derivedAttributes(array.attrs, {}) };
    const units = multiplyUnitExpressions(array.attrs.units, weights.attrs.units);
    if (units === undefined) delete attrs.units; else attrs.units = units;
    return wrapBackendArray({ name: array.name, values: owned(weightedSum(axes)(backend(array), backend(weights))), dtype: 'float64',
        dims: array.dims.filter((_, axis) => !axes.includes(axis)), attrs, coords: array.coords.values() });
}
import type { NdDataArray, NdDataset } from './types.js';

/** Placement of a 2-D array on a regular grid, expressed as cell edges in coordinate units. */
export interface GridGeometry {
    /** `[minX, minY, maxX, maxY]` covering the outer cell edges. */
    readonly extent: readonly [number, number, number, number];
    /** Number of columns (length of the x dimension). */
    readonly width: number;
    /** Number of rows (length of the y dimension). */
    readonly height: number;
    /** Axis index of the y dimension in the array's `dims`. */
    readonly yAxis: number;
    /** Axis index of the x dimension in the array's `dims`. */
    readonly xAxis: number;
    /** True when row 0 is the southern edge (y coordinates ascend), so image rows must be flipped. */
    readonly flipY: boolean;
}

export interface GridAxes {
    /** Dimension name of the horizontal axis. */
    x: string;
    /** Dimension name of the vertical axis. */
    y: string;
}

const DEFAULT_AXES: readonly GridAxes[] = [
    { x: 'lon', y: 'lat' },
    { x: 'longitude', y: 'latitude' },
    { x: 'x', y: 'y' },
];

/**
 * Derives the grid geometry of a 2-D array (after squeezing length-1 dimensions) from its coordinates.
 * Coordinates are treated as cell centres with uniform spacing; the extent spans the outer edges.
 */
export function gridGeometry(array: NdDataArray, axes?: GridAxes): GridGeometry {
    const resolved = axes ?? DEFAULT_AXES.find(candidate => array.dims.includes(candidate.x) && array.dims.includes(candidate.y));
    if (!resolved) throw new Error(`No known horizontal axes among dims [${array.dims.join(', ')}]`);
    const xAxis = array.dims.indexOf(resolved.x);
    const yAxis = array.dims.indexOf(resolved.y);
    if (xAxis === -1 || yAxis === -1) throw new Error(`Dims [${array.dims.join(', ')}] lack ${resolved.x}/${resolved.y}`);
    for (const [axis, length] of array.shape.entries()) {
        if (axis !== xAxis && axis !== yAxis && length !== 1) throw new Error(`Dimension ${array.dims[axis]} has length ${length}; only ${resolved.y}/${resolved.x} may exceed 1`);
    }
    const x = axisEdges(array, resolved.x, array.shape[xAxis]!);
    const y = axisEdges(array, resolved.y, array.shape[yAxis]!);
    return {
        extent: [Math.min(x.first, x.last), Math.min(y.first, y.last), Math.max(x.first, x.last), Math.max(y.first, y.last)],
        width: array.shape[xAxis]!,
        height: array.shape[yAxis]!,
        xAxis,
        yAxis,
        flipY: y.ascending,
    };
}

function axisEdges(array: NdDataArray, dim: string, length: number): { first: number; last: number; ascending: boolean } {
    const coord = array.coords.get(dim);
    if (!coord || coord.values.length !== length) return { first: 0, last: length, ascending: false };
    if (length === 1) {
        const centre = coord.values[0]!;
        if (!Number.isFinite(centre)) throw new Error(`${dim}: coordinate must be finite`);
        return { first: centre - 0.5, last: centre + 0.5, ascending: true };
    }
    const start = coord.values[0]!;
    const end = coord.values[length - 1]!;
    const step = (end - start) / (length - 1);
    const tolerance = Math.max(Math.abs(step) * 1e-3, Math.abs(end) * 2 ** -22);
    if (!Number.isFinite(step) || !step || coord.values.some((value, index) => !Number.isFinite(value) || Math.abs(value - start - index * step) > tolerance)) {
        throw new Error(`${dim}: irregular coordinates`);
    }
    return { first: start - step / 2, last: end + step / 2, ascending: step > 0 };
}

/** Picks the first floating-point variable with exactly two non-trivial dimensions. */
export function selectDisplayVariable(dataset: NdDataset): NdDataArray | undefined {
    for (const array of dataset.variables.values()) {
        const nonTrivial = array.shape.filter(length => length > 1).length;
        if (nonTrivial === 2) return array;
    }
    return undefined;
}

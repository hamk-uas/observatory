/** Half-open raster window in [row, column] order, independent of display overviews. */
export interface RasterWindow {
    readonly origin: readonly [number, number];
    readonly shape: readonly [number, number];
}

export interface RasterPartition {
    readonly id: string;
    readonly href: string;
    readonly itemHref: string;
    readonly assetKey: string;
    readonly projection: string;
    readonly origin: readonly [number, number];
    readonly resolution: readonly [number, number];
    readonly shape: readonly [number, number];
    readonly chunks: readonly [number, number];
    readonly start: number;
    readonly end: number;
}

export interface RasterMosaicPlan {
    readonly projection: string;
    /** Upper-left cell edge in CRS coordinates, with positive x and negative y resolution. */
    readonly origin: readonly [number, number];
    readonly resolution: readonly [number, number];
    readonly shape: readonly [number, number];
    readonly partitions: readonly (RasterPartition & { readonly offset: readonly [number, number] })[];
}

/** Items are spatial superchunks, not overlapping time-series chunks or values to aggregate. */
export function planRasterMosaic(partitions: readonly RasterPartition[]): RasterMosaicPlan {
    if (!partitions.length) throw new Error('A raster mosaic requires partitions');
    const first = partitions[0]!;
    const ids = new Set<string>();
    for (const part of partitions) {
        if (!part.id || ids.has(part.id)) throw new Error(`Duplicate or empty raster partition: ${part.id}`);
        ids.add(part.id);
        if (part.projection !== first.projection || !part.projection
            || part.resolution.some((step, axis) => !Number.isFinite(step) || Math.abs(step - first.resolution[axis]!) > Math.abs(first.resolution[axis]!) * 1e-8)
            || part.resolution[0] <= 0 || part.resolution[1] >= 0
            || part.origin.some(value => !Number.isFinite(value))
            || [...part.shape, ...part.chunks].some(size => !Number.isSafeInteger(size) || size <= 0)
            || !Number.isFinite(part.start) || !Number.isFinite(part.end) || part.end <= part.start) {
            throw new Error(`Incompatible raster partition grid or coverage: ${part.id}`);
        }
    }
    const origin: [number, number] = [Math.min(...partitions.map(part => part.origin[0])), Math.max(...partitions.map(part => part.origin[1]))];
    const placed = partitions.map(part => {
        const column = (part.origin[0] - origin[0]) / first.resolution[0];
        const row = (part.origin[1] - origin[1]) / first.resolution[1];
        if ([row, column].some(value => !Number.isSafeInteger(Math.round(value)) || Math.abs(value - Math.round(value)) > 1e-6)) {
            throw new Error(`Raster partition is not aligned to the shared grid: ${part.id}`);
        }
        return { ...part, offset: [Math.max(0, Math.round(row)), Math.max(0, Math.round(column))] as const };
    }).sort((a, b) => a.offset[0] - b.offset[0] || a.offset[1] - b.offset[1] || a.start - b.start || a.id.localeCompare(b.id));
    for (let i = 0; i < placed.length; i++) for (const other of placed.slice(i + 1)) {
        const part = placed[i]!;
        if (part.start < other.end && other.start < part.end
            && part.offset.every((start, axis) => start < other.offset[axis]! + other.shape[axis]! && other.offset[axis]! < start + part.shape[axis]!)) {
            throw new Error(`Overlapping raster partitions: ${part.id} and ${other.id}`);
        }
    }
    const shape: [number, number] = [
        Math.max(...placed.map(part => part.offset[0] + part.shape[0])),
        Math.max(...placed.map(part => part.offset[1] + part.shape[1])),
    ];
    if (shape.some(size => !Number.isSafeInteger(size))) throw new Error('Raster mosaic exceeds safe grid dimensions');
    return { projection: first.projection, origin, resolution: first.resolution, shape, partitions: placed };
}

/** Routes a global window to Item-local windows. Uncovered cells are intentionally absent. */
export function rasterWindowParts(plan: RasterMosaicPlan, instant: number, window: RasterWindow) {
    if (!Number.isFinite(instant) || window.origin.some(value => !Number.isSafeInteger(value) || value < 0)
        || window.shape.some((size, axis) => !Number.isSafeInteger(size) || size <= 0 || window.origin[axis]! + size > plan.shape[axis]!)) {
        throw new Error('Invalid raster mosaic window or time');
    }
    return plan.partitions.flatMap(partition => {
        if (instant < partition.start || instant >= partition.end) return [];
        const row = Math.max(window.origin[0], partition.offset[0]), column = Math.max(window.origin[1], partition.offset[1]);
        const height = Math.min(window.origin[0] + window.shape[0], partition.offset[0] + partition.shape[0]) - row;
        const width = Math.min(window.origin[1] + window.shape[1], partition.offset[1] + partition.shape[1]) - column;
        if (height <= 0 || width <= 0) return [];
        return [{ partition, origin: [row - partition.offset[0], column - partition.offset[1]] as const,
            shape: [height, width] as const, target: [row - window.origin[0], column - window.origin[1]] as const }];
    });
}

export interface RasterChunk {
    /** Copied into the float64 window, so compact float32 chunks are accepted. */
    readonly values: Float32Array | Float64Array;
    readonly origin: readonly number[];
    readonly shape: readonly number[];
}

/** Bounded native-grid read suitable for computation adapters; never reads display overviews. */
export async function readRasterMosaicWindow(plan: RasterMosaicPlan, instant: number, window: RasterWindow,
    readChunk: (partition: RasterMosaicPlan['partitions'][number], indices: [number, number]) => Promise<RasterChunk>,
    signal: AbortSignal): Promise<Float64Array> {
    signal.throwIfAborted();
    const parts = rasterWindowParts(plan, instant, window);
    const cells = window.shape[0] * window.shape[1];
    if (!Number.isSafeInteger(cells) || cells > 4 * 1024 * 1024) throw new Error('Raster window exceeds the 32 MiB limit; split the computation into smaller windows');
    const values = new Float64Array(cells).fill(NaN);
    for (const part of parts) {
        const [rows, columns] = part.partition.chunks;
        for (let row = Math.floor(part.origin[0] / rows); row <= Math.floor((part.origin[0] + part.shape[0] - 1) / rows); row++) {
            for (let column = Math.floor(part.origin[1] / columns); column <= Math.floor((part.origin[1] + part.shape[1] - 1) / columns); column++) {
                signal.throwIfAborted();
                const chunk = await readChunk(part.partition, [row, column]);
                signal.throwIfAborted();
                const height = Math.min(rows, part.partition.shape[0] - row * rows), width = Math.min(columns, part.partition.shape[1] - column * columns);
                if (chunk.origin.length !== 2 || chunk.shape.length !== 2 || chunk.origin[0] !== row * rows || chunk.origin[1] !== column * columns
                    || chunk.shape[0] !== height || chunk.shape[1] !== width || chunk.values.length !== height * width) throw new Error(`Invalid raster chunk: ${part.partition.id}`);
                const fromRow = Math.max(part.origin[0], chunk.origin[0]), toRow = Math.min(part.origin[0] + part.shape[0], chunk.origin[0] + height);
                const fromColumn = Math.max(part.origin[1], chunk.origin[1]), toColumn = Math.min(part.origin[1] + part.shape[1], chunk.origin[1] + width);
                for (let y = fromRow; y < toRow; y++) {
                    const start = (y - chunk.origin[0]) * width + fromColumn - chunk.origin[1];
                    const target = (part.target[0] + y - part.origin[0]) * window.shape[1] + part.target[1] + fromColumn - part.origin[1];
                    values.set(chunk.values.subarray(start, start + toColumn - fromColumn), target);
                }
            }
        }
    }
    return values;
}

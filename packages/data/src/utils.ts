/** Small, dependency-free helpers shared by the Observatory packages (safe to import from workers). */

/** True for plain JSON-like objects (not null, not arrays). */
export function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** The value as a plain object, or undefined when it is not one. */
export function asRecord(value: unknown): Record<string, unknown> | undefined {
    return isRecord(value) ? value : undefined;
}

/** Escapes one JSON Pointer (RFC 6901) reference token. */
export function escapeJsonPointerSegment(segment: string): string {
    return segment.replaceAll('~', '~0').replaceAll('/', '~1');
}

/**
 * Index of the first sorted value not below `value` (with `inclusive`, the first value above it), so
 * `values.slice(lowerBound(values, from), lowerBound(values, to))` selects the half-open range `[from, to)`.
 */
export function lowerBound(values: ArrayLike<number>, value: number, inclusive = false): number {
    let low = 0, high = values.length;
    while (low < high) {
        const middle = (low + high) >>> 1;
        if (values[middle]! < value || (inclusive && values[middle] === value)) low = middle + 1;
        else high = middle;
    }
    return low;
}

/** The error for a request that failed without an HTTP response: browsers report blocked cross-origin reads (CORS) this way. */
export function unreachableError(url: string, cause: unknown): Error {
    return new Error(`Could not read ${url}: the server is unreachable or does not allow access from web pages (CORS).`, { cause });
}

/**
 * `fetch` whose network failures (`TypeError` rejections) name the URL and their likely causes instead of a bare "Failed
 * to fetch". HTTP error statuses are returned as responses; aborts and other errors are rethrown unchanged.
 */
export async function fetchResource(input: string, init?: RequestInit): Promise<Response> {
    try {
        return await fetch(input, init);
    } catch (error) {
        if (init?.signal?.aborted || !(error instanceof TypeError)) throw error;
        throw unreachableError(input, error);
    }
}

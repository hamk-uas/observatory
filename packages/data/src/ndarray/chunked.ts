import { LazyResource } from '../lazy-resource.js';
import type { NdDataArray } from './types.js';

export interface DataChunkSource {
    readonly id: string;
    readonly href: string;
    /** Inclusive start and exclusive end, in Unix milliseconds. */
    readonly start: number;
    readonly end: number;
    /** Data-support envelope, independent of the coordinate/index range. null means not yet known. */
    readonly coverage?: readonly [number, number] | null;
}

export interface VariableRelation {
    readonly column: string;
    readonly relation: string;
    readonly [key: string]: unknown;
}

export interface ChunkVariable {
    readonly name: string;
    readonly metadata?: Readonly<Record<string, unknown>>;
    readonly related?: readonly VariableRelation[];
}

export interface DecodedDataChunk {
    readVariable(name: string): Promise<NdDataArray>;
    dispose?(): void;
}

export interface ChunkDecoder {
    open(source: DataChunkSource, context: { signal: AbortSignal; fetch: typeof fetch }): Promise<DecodedDataChunk>;
}

export interface LoadedDataChunk {
    readonly source: DataChunkSource;
    /** Borrowed arrays, owned by the cube. Do not dispose them individually. */
    readonly variables: ReadonlyMap<string, NdDataArray>;
    readonly measurements: ReadonlyMap<string, {
        readonly data: NdDataArray;
        readonly related: readonly { readonly metadata: VariableRelation; readonly data: NdDataArray }[];
    }>;
}

export type ChunkLoadEvent = { readonly status: 'loaded'; readonly chunk: LoadedDataChunk }
    | { readonly status: 'error'; readonly source: DataChunkSource; readonly error: unknown };

export interface ChunkStreamRequest {
    readonly variables: readonly string[];
    readonly start?: number;
    readonly end?: number;
    readonly signal?: AbortSignal;
}

export interface LazyDataCubeOptions {
    readonly sources: readonly DataChunkSource[];
    readonly variables: readonly ChunkVariable[];
    readonly decoder: ChunkDecoder;
    readonly fetch?: typeof fetch;
    /** Maximum simultaneous chunk opens. Defaults to unlimited, leaving request queuing to the fetch implementation. */
    readonly concurrency?: number;
}

interface ChunkLoad {
    readonly resource: LazyResource<DecodedDataChunk>;
    readonly controller: AbortController;
    interest: number;
}

function waitFor<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const abort = () => reject(signal.reason);
        signal.addEventListener('abort', abort, { once: true });
        promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => {
            signal.removeEventListener('abort', abort); reject(error);
        });
        if (signal.aborted) { signal.removeEventListener('abort', abort); abort(); }
    });
}

/** A session-owned, format-independent lazy cube. Spatial axes may be collapsed. */
export class LazyDataCube {
    readonly sources: readonly DataChunkSource[];
    readonly variables: ReadonlyMap<string, ChunkVariable>;
    readonly #options: LazyDataCubeOptions;
    readonly #controller = new AbortController();
    readonly #decoded = new Map<string, ChunkLoad>();
    readonly #arrays = new Map<string, Map<string, LazyResource<NdDataArray>>>();
    readonly #readers = new Map<string, number>();
    readonly #waiting: (() => void)[] = [];
    readonly #concurrency: number;
    #active = 0;

    constructor(options: LazyDataCubeOptions) {
        this.#options = options;
        this.#concurrency = options.concurrency ?? Infinity;
        if (this.#concurrency !== Infinity && (!Number.isInteger(this.#concurrency) || this.#concurrency < 1)) throw new Error('Concurrency must be a positive integer or Infinity');
        this.sources = [...options.sources].map(source => Object.freeze({ ...source })).sort((left, right) => left.start - right.start);
        const ids = new Set<string>();
        const hrefs = new Set<string>();
        for (const [index, source] of this.sources.entries()) {
            if (!Number.isFinite(source.start) || !Number.isFinite(source.end) || source.end <= source.start) throw new Error(`Invalid chunk interval: ${source.id}`);
            if (source.coverage && (!Number.isFinite(source.coverage[0]) || !Number.isFinite(source.coverage[1]) || source.coverage[1] <= source.coverage[0])) throw new Error(`Invalid chunk coverage: ${source.id}`);
            if (ids.has(source.id) || hrefs.has(source.href)) throw new Error(`Duplicate chunk id or href: ${source.id}`);
            if (index && this.sources[index - 1]!.end > source.start) throw new Error(`Overlapping chunks: ${source.id}`);
            ids.add(source.id); hrefs.add(source.href);
        }
        const variables = new Map<string, ChunkVariable>();
        for (const variable of options.variables) {
            if (!variable.name || variables.has(variable.name)) throw new Error(`Duplicate or empty variable name: ${variable.name}`);
            variables.set(variable.name, structuredClone(variable));
        }
        for (const variable of variables.values()) for (const related of variable.related ?? []) {
            if (!variables.has(related.column) || related.column === variable.name) throw new Error(`Invalid companion ${related.column} for ${variable.name}`);
        }
        this.variables = variables;
    }

    async #acquire(signal: AbortSignal): Promise<void> {
        signal.throwIfAborted();
        if (this.#active < this.#concurrency) { this.#active++; return; }
        await new Promise<void>((resolve, reject) => {
            const grant = () => { signal.removeEventListener('abort', abort); resolve(); };
            const abort = () => { const index = this.#waiting.indexOf(grant); if (index >= 0) this.#waiting.splice(index, 1); reject(signal.reason); };
            this.#waiting.push(grant);
            signal.addEventListener('abort', abort, { once: true });
        });
    }

    #release(): void {
        const next = this.#waiting.shift();
        if (next) next();
        else this.#active--;
    }

    async #open(source: DataChunkSource, signal: AbortSignal): Promise<DecodedDataChunk> {
        await this.#acquire(signal);
        try {
            const decoded = await this.#options.decoder.open(source, { signal, fetch: this.#options.fetch ?? fetch });
            if (signal.aborted) { decoded.dispose?.(); signal.throwIfAborted(); }
            return decoded;
        } finally {
            this.#release();
        }
    }

    #load(source: DataChunkSource): ChunkLoad {
        let load = this.#decoded.get(source.id);
        if (!load) {
            const controller = new AbortController();
            const signal = AbortSignal.any([this.#controller.signal, controller.signal]);
            load = { controller, interest: 0, resource: new LazyResource(() => this.#open(source, signal)) };
            this.#decoded.set(source.id, load);
        }
        return load;
    }

    /** Aborts a chunk download that every reader has given up on; cached chunks are kept. */
    #abandon(id: string, load: ChunkLoad): void {
        if (load.interest || !load.resource.loading || this.#decoded.get(id) !== load) return;
        this.#decoded.delete(id); this.#arrays.delete(id);
        load.controller.abort(new DOMException('Chunk is no longer requested', 'AbortError'));
    }

    #array(source: DataChunkSource, load: ChunkLoad, name: string): Promise<NdDataArray> {
        const decoded = load.resource;
        let arrays = this.#arrays.get(source.id);
        if (!arrays) { arrays = new Map(); this.#arrays.set(source.id, arrays); }
        let resource = arrays.get(name);
        if (!resource) {
            const chunk = decoded;
            resource = new LazyResource(async () => {
                const data = await chunk.get();
                this.#controller.signal.throwIfAborted();
                const array = await data.readVariable(name);
                if (this.#controller.signal.aborted) { array.dispose(); this.#controller.signal.throwIfAborted(); }
                return array;
            });
            arrays.set(name, resource);
        }
        return resource.get();
    }

    /** Builds requested measurements and their explicitly linked companions together. */
    async readChunk(id: string, names: readonly string[], signal?: AbortSignal): Promise<LoadedDataChunk> {
        const combined = signal ? AbortSignal.any([signal, this.#controller.signal]) : this.#controller.signal;
        combined.throwIfAborted();
        const source = this.sources.find(source => source.id === id);
        if (!source) throw new Error(`Unknown chunk: ${id}`);
        const required = new Set(names);
        for (const name of required) {
            const variable = this.variables.get(name);
            if (!variable) throw new Error(`Unknown variable: ${name}`);
            for (const relation of variable.related ?? []) required.add(relation.column);
        }
        this.#readers.set(id, (this.#readers.get(id) ?? 0) + 1);
        const load = this.#load(source);
        load.interest++;
        try {
            const entries = await waitFor(Promise.all([...required].map(async name => [name, await this.#array(source, load, name)] as const)), combined);
            const variables = new Map(entries);
            const measurements = new Map([...new Set(names)].map(name => [name, {
                data: variables.get(name)!,
                related: (this.variables.get(name)!.related ?? []).map(metadata => ({ metadata, data: variables.get(metadata.column)! })),
            }]));
            return { source, variables, measurements };
        } finally {
            const remaining = this.#readers.get(id)! - 1;
            if (remaining) this.#readers.set(id, remaining);
            else this.#readers.delete(id);
            // A macrotask lets a replacement request (e.g. a new time range) claim the download first.
            if (!--load.interest && load.resource.loading) setTimeout(() => this.#abandon(id, load), 0);
        }
    }

    /** Yields whole chunks in completion order. Failed assets remain explicit errors, not NaN samples. */
    async *stream(request: ChunkStreamRequest): AsyncGenerator<ChunkLoadEvent> {
        const callerSignal = request.signal ? AbortSignal.any([request.signal, this.#controller.signal]) : this.#controller.signal;
        callerSignal.throwIfAborted();
        for (const name of request.variables) if (!this.variables.has(name)) throw new Error(`Unknown variable: ${name}`);
        if ((request.start !== undefined && !Number.isFinite(request.start)) || (request.end !== undefined && !Number.isFinite(request.end))
            || (request.start !== undefined && request.end !== undefined && request.end <= request.start)) throw new Error('Invalid requested time interval');
        const sources = this.sources.filter(source => source.coverage === null
            || (source.coverage?.[1] ?? source.end) > (request.start ?? -Infinity) && (source.coverage?.[0] ?? source.start) < (request.end ?? Infinity));
        const streamController = new AbortController();
        const signal = AbortSignal.any([callerSignal, streamController.signal]);
        const ready: ChunkLoadEvent[] = [];
        let wake: (() => void) | undefined;
        let next = 0;
        let active = 0;
        let closed = false;
        const enqueue = () => {
            while (!closed && !signal.aborted && next < sources.length && active + ready.length < this.#concurrency) {
                const source = sources[next++]!;
                active++;
                this.readChunk(source.id, request.variables, signal).then(
                    chunk => ({ status: 'loaded' as const, chunk }),
                    error => ({ status: 'error' as const, source, error }),
                ).then(event => {
                    active--;
                    if (closed || signal.aborted) return;
                    ready.push(event);
                    enqueue();
                    wake?.();
                });
            }
        };
        try {
            enqueue();
            for (let delivered = 0; delivered < sources.length; delivered++) {
                callerSignal.throwIfAborted();
                if (!ready.length) await waitFor(new Promise<void>(resolve => { wake = resolve; }), callerSignal);
                wake = undefined;
                const nextEvent = ready.shift()!;
                enqueue();
                yield nextEvent;
                callerSignal.throwIfAborted();
            }
        } finally {
            closed = true;
            ready.length = 0;
            streamController.abort();
        }
    }

    /** Invalidates borrowed arrays for a completed chunk. Next access reloads it; in-flight chunks cannot be evicted. */
    async releaseChunk(id: string): Promise<void> {
        const decoded = this.#decoded.get(id)?.resource;
        const arrays = this.#arrays.get(id);
        if (this.#readers.has(id) || decoded?.loading || [...arrays?.values() ?? []].some(resource => resource.loading)) throw new Error(`Chunk is still loading: ${id}`);
        this.#decoded.delete(id); this.#arrays.delete(id);
        await Promise.all([...arrays?.values() ?? []].map(resource => resource.reset()?.then(array => array.dispose(), () => {})));
        await decoded?.reset()?.then(chunk => chunk.dispose?.(), () => {});
    }

    /** Releases cached arrays and decoded files, aborting session-owned work. Idempotent. */
    dispose(): void {
        if (this.#controller.signal.aborted) return;
        this.#controller.abort(new DOMException('Data cube disposed', 'AbortError'));
        for (const arrays of this.#arrays.values()) for (const resource of arrays.values()) resource.reset()?.then(array => array.dispose(), () => {});
        for (const { resource } of this.#decoded.values()) resource.reset()?.then(chunk => chunk.dispose?.(), () => {});
        this.#arrays.clear(); this.#decoded.clear();
    }
}
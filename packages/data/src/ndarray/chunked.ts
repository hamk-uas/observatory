import { LazyResource } from '../lazy-resource.js';
import type { NdDataArray } from './types.js';

export interface DataChunkSource {
    readonly id: string;
    readonly href: string;
    /** Inclusive start and exclusive end, in Unix milliseconds. */
    readonly start: number;
    readonly end: number;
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
    readonly concurrency?: number;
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
    readonly #decoded = new Map<string, LazyResource<DecodedDataChunk>>();
    readonly #arrays = new Map<string, Map<string, LazyResource<NdDataArray>>>();
    readonly #readers = new Map<string, number>();
    readonly #waiting: (() => void)[] = [];
    readonly #concurrency: number;
    #active = 0;

    constructor(options: LazyDataCubeOptions) {
        this.#options = options;
        this.#concurrency = options.concurrency ?? 3;
        if (!Number.isInteger(this.#concurrency) || this.#concurrency < 1) throw new Error('Concurrency must be a positive integer');
        this.sources = [...options.sources].map(source => Object.freeze({ ...source })).sort((left, right) => left.start - right.start);
        const ids = new Set<string>();
        const hrefs = new Set<string>();
        for (const [index, source] of this.sources.entries()) {
            if (!Number.isFinite(source.start) || !Number.isFinite(source.end) || source.end <= source.start) throw new Error(`Invalid chunk interval: ${source.id}`);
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

    async #open(source: DataChunkSource): Promise<DecodedDataChunk> {
        if (this.#active >= this.#concurrency) await waitFor(new Promise<void>(resolve => this.#waiting.push(resolve)), this.#controller.signal);
        else this.#active++;
        this.#controller.signal.throwIfAborted();
        try {
            const decoded = await this.#options.decoder.open(source, { signal: this.#controller.signal, fetch: this.#options.fetch ?? fetch });
            if (this.#controller.signal.aborted) { decoded.dispose?.(); this.#controller.signal.throwIfAborted(); }
            return decoded;
        } finally {
            const next = this.#waiting.shift();
            if (next) next();
            else this.#active--;
        }
    }

    #array(source: DataChunkSource, name: string): Promise<NdDataArray> {
        let decoded = this.#decoded.get(source.id);
        if (!decoded) { decoded = new LazyResource(() => this.#open(source)); this.#decoded.set(source.id, decoded); }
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
        try {
            const entries = await waitFor(Promise.all([...required].map(async name => [name, await this.#array(source, name)] as const)), combined);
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
        }
    }

    /** Yields whole chunks in completion order. Failed assets remain explicit errors, not NaN samples. */
    async *stream(request: ChunkStreamRequest): AsyncGenerator<ChunkLoadEvent> {
        const signal = request.signal ? AbortSignal.any([request.signal, this.#controller.signal]) : this.#controller.signal;
        signal.throwIfAborted();
        for (const name of request.variables) if (!this.variables.has(name)) throw new Error(`Unknown variable: ${name}`);
        if ((request.start !== undefined && !Number.isFinite(request.start)) || (request.end !== undefined && !Number.isFinite(request.end))
            || (request.start !== undefined && request.end !== undefined && request.end <= request.start)) throw new Error('Invalid requested time interval');
        const sources = this.sources.filter(source => source.end > (request.start ?? -Infinity) && source.start < (request.end ?? Infinity));
        const pending = new Map<string, Promise<{ id: string; event: ChunkLoadEvent }>>();
        let next = 0;
        const enqueue = () => {
            while (next < sources.length && pending.size < this.#concurrency) {
                const source = sources[next++]!;
                pending.set(source.id, this.readChunk(source.id, request.variables, signal).then(
                    chunk => ({ id: source.id, event: { status: 'loaded' as const, chunk } }),
                    error => ({ id: source.id, event: { status: 'error' as const, source, error } }),
                ));
            }
        };
        enqueue();
        while (pending.size) {
            const { id, event } = await waitFor(Promise.race(pending.values()), signal);
            pending.delete(id);
            yield event;
            signal.throwIfAborted();
            enqueue();
        }
    }

    /** Invalidates borrowed arrays for a completed chunk. Next access reloads it; in-flight chunks cannot be evicted. */
    async releaseChunk(id: string): Promise<void> {
        const decoded = this.#decoded.get(id);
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
        for (const resource of this.#decoded.values()) resource.reset()?.then(chunk => chunk.dispose?.(), () => {});
        this.#arrays.clear(); this.#decoded.clear();
        for (const release of this.#waiting.splice(0)) release();
    }
}
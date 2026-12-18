import { lowerBound } from './utils.js';
import {
    aggregateTime, assertInstant, createTimeAxis, floorSampleIndex, parseTimeStep, regularTimeAxis, sampleTime,
    updateCFTimeCellMethod, type TemporalAggregationState, type TimeAxis, type TimeSampling,
} from './temporal.js';
import {
    assertCorrelationAssumption, concatenateUncertaintyStates, pickUncertaintyState,
    type CorrelationAssumption, type UncertaintyInterval, type UncertaintyState,
} from './uncertainty.js';

export type { CorrelationAssumption, UncertaintyInterval, UncertaintyState } from './uncertainty.js';

export type ComputationRange = readonly [number, number];
export type ComputationNode =
    | { readonly id: string; readonly kind: 'source'; readonly source: string }
    | { readonly id: string; readonly kind: 'variable'; readonly input: string; readonly variable: string }
    | {
        readonly id: string;
        readonly kind: 'temporal-mean' | 'temporal-sum';
        readonly input: string;
        readonly sampling: TimeSampling;
        readonly partial?: 'allow' | 'reject';
        readonly splitTotals?: 'proportional';
        /** Explicit temporal correlation assumption (`'independent'` | `'correlated'`); no default when metadata lacks temporal correlation. */
        readonly temporalCorrelation?: CorrelationAssumption;
    };
export interface ComputationGraph { readonly nodes: readonly ComputationNode[]; readonly output: string }

/** Borrowed, immutable-by-contract buffers. Raster cells are time-major; scalar series have width 1. */
export interface TemporalSeries {
    readonly axis: TimeAxis;
    readonly values: Float64Array;
    readonly width: number;
    readonly attrs: Readonly<Record<string, unknown>>;
    readonly aggregation?: TemporalAggregationState;
    readonly coverage?: Float64Array;
    readonly counts?: Uint32Array;
    readonly uncertainty?: UncertaintyState;
    readonly uncertaintyIntervals?: readonly UncertaintyInterval[];
}
export interface ComputationSource {
    /** Read all observations whose support intersects range, including end-labelled intervals. */
    read(variable: string, range: ComputationRange, signal: AbortSignal): Promise<TemporalSeries>;
}
export interface ComputationProgress {
    readonly node: string;
    readonly completed: number;
    readonly total: number;
    readonly status: 'running' | 'completed' | 'cancelled' | 'failed';
}
export interface ComputationRequest {
    readonly range: ComputationRange;
    readonly signal?: AbortSignal;
    readonly onProgress?: (progress: ComputationProgress) => void;
}

interface Dependency { source: string; variable: string }
interface Plan {
    key: string;
    dependencies: Dependency[];
    node: Exclude<ComputationNode, { kind: 'source' }>;
    input?: Plan;
}
interface Entry {
    dependencies: Dependency[];
    controller: AbortController;
    promise: Promise<TemporalSeries>;
    users: number;
    settled: boolean;
    bytes: number;
}

const cancelled = (message = 'Computation cancelled') => new DOMException(message, 'AbortError');
const yieldTask = () => new Promise<void>(resolve => setTimeout(resolve, 0));
const WORK_SLICE_MS = 8;
const PROGRESS_INTERVAL_MS = 50;

function validateRange(range: ComputationRange): void {
    assertInstant(range[0]); assertInstant(range[1]);
    if (range[0] >= range[1]) throw new Error('Computation range must have positive length');
}

function validateSeries(series: TemporalSeries): void {
    if (!Number.isSafeInteger(series.width) || series.width < 1 || series.values.length !== series.axis.values.length * series.width) {
        throw new Error('Computation buffer does not match its time axis and cell width');
    }
    createTimeAxis(series.axis.values, series.axis);
    if ((series.axis.requiresAggregationState || series.attrs.temporal_aggregation !== undefined) && !series.aggregation) {
        throw new Error('Derived computation inputs require sufficient aggregation statistics');
    }
    for (const values of [series.coverage, series.counts]) {
        if (values && values.length !== series.values.length) throw new Error('Computation diagnostics do not match values');
    }
    if (series.uncertainty) {
        for (const slot of series.uncertainty.slots) {
            if (slot.values.length !== series.values.length || (slot.signedValues && slot.signedValues.length !== series.values.length)) {
                throw new Error('Computation uncertainty slot does not match values');
            }
        }
    }
    if (series.uncertaintyIntervals) {
        for (const interval of series.uncertaintyIntervals) {
            if (interval.lower.length !== series.values.length || interval.upper.length !== series.values.length) {
                throw new Error('Computation uncertainty interval does not match values');
            }
        }
    }
}

function compile(graph: ComputationGraph): Plan {
    const nodes = new Map<string, ComputationNode>();
    for (const node of graph.nodes) {
        if (!node.id || nodes.has(node.id)) throw new Error(`Duplicate or empty computation node id: ${node.id}`);
        nodes.set(node.id, node);
    }
    const visiting = new Set<string>();
    const plans = new Map<string, Plan>();
    const visit = (id: string): Plan => {
        if (visiting.has(id)) throw new Error(`Computation cycle at ${id}`);
        const cached = plans.get(id);
        if (cached) return cached;
        const node = nodes.get(id);
        if (!node) throw new Error(`Unknown computation node: ${id}`);
        visiting.add(id);
        let plan: Plan;
        if (node.kind === 'variable') {
            const source = nodes.get(node.input);
            if (source?.kind !== 'source' || !source.source || !node.variable) throw new Error('A variable node requires a source node and a variable name');
            plan = { node, key: JSON.stringify(['variable', source.source, node.variable]), dependencies: [{ source: source.source, variable: node.variable }] };
        } else if (node.kind === 'temporal-mean' || node.kind === 'temporal-sum') {
            sampleTime(node.sampling, 0);
            if (node.partial !== undefined && !['allow', 'reject'].includes(node.partial)) throw new Error('Invalid partial-coverage policy');
            if (node.splitTotals !== undefined && node.splitTotals !== 'proportional') throw new Error('Invalid total-splitting policy');
            if (node.temporalCorrelation !== undefined) assertCorrelationAssumption(node.temporalCorrelation, 'temporalCorrelation');
            const input = visit(node.input);
            plan = { node, input, dependencies: input.dependencies, key: JSON.stringify([
                node.kind, input.key, node.sampling.origin, node.sampling.step,
                node.sampling.timezoneOffsetMinutes ?? 0, node.partial ?? 'reject',
                node.splitTotals ?? null, node.temporalCorrelation ?? null,
            ]) };
        } else {
            throw new Error(`Node ${id} does not produce a temporal variable`);
        }
        visiting.delete(id);
        plans.set(id, plan);
        return plan;
    };
    for (const node of nodes.values()) if (node.kind !== 'source') visit(node.id);
    return visit(graph.output);
}

function pickSeries(series: TemporalSeries, indices: readonly number[]): TemporalSeries {
    const cells = indices.flatMap(index => Array.from({ length: series.width }, (_, cell) => index * series.width + cell));
    const pick = (values: Float64Array) => Float64Array.from(indices, index => values[index]!);
    const axis = series.axis;
    const uncertainty = pickUncertaintyState(series.uncertainty, indices, series.width);
    const uncertaintyIntervals = series.uncertaintyIntervals?.map(interval => ({
        ...interval,
        lower: Float64Array.from(cells, index => interval.lower[index]!),
        upper: Float64Array.from(cells, index => interval.upper[index]!),
    }));
    return {
        ...series,
        axis: {
            ...axis, values: pick(axis.values), nominalValues: axis.nominalValues && pick(axis.nominalValues),
            bounds: axis.bounds && { start: pick(axis.bounds.start), end: pick(axis.bounds.end) },
            cellBounds: axis.cellBounds && { start: pick(axis.cellBounds.start), end: pick(axis.cellBounds.end) },
        },
        values: Float64Array.from(cells, index => series.values[index]!),
        coverage: series.coverage && Float64Array.from(cells, index => series.coverage![index]!),
        counts: series.counts && Uint32Array.from(cells, index => series.counts![index]!),
        aggregation: series.aggregation && {
            ...series.aggregation,
            sums: Float64Array.from(cells, index => series.aggregation!.sums[index]!),
            weights: Float64Array.from(cells, index => series.aggregation!.weights[index]!),
            counts: Uint32Array.from(cells, index => series.aggregation!.counts[index]!),
        },
        ...(uncertainty !== undefined ? { uncertainty } : {}),
        ...(uncertaintyIntervals !== undefined ? { uncertaintyIntervals } : {}),
    };
}


/** Snapshot adapter for loaded tables or time-major raster buffers; no network or browser dependencies. */
export function createMemoryComputationSource(variables: ReadonlyMap<string, TemporalSeries>): ComputationSource {
    const snapshots = new Map([...variables].map(([name, series]) => {
        validateSeries(series);
        const bounds = series.axis.bounds;
        const ordered = !bounds || bounds.start.every((start, i) => !i || (start >= bounds.start[i - 1]! && bounds.end[i]! >= bounds.end[i - 1]!));
        return [name, { series, ordered }] as const;
    }));
    return {
        async read(variable, range, signal) {
            signal.throwIfAborted();
            validateRange(range);
            const snapshot = snapshots.get(variable);
            if (!snapshot) throw new Error(`Unknown computation variable: ${variable}`);
            const { series, ordered } = snapshot;
            const { values, bounds } = series.axis;
            const first = ordered ? lowerBound(bounds?.end ?? values, range[0], !!bounds) : 0;
            const end = ordered ? lowerBound(bounds?.start ?? values, range[1]) : values.length;
            const indices: number[] = [];
            for (let i = first; i < end; i++) {
                if (bounds ? bounds.start[i]! < range[1] && bounds.end[i]! > range[0] : values[i]! >= range[0] && values[i]! < range[1]) indices.push(i);
            }
            return pickSeries(series, indices);
        },
    };
}

function concatenate(parts: readonly TemporalSeries[]): TemporalSeries {
    const first = parts[0];
    if (!first) throw new Error('Cannot concatenate no computation results');
    if (parts.length === 1) return first;
    if (parts.some(part => part.width !== first.width || part.aggregation?.weighting !== first.aggregation?.weighting
        || part.aggregation?.method !== first.aggregation?.method)) throw new Error('Incompatible computation blocks');
    const join = (get: (part: TemporalSeries) => Float64Array): Float64Array => {
        const output = new Float64Array(parts.reduce((size, part) => size + get(part).length, 0));
        let offset = 0;
        for (const part of parts) { const values = get(part); output.set(values, offset); offset += values.length; }
        return output;
    };
    const uncertainty = concatenateUncertaintyStates(parts.map(part => part.uncertainty), parts.map(part => part.values.length));
    return {
        ...first,
        axis: {
            ...first.axis, values: join(part => part.axis.values), nominalValues: undefined, cellBounds: undefined,
            bounds: { start: join(part => part.axis.bounds!.start), end: join(part => part.axis.bounds!.end) },
        },
        values: join(part => part.values),
        coverage: join(part => part.coverage!),
        counts: Uint32Array.from(join(part => Float64Array.from(part.counts!))),
        aggregation: {
            ...first.aggregation!,
            sums: join(part => part.aggregation!.sums), weights: join(part => part.aggregation!.weights),
            counts: Uint32Array.from(join(part => Float64Array.from(part.aggregation!.counts))),
        },
        ...(uncertainty !== undefined ? { uncertainty } : {}),
    };
}

function bufferBytes(series: TemporalSeries): number {
    const buffers = new Set<ArrayBufferLike>();
    for (const values of [
        series.values, series.axis.values, series.axis.nominalValues, series.axis.bounds?.start, series.axis.bounds?.end,
        series.axis.cellBounds?.start, series.axis.cellBounds?.end, series.coverage, series.counts,
        series.aggregation?.sums, series.aggregation?.weights, series.aggregation?.counts,
        series.uncertainty?.omittedProductTerm,
        ...(series.uncertaintyIntervals?.flatMap(interval => [interval.lower, interval.upper]) ?? []),
        ...(series.uncertainty?.slots.flatMap(slot => [
            slot.values, slot.signedValues,
            typeof slot.correlation.time === 'object' && slot.correlation.time.kind === 'matrix' ? slot.correlation.time.values : undefined,
        ]) ?? []),
    ]) if (values) buffers.add(values.buffer);
    return [...buffers].reduce((bytes, buffer) => bytes + buffer.byteLength, 0);
}

/** Demand-driven temporal DAG evaluator. Equivalent nodes share work across graph instances and consumers. */
export class ComputationRuntime {
    readonly #sources = new Map<string, ComputationSource>();
    readonly #entries = new Map<string, Entry>();
    readonly #evaluations = new Set<{ dependencies: Dependency[]; controller: AbortController }>();
    readonly #maxBytes: number;
    readonly #maxEntries: number;
    #bytes = 0;
    #disposed = false;
    #hits = 0;
    #computations = 0;
    #yieldDeadline = performance.now() + WORK_SLICE_MS;
    #yielding?: Promise<void>;

    constructor(options: { maxCacheBytes?: number; maxCacheEntries?: number } = {}) {
        this.#maxBytes = options.maxCacheBytes ?? 32 * 1024 * 1024;
        this.#maxEntries = options.maxCacheEntries ?? 4096;
        if (!Number.isSafeInteger(this.#maxBytes) || this.#maxBytes < 0 || !Number.isSafeInteger(this.#maxEntries) || this.#maxEntries < 0) throw new Error('Invalid computation cache limits');
    }

    get cacheInfo() {
        return { entries: this.#entries.size, pending: [...this.#entries.values()].filter(entry => !entry.settled).length, bytes: this.#bytes, hits: this.#hits, computations: this.#computations };
    }

    setSource(id: string, source: ComputationSource): void {
        if (this.#disposed || !id) throw new Error('Cannot register computation source');
        this.invalidateSource(id);
        this.#sources.set(id, source);
    }

    invalidateSource(id: string, variables?: ReadonlySet<string>): void {
        for (const evaluation of this.#evaluations) {
            if (evaluation.dependencies.some(dep => dep.source === id && (!variables || variables.has(dep.variable)))) {
                evaluation.controller.abort(cancelled('Computation source changed'));
            }
        }
        for (const [key, entry] of this.#entries) {
            if (entry.dependencies.some(dep => dep.source === id && (!variables || variables.has(dep.variable)))) this.#remove(key, entry);
        }
    }

    removeSource(id: string): void { this.invalidateSource(id); this.#sources.delete(id); }

    dispose(): void {
        this.#disposed = true;
        for (const evaluation of this.#evaluations) evaluation.controller.abort(cancelled('Computation runtime disposed'));
        this.#evaluations.clear();
        for (const [key, entry] of this.#entries) this.#remove(key, entry);
        this.#sources.clear();
    }

    async evaluate(graph: ComputationGraph, request: ComputationRequest): Promise<TemporalSeries> {
        if (this.#disposed) throw new Error('Computation runtime is disposed');
        validateRange(request.range);
        const plan = compile(structuredClone(graph));
        const evaluation = { dependencies: plan.dependencies, controller: new AbortController() };
        this.#evaluations.add(evaluation);
        const signal = request.signal ? AbortSignal.any([request.signal, evaluation.controller.signal]) : evaluation.controller.signal;
        let completed = 0, total = 1;
        let lastProgress = performance.now();
        const report = (status: ComputationProgress['status']) => request.onProgress?.({ node: plan.node.id, completed, total, status });
        try {
            signal.throwIfAborted();
            const rawRanges = this.#ranges(plan, request.range);
            const ranges = plan.node.kind !== 'variable'
                && rawRanges.length > 1
                && (plan.node.splitTotals === 'proportional' || (plan.input?.node.kind !== 'variable' && plan.node.temporalCorrelation !== undefined))
                ? [[rawRanges[0]![0], rawRanges.at(-1)![1]] as const]
                : rawRanges;
            total = ranges.length;
            report('running');
            const parts: TemporalSeries[] = [];
            for (const range of ranges) {
                signal.throwIfAborted();
                parts.push(await this.#evaluateBlock(plan, range, signal));
                completed++;
                if (completed % 32 === 0) {
                    const now = performance.now();
                    if (now - lastProgress >= PROGRESS_INTERVAL_MS) { report('running'); lastProgress = now; }
                    const pause = this.#cooperate();
                    if (pause) await pause;
                }
            }
            signal.throwIfAborted();
            const result = plan.node.kind === 'variable' ? parts[0]! : concatenate(parts);
            report('completed');
            return result;
        } catch (error) {
            report(signal.aborted || (error instanceof Error && error.name === 'AbortError') ? 'cancelled' : 'failed');
            throw error;
        } finally {
            this.#evaluations.delete(evaluation);
        }
    }

    #cooperate(): Promise<void> | undefined {
        if (this.#yielding) return this.#yielding;
        if (performance.now() < this.#yieldDeadline) return undefined;
        // Timer yielding is clamped by browsers. Spend a time slice on useful work between yields.
        this.#yielding = yieldTask().then(() => {
            this.#yieldDeadline = performance.now() + WORK_SLICE_MS;
            this.#yielding = undefined;
        });
        return this.#yielding;
    }

    #ranges(plan: Plan, range: ComputationRange): ComputationRange[] {
        if (plan.node.kind === 'variable') return [range];
        const sampling = plan.node.sampling;
        const first = floorSampleIndex(sampling, range[0]);
        const last = floorSampleIndex(sampling, range[1] - 1);
        if (last - first + 1 > 100_000) throw new Error('Computation request exceeds 100,000 output bins');
        return Array.from({ length: last - first + 1 }, (_, index) => [sampleTime(sampling, first + index), sampleTime(sampling, first + index + 1)] as const);
    }

    #evaluateBlock(plan: Plan, range: ComputationRange, signal: AbortSignal): Promise<TemporalSeries> {
        const key = JSON.stringify([plan.key, range]);
        return this.#acquire(key, plan.dependencies, signal, async sharedSignal => {
            sharedSignal.throwIfAborted();
            if (plan.node.kind === 'variable') {
                const dependency = plan.dependencies[0]!;
                const source = this.#sources.get(dependency.source);
                if (!source) throw new Error(`Unknown computation source: ${dependency.source}`);
                const result = await source.read(dependency.variable, range, sharedSignal);
                validateSeries(result);
                return result;
            }
            const input = plan.input!;
            const inputRanges = this.#ranges(input, range);
            const parts: TemporalSeries[] = [];
            // Retain inter-bin correlation matrices across chained aggregations when propagating uncertainty or splitting interval totals.
            if (input.node.kind !== 'variable' && inputRanges.length > 1 && (input.node.splitTotals === 'proportional' || plan.node.temporalCorrelation !== undefined)) {
                parts.push(await this.#evaluateBlock(input, [inputRanges[0]![0], inputRanges.at(-1)![1]], sharedSignal));
            } else {
                for (const inputRange of inputRanges) parts.push(await this.#evaluateBlock(input, inputRange, sharedSignal));
            }
            const source = parts.length === 1 ? parts[0]! : concatenate(parts);
            const sampling = plan.node.sampling;
            const firstBin = floorSampleIndex(sampling, range[0]);
            const lastBin = floorSampleIndex(sampling, range[1] - 1);
            const target = regularTimeAxis(sampling, lastBin - firstBin + 1, firstBin);
            const method = plan.node.kind === 'temporal-sum' ? 'sum' : 'mean';
            const result = aggregateTime(source.values, source.axis, target, {
                method, width: source.width, partial: plan.node.partial, splitTotals: plan.node.splitTotals,
                sourceAggregation: source.aggregation,
                uncertainty: source.uncertainty,
                temporalCorrelation: plan.node.temporalCorrelation,
            });
            const attrs = Object.fromEntries(Object.entries(source.attrs).filter(([key]) => ![
                '_FillValue', 'missing_value', 'scale_factor', 'add_offset', 'sampling_period_ms', 'sampling_calendar_step',
                'obs:nominal_step', 'obs:alignment_tolerance',
            ].includes(key)));
            const methods = attrs['cf:cell_methods'];
            if (Array.isArray(methods)) {
                const index = Array.isArray(attrs.dimensions) ? attrs.dimensions.indexOf('time') : methods.length === 1 ? 0 : -1;
                if (index >= 0) attrs['cf:cell_methods'] = methods.map((value, at) => at !== index ? value
                    : typeof value === 'string' && value.includes(':') ? updateCFTimeCellMethod(value, 'time', method) : method);
            }
            const { unit, count } = parseTimeStep(sampling.step);
            const offsetUnit = { year: 'years', month: 'months', day: 'days', hour: 'hours', minute: 'minutes', second: 'seconds', millisecond: 'milliseconds' }[unit];
            return {
                ...result, width: source.width,
                attrs: { ...attrs, cell_methods: updateCFTimeCellMethod(source.attrs.cell_methods, 'time', method),
                    ...(source.attrs.cell_methods !== undefined ? { source_cell_methods: source.attrs.cell_methods } : {}),
                    'obs:integration': { start: {}, end: { [offsetUnit]: count } }, 'obs:timezone_offset': sampling.timezoneOffsetMinutes ?? 0,
                    'obs:origin': new Date(sampling.origin).toISOString(), sampling_step: sampling.step,
                    ...(unit === 'month' || unit === 'year' ? { sampling_calendar_step: sampling.step } : { sampling_period_ms: range[1] - range[0] }),
                    temporal_aggregation: method, temporal_weighting: result.aggregation.weighting, temporal_time_scale: 'UTC/Unix milliseconds' },
            };
        });
    }

    #acquire(key: string, dependencies: Dependency[], signal: AbortSignal, run: (signal: AbortSignal) => Promise<TemporalSeries>): Promise<TemporalSeries> {
        signal.throwIfAborted();
        let entry = this.#entries.get(key);
        if (entry) {
            this.#hits++;
            this.#entries.delete(key); this.#entries.set(key, entry);
        } else {
            this.#computations++;
            const controller = new AbortController();
            const created: Entry = { dependencies, controller, users: 0, settled: false, bytes: 0, promise: Promise.resolve().then(async () => {
                const pause = this.#cooperate();
                if (pause) await pause;
                controller.signal.throwIfAborted();
                return run(controller.signal);
            }) };
            created.promise = created.promise.then(result => {
                controller.signal.throwIfAborted();
                created.settled = true;
                if (this.#entries.get(key) === created) {
                    created.bytes = bufferBytes(result); this.#bytes += created.bytes;
                    this.#evict();
                }
                return result;
            }).catch(error => {
                created.settled = true;
                if (this.#entries.get(key) === created) this.#remove(key, created);
                throw error;
            });
            entry = created;
            this.#entries.set(key, entry);
        }
        const shared = entry;
        shared.users++;
        return new Promise<TemporalSeries>((resolve, reject) => {
            const cleanup = () => {
                signal.removeEventListener('abort', abort);
                shared.controller.signal.removeEventListener('abort', invalidated);
            };
            const abort = () => { cleanup(); reject(signal.reason ?? cancelled()); };
            const invalidated = () => { cleanup(); reject(shared.controller.signal.reason ?? cancelled()); };
            signal.addEventListener('abort', abort, { once: true });
            shared.controller.signal.addEventListener('abort', invalidated, { once: true });
            shared.promise.then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
        }).finally(() => {
            shared.users--;
            if (!shared.users && !shared.settled && this.#entries.get(key) === shared) this.#remove(key, shared);
        });
    }

    #remove(key: string, entry: Entry): void {
        this.#entries.delete(key); this.#bytes -= entry.bytes;
        if (!entry.settled) entry.controller.abort(cancelled('Computation invalidated or no longer requested'));
    }

    #evict(): void {
        for (const [key, entry] of this.#entries) {
            if (this.#bytes <= this.#maxBytes && this.#entries.size <= this.#maxEntries) break;
            if (entry.settled) this.#remove(key, entry);
        }
    }
}

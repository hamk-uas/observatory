import { divideUnits, parseUnit } from './units.js';
import { isRecord } from './utils.js';
import type { TemporalAggregationOptions, TimeAxis } from './temporal.js';

/** User- or caller-specified correlation assumption along an axis whose correlation is not declared in metadata. */
export type CorrelationAssumption = 'independent' | 'correlated';

/**
 * Error-correlation parameterisation along one or more dimensions, aligned with CoMet punpy / obsarray (UNC v0.1 and
 * draft v0.2 / proposed CF Chapter 10):
 * - `'independent'`: identity correlation matrix (punpy `'rand'`, UNC v0.1 `'random'`, UNC v0.2 `'independent'`).
 * - `'correlated'`: all-ones correlation matrix, 100% correlated (punpy `'syst'`, UNC v0.1 `'systematic'`, UNC v0.2 `'common'`).
 * - `matrix`: explicit square correlation matrix `size x size` in row-major order, or a named dataset variable holding it.
 * - `kernel`: structured parametric correlation form (e.g. `triangular`, `exponential` with radius/length parameters).
 */
export type DimensionCorrelation =
    | 'independent'
    | 'correlated'
    | { readonly kind: 'matrix'; readonly variable?: string; readonly size?: number; readonly values?: Float64Array }
    | { readonly kind: 'kernel'; readonly form: string; readonly params?: readonly (number | string)[]; readonly units?: readonly string[] };

/** Component classification compatible with punpy's `propagate_ds` (`random`, `systematic`, `structured`) and CF `standard_error`. */
export type UncertaintyComponentRole = 'standard_error' | 'random' | 'systematic' | 'structured';

export type UncertaintyRepresentation = 'absolute' | 'relative' | 'percent';

/** How completely a variable's or derived result's uncertainty is characterised. */
export type UncertaintyCharacterisation = 'exact' | 'neglected' | 'unknown' | 'partially_characterised' | 'characterised';

export type UncertaintyProvenance = 'declared' | 'selected';

/** Metadata description of one uncertainty component attached to a data variable. */
export interface DeclaredUncertaintyComponent {
    readonly variable: string;
    readonly role: UncertaintyComponentRole;
    readonly label?: string;
    readonly representation: UncertaintyRepresentation;
    readonly coverageFactor: number;
    readonly coverageProbability?: number;
    readonly distribution?: string;
    readonly correlation: Readonly<Record<string, DimensionCorrelation>>;
    readonly provenance: UncertaintyProvenance;
    readonly convention?: 'cf' | 'unc-v0.1' | 'unc-v0.2' | 'stac-cf' | 'obs-legacy' | 'selected';
}

/**
 * One propagated uncertainty component / error effect slot in a computation graph.
 *
 * `effectId` identifies the original error source (`<source>:<variable>:<component>`), never a graph/layer alias, so
 * rejoining paths (e.g. `x * x` or `(x1 + x2) - x1`) combine sensitivities before squaring rather than losing
 * correlation between stages.
 */
export interface UncertaintySlot {
    readonly effectId: string;
    readonly name: string;
    readonly role: UncertaintyComponentRole;
    /** Non-negative 1-sigma standard uncertainties (`|g * u|`) in the measurand's physical units. */
    readonly values: Float64Array;
    /** Signed sensitivity-weighted standard uncertainties (`g * u`), used to preserve sign inversions across linear combinations and 100% correlated reductions. */
    readonly signedValues?: Float64Array;
    /** Error correlation along remaining dimensions. Absent dimensions are undeclared and require an explicit assumption to reduce. */
    readonly correlation: Readonly<Record<string, DimensionCorrelation>>;
    readonly provenance: UncertaintyProvenance;
    /** Explicit correlation assumptions supplied along reduced dimensions (`dimension -> assumption`). */
    readonly assumptions?: Readonly<Record<string, CorrelationAssumption>>;
}

/** Uncertainty state carried alongside data values on a `TemporalSeries` or raster block. */
export interface UncertaintyState {
    readonly characterisation: UncertaintyCharacterisation;
    readonly slots: readonly UncertaintySlot[];
    /** Deliberately neglected geometric/structural error sources (e.g. `cell_area`, `mask_boundary`). */
    readonly neglected?: readonly string[];
    /** Uncharacterised data inputs contributing with non-zero sensitivity when `partially_characterised` or `unknown`. */
    readonly uncharacterised?: readonly string[];
    /** Exact Gaussian second-order product term (`sqrt(u_a^2 * u_b^2 + cov(a, b)^2)`) omitted by first-order LPU. */
    readonly omittedProductTerm?: Float64Array;
}

/**
 * Asymmetric uncertainty, quantile, or prediction interval (`[lower, upper]` in the measurand's physical units).
 * Used when a source publishes explicit lower/upper bounds (such as 25%–75% / 2.5%–97.5% quantiles or prediction bounds)
 * rather than symmetric Gaussian 1-sigma standard uncertainties.
 */
export interface UncertaintyInterval {
    readonly id: string;
    readonly label?: string;
    /** Fractional coverage probability in `(0, 1)` (e.g. `0.5` for 50%, `0.95` for 95%). */
    readonly coverage?: number;
    readonly lower: Float64Array;
    readonly upper: Float64Array;
    /** Optional source column names when backed by tabular lower/upper bound columns. */
    readonly columns?: readonly [string, string];
}

export function isCorrelationAssumption(value: unknown): value is CorrelationAssumption {
    return value === 'independent' || value === 'correlated';
}

export function assertCorrelationAssumption(value: unknown, label = 'correlation'): CorrelationAssumption {
    if (!isCorrelationAssumption(value)) {
        throw new Error(`Invalid ${label} assumption: expected "independent" or "correlated"`);
    }
    return value;
}

function splitTokens(value: unknown): string[] {
    if (typeof value === 'string') return value.trim().split(/\s+/).filter(Boolean);
    if (Array.isArray(value) && value.every(item => typeof item === 'string')) return value.map(item => item.trim()).filter(Boolean);
    return [];
}

function classifyRole(correlation: Readonly<Record<string, DimensionCorrelation>>, dims?: readonly string[], fallback: UncertaintyComponentRole = 'standard_error'): UncertaintyComponentRole {
    const entries = dims?.length ? dims.map(dim => correlation[dim]) : Object.values(correlation);
    if (!entries.length || entries.some(entry => entry === undefined)) return fallback;
    if (entries.every(entry => entry === 'independent')) return 'random';
    if (entries.every(entry => entry === 'correlated')) return 'systematic';
    return 'structured';
}

/**
 * Parses a UNC draft v0.2 / proposed CF Chapter 10 `error_correlation` attribute, e.g.
 * `"time: independent lat: lon: common"` or `"lat: corr_mat time: triangular (localization_radius: 15)"`.
 */
export function parseUNCv2ErrorCorrelation(value: string, knownVariables?: ReadonlySet<string>): Record<string, DimensionCorrelation> {
    const result: Record<string, DimensionCorrelation> = {};
    const text = value.trim();
    let pos = 0;
    const skipWs = () => { while (pos < text.length && /\s/.test(text[pos]!)) pos++; };
    const readParen = (): string => {
        let depth = 0;
        const start = pos;
        while (pos < text.length) {
            const ch = text[pos++]!;
            if (ch === '(') depth++;
            else if (ch === ')' && --depth === 0) return text.slice(start + 1, pos - 1);
        }
        return text.slice(start + 1);
    };
    const readToken = (): string => {
        const start = pos;
        while (pos < text.length && !/[\s()]/.test(text[pos]!)) pos++;
        return text.slice(start, pos);
    };

    while (pos < text.length) {
        skipWs();
        if (pos >= text.length) break;
        const dims: string[] = [];
        // Read dimension header: tokens up through the first `:`, plus any immediately following `<dim>:` tokens.
        while (pos < text.length && text[pos] !== '(') {
            const saved = pos;
            const tok = readToken();
            if (!tok) break;
            if (tok.endsWith(':')) {
                const dim = tok.slice(0, -1);
                if (dim) dims.push(dim);
                skipWs();
                // Continue collecting `<dim>:` tokens only when the next token itself ends with `:`.
                const peekSaved = pos;
                const nextTok = pos < text.length && text[pos] !== '(' ? readToken() : '';
                pos = peekSaved;
                if (nextTok.endsWith(':')) continue;
                break;
            }
            if (!dims.length) {
                dims.push(tok);
                skipWs();
                continue;
            }
            pos = saved;
            break;
        }
        skipWs();
        if (!dims.length || pos >= text.length) break;
        if (text[pos] === '(') {
            // Form 3 parenthetical comment: correlation is intentionally unspecified in structured form.
            readParen();
            continue;
        }
        const form = readToken();
        if (!form) break;
        skipWs();
        const parenContent = pos < text.length && text[pos] === '(' ? readParen() : undefined;
        let parsed: DimensionCorrelation;
        if (form === 'independent' || form === 'random') parsed = 'independent';
        else if (form === 'common' || form === 'systematic') parsed = 'correlated';
        else if (knownVariables?.has(form) || (!['triangular', 'exponential'].includes(form) && parenContent === undefined)) {
            parsed = { kind: 'matrix', variable: form };
        } else {
            const params: (number | string)[] = [];
            if (parenContent) {
                for (const part of parenContent.matchAll(/[^\s:]+:\s*([^\s]+)/g)) {
                    const num = Number(part[1]);
                    params.push(Number.isFinite(num) ? num : part[1]!);
                }
            }
            parsed = { kind: 'kernel', form, ...(params.length ? { params } : {}) };
        }
        for (const dim of dims) result[dim] = parsed;
    }
    return result;
}

/** Parses obsarray / punpy UNC v0.1 `err_corr_<i>_dim` and `err_corr_<i>_form` attributes (`i = 1..9`). */
export function parseUNCv1ErrorCorrelation(attrs: Readonly<Record<string, unknown>>): Record<string, DimensionCorrelation> {
    const result: Record<string, DimensionCorrelation> = {};
    for (let index = 1; index <= 9; index++) {
        const dims = splitTokens(attrs[`err_corr_${index}_dim`]);
        const form = attrs[`err_corr_${index}_form`];
        if (!dims.length || typeof form !== 'string' || !form.trim()) continue;
        const rawParams = attrs[`err_corr_${index}_params`];
        const params = Array.isArray(rawParams)
            ? rawParams.filter((item): item is number | string => typeof item === 'number' || typeof item === 'string')
            : typeof rawParams === 'number' || typeof rawParams === 'string' ? [rawParams] : [];
        const rawUnits = attrs[`err_corr_${index}_units`];
        const units = Array.isArray(rawUnits) ? rawUnits.map(String) : typeof rawUnits === 'string' && rawUnits ? [rawUnits] : [];
        let parsed: DimensionCorrelation;
        if (form === 'random' || form === 'independent') parsed = 'independent';
        else if (form === 'systematic' || form === 'common') parsed = 'correlated';
        else if (form === 'err_corr_matrix') parsed = { kind: 'matrix', ...(params[0] !== undefined ? { variable: String(params[0]) } : {}) };
        else parsed = { kind: 'kernel', form, ...(params.length ? { params } : {}), ...(units.length ? { units } : {}) };
        for (const dim of dims) result[dim] = parsed;
    }
    return result;
}

function unitText(attrs: Readonly<Record<string, unknown>>): string {
    const raw = attrs.units ?? attrs.unit;
    return typeof raw === 'string' ? raw.trim() : '';
}

function standardNameOf(attrs: Readonly<Record<string, unknown>>): string {
    const raw = attrs['cf:standard_name'] ?? attrs.standard_name;
    return typeof raw === 'string' ? raw.trim() : '';
}

/**
 * Checks unit compatibility between a data variable and an uncertainty variable, returning the multiplicative factor
 * that converts uncertainty values into the data variable's physical unit.
 */
export function uncertaintyUnitScale(dataUnit: unknown, uncUnit: unknown, representation: UncertaintyRepresentation): number {
    if (representation === 'percent') return 0.01;
    if (representation === 'relative') return 1;
    const left = typeof dataUnit === 'string' ? dataUnit.trim() : '';
    const right = typeof uncUnit === 'string' ? uncUnit.trim() : '';
    if (!left && !right) return 1;
    if (!left || !right) throw new Error(`Absolute uncertainty requires matching declared units (data: "${left || 'missing'}", uncertainty: "${right || 'missing'}")`);
    if (left === right) return 1;
    const ratio = divideUnits(parseUnit(right), parseUnit(left));
    if (ratio.factors.length > 0) throw new Error(`Incompatible uncertainty unit "${right}" for data unit "${left}"`);
    return ratio.scale;
}

export interface VariableMetadataDescriptor {
    readonly name: string;
    readonly dims?: readonly string[];
    readonly attrs: Readonly<Record<string, unknown>>;
    readonly related?: readonly { readonly column: string; readonly relation: string; readonly [key: string]: unknown }[];
}

/**
 * Discovers uncertainty components declared for each variable via standard conventions:
 * 1. UNC draft v0.2 / proposed CF Chapter 10 (`uncertainty_variables`, `error_correlation`, `coverage_interval`, ...)
 * 2. UNC v0.1 / CoMet obsarray (`unc_comps`, `err_corr_<i>_dim/form`)
 * 3. CF Conventions 1.13 (`ancillary_variables` referencing a `standard_error` variable)
 * 4. STAC CF Extension (`cf:standard_name: "<base>"` with a unique sibling `"<base> standard_error"` of equal dimensions)
 * 5. Existing `obs:related` `standard_error` entries when already present on legacy tables.
 */
export function discoverVariableUncertainties(variables: readonly VariableMetadataDescriptor[]): Map<string, DeclaredUncertaintyComponent[]> {
    const byName = new Map(variables.map(variable => [variable.name, variable]));
    const knownNames = new Set(byName.keys());
    const result = new Map<string, DeclaredUncertaintyComponent[]>();

    for (const variable of variables) {
        const components: DeclaredUncertaintyComponent[] = [];
        const seen = new Set<string>();
        const dataUnit = unitText(variable.attrs);

        // 1. UNC draft v0.2 / proposed CF Chapter 10
        for (const targetName of splitTokens(variable.attrs.uncertainty_variables)) {
            const target = byName.get(targetName);
            if (!target || targetName === variable.name || seen.has(targetName)) continue;
            seen.add(targetName);
            const uncUnit = unitText(target.attrs);
            const repAttr = target.attrs.uncertainty_representation;
            const representation: UncertaintyRepresentation = repAttr === 'relative_difference'
                ? (uncUnit === '%' ? 'percent' : 'relative') : 'absolute';
            const interval = target.attrs.coverage_interval;
            const rawFactor = typeof target.attrs.coverage_factor === 'number' && target.attrs.coverage_factor > 0 ? target.attrs.coverage_factor : 1;
            const dist = typeof target.attrs.probability_distribution === 'string' ? target.attrs.probability_distribution.trim() : undefined;
            const coverageFactor = interval === 'half_width' && dist?.startsWith('uniform') ? Math.sqrt(3) : rawFactor;
            const correlation = typeof target.attrs.error_correlation === 'string'
                ? parseUNCv2ErrorCorrelation(target.attrs.error_correlation, knownNames) : {};
            const compName = typeof target.attrs.uncertainty_component === 'string' ? target.attrs.uncertainty_component.trim() : undefined;
            const role = classifyRole(correlation, variable.dims, compName === 'random' ? 'random' : compName === 'systematic' ? 'systematic' : 'standard_error');
            components.push({
                variable: targetName,
                role,
                ...(compName && compName !== 'combined_uncertainty' ? { label: compName } : {}),
                representation,
                coverageFactor,
                ...(typeof target.attrs.coverage_probability === 'number' ? { coverageProbability: target.attrs.coverage_probability } : {}),
                ...(dist ? { distribution: dist } : {}),
                correlation,
                provenance: 'declared',
                convention: 'unc-v0.2',
            });
        }

        // 2. UNC v0.1 (obsarray / punpy digital effects tables)
        for (const targetName of splitTokens(variable.attrs.unc_comps)) {
            const target = byName.get(targetName);
            if (!target || targetName === variable.name || seen.has(targetName)) continue;
            seen.add(targetName);
            const uncUnit = unitText(target.attrs);
            const representation: UncertaintyRepresentation = uncUnit === '%' ? 'percent'
                : (!uncUnit && !!dataUnit ? 'relative' : 'absolute');
            const correlation = parseUNCv1ErrorCorrelation(target.attrs);
            const role = classifyRole(correlation, variable.dims, 'standard_error');
            const pdf = typeof target.attrs.pdf_shape === 'string' ? target.attrs.pdf_shape : undefined;
            components.push({
                variable: targetName,
                role,
                representation,
                coverageFactor: 1,
                ...(pdf ? { distribution: pdf } : {}),
                correlation,
                provenance: 'declared',
                convention: 'unc-v0.1',
            });
        }

        // 3. CF Conventions 1.13: ancillary_variables naming a standard_error variable
        const dataStd = standardNameOf(variable.attrs);
        for (const targetName of splitTokens(variable.attrs.ancillary_variables)) {
            const target = byName.get(targetName);
            if (!target || targetName === variable.name || seen.has(targetName)) continue;
            const targetStd = standardNameOf(target.attrs);
            const isStdError = targetStd === 'standard_error' || targetStd.endsWith(' standard_error');
            if (!isStdError) continue;
            if (dataStd && targetStd.endsWith(' standard_error') && targetStd.slice(0, -' standard_error'.length).trim() !== dataStd) continue;
            seen.add(targetName);
            const correlation = typeof target.attrs.error_correlation === 'string'
                ? parseUNCv2ErrorCorrelation(target.attrs.error_correlation, knownNames)
                : parseUNCv1ErrorCorrelation(target.attrs);
            const stdErrMult = typeof target.attrs.standard_error_multiplier === 'number' && target.attrs.standard_error_multiplier > 0
                ? target.attrs.standard_error_multiplier : 1;
            components.push({
                variable: targetName,
                role: classifyRole(correlation, variable.dims, 'standard_error'),
                representation: 'absolute',
                coverageFactor: stdErrMult,
                correlation,
                provenance: 'declared',
                convention: 'cf',
            });
        }

        // 4. STAC CF Extension: unique `<standard_name> standard_error` companion when ancillary_variables is absent in STAC
        if (!components.length && dataStd && !dataStd.includes(' ')) {
            const expectedStd = `${dataStd} standard_error`;
            const matches = variables.filter(candidate => {
                if (candidate.name === variable.name || standardNameOf(candidate.attrs) !== expectedStd) return false;
                if (variable.dims && candidate.dims && JSON.stringify(variable.dims) !== JSON.stringify(candidate.dims)) return false;
                const candidateUnit = unitText(candidate.attrs);
                if (dataUnit && candidateUnit) {
                    try { uncertaintyUnitScale(dataUnit, candidateUnit, 'absolute'); } catch { return false; }
                }
                return true;
            });
            if (matches.length === 1) {
                const target = matches[0]!;
                seen.add(target.name);
                components.push({
                    variable: target.name,
                    role: 'standard_error',
                    representation: 'absolute',
                    coverageFactor: 1,
                    correlation: {},
                    provenance: 'declared',
                    convention: 'stac-cf',
                });
            }
        }

        // 5. Existing legacy table companion relations (`standard_error`, `random_uncertainty`, `systematic_uncertainty`)
        const relations = variable.related ?? (Array.isArray(variable.attrs['obs:related']) ? variable.attrs['obs:related'] as VariableMetadataDescriptor['related'] : undefined) ?? [];
        for (const rel of relations) {
            if (!isRecord(rel) || typeof rel.column !== 'string' || seen.has(rel.column)) continue;
            if (!['standard_error', 'random_uncertainty', 'systematic_uncertainty'].includes(String(rel.relation))) continue;
            const target = byName.get(rel.column);
            if (!target || target.name === variable.name) continue;
            seen.add(target.name);
            const role: UncertaintyComponentRole = rel.relation === 'random_uncertainty' ? 'random'
                : rel.relation === 'systematic_uncertainty' ? 'systematic' : 'standard_error';
            const representation: UncertaintyRepresentation = rel.uncertainty_type === 'relative'
                ? (unitText(target.attrs) === '%' ? 'percent' : 'relative') : 'absolute';
            const multiplier = typeof rel.multiplier === 'number' && rel.multiplier > 0 ? rel.multiplier : 1;
            const correlation: Record<string, DimensionCorrelation> = role === 'random' && variable.dims
                ? Object.fromEntries(variable.dims.map(dim => [dim, 'independent' as const]))
                : role === 'systematic' && variable.dims
                    ? Object.fromEntries(variable.dims.map(dim => [dim, 'correlated' as const])) : {};
            components.push({
                variable: target.name,
                role,
                representation,
                coverageFactor: multiplier,
                correlation,
                provenance: rel.provenance === 'selected' ? 'selected' : 'declared',
                convention: rel.provenance === 'selected' ? 'selected' : 'obs-legacy',
            });
        }

        if (components.length) result.set(variable.name, components);
    }

    return result;
}

/** Converts raw companion uncertainty values into 1-sigma absolute standard uncertainties in the data variable's unit. */
export function toStandardUncertaintyValues(
    raw: ArrayLike<number>,
    dataValues: ArrayLike<number>,
    options: {
        readonly representation?: UncertaintyRepresentation;
        readonly coverageFactor?: number;
        readonly dataUnit?: unknown;
        readonly uncertaintyUnit?: unknown;
    } = {},
): Float64Array {
    if (raw.length !== dataValues.length) throw new Error('Uncertainty array length does not match data values');
    const representation = options.representation ?? 'absolute';
    const coverageFactor = options.coverageFactor ?? 1;
    if (!(coverageFactor > 0) || !Number.isFinite(coverageFactor)) throw new Error('Uncertainty coverageFactor must be positive and finite');
    const unitScale = uncertaintyUnitScale(options.dataUnit, options.uncertaintyUnit, representation);
    const out = new Float64Array(raw.length);
    for (let i = 0; i < raw.length; i++) {
        const data = dataValues[i]!;
        const unc = raw[i]!;
        if (Number.isNaN(data) || Number.isNaN(unc)) {
            out[i] = NaN;
            continue;
        }
        if (!Number.isFinite(data) || !Number.isFinite(unc)) throw new Error('Uncertainty and data values must be finite or NaN');
        if (unc < 0) throw new Error('Standard uncertainty values must be non-negative');
        const base = representation === 'absolute' ? unc * unitScale : Math.abs(data) * unc * unitScale;
        out[i] = base === 0 ? 0 : base / coverageFactor;
    }
    return out;
}

export function createUncertaintySlot(options: {
    readonly source: string;
    readonly variable: string;
    readonly component: DeclaredUncertaintyComponent;
    readonly rawValues: ArrayLike<number>;
    readonly dataValues: ArrayLike<number>;
    readonly dataUnit?: unknown;
    readonly uncertaintyUnit?: unknown;
}): UncertaintySlot {
    const values = toStandardUncertaintyValues(options.rawValues, options.dataValues, {
        representation: options.component.representation,
        coverageFactor: options.component.coverageFactor,
        dataUnit: options.dataUnit,
        uncertaintyUnit: options.uncertaintyUnit,
    });
    return {
        effectId: `${options.source}:${options.variable}:${options.component.variable}`,
        name: options.component.label ?? options.component.variable,
        role: options.component.role,
        values,
        signedValues: values.slice(),
        correlation: { ...options.component.correlation },
        provenance: options.component.provenance,
    };
}

/**
 * Combined 1-sigma standard uncertainty (`sqrt(sum(u_i^2))` across independent slots).
 * By default returns `undefined` for `unknown` or `partially_characterised` states unless `allowPartial` is true, so
 * callers never accidentally display partial uncertainty as total uncertainty without labelling it.
 */
export function combinedStandardUncertainty(
    state: UncertaintyState | undefined,
    length: number,
    dataValues?: ArrayLike<number>,
    options: { readonly allowPartial?: boolean } = {},
): Float64Array | undefined {
    if (!state || !state.slots.length) return undefined;
    if (state.characterisation === 'unknown') return undefined;
    if (state.characterisation === 'partially_characterised' && !options.allowPartial) return undefined;
    for (const slot of state.slots) {
        if (slot.values.length !== length) throw new Error('Uncertainty slot length disagrees with series length');
    }
    const out = new Float64Array(length);
    for (let i = 0; i < length; i++) {
        if (dataValues && Number.isNaN(dataValues[i]!)) { out[i] = NaN; continue; }
        let sumSq = 0;
        let missing = false;
        for (const slot of state.slots) {
            const u = slot.values[i]!;
            if (Number.isNaN(u)) { missing = true; break; }
            sumSq += u * u;
        }
        out[i] = missing ? NaN : Math.sqrt(sumSq);
    }
    return out;
}

/** Groups slots into random, systematic, structured, and total standard uncertainties, matching punpy's `propagate_ds`. */
export function groupedStandardUncertainties(state: UncertaintyState, dims: readonly string[], length: number): {
    readonly random?: Float64Array;
    readonly systematic?: Float64Array;
    readonly structured?: Float64Array;
    readonly total?: Float64Array;
} {
    const groups: Record<'random' | 'systematic' | 'structured', UncertaintySlot[]> = { random: [], systematic: [], structured: [] };
    for (const slot of state.slots) {
        const classified = classifyRole(slot.correlation, dims, slot.role);
        if (classified === 'random') groups.random.push(slot);
        else if (classified === 'systematic') groups.systematic.push(slot);
        else groups.structured.push(slot);
    }
    const rss = (slots: readonly UncertaintySlot[]) => slots.length
        ? combinedStandardUncertainty({ characterisation: 'characterised', slots }, length) : undefined;
    return {
        random: rss(groups.random),
        systematic: rss(groups.systematic),
        structured: rss(groups.structured),
        total: combinedStandardUncertainty(state, length, undefined, { allowPartial: true }),
    };
}

export function scaleUncertaintyState(state: UncertaintyState | undefined, factor: number): UncertaintyState | undefined {
    if (!state) return undefined;
    if (!Number.isFinite(factor)) throw new Error('Scale factor must be finite');
    const abs = Math.abs(factor);
    return {
        ...state,
        slots: state.slots.map(slot => ({
            ...slot,
            values: Float64Array.from(slot.values, value => value * abs),
            signedValues: slot.signedValues ? Float64Array.from(slot.signedValues, value => value * factor)
                : Float64Array.from(slot.values, value => value * factor),
        })),
        omittedProductTerm: state.omittedProductTerm && Float64Array.from(state.omittedProductTerm, value => value * abs),
    };
}

export function maskUncertaintyState(state: UncertaintyState | undefined, mask: ArrayLike<number>): UncertaintyState | undefined {
    if (!state) return undefined;
    const apply = (values: Float64Array) => Float64Array.from(values, (value, i) => mask[i] === 1 ? value : NaN);
    return {
        ...state,
        slots: state.slots.map(slot => ({
            ...slot,
            values: apply(slot.values),
            signedValues: slot.signedValues && apply(slot.signedValues),
        })),
        omittedProductTerm: state.omittedProductTerm && apply(state.omittedProductTerm),
    };
}

export function pickUncertaintyState(state: UncertaintyState | undefined, indices: readonly number[], width: number): UncertaintyState | undefined {
    if (!state) return undefined;
    const cells = indices.flatMap(index => Array.from({ length: width }, (_, cell) => index * width + cell));
    const pickCells = (values: Float64Array) => Float64Array.from(cells, cell => values[cell]!);
    return {
        ...state,
        slots: state.slots.map(slot => {
            const timeCorr = slot.correlation.time;
            let nextCorr = slot.correlation;
            if (isRecord(timeCorr) && timeCorr.kind === 'matrix' && timeCorr.values && timeCorr.size) {
                const size = indices.length;
                const sub = new Float64Array(size * size);
                for (let r = 0; r < size; r++) for (let c = 0; c < size; c++) {
                    sub[r * size + c] = timeCorr.values[indices[r]! * timeCorr.size + indices[c]!]!;
                }
                nextCorr = { ...slot.correlation, time: { kind: 'matrix', size, values: sub } };
            }
            return {
                ...slot,
                values: pickCells(slot.values),
                signedValues: slot.signedValues && pickCells(slot.signedValues),
                correlation: nextCorr,
            };
        }),
        omittedProductTerm: state.omittedProductTerm && pickCells(state.omittedProductTerm),
    };
}

export function concatenateUncertaintyStates(parts: readonly (UncertaintyState | undefined)[], lengths: readonly number[]): UncertaintyState | undefined {
    const valid = parts.filter((part): part is UncertaintyState => part !== undefined);
    if (!valid.length) return undefined;
    if (valid.length !== parts.length) {
        // Mixing characterised and uncharacterised segments becomes partially characterised.
    }
    const totalLength = lengths.reduce((sum, len) => sum + len, 0);
    const effectOrder: string[] = [];
    const templateByEffect = new Map<string, UncertaintySlot>();
    for (const part of valid) for (const slot of part.slots) {
        if (!templateByEffect.has(slot.effectId)) {
            effectOrder.push(slot.effectId);
            templateByEffect.set(slot.effectId, slot);
        }
    }
    const slots: UncertaintySlot[] = effectOrder.map(effectId => {
        const template = templateByEffect.get(effectId)!;
        const values = new Float64Array(totalLength).fill(NaN);
        const signedValues = new Float64Array(totalLength).fill(NaN);
        let offset = 0;
        const assumptions: Record<string, CorrelationAssumption> = {};
        for (let p = 0; p < parts.length; p++) {
            const len = lengths[p]!;
            const found = parts[p]?.slots.find(s => s.effectId === effectId);
            if (found) {
                values.set(found.values, offset);
                signedValues.set(found.signedValues ?? found.values, offset);
                Object.assign(assumptions, found.assumptions);
            }
            offset += len;
        }
        // Block-wise concatenation drops invalidated fixed-size matrix correlation unless a single block.
        const correlation = { ...template.correlation };
        if (parts.length > 1 && isRecord(correlation.time) && correlation.time.kind === 'matrix') {
            delete correlation.time;
        }
        return {
            ...template,
            values,
            signedValues,
            correlation,
            ...(Object.keys(assumptions).length ? { assumptions } : {}),
        };
    });
    const characterisations = new Set(parts.map(part => part?.characterisation ?? 'unknown'));
    const characterisation: UncertaintyCharacterisation = characterisations.size === 1
        ? [...characterisations][0]!
        : characterisations.has('characterised') || characterisations.has('partially_characterised')
            ? 'partially_characterised' : 'unknown';
    const neglected = [...new Set(valid.flatMap(part => part.neglected ?? []))];
    const uncharacterised = [...new Set(valid.flatMap(part => part.uncharacterised ?? []))];
    return {
        characterisation,
        slots,
        ...(neglected.length ? { neglected } : {}),
        ...(uncharacterised.length ? { uncharacterised } : {}),
    };
}

function combineCharacterisation(
    left: UncertaintyState | undefined,
    right: UncertaintyState | undefined,
    leftLabel = 'left',
    rightLabel = 'right',
): Pick<UncertaintyState, 'characterisation' | 'neglected' | 'uncharacterised'> {
    const lChar = left?.characterisation ?? 'unknown';
    const rChar = right?.characterisation ?? 'unknown';
    const neglected = [...new Set([...(left?.neglected ?? []), ...(right?.neglected ?? [])])];
    const uncharacterised = [
        ...(left?.uncharacterised ?? (lChar === 'unknown' ? [leftLabel] : [])),
        ...(right?.uncharacterised ?? (rChar === 'unknown' ? [rightLabel] : [])),
    ];
    const uniqueUnchar = [...new Set(uncharacterised)];
    const known = (c: UncertaintyCharacterisation) => c === 'exact' || c === 'neglected';
    let characterisation: UncertaintyCharacterisation;
    if (known(lChar) && known(rChar)) characterisation = lChar === 'neglected' || rChar === 'neglected' ? 'neglected' : 'exact';
    else if ((lChar === 'characterised' || known(lChar)) && (rChar === 'characterised' || known(rChar))) characterisation = 'characterised';
    else if (lChar === 'characterised' || rChar === 'characterised' || lChar === 'partially_characterised' || rChar === 'partially_characterised') {
        characterisation = 'partially_characterised';
    } else characterisation = 'unknown';
    return {
        characterisation,
        ...(neglected.length ? { neglected } : {}),
        ...(uniqueUnchar.length && characterisation !== 'characterised' && characterisation !== 'exact' && characterisation !== 'neglected' ? { uncharacterised: uniqueUnchar } : {}),
    };
}

/**
 * Linear combination `a * left + b * right` preserving shared error effects (`effectId`).
 * Enables exact cancellation in `y = (x1 + x2) - x1 -> u(y) = u(x2)` and anomalies `x - mean(x)`.
 */
export function combineLinearUncertaintyStates(
    leftValues: ArrayLike<number>,
    leftState: UncertaintyState | undefined,
    rightValues: ArrayLike<number>,
    rightState: UncertaintyState | undefined,
    options: { readonly leftScale?: number; readonly rightScale?: number; readonly leftLabel?: string; readonly rightLabel?: string } = {},
): UncertaintyState {
    const length = Math.max(leftValues.length, rightValues.length);
    const a = options.leftScale ?? 1;
    const b = options.rightScale ?? 1;
    const meta = combineCharacterisation(leftState, rightState, options.leftLabel, options.rightLabel);
    const effectIds = [...new Set([...(leftState?.slots.map(s => s.effectId) ?? []), ...(rightState?.slots.map(s => s.effectId) ?? [])])];
    const at = (arr: ArrayLike<number>, i: number) => arr.length === 1 ? arr[0]! : arr[i]!;

    const slots: UncertaintySlot[] = [];
    for (const effectId of effectIds) {
        const lSlot = leftState?.slots.find(s => s.effectId === effectId);
        const rSlot = rightState?.slots.find(s => s.effectId === effectId);
        const template = (lSlot ?? rSlot)!;
        const values = new Float64Array(length);
        const signed = new Float64Array(length);
        let anyNonZero = false;
        for (let i = 0; i < length; i++) {
            if (Number.isNaN(at(leftValues, i)) || Number.isNaN(at(rightValues, i))) {
                values[i] = NaN; signed[i] = NaN; continue;
            }
            const ls = lSlot ? at(lSlot.signedValues ?? lSlot.values, i) : 0;
            const rs = rSlot ? at(rSlot.signedValues ?? rSlot.values, i) : 0;
            if (Number.isNaN(ls) || Number.isNaN(rs)) {
                values[i] = NaN; signed[i] = NaN; continue;
            }
            const combined = a * ls + b * rs;
            signed[i] = combined;
            values[i] = Math.abs(combined);
            if (values[i]! > 0) anyNonZero = true;
        }
        if (anyNonZero) {
            const assumptions = { ...lSlot?.assumptions, ...rSlot?.assumptions };
            slots.push({
                ...template,
                values,
                signedValues: signed,
                ...(Object.keys(assumptions).length ? { assumptions } : {}),
            });
        }
    }
    return { ...meta, slots };
}

/**
 * First-order LPU propagation of an elementwise product `left * right` (with optional singleton broadcasting),
 * tracking shared error effects (`b * s_left + a * s_right`) and recording the exact Gaussian second-order omitted term
 * `sqrt(u_a^2 * u_b^2 + cov(a, b)^2)`.
 */
export function multiplyUncertaintyStates(
    leftValues: ArrayLike<number>,
    leftState: UncertaintyState | undefined,
    rightValues: ArrayLike<number>,
    rightState: UncertaintyState | undefined,
    options: { readonly leftLabel?: string; readonly rightLabel?: string } = {},
): UncertaintyState {
    const length = Math.max(leftValues.length, rightValues.length);
    if ((leftValues.length !== length && leftValues.length !== 1) || (rightValues.length !== length && rightValues.length !== 1)) {
        throw new Error('Product uncertainty requires equal or length-1 broadcastable lengths');
    }
    const at = (arr: ArrayLike<number>, i: number) => arr.length === 1 ? arr[0]! : arr[i]!;
    const meta = combineCharacterisation(leftState, rightState, options.leftLabel, options.rightLabel);
    const effectIds = [...new Set([...(leftState?.slots.map(s => s.effectId) ?? []), ...(rightState?.slots.map(s => s.effectId) ?? [])])];

    const slots: UncertaintySlot[] = [];
    for (const effectId of effectIds) {
        const lSlot = leftState?.slots.find(s => s.effectId === effectId);
        const rSlot = rightState?.slots.find(s => s.effectId === effectId);
        const template = (lSlot ?? rSlot)!;
        const values = new Float64Array(length);
        const signed = new Float64Array(length);
        for (let i = 0; i < length; i++) {
            const lv = at(leftValues, i), rv = at(rightValues, i);
            if (Number.isNaN(lv) || Number.isNaN(rv)) { values[i] = NaN; signed[i] = NaN; continue; }
            const ls = lSlot ? at(lSlot.signedValues ?? lSlot.values, i) : 0;
            const rs = rSlot ? at(rSlot.signedValues ?? rSlot.values, i) : 0;
            if (Number.isNaN(ls) || Number.isNaN(rs)) { values[i] = NaN; signed[i] = NaN; continue; }
            const combined = rv * ls + lv * rs;
            signed[i] = combined;
            values[i] = Math.abs(combined);
        }
        const assumptions = { ...lSlot?.assumptions, ...rSlot?.assumptions };
        slots.push({
            ...template,
            values,
            signedValues: signed,
            ...(Object.keys(assumptions).length ? { assumptions } : {}),
        });
    }

    let omittedProductTerm: Float64Array | undefined;
    if (leftState?.slots.length && rightState?.slots.length) {
        const omitted = new Float64Array(length);
        let hasOmitted = false;
        for (let i = 0; i < length; i++) {
            if (Number.isNaN(at(leftValues, i)) || Number.isNaN(at(rightValues, i))) { omitted[i] = NaN; continue; }
            let varA = 0, varB = 0, covAB = 0;
            for (const ls of leftState.slots) {
                const u = at(ls.signedValues ?? ls.values, i);
                varA += u * u;
            }
            for (const rs of rightState.slots) {
                const u = at(rs.signedValues ?? rs.values, i);
                varB += u * u;
                const shared = leftState.slots.find(ls => ls.effectId === rs.effectId);
                if (shared) covAB += at(shared.signedValues ?? shared.values, i) * u;
            }
            const secondOrderVar = varA * varB + covAB * covAB;
            omitted[i] = Math.sqrt(secondOrderVar);
            if (omitted[i]! > 0) hasOmitted = true;
        }
        if (hasOmitted) omittedProductTerm = omitted;
    }

    return { ...meta, slots, ...(omittedProductTerm ? { omittedProductTerm } : {}) };
}

/**
 * Resolves the error-correlation structure along `dims` for a reduction/aggregation.
 * Never invents a default: when metadata lacks a correlation declaration on any reduced axis, `assumption` is mandatory.
 */
export function resolveAxisCorrelation(
    slot: Pick<UncertaintySlot, 'name' | 'correlation'>,
    dims: readonly string[],
    assumption: CorrelationAssumption | undefined,
    operationLabel: string,
): { readonly correlation: DimensionCorrelation; readonly assumed: boolean } {
    if (assumption !== undefined) {
        assertCorrelationAssumption(assumption, operationLabel);
        const alreadyMatches = dims.length > 0 && dims.every(dim => slot.correlation[dim] === assumption);
        return { correlation: assumption, assumed: !alreadyMatches };
    }
    const declared = dims.map(dim => slot.correlation[dim]);
    if (declared.length > 0 && declared.every(entry => entry === 'independent')) {
        return { correlation: 'independent', assumed: false };
    }
    if (declared.length > 0 && declared.every(entry => entry === 'correlated')) {
        return { correlation: 'correlated', assumed: false };
    }
    if (dims.length === 1 && isRecord(declared[0]) && declared[0].kind === 'matrix' && declared[0].values && declared[0].size) {
        return { correlation: declared[0], assumed: false };
    }
    throw new Error(
        `${operationLabel} requires an explicit correlation assumption ("independent" or "correlated") for uncertainty component "${slot.name}" along [${dims.join(', ')}] because error correlation is not declared in metadata`,
    );
}

/**
 * Propagates `UncertaintyState` through `aggregateTime` (`mean`, `sum`, `integral`), including proportional interval
 * splitting and inter-bin covariance tracking when an independent interval observation spans multiple target bins.
 *
 * Has no default for `temporalCorrelation`: throws if a component lacks declared `'time'` correlation and
 * `temporalCorrelation` is `undefined`.
 */
export function propagateTemporalAggregation(
    values: ArrayLike<number>,
    source: TimeAxis,
    target: TimeAxis,
    options: TemporalAggregationOptions,
    uncertainty: UncertaintyState | undefined,
    temporalCorrelation: CorrelationAssumption | undefined,
): UncertaintyState | undefined {
    if (!uncertainty) return undefined;
    if (!uncertainty.slots.length) return { ...uncertainty };
    const width = options.width ?? 1;
    if (!target.bounds) throw new Error('Temporal uncertainty propagation requires target integration bounds');
    const numBins = target.values.length;
    const numSamples = source.values.length;
    const weighting = source.bounds ? 'duration' : 'sample';

    // Precompute per-(bin, cell) active sample weights alpha_{b, s} such that y_{b, cell} = sum_s alpha_{b, s} * x_{s, cell}.
    const binContribs: { samples: number[]; alphas: number[] }[][] = Array.from({ length: numBins }, () =>
        Array.from({ length: width }, () => ({ samples: [], alphas: [] })));
    const validBinCell = new Uint8Array(numBins * width);
    const sampleBinCount = new Uint16Array(numSamples * width);

    let first = 0;
    for (let bin = 0; bin < numBins; bin++) {
        const start = target.bounds.start[bin]!, end = target.bounds.end[bin]!;
        while (first < numSamples && (source.bounds ? source.bounds.end[first]! <= start : source.values[first]! < start)) first++;
        const rawEntries: { sample: number; rawWeight: number; overlap: number }[][] = Array.from({ length: width }, () => []);
        const totalOverlap = new Float64Array(width);
        const counts = new Uint32Array(width);

        const state = options.sourceAggregation;
        for (let sample = first; sample < numSamples; sample++) {
            const left = source.bounds?.start[sample] ?? source.values[sample]!;
            if (left >= end) break;
            const right = source.bounds?.end[sample];
            const overlap = right === undefined ? 1 : Math.max(0, Math.min(end, right) - Math.max(start, left));
            if (!overlap) continue;
            for (let cell = 0; cell < width; cell++) {
                const inIdx = sample * width + cell;
                if (state) {
                    const stCount = state.counts[inIdx]!;
                    if (!stCount) continue;
                    const stWeight = state.weights[inIdx]!;
                    const rawWeight = options.method === 'mean' ? stWeight : 1;
                    rawEntries[cell]!.push({ sample, rawWeight, overlap: stWeight });
                    totalOverlap[cell]! += stWeight;
                    counts[cell]! += stCount;
                    continue;
                }
                const v = values[inIdx]!;
                if (Number.isNaN(v)) continue;
                const rawWeight = right === undefined ? 1 : options.method === 'sum' ? overlap / (right - left) : options.method === 'integral' ? overlap / 1000 : overlap;
                rawEntries[cell]!.push({ sample, rawWeight, overlap });
                totalOverlap[cell]! += overlap;
                counts[cell]!++;
            }
        }

        for (let cell = 0; cell < width; cell++) {
            const outIdx = bin * width + cell;
            const covered = totalOverlap[cell]!;
            const effectiveWeighting = state?.weighting ?? weighting;
            if (counts[cell]! && (effectiveWeighting === 'sample' || covered === end - start || options.partial === 'allow')) {
                validBinCell[outIdx] = 1;
                const denom = options.method === 'mean' ? covered : 1;
                for (const entry of rawEntries[cell]!) {
                    const alpha = entry.rawWeight / denom;
                    binContribs[bin]![cell]!.samples.push(entry.sample);
                    binContribs[bin]![cell]!.alphas.push(alpha);
                    sampleBinCount[entry.sample * width + cell]!++;
                }
            }
        }
    }

    const spansMultipleBins = sampleBinCount.some(count => count > 1);

    const slots: UncertaintySlot[] = uncertainty.slots.map(slot => {
        const { correlation, assumed } = resolveAxisCorrelation(slot, ['time'], temporalCorrelation, 'Temporal aggregation');
        const outValues = new Float64Array(numBins * width).fill(NaN);
        const outSigned = new Float64Array(numBins * width).fill(NaN);
        const srcSigned = slot.signedValues ?? slot.values;

        for (let bin = 0; bin < numBins; bin++) {
            for (let cell = 0; cell < width; cell++) {
                const outIdx = bin * width + cell;
                if (!validBinCell[outIdx]) continue;
                const { samples, alphas } = binContribs[bin]![cell]!;
                let missing = false;
                if (correlation === 'independent') {
                    let sumSq = 0;
                    for (let k = 0; k < samples.length; k++) {
                        const u = slot.values[samples[k]! * width + cell]!;
                        if (Number.isNaN(u)) { missing = true; break; }
                        const term = alphas[k]! * u;
                        sumSq += term * term;
                    }
                    if (!missing) {
                        const std = Math.sqrt(sumSq);
                        outValues[outIdx] = std;
                        outSigned[outIdx] = std;
                    }
                } else if (correlation === 'correlated') {
                    let sumSigned = 0;
                    for (let k = 0; k < samples.length; k++) {
                        const s = srcSigned[samples[k]! * width + cell]!;
                        if (Number.isNaN(s)) { missing = true; break; }
                        sumSigned += alphas[k]! * s;
                    }
                    if (!missing) {
                        outSigned[outIdx] = sumSigned;
                        outValues[outIdx] = Math.abs(sumSigned);
                    }
                } else if (isRecord(correlation) && correlation.kind === 'matrix' && correlation.values && correlation.size === numSamples) {
                    const mat = correlation.values;
                    let quad = 0;
                    for (let i = 0; i < samples.length; i++) {
                        const si = samples[i]!;
                        const ui = srcSigned[si * width + cell]!;
                        if (Number.isNaN(ui)) { missing = true; break; }
                        for (let j = 0; j < samples.length; j++) {
                            const sj = samples[j]!;
                            const uj = srcSigned[sj * width + cell]!;
                            if (Number.isNaN(uj)) { missing = true; break; }
                            quad += alphas[i]! * ui * mat[si * numSamples + sj]! * alphas[j]! * uj;
                        }
                    }
                    if (!missing) {
                        const std = Math.sqrt(Math.max(0, quad));
                        outValues[outIdx] = std;
                        outSigned[outIdx] = std;
                    }
                } else {
                    throw new Error(`Unsupported temporal error-correlation structure on "${slot.name}"`);
                }
            }
        }

        // Preserve exact inter-bin correlation when width === 1 and interval splitting shares observations across bins.
        let nextTimeCorr: DimensionCorrelation = correlation === 'correlated' ? 'correlated' : 'independent';
        if (width === 1 && correlation === 'independent' && spansMultipleBins && numBins <= 2048) {
            const corrMat = new Float64Array(numBins * numBins);
            for (let a = 0; a < numBins; a++) {
                corrMat[a * numBins + a] = 1;
                const ua = outValues[a]!;
                if (!(ua > 0)) continue;
                const mapA = new Map<number, number>();
                const ca = binContribs[a]![0]!;
                for (let k = 0; k < ca.samples.length; k++) mapA.set(ca.samples[k]!, ca.alphas[k]!);
                for (let b = a + 1; b < numBins; b++) {
                    const ub = outValues[b]!;
                    if (!(ub > 0)) continue;
                    const cb = binContribs[b]![0]!;
                    let cov = 0;
                    for (let k = 0; k < cb.samples.length; k++) {
                        const s = cb.samples[k]!;
                        const alphaA = mapA.get(s);
                        if (alphaA !== undefined) {
                            const u = slot.values[s]!;
                            cov += alphaA * cb.alphas[k]! * u * u;
                        }
                    }
                    const r = Math.max(-1, Math.min(1, cov / (ua * ub)));
                    corrMat[a * numBins + b] = r;
                    corrMat[b * numBins + a] = r;
                }
            }
            nextTimeCorr = { kind: 'matrix', size: numBins, values: corrMat };
        } else if (width === 1 && isRecord(correlation) && correlation.kind === 'matrix' && correlation.values && correlation.size === numSamples && numBins <= 2048) {
            const mat = correlation.values;
            const corrMat = new Float64Array(numBins * numBins);
            for (let a = 0; a < numBins; a++) {
                corrMat[a * numBins + a] = 1;
                const ua = outValues[a]!;
                if (!(ua > 0)) continue;
                const ca = binContribs[a]![0]!;
                for (let b = a + 1; b < numBins; b++) {
                    const ub = outValues[b]!;
                    if (!(ub > 0)) continue;
                    const cb = binContribs[b]![0]!;
                    let cov = 0;
                    for (let i = 0; i < ca.samples.length; i++) {
                        const si = ca.samples[i]!;
                        const ui = srcSigned[si]!;
                        for (let j = 0; j < cb.samples.length; j++) {
                            const sj = cb.samples[j]!;
                            const uj = srcSigned[sj]!;
                            cov += ca.alphas[i]! * ui * mat[si * numSamples + sj]! * cb.alphas[j]! * uj;
                        }
                    }
                    const r = Math.max(-1, Math.min(1, cov / (ua * ub)));
                    corrMat[a * numBins + b] = r;
                    corrMat[b * numBins + a] = r;
                }
            }
            nextTimeCorr = { kind: 'matrix', size: numBins, values: corrMat };
        }

        const nextAssumptions = assumed && temporalCorrelation
            ? { ...slot.assumptions, time: temporalCorrelation }
            : slot.assumptions;

        return {
            ...slot,
            values: outValues,
            signedValues: outSigned,
            correlation: { ...slot.correlation, time: nextTimeCorr },
            ...(nextAssumptions ? { assumptions: nextAssumptions } : {}),
        };
    });

    return {
        ...uncertainty,
        slots,
        omittedProductTerm: undefined,
    };
}

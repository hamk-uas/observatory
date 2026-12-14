import type { ChunkVariable } from '@observatory/data/ndarray';
import { divideUnits, parseUnit, serializeUnit } from '@observatory/data/units';
import type { MarkdownSource } from '../markdown';
import { computedUnit } from './computed-unit';
import {
  isComputeLayer, isDataLayer, isDlmTrendOperation, isGeometryLayer, isLinearTrendOperation,
  type DataLayer, type ViewerLayer,
} from './layers';

/**
 * Semantic variable identity used to combine 1D time-series layers that represent the same physical quantity.
 *
 * Resolved first from explicit CF standard names (`cf:standard_name` / `standard_name`), with built-in support for
 * STAC Semantics (`sem:concepts`) variable concepts and custom `ViewerContext` resolvers.
 */
export interface SemanticVariableIdentity {
  /** Canonical semantic key, e.g. `'cf:dry_atmosphere_mole_fraction_of_methane'` or `'sem:http://qudt.org/...'`. */
  readonly key: string;
  /** Default chart heading when multiple series share this semantic identity. */
  readonly title: string;
  /** Optional shared description that concerns all series of this semantic variable. */
  readonly description?: MarkdownSource;
}

/** Strategy for extracting semantic variable identity from variable metadata. */
export interface VariableSemanticsResolver {
  readonly name: string;
  resolve(metadata: Readonly<Record<string, unknown>>): SemanticVariableIdentity | undefined;
}

function nonEmptyString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

const NERC_CF_STANDARD_NAME_PATTERN = /^https?:\/\/vocab\.nerc\.ac\.uk\/standard_name\/([^/?#\s]+)\/?$/;

/** Matches CF standard names declared via STAC (`cf:standard_name`) or native CF attributes (`standard_name`). */
export const cfStandardNameSemanticsResolver: VariableSemanticsResolver = {
  name: 'observatory:cf-standard-name',
  resolve(metadata) {
    const standardName = nonEmptyString(metadata['cf:standard_name']) ?? nonEmptyString(metadata.standard_name);
    if (!standardName) return undefined;
    return { key: `cf:${standardName}`, title: standardName };
  },
};

/**
 * Matches exact variable-level concept IRIs declared via the STAC Semantics extension (`sem:concepts`).
 * NERC P07 CF standard-name IRIs map to `cf:<standard_name>` so STAC `sem:concepts` and `cf:standard_name` unify.
 */
export const stacSemanticsConceptResolver: VariableSemanticsResolver = {
  name: 'observatory:stac-semantics',
  resolve(metadata) {
    const concepts = metadata['sem:concepts'];
    if (!Array.isArray(concepts)) return undefined;
    for (const raw of concepts) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const entry = raw as Record<string, unknown>;
      const role = nonEmptyString(entry.role) ?? 'variable';
      const match = nonEmptyString(entry.match) ?? 'exact';
      const uri = nonEmptyString(entry.uri);
      if (role !== 'variable' || match !== 'exact' || !uri) continue;
      const descriptionText = nonEmptyString(entry.description);
      const description = descriptionText ? { text: descriptionText } : undefined;
      const cfMatch = NERC_CF_STANDARD_NAME_PATTERN.exec(uri);
      if (cfMatch) {
        const cfName = cfMatch[1]!;
        return {
          key: `cf:${cfName}`,
          title: nonEmptyString(entry.title) ?? nonEmptyString(entry.id) ?? cfName,
          ...(description ? { description } : {}),
        };
      }
      return {
        key: `sem:${uri}`,
        title: nonEmptyString(entry.title) ?? nonEmptyString(entry.id) ?? uri,
        ...(description ? { description } : {}),
      };
    }
    return undefined;
  },
};

export const defaultVariableSemanticsResolvers: readonly VariableSemanticsResolver[] = Object.freeze([
  cfStandardNameSemanticsResolver,
  stacSemanticsConceptResolver,
]);

export function validateVariableSemanticsResolvers(resolvers: readonly VariableSemanticsResolver[]): void {
  const seen = new Set<string>();
  for (const resolver of resolvers) {
    const name = nonEmptyString(resolver?.name);
    if (!name) throw new Error('Variable semantics resolvers require a non-empty name');
    if (seen.has(name)) throw new Error(`Duplicate variable semantics resolver: ${name}`);
    if (typeof resolver.resolve !== 'function') throw new Error(`Variable semantics resolver ${name} requires a resolve function`);
    seen.add(name);
  }
}

/**
 * Resolves semantic variable identity using `resolvers` in priority order.
 * If an earlier resolver establishes the identity without a `description`, a later resolver matching the same `key`
 * can enrich it with a shared description.
 */
export function resolveVariableSemantics(
  metadata: Readonly<Record<string, unknown>> | undefined,
  resolvers: readonly VariableSemanticsResolver[] = defaultVariableSemanticsResolvers,
): SemanticVariableIdentity | undefined {
  if (!metadata) return undefined;
  let primary: SemanticVariableIdentity | undefined;
  for (const resolver of resolvers) {
    const candidate = resolver.resolve(metadata);
    if (!candidate) continue;
    if (!primary) {
      primary = candidate;
      if (primary.description) return primary;
    } else if (!primary.description && candidate.key === primary.key && candidate.description) {
      return { ...primary, description: candidate.description };
    }
  }
  return primary;
}

function deriveSlopeUnitString(rawUnit: string | undefined): string | undefined {
  if (!rawUnit) return undefined;
  try {
    return serializeUnit(divideUnits(parseUnit(rawUnit), parseUnit('year')));
  } catch {
    return `${rawUnit} / year`;
  }
}

export interface ResolvedDataLayerVariable {
  readonly definition?: ChunkVariable;
  readonly nativeAttrs?: Readonly<Record<string, unknown>>;
  readonly baseHref?: string;
}

export interface ResolvedLayerSemantics {
  readonly semantic?: SemanticVariableIdentity;
  readonly unit?: string;
  readonly variableDescription?: MarkdownSource;
}

/**
 * Propagates semantic variable identity, physical unit, and variable description across the layer computation graph.
 *
 * - `mask`, `mean`, `weighted-mean`, `convert`, `linear-trend`, and `dlm-trend` (`level` / `level+seasonal`) preserve
 *   the input variable's semantic identity so observations and smoothed trends combine on the same chart.
 * - `dlm-trend` `slope` and `seasonal` receive derived semantic keys (`dlm-slope:<key>`, `dlm-seasonal:<key>`) so
 *   growth rates group with growth rates and seasonal cycles group with seasonal cycles.
 * - `weighted-sum` and `sum` receive derived keys (`area-sum:<key>`, `sum:<key>`) because spatial summation changes
 *   intensive quantities to extensive totals.
 */
export function resolveLayerSemantics(
  id: string,
  layers: readonly ViewerLayer[],
  resolveData: (layer: DataLayer) => ResolvedDataLayerVariable | undefined,
  resolvers: readonly VariableSemanticsResolver[] = defaultVariableSemanticsResolvers,
  visited = new Set<string>(),
): ResolvedLayerSemantics {
  if (visited.has(id)) return {};
  const layer = layers.find(candidate => candidate.id === id);
  if (!layer || isGeometryLayer(layer)) return {};
  const next = new Set(visited).add(id);

  if (isDataLayer(layer)) {
    const data = resolveData(layer);
    const merged: Record<string, unknown> = {
      ...(data?.nativeAttrs ?? {}),
      ...(data?.definition?.metadata ?? {}),
    };
    const semantic = resolveVariableSemantics(merged, resolvers) ?? {
      key: `layer:${layer.id}`,
      title: data?.definition?.name ?? layer.variable,
    };
    const unit = nonEmptyString(merged.unit) ?? nonEmptyString(merged.units);
    const descText = nonEmptyString(merged.description);
    const variableDescription = descText ? { text: descText, ...(data?.baseHref ? { baseHref: data.baseHref } : {}) } : undefined;
    return {
      ...(semantic ? { semantic } : {}),
      ...(unit ? { unit } : {}),
      ...(variableDescription ? { variableDescription } : {}),
    };
  }

  if (!isComputeLayer(layer)) return {};
  const op = layer.compute;

  if (op.kind === 'area') {
    const unit = computedUnit(layer.unit, 'm^2');
    return {
      semantic: { key: 'cf:cell_area', title: 'cell_area' },
      ...(unit ? { unit } : {}),
    };
  }

  if (op.kind === 'multiply') {
    const left = resolveLayerSemantics(op.left, layers, resolveData, resolvers, next);
    const right = resolveLayerSemantics(op.right, layers, resolveData, resolvers, next);
    const unit = computedUnit(layer.unit, left.unit, right.unit, true);
    return { ...(unit ? { unit } : {}) };
  }

  const inner = resolveLayerSemantics(op.input, layers, resolveData, resolvers, next);

  if (op.kind === 'mask' || op.kind === 'mean' || op.kind === 'weighted-mean' || isLinearTrendOperation(op)) {
    const unit = layer.unit !== undefined ? computedUnit(layer.unit, inner.unit) : inner.unit;
    return {
      ...(inner.semantic ? { semantic: inner.semantic } : {}),
      ...(unit ? { unit } : {}),
      ...(inner.variableDescription ? { variableDescription: inner.variableDescription } : {}),
    };
  }

  if (op.kind === 'convert') {
    const unit = computedUnit(layer.unit, op.toUnit);
    return {
      ...(inner.semantic ? { semantic: inner.semantic } : {}),
      ...(unit ? { unit } : {}),
      ...(inner.variableDescription ? { variableDescription: inner.variableDescription } : {}),
    };
  }

  if (op.kind === 'weighted-sum') {
    const unit = computedUnit(layer.unit, inner.unit, 'm2', true);
    const semantic = inner.semantic ? { key: `area-sum:${inner.semantic.key}`, title: inner.semantic.title } : undefined;
    return {
      ...(semantic ? { semantic } : {}),
      ...(unit ? { unit } : {}),
    };
  }

  if (op.kind === 'sum') {
    const unit = layer.unit !== undefined ? computedUnit(layer.unit, inner.unit) : inner.unit;
    const semantic = inner.semantic ? { key: `sum:${inner.semantic.key}`, title: inner.semantic.title } : undefined;
    return {
      ...(semantic ? { semantic } : {}),
      ...(unit ? { unit } : {}),
    };
  }

  if (isDlmTrendOperation(op)) {
    const component = op.component ?? 'level';
    if (component === 'level' || component === 'level+seasonal') {
      const unit = layer.unit !== undefined ? computedUnit(layer.unit, inner.unit) : inner.unit;
      return {
        ...(inner.semantic ? { semantic: inner.semantic } : {}),
        ...(unit ? { unit } : {}),
        ...(inner.variableDescription ? { variableDescription: inner.variableDescription } : {}),
      };
    }
    if (component === 'slope') {
      const slopeUnit = deriveSlopeUnitString(inner.unit);
      const unit = layer.unit !== undefined ? computedUnit(layer.unit, slopeUnit) : slopeUnit;
      const semantic = inner.semantic
        ? { key: `dlm-slope:${inner.semantic.key}`, title: `${inner.semantic.title} (slope)` }
        : undefined;
      return {
        ...(semantic ? { semantic } : {}),
        ...(unit ? { unit } : {}),
      };
    }
    // component === 'seasonal'
    const unit = layer.unit !== undefined ? computedUnit(layer.unit, inner.unit) : inner.unit;
    const semantic = inner.semantic
      ? { key: `dlm-seasonal:${inner.semantic.key}`, title: `${inner.semantic.title} (seasonal)` }
      : undefined;
    return {
      ...(semantic ? { semantic } : {}),
      ...(unit ? { unit } : {}),
    };
  }

  return {};
}

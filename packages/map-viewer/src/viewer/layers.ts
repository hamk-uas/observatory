import { isWGS84GeographicCRS, type DataFeature } from '@observatory/data';
import { formatNumber, formatScalarValue } from '@observatory/data/number-format';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { assertCorrelationAssumption, isCorrelationAssumption, type CorrelationAssumption } from '@observatory/data/uncertainty';
import type { RasterMultiscaleLevel } from './netcdf-client';
import { validateUnitConversion, type UnitConversion } from './unit-conversion';
import {
  isDlmSeasonalProcessGrouping, isDlmTrendComponent, isTrendObsNoiseMode,
  type DlmSeasonalProcessGrouping, type DlmTrendComponent, type TrendObsNoiseMode,
} from './series-plugins';
import {
  defaultVariableSemanticsResolvers, resolveVariableSemantics,
  type SemanticVariableIdentity, type VariableSemanticsResolver,
} from './variable-semantics';
import { sameSeriesUnit } from '../units';
import type { MarkdownSource } from '../markdown';

export {
  isDlmSeasonalProcessGrouping, isDlmTrendComponent, isTrendObsNoiseMode,
  type DlmSeasonalProcessGrouping, type DlmTrendComponent, type TrendObsNoiseMode,
};
export type { CorrelationAssumption, RasterMultiscaleLevel };
export type UncertaintyBindingRole = 'standard_error' | 'random' | 'systematic';
export interface LayerUncertaintyBinding {
  readonly variable: string;
  readonly role: UncertaintyBindingRole;
}
/** Lower/upper bound column pair defining an asymmetric uncertainty, quantile, or prediction interval on a tabular layer. */
export interface LayerUncertaintyInterval {
  readonly id?: string;
  readonly lower: string;
  readonly upper: string;
  /** Optional fractional coverage probability in `(0, 1)` (e.g. `0.5`, `0.95`). */
  readonly coverage?: number;
  readonly label?: string;
}
export function isUncertaintyBindingRole(value: unknown): value is UncertaintyBindingRole {
  return value === 'standard_error' || value === 'random' || value === 'systematic';
}

/**
 * A source document of the viewer. href locates it; catalogPath identifies it in the host's STAC catalog (IDs below the
 * root), from which the host's CatalogLink builds STAC Browser links for it, its Collection and its member Items.
 * catalogHref is an explicit catalog link for the document itself and takes precedence.
 */
export interface ViewerFeature { id: string; href: string; collectionHref?: string; catalogHref?: string; catalogPath?: readonly string[]; feature?: DataFeature }
/** Host route of a STAC catalog node, by its catalog path; undefined when the host has no catalog view. */
export type CatalogLink = (path: readonly string[]) => string | undefined;
/** The STAC Browser link of a viewer source: its explicit catalogHref, else its catalog path's link. */
export function sourceCatalogHref(source: ViewerFeature | undefined, catalogLink?: CatalogLink): string | undefined {
  return source?.catalogHref ?? (source?.catalogPath && catalogLink?.(source.catalogPath));
}
/** A variable of a feature, shown as a chart series or a raster. */
/**
 * View state of a layer. `colorMinimum`/`colorMaximum` override the default raster color scale of the layer whose
 * scale they set (see `rasterScaleId`); they are saved only when changed from the default in edit mode.
 * `skipFit` excludes the layer's spatial extent from automatic map view fitting.
 */
export interface LayerState { id: string; hidden?: boolean; keepListed?: boolean; hideFootprint?: boolean; hideLabel?: boolean; skipFit?: boolean; colorMinimum?: number; colorMaximum?: number }
export interface DataLayer extends LayerState {
  featureId: string;
  variable: string;
  /** Companion uncertainty variable(s) paired with `variable`; `[]` explicitly disables metadata-declared uncertainty. */
  uncertainty?: readonly LayerUncertaintyBinding[];
  /** Companion lower/upper bound variable pair(s) defining asymmetric uncertainty or prediction intervals. */
  uncertaintyIntervals?: readonly LayerUncertaintyInterval[];
}
/** A standalone region-of-interest geometry, for example `builtin(finland_administrative)`. `name` overrides the registered title. */
export interface GeometryLayer extends LayerState { geometry: string; name?: string; geojsonNormalized?: boolean }
export type SpatialReductionKind = 'sum' | 'mean' | 'weighted-sum' | 'weighted-mean';
export function isSpatialReduction(kind: ComputeOperation['kind']): kind is SpatialReductionKind {
  return kind === 'sum' || kind === 'mean' || kind === 'weighted-sum' || kind === 'weighted-mean';
}
export type SpatialReductionOperation = {
  kind: SpatialReductionKind;
  input: string;
  spatialCorrelation?: CorrelationAssumption;
  /** Selected multiscale pyramid level (`0` = finest .. `levels.length - 1` = coarsest) when `input` is multiscale. */
  multiscaleLevel?: number;
};
export interface LinearTrendOperation {
  kind: 'linear-trend';
  input: string;
  /** Optional start date (`YYYY-MM-DD`, inclusive 00:00 UTC). */
  startDate?: string;
  /** Optional end date (`YYYY-MM-DD`, inclusive through 24:00 UTC). */
  endDate?: string;
  /** Observation uncertainty mode (`'auto'` when omitted). */
  obsNoise?: TrendObsNoiseMode;
  /** Scalar fixed observation standard deviation (`>= 0`, required when `obsNoise === 'fixed'`). */
  fixedObsStd?: number;
  /** Optional forecast horizon in days beyond the last observation (`0` when omitted). */
  forecastDays?: number;
}
export interface DlmTrendOperation {
  kind: 'dlm-trend';
  input: string;
  /** Extracted state signal (`'level'` when omitted). */
  component?: DlmTrendComponent;
  /** Number of trigonometric seasonal harmonics (`>= 0` integer; `2` when omitted). */
  harmonics?: number;
  /** Number of autoregressive coefficients (`>= 0` integer; `1` when omitted). */
  arOrder?: number;
  /** Optional start date (`YYYY-MM-DD`, inclusive 00:00 UTC). */
  startDate?: string;
  /** Optional end date (`YYYY-MM-DD`, inclusive through 24:00 UTC). */
  endDate?: string;
  /** Observation uncertainty mode (`'auto'` when omitted). */
  obsNoise?: TrendObsNoiseMode;
  /** Scalar fixed observation standard deviation (`>= 0`, required when `obsNoise === 'fixed'`). */
  fixedObsStd?: number;
  /** Optional custom seasonal fundamental period in days (auto from CF calendar when omitted). */
  periodDays?: number;
  /** Optional forecast horizon in days beyond the last observation (`0` when omitted). */
  forecastDays?: number;
  /** Seasonal process-noise grouping preset (`'tied'` when omitted). */
  seasonalProcessGrouping?: DlmSeasonalProcessGrouping;
  /** Explicit per-slot integer group IDs for `dlmMLE` (`params.processStd.groups`). */
  processStdGroups?: readonly number[];
  /** Scalar or per-slot fixed `processStd` values (`null` keeps a slot free; `[0, null, ...]` when omitted). */
  fixedProcessStd?: number | readonly (number | null)[];
  /** Scalar or per-slot fixed AR coefficients (`null` keeps a slot free). */
  fixedArCoefficients?: number | readonly (number | null)[];
}
export type ComputeOperation =
  | { kind: 'mask'; input: string; geometry: string; multiscaleLevel?: number }
  | { kind: 'multiply'; left: string; right: string; leftMultiscaleLevel?: number; rightMultiscaleLevel?: number }
  | SpatialReductionOperation
  | { kind: 'area'; input: string; multiscaleLevel?: number }
  | ({ kind: 'convert'; input: string } & UnitConversion)
  | LinearTrendOperation
  | DlmTrendOperation;
export function isSpatialReductionOperation(operation: ComputeOperation): operation is SpatialReductionOperation {
  return isSpatialReduction(operation.kind);
}
export function isLinearTrendOperation(operation: ComputeOperation): operation is LinearTrendOperation {
  return operation.kind === 'linear-trend';
}
export function isDlmTrendOperation(operation: ComputeOperation): operation is DlmTrendOperation {
  return operation.kind === 'dlm-trend';
}
export function isTrendOperation(operation: ComputeOperation): operation is LinearTrendOperation | DlmTrendOperation {
  return operation.kind === 'linear-trend' || operation.kind === 'dlm-trend';
}

function parseStrictIsoDate(value: string): { year: number; month: number; day: number; startMs: number; nextDayMs: number } | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (year < 100 || month < 1 || month > 12 || day < 1 || day > 31) return undefined;
  const startMs = Date.UTC(year, month - 1, day);
  const check = new Date(startMs);
  if (check.getUTCFullYear() !== year || check.getUTCMonth() + 1 !== month || check.getUTCDate() !== day) return undefined;
  return { year, month, day, startMs, nextDayMs: Date.UTC(year, month - 1, day + 1) };
}

/** Parses and validates optional ISO `YYYY-MM-DD` start/end bounds on a `linear-trend` operation into UTC millisecond limits. */
export function parseLinearTrendBounds(operation: Pick<LinearTrendOperation, 'startDate' | 'endDate'>): { start?: number; end?: number } {
  let start: number | undefined;
  let end: number | undefined;
  if (operation.startDate !== undefined && operation.startDate !== '') {
    const parsed = parseStrictIsoDate(operation.startDate);
    if (!parsed) throw new Error(`Invalid trend startDate "${operation.startDate}": expected YYYY-MM-DD`);
    start = parsed.startMs;
  }
  if (operation.endDate !== undefined && operation.endDate !== '') {
    const parsed = parseStrictIsoDate(operation.endDate);
    if (!parsed) throw new Error(`Invalid trend endDate "${operation.endDate}": expected YYYY-MM-DD`);
    end = parsed.nextDayMs;
  }
  if (start !== undefined && end !== undefined && start >= end) {
    throw new Error('Linear trend startDate must not be after endDate.');
  }
  return { ...(start !== undefined ? { start } : {}), ...(end !== undefined ? { end } : {}) };
}

export function expectedDlmStateCount(operation: Pick<DlmTrendOperation, 'harmonics' | 'arOrder' | 'periodDays'>): number {
  const harmonics = operation.harmonics ?? 2;
  const arOrder = operation.arOrder ?? 1;
  const seasonLength = operation.periodDays;
  let seasonalStates = 0;
  if (harmonics > 0) {
    seasonalStates = seasonLength !== undefined && Number.isInteger(seasonLength)
      ? Math.min(seasonLength - 1, harmonics * 2) - (harmonics === seasonLength / 2 ? 1 : 0)
      : harmonics * 2;
  }
  return 2 + seasonalStates + arOrder;
}

export function validateLinearTrendOperation(operation: LinearTrendOperation): void {
  if (operation.startDate === '' || operation.endDate === '') {
    throw new Error('Empty trend date bound must be omitted rather than an empty string.');
  }
  parseLinearTrendBounds(operation);
  if (operation.obsNoise !== undefined && !isTrendObsNoiseMode(operation.obsNoise)) {
    throw new Error(`Invalid linear-trend obsNoise mode: ${String(operation.obsNoise)}`);
  }
  if (operation.fixedObsStd !== undefined) {
    if (!Number.isFinite(operation.fixedObsStd) || operation.fixedObsStd < 0) {
      throw new Error('Fixed observation uncertainty must be a non-negative finite number.');
    }
    if (operation.obsNoise !== undefined && operation.obsNoise !== 'fixed' && operation.obsNoise !== 'auto') {
      throw new Error('fixedObsStd cannot be combined with input or residual obsNoise mode.');
    }
  } else if (operation.obsNoise === 'fixed') {
    throw new Error('Fixed observation uncertainty mode requires fixedObsStd.');
  }
  if (operation.forecastDays !== undefined && (!Number.isSafeInteger(operation.forecastDays) || operation.forecastDays < 0 || operation.forecastDays > 36_525)) {
    throw new Error('Trend forecast horizon must be an integer between 0 and 36525 days.');
  }
}

export function validateDlmTrendOperation(operation: DlmTrendOperation): void {
  if (operation.startDate === '' || operation.endDate === '') {
    throw new Error('Empty trend date bound must be omitted rather than an empty string.');
  }
  parseLinearTrendBounds(operation);
  if (operation.component !== undefined && !isDlmTrendComponent(operation.component)) {
    throw new Error(`Invalid dlm-trend component: ${String(operation.component)}`);
  }
  if (operation.harmonics !== undefined && (!Number.isSafeInteger(operation.harmonics) || operation.harmonics < 0 || operation.harmonics > 32)) {
    throw new Error(`Invalid dlm-trend harmonics: ${String(operation.harmonics)}`);
  }
  if (operation.component === 'seasonal' && operation.harmonics === 0) {
    throw new Error('Seasonal output component requires at least 1 seasonal harmonic.');
  }
  if (operation.arOrder !== undefined && (!Number.isSafeInteger(operation.arOrder) || operation.arOrder < 0 || operation.arOrder > 12)) {
    throw new Error(`Invalid dlm-trend arOrder: ${String(operation.arOrder)}`);
  }
  if (operation.obsNoise !== undefined && !isTrendObsNoiseMode(operation.obsNoise)) {
    throw new Error(`Invalid dlm-trend obsNoise mode: ${String(operation.obsNoise)}`);
  }
  if (operation.fixedObsStd !== undefined) {
    if (!Number.isFinite(operation.fixedObsStd) || operation.fixedObsStd < 0) {
      throw new Error('Fixed observation uncertainty must be a non-negative finite number.');
    }
    if (operation.obsNoise !== undefined && operation.obsNoise !== 'fixed' && operation.obsNoise !== 'auto') {
      throw new Error('fixedObsStd cannot be combined with input or residual obsNoise mode.');
    }
  } else if (operation.obsNoise === 'fixed') {
    throw new Error('Fixed observation uncertainty mode requires fixedObsStd.');
  }
  if (operation.periodDays !== undefined && (!Number.isFinite(operation.periodDays) || operation.periodDays <= 0 || operation.periodDays > 100_000)) {
    throw new Error('DLM seasonal period must be a positive finite number of days.');
  }
  if (operation.forecastDays !== undefined && (!Number.isSafeInteger(operation.forecastDays) || operation.forecastDays < 0 || operation.forecastDays > 36_525)) {
    throw new Error('DLM forecast horizon must be an integer between 0 and 36525 days.');
  }
  if (operation.seasonalProcessGrouping !== undefined && !isDlmSeasonalProcessGrouping(operation.seasonalProcessGrouping)) {
    throw new Error(`Invalid dlm-trend seasonalProcessGrouping: ${String(operation.seasonalProcessGrouping)}`);
  }
  const expectedM = expectedDlmStateCount(operation);
  if (operation.processStdGroups !== undefined) {
    if (operation.seasonalProcessGrouping !== undefined) {
      throw new Error('processStdGroups cannot be combined with seasonalProcessGrouping.');
    }
    if (!Array.isArray(operation.processStdGroups) || operation.processStdGroups.length !== expectedM
      || !operation.processStdGroups.every(g => Number.isSafeInteger(g) && g >= 0)) {
      throw new Error(`processStdGroups must be an array of ${expectedM} non-negative integer group IDs.`);
    }
  }
  if (operation.fixedProcessStd !== undefined) {
    if (typeof operation.fixedProcessStd === 'number') {
      if (!Number.isFinite(operation.fixedProcessStd) || operation.fixedProcessStd < 0) {
        throw new Error('fixedProcessStd must be a non-negative finite number.');
      }
    } else if (!Array.isArray(operation.fixedProcessStd)
      || operation.fixedProcessStd.length !== expectedM
      || !operation.fixedProcessStd.every(v => v === null || (typeof v === 'number' && Number.isFinite(v) && v >= 0))) {
      throw new Error(`fixedProcessStd list must have ${expectedM} non-negative numbers or null placeholders.`);
    }
  }
  const effectiveArOrder = operation.arOrder ?? 1;
  if (operation.fixedArCoefficients !== undefined) {
    if (effectiveArOrder === 0) {
      throw new Error('fixedArCoefficients cannot be set when arOrder is 0.');
    }
    if (typeof operation.fixedArCoefficients === 'number') {
      if (!Number.isFinite(operation.fixedArCoefficients)) {
        throw new Error('fixedArCoefficients must be a finite number.');
      }
    } else if (!Array.isArray(operation.fixedArCoefficients)
      || operation.fixedArCoefficients.length !== effectiveArOrder
      || !operation.fixedArCoefficients.every(v => v === null || (typeof v === 'number' && Number.isFinite(v)))
      || operation.fixedArCoefficients.every(v => v === null)) {
      throw new Error(`fixedArCoefficients list must have ${effectiveArOrder} finite numbers or null placeholders.`);
    }
  }
}

export interface ComputeLayer extends LayerState { compute: ComputeOperation; name?: string; unit?: string }
export interface ComputeInputOption {
  id: string;
  title: string;
  kind?: 'raster' | 'geometry' | 'series';
  computed?: boolean;
  pending?: boolean;
  hasUncertainty?: boolean;
  needsSpatialCorrelation?: boolean;
  multiscaleLevels?: readonly RasterMultiscaleLevel[];
}

export function assertMultiscaleLevelIndex(value: unknown, context: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Invalid ${context}: expected a non-negative integer multiscale level`);
  }
}

/** True when two multiscale level lists describe matching pyramid grids at every level. */
export function matchingMultiscalePyramids(
  left: readonly RasterMultiscaleLevel[] | undefined,
  right: readonly RasterMultiscaleLevel[] | undefined,
): boolean {
  if (!left || !right || left.length < 2 || left.length !== right.length) return false;
  return left.every((l, idx) => {
    const r = right[idx]!;
    return (l.crs ?? 'EPSG:4326') === (r.crs ?? 'EPSG:4326')
      && l.shape[0] === r.shape[0]
      && l.shape[1] === r.shape[1]
      && Math.abs(l.resolution[0] - r.resolution[0]) <= 1e-9 * Math.max(1, l.resolution[0])
      && Math.abs(l.resolution[1] - r.resolution[1]) <= 1e-9 * Math.max(1, l.resolution[1]);
  });
}

function validMultiscaleChoice(
  level: number | undefined,
  input: Pick<ComputeInputOption, 'multiscaleLevels' | 'pending'>,
  required: boolean,
): boolean {
  const levels = input.multiscaleLevels;
  if (levels && levels.length > 1) {
    if (level === undefined) return !required;
    return Number.isSafeInteger(level) && level >= 0 && level < levels.length;
  }
  if (input.pending) {
    return level === undefined || (Number.isSafeInteger(level) && level >= 0);
  }
  return level === undefined;
}

export function formatMultiscaleLevelLabel(entry: RasterMultiscaleLevel, locale = 'en'): string {
  const idPart = entry.id !== undefined ? `'${entry.id}'` : String(entry.level);
  const scalePart = entry.scale
    && entry.scale.every(s => Number.isFinite(s) && s > 0)
    && (Math.abs(entry.scale[0] - Math.round(entry.scale[0])) < 1e-6 && Math.abs(entry.scale[1] - Math.round(entry.scale[1])) < 1e-6)
    ? `${Math.round(entry.scale[0])}×${Math.round(entry.scale[1])}`
    : undefined;
  const crs = entry.crs ?? 'EPSG:4326';
  const geographic = isWGS84GeographicCRS(crs) || crs === 'EPSG:4258';
  const unitSuffix = geographic ? '°' : /^EPSG:/i.test(crs) ? ' m' : '';
  const [dy, dx] = entry.resolution;
  const sameRes = Math.abs(dy - dx) <= 1e-9 * Math.max(dy, dx);
  const resText = sameRes
    ? `${formatScalarValue(dx, locale, 4)}${unitSuffix}`
    : `${formatScalarValue(dy, locale, 4)}${unitSuffix} × ${formatScalarValue(dx, locale, 4)}${unitSuffix}`;
  const shapeText = `${formatNumber(entry.shape[0], locale)} × ${formatNumber(entry.shape[1], locale)}`;
  return scalePart
    ? `${idPart} — ${scalePart}, ${resText} (${shapeText})`
    : `${idPart} — ${resText} (${shapeText})`;
}

export function validComputeSelection(operation: ComputeOperation, inputs: readonly ComputeInputOption[]): boolean {
  if (isLinearTrendOperation(operation)) {
    try { validateLinearTrendOperation(operation); }
    catch { return false; }
    return inputs.some(input => input.id === operation.input && input.kind === 'series');
  }
  if (isDlmTrendOperation(operation)) {
    try { validateDlmTrendOperation(operation); }
    catch { return false; }
    return inputs.some(input => input.id === operation.input && input.kind === 'series');
  }
  if (isSpatialReductionOperation(operation)) {
    if (operation.spatialCorrelation !== undefined && !isCorrelationAssumption(operation.spatialCorrelation)) return false;
    const selected = inputs.find(input => input.id === operation.input && input.kind === 'raster');
    if (!selected) return false;
    if (selected.needsSpatialCorrelation && operation.spatialCorrelation === undefined) return false;
    return validMultiscaleChoice(operation.multiscaleLevel, selected, true);
  }
  if (operation.kind === 'mask') {
    const selected = inputs.find(input => input.id === operation.input && input.kind === 'raster');
    const geometry = inputs.find(input => input.id === operation.geometry && input.kind === 'geometry');
    return !!selected && !!geometry && validMultiscaleChoice(operation.multiscaleLevel, selected, true);
  }
  if (operation.kind === 'area') {
    const selected = inputs.find(input => input.id === operation.input && input.kind === 'raster');
    return !!selected && validMultiscaleChoice(operation.multiscaleLevel, selected, true);
  }
  if (operation.kind === 'multiply') {
    const left = inputs.find(input => input.id === operation.left && input.kind === 'raster');
    const right = inputs.find(input => input.id === operation.right && input.kind === 'raster');
    if (!left || !right) return false;
    const pyramidsMatch = matchingMultiscalePyramids(left.multiscaleLevels, right.multiscaleLevels);
    const requireLevels = !pyramidsMatch || operation.leftMultiscaleLevel !== undefined || operation.rightMultiscaleLevel !== undefined;
    return validMultiscaleChoice(operation.leftMultiscaleLevel, left, requireLevels)
      && validMultiscaleChoice(operation.rightMultiscaleLevel, right, requireLevels);
  }
  return inputs.some(input => input.id === operation.input && (input.kind === 'raster' || (input.kind === 'series' && input.computed)));
}
export type ViewerLayer = DataLayer | GeometryLayer | ComputeLayer;
export function isComputeLayer(layer: ViewerLayer): layer is ComputeLayer { return 'compute' in layer; }
export function computeInputs(operation: ComputeOperation): string[] {
  return operation.kind === 'multiply' ? [operation.left, operation.right] : operation.kind === 'mask' ? [operation.input, operation.geometry] : [operation.input];
}
export function isSeriesLayer(layer: ViewerLayer, layers: readonly ViewerLayer[], visited = new Set<string>()): boolean {
  if (!isComputeLayer(layer) || visited.has(layer.id)) return false;
  if (isSpatialReduction(layer.compute.kind) || isTrendOperation(layer.compute)) return true;
  if (layer.compute.kind !== 'convert') return false;
  const inputId = layer.compute.input;
  const input = layers.find(candidate => candidate.id === inputId);
  return !!input && isSeriesLayer(input, layers, new Set(visited).add(layer.id));
}
/** True when `layer` is evaluated by a 1D time-series computation plugin (directly or through unit conversion). */
export function isPluginSeriesLayer(layer: ViewerLayer, layers: readonly ViewerLayer[], visited = new Set<string>()): boolean {
  if (!isComputeLayer(layer) || visited.has(layer.id)) return false;
  if (isTrendOperation(layer.compute)) return true;
  if (layer.compute.kind !== 'convert') return false;
  const inputId = layer.compute.input;
  const input = layers.find(candidate => candidate.id === inputId);
  return !!input && isPluginSeriesLayer(input, layers, new Set(visited).add(layer.id));
}
/** Masks and spatial reductions retain the input quantity; products name both quantities. */
export function layerVariableName(layer: ViewerLayer, layers: readonly ViewerLayer[], visited = new Set<string>()): string {
  if (isDataLayer(layer)) return layer.variable;
  if (!isComputeLayer(layer) || visited.has(layer.id)) return '';
  if (layer.compute.kind === 'area') return 'Cell area';
  const next = new Set(visited).add(layer.id);
  const name = (id: string) => {
    const input = layers.find(candidate => candidate.id === id);
    return input ? layerVariableName(input, layers, next) : '';
  };
  return layer.compute.kind === 'multiply' ? [name(layer.compute.left), name(layer.compute.right)].filter(Boolean).join(' * ') : name(layer.compute.input);
}

/** A geometry mask changes coverage, not the quantity or its color scale. */
export function rasterScaleId(id: string, layers: readonly ViewerLayer[]): string {
  const visited = new Set<string>();
  while (!visited.has(id)) {
    visited.add(id);
    const layer = layers.find(candidate => candidate.id === id);
    if (!layer || !isComputeLayer(layer) || layer.compute.kind !== 'mask' || layer.unit !== undefined) break;
    id = layer.compute.input;
  }
  return id;
}
/** Inspects whether a layer carries uncertainty and whether reducing its spatial axes requires an explicit correlation assumption. */
export function layerUncertaintyInfo(
  id: string,
  layers: readonly ViewerLayer[],
  resolveVariable: (layer: DataLayer) => ChunkVariable | undefined,
  visited = new Set<string>(),
): { hasUncertainty: boolean; needsSpatialCorrelation: boolean } {
  if (visited.has(id)) return { hasUncertainty: false, needsSpatialCorrelation: false };
  const next = new Set(visited).add(id);
  const layer = layers.find(candidate => candidate.id === id);
  if (!layer || isGeometryLayer(layer)) return { hasUncertainty: false, needsSpatialCorrelation: false };
  if (isDataLayer(layer)) {
    if (layer.uncertainty !== undefined) {
      if (!layer.uncertainty.length) return { hasUncertainty: false, needsSpatialCorrelation: false };
      const def = resolveVariable(layer);
      const needsSpatial = layer.uncertainty.some(binding => {
        if (binding.role === 'random' || binding.role === 'systematic') return false;
        const rel = def?.related?.find(r => r.column === binding.variable || r.column.endsWith(`::${binding.variable}`));
        return rel?.spatialCorrelationDeclared !== true;
      });
      return { hasUncertainty: true, needsSpatialCorrelation: needsSpatial };
    }
    const def = resolveVariable(layer);
    const uncRels = (def?.related ?? []).filter(r => ['standard_error', 'random_uncertainty', 'systematic_uncertainty'].includes(r.relation));
    if (!uncRels.length) return { hasUncertainty: false, needsSpatialCorrelation: false };
    const needsSpatial = uncRels.some(r => r.relation === 'standard_error' && r.spatialCorrelationDeclared !== true);
    return { hasUncertainty: true, needsSpatialCorrelation: needsSpatial };
  }
  const op = layer.compute;
  if (op.kind === 'area') return { hasUncertainty: false, needsSpatialCorrelation: false };
  if (op.kind === 'multiply') {
    const left = layerUncertaintyInfo(op.left, layers, resolveVariable, next);
    const right = layerUncertaintyInfo(op.right, layers, resolveVariable, next);
    return {
      hasUncertainty: left.hasUncertainty || right.hasUncertainty,
      needsSpatialCorrelation: left.needsSpatialCorrelation || right.needsSpatialCorrelation,
    };
  }
  if (isTrendOperation(op)) {
    return { hasUncertainty: true, needsSpatialCorrelation: false };
  }
  if (isSpatialReduction(op.kind)) {
    const inner = layerUncertaintyInfo(op.input, layers, resolveVariable, next);
    return { hasUncertainty: inner.hasUncertainty, needsSpatialCorrelation: false };
  }
  return layerUncertaintyInfo(op.input, layers, resolveVariable, next);
}

/**
 * Resolves the spatial multiscale levels of `id` when `id` remains a multiscale pyramid on the map and in the graph
 * (data layers with multiscale overviews, raster unit conversions, and products of matching multiscale pyramids).
 * Operations that fix a single grid (`mask`, `area`, pinned `multiply`) or reduce to 1D series return `undefined`.
 */
export function layerMultiscaleLevels(
  id: string,
  layers: readonly ViewerLayer[],
  resolveDataMultiscales: (layer: DataLayer) => readonly RasterMultiscaleLevel[] | undefined,
  visited = new Set<string>(),
): readonly RasterMultiscaleLevel[] | undefined {
  if (visited.has(id)) return undefined;
  const next = new Set(visited).add(id);
  const layer = layers.find(candidate => candidate.id === id);
  if (!layer || isGeometryLayer(layer)) return undefined;
  if (isDataLayer(layer)) {
    const levels = resolveDataMultiscales(layer);
    return levels && levels.length > 1 ? levels : undefined;
  }
  const op = layer.compute;
  if (op.kind === 'convert') {
    if (isSeriesLayer(layer, layers)) return undefined;
    return layerMultiscaleLevels(op.input, layers, resolveDataMultiscales, next);
  }
  if (op.kind === 'multiply') {
    if (op.leftMultiscaleLevel !== undefined || op.rightMultiscaleLevel !== undefined) return undefined;
    const left = layerMultiscaleLevels(op.left, layers, resolveDataMultiscales, next);
    const right = layerMultiscaleLevels(op.right, layers, resolveDataMultiscales, next);
    return matchingMultiscalePyramids(left, right) ? left : undefined;
  }
  return undefined;
}
/** Validates the complete DAG, including currently hidden nodes. */
export function validateLayerGraph(layers: readonly ViewerLayer[]): void {
  const nodes = new Map(layers.map(layer => [layer.id, layer]));
  if (nodes.size !== layers.length) throw new Error('Duplicate layer IDs');
  const visiting = new Set<string>(), visited = new Set<string>();
  const visit = (id: string): 'geometry' | 'raster' | 'series' | 'data' => {
    const layer = nodes.get(id);
    if (!layer) throw new Error(`Unknown computation input: ${id}`);
    if (visiting.has(id)) throw new Error(`Computation cycle at ${id}`);
    const kind = isGeometryLayer(layer) ? 'geometry' : isDataLayer(layer) ? 'data' : isSeriesLayer(layer, layers) ? 'series' : 'raster';
    if (visited.has(id)) return kind;
    visiting.add(id);
    if (isDataLayer(layer) && layer.uncertainty !== undefined) {
      if (!Array.isArray(layer.uncertainty)) throw new Error(`Invalid uncertainty bindings on layer ${id}`);
      const seen = new Set<string>();
      for (const binding of layer.uncertainty) {
        if (!binding || typeof binding.variable !== 'string' || !binding.variable.trim() || binding.variable === layer.variable || !isUncertaintyBindingRole(binding.role) || seen.has(binding.variable)) {
          throw new Error(`Invalid uncertainty binding on layer ${id}`);
        }
        seen.add(binding.variable);
      }
    }
    if (isDataLayer(layer) && layer.uncertaintyIntervals !== undefined) {
      if (!Array.isArray(layer.uncertaintyIntervals)) throw new Error(`Invalid uncertainty interval bindings on layer ${id}`);
      for (const interval of layer.uncertaintyIntervals) {
        if (!interval
          || typeof interval.lower !== 'string' || !interval.lower.trim() || interval.lower === layer.variable
          || typeof interval.upper !== 'string' || !interval.upper.trim() || interval.upper === layer.variable
          || interval.lower === interval.upper
          || (interval.coverage !== undefined && (typeof interval.coverage !== 'number' || !Number.isFinite(interval.coverage) || interval.coverage <= 0 || interval.coverage >= 1))) {
          throw new Error(`Invalid uncertainty interval binding on layer ${id}`);
        }
      }
    }
    if (isComputeLayer(layer)) {
      const operation = layer.compute;
      if (!['mask', 'multiply', 'sum', 'mean', 'weighted-sum', 'weighted-mean', 'area', 'convert', 'linear-trend', 'dlm-trend'].includes(operation.kind)) throw new Error(`Unknown computation operation: ${id}`);
      if (isSpatialReductionOperation(operation)) {
        if (operation.spatialCorrelation !== undefined) assertCorrelationAssumption(operation.spatialCorrelation, `spatialCorrelation on layer ${id}`);
        if (operation.multiscaleLevel !== undefined) assertMultiscaleLevelIndex(operation.multiscaleLevel, `multiscaleLevel on layer ${id}`);
      } else if ((operation.kind === 'mask' || operation.kind === 'area') && operation.multiscaleLevel !== undefined) {
        assertMultiscaleLevelIndex(operation.multiscaleLevel, `multiscaleLevel on layer ${id}`);
      } else if (operation.kind === 'multiply') {
        if (operation.leftMultiscaleLevel !== undefined) assertMultiscaleLevelIndex(operation.leftMultiscaleLevel, `leftMultiscaleLevel on layer ${id}`);
        if (operation.rightMultiscaleLevel !== undefined) assertMultiscaleLevelIndex(operation.rightMultiscaleLevel, `rightMultiscaleLevel on layer ${id}`);
      }
      const inputs = computeInputs(operation).map(visit);
      if (operation.kind === 'convert') validateUnitConversion(operation);
      if (isTrendOperation(operation)) {
        if (isLinearTrendOperation(operation)) validateLinearTrendOperation(operation);
        else validateDlmTrendOperation(operation);
        if (inputs[0] !== 'series' && inputs[0] !== 'data') {
          throw new Error(`Invalid inputs for ${operation.kind} layer ${id}`);
        }
      } else {
        const isRasterOrData = (k: string | undefined) => k === 'raster' || k === 'data';
        if ((!isRasterOrData(inputs[0]) && !(operation.kind === 'convert' && inputs[0] === 'series'))
          || (operation.kind === 'mask' && inputs[1] !== 'geometry')
          || (operation.kind === 'multiply' && !isRasterOrData(inputs[1]))) {
          throw new Error(`Invalid inputs for ${operation.kind} layer ${id}`);
        }
      }
    }
    visiting.delete(id); visited.add(id);
    return kind;
  };
  layers.forEach(layer => visit(layer.id));
}
export function isGeometryLayer(layer: ViewerLayer): layer is GeometryLayer {
  return typeof (layer as Partial<GeometryLayer>).geometry === 'string';
}
export function isDataLayer(layer: ViewerLayer): layer is DataLayer {
  return 'featureId' in layer;
}
export interface ChartLayer extends DataLayer {
  descriptions?: readonly MarkdownSource[];
  /** Base URL for resolving relative Markdown links in `definition.metadata.description`. */
  baseHref?: string;
  /** Resolved semantic variable identity (from variable metadata or propagated through the computation graph). */
  semantic?: SemanticVariableIdentity;
  /** True when this series comes from a `ComputeLayer` (whose `sourceTitle` and `variable` are the layer's display name). */
  computed?: boolean;
  definition: ChunkVariable;
  sourceTitle: string;
  /** Series engine source holding this feature's data. */
  source: string;
  order: number;
}
export interface LayerChart {
  id: string;
  title: string;
  layers: ChartLayer[];
  /** Shared chart-level descriptions (for example from a semantic variable definition). */
  descriptions?: readonly MarkdownSource[];
}

export interface GroupLayerChartsOptions {
  /** User-arranged chart groups (each an ordered list of layer IDs), overriding automatic semantic grouping for those layers. */
  readonly chartGroups?: readonly (readonly string[])[];
  readonly resolvers?: readonly VariableSemanticsResolver[];
}

export function chartLayerRawUnit(layer: Pick<ChartLayer, 'definition'>): string {
  return String(layer.definition.metadata?.unit ?? layer.definition.metadata?.units ?? '').trim();
}

/** True when `movingLayer` can be combined into `targetChart` by unit compatibility (or reordered within its own chart). */
export function isChartUnitCompatible(movingLayer: ChartLayer, targetChart: Pick<LayerChart, 'layers'>): boolean {
  if (!targetChart.layers.length) return false;
  if (targetChart.layers.some(layer => layer.id === movingLayer.id)) return targetChart.layers.length > 1;
  const movingUnit = chartLayerRawUnit(movingLayer);
  if (!movingUnit) return false;
  return targetChart.layers.every(layer => sameSeriesUnit(movingUnit, chartLayerRawUnit(layer)));
}

export function groupLayerCharts(layers: readonly ChartLayer[], options?: GroupLayerChartsOptions): LayerChart[] {
  const resolvers = options?.resolvers ?? defaultVariableSemanticsResolvers;
  const semanticOf = (layer: ChartLayer): SemanticVariableIdentity | undefined =>
    layer.semantic ?? resolveVariableSemantics(layer.definition.metadata, resolvers);

  const byId = new Map(layers.map(layer => [layer.id, layer]));
  const pinnedGroups: ChartLayer[][] = [];
  const pinnedLayerToGroup = new Map<string, number>();
  for (const rawGroup of options?.chartGroups ?? []) {
    const members: ChartLayer[] = [];
    for (const id of rawGroup) {
      const layer = byId.get(id);
      if (layer && !pinnedLayerToGroup.has(id)) {
        pinnedLayerToGroup.set(id, pinnedGroups.length);
        members.push(layer);
      }
    }
    if (members.length) pinnedGroups.push(members);
  }

  type Slot =
    | { readonly kind: 'pinned'; readonly index: number }
    | { readonly kind: 'semantic'; readonly key: string }
    | { readonly kind: 'singleton'; readonly layer: ChartLayer };

  const slots: Slot[] = [];
  const emittedPinned = new Set<number>();
  const semanticGroups = new Map<string, ChartLayer[]>();
  const usedIds = new Set<string>();

  for (const layer of layers) {
    const pIdx = pinnedLayerToGroup.get(layer.id);
    if (pIdx !== undefined) {
      if (!emittedPinned.has(pIdx)) {
        emittedPinned.add(pIdx);
        slots.push({ kind: 'pinned', index: pIdx });
      }
      continue;
    }
    const sem = semanticOf(layer);
    if (sem) {
      let group = semanticGroups.get(sem.key);
      if (!group) {
        group = [];
        semanticGroups.set(sem.key, group);
        slots.push({ kind: 'semantic', key: sem.key });
      }
      group.push(layer);
    } else {
      slots.push({ kind: 'singleton', layer });
    }
  }

  const buildChart = (preferredId: string, members: ChartLayer[]): LayerChart => {
    const firstSem = semanticOf(members[0]!);
    const sharedSem = firstSem && members.every(m => semanticOf(m)?.key === firstSem.key) ? firstSem : undefined;
    const title = sharedSem
      ? sharedSem.title
      : [...new Set(members.map(m => m.variable || m.definition.name))].join(', ');
    let id = preferredId;
    if (usedIds.has(id)) id = `chart:${members[0]!.id}`;
    usedIds.add(id);
    const sharedDescriptions: MarkdownSource[] = [];
    for (const m of members) {
      const sem = semanticOf(m);
      if (sem?.description && sharedSem && sem.key === sharedSem.key) {
        sharedDescriptions.push({ ...sem.description, scope: 'all', label: sem.description.label ?? sem.title });
        break;
      }
    }
    return {
      id,
      title,
      layers: members,
      ...(sharedDescriptions.length ? { descriptions: sharedDescriptions } : {}),
    };
  };

  for (const key of semanticGroups.keys()) usedIds.add(key);

  return slots.map(slot => {
    if (slot.kind === 'semantic') {
      usedIds.delete(slot.key);
      return buildChart(slot.key, semanticGroups.get(slot.key)!);
    }
    if (slot.kind === 'singleton') {
      return buildChart(`layer:${slot.layer.id}`, [slot.layer]);
    }
    const members = pinnedGroups[slot.index]!;
    const firstSem = semanticOf(members[0]!);
    const sharedSem = firstSem && members.every(m => semanticOf(m)?.key === firstSem.key) ? firstSem : undefined;
    const preferredId = sharedSem && !usedIds.has(sharedSem.key) ? sharedSem.key : `chart:${members[0]!.id}`;
    return buildChart(preferredId, members);
  });
}

/**
 * Reduces a chart partition to only the groups that differ from automatic semantic grouping,
 * returning `[]` when the partition matches automatic grouping (so URLs stay clean).
 */
export function canonicalizeChartGroups(
  partition: readonly (readonly string[])[],
  allLayers: readonly ChartLayer[],
  resolvers: readonly VariableSemanticsResolver[] = defaultVariableSemanticsResolvers,
): string[][] {
  const validIds = new Set(allLayers.map(l => l.id));
  const seen = new Set<string>();
  const cleaned: string[][] = [];
  for (const group of partition) {
    const members = group.filter(id => {
      if (!validIds.has(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
    if (members.length) cleaned.push(members);
  }
  const autoGroups = groupLayerCharts(allLayers, { resolvers }).map(chart => chart.layers.map(l => l.id));
  const autoSignatures = new Set(autoGroups.map(ids => ids.join('\0')));
  return cleaned.filter(group => !autoSignatures.has(group.join('\0')));
}

export type ChartLegendMoveTarget =
  | { readonly kind: 'chart'; readonly chartId: string; readonly beforeLayerId?: string; readonly afterLayerId?: string }
  | { readonly kind: 'new'; readonly afterChartId?: string };

/**
 * Computes the canonical `chartGroups` override after dragging `movingLayerId` to another same-unit chart,
 * reordering within its current chart, or splitting it out into a new separate chart.
 * Returns `undefined` when the move is invalid or leaves the chart layout unchanged.
 */
export function moveChartLayer(
  allLayers: readonly ChartLayer[],
  currentChartGroups: readonly (readonly string[])[] | undefined,
  movingLayerId: string,
  target: ChartLegendMoveTarget,
  resolvers: readonly VariableSemanticsResolver[] = defaultVariableSemanticsResolvers,
): string[][] | undefined {
  const movingLayer = allLayers.find(l => l.id === movingLayerId);
  if (!movingLayer) return undefined;
  const currentCharts = groupLayerCharts(allLayers, { chartGroups: currentChartGroups, resolvers });
  const sourceIndex = currentCharts.findIndex(c => c.layers.some(l => l.id === movingLayerId));
  if (sourceIndex < 0) return undefined;
  const sourceChart = currentCharts[sourceIndex]!;

  const partition = currentCharts.map(c => c.layers.map(l => l.id));
  const beforeSignature = partition.map(g => g.join('\0')).join('\n');

  if (target.kind === 'new') {
    if (sourceChart.layers.length <= 1) return undefined;
    partition[sourceIndex] = partition[sourceIndex]!.filter(id => id !== movingLayerId);
    const afterIdx = target.afterChartId
      ? currentCharts.findIndex(c => c.id === target.afterChartId)
      : sourceIndex;
    partition.splice((afterIdx >= 0 ? afterIdx : sourceIndex) + 1, 0, [movingLayerId]);
  } else {
    const targetIndex = currentCharts.findIndex(c => c.id === target.chartId);
    if (targetIndex < 0) return undefined;
    const targetChart = currentCharts[targetIndex]!;
    if (!isChartUnitCompatible(movingLayer, targetChart)) return undefined;
    if (targetIndex === sourceIndex && !target.beforeLayerId && !target.afterLayerId) return undefined;
    if (target.beforeLayerId === movingLayerId || target.afterLayerId === movingLayerId) return undefined;
    partition[sourceIndex] = partition[sourceIndex]!.filter(id => id !== movingLayerId);
    const group = partition[targetIndex]!;
    if (target.afterLayerId) {
      const insertAfter = group.indexOf(target.afterLayerId);
      if (insertAfter >= 0) group.splice(insertAfter + 1, 0, movingLayerId);
      else group.push(movingLayerId);
    } else if (target.beforeLayerId) {
      const insertAt = group.indexOf(target.beforeLayerId);
      if (insertAt >= 0) group.splice(insertAt, 0, movingLayerId);
      else group.push(movingLayerId);
    } else {
      group.push(movingLayerId);
    }
  }

  const nonEmpty = partition.filter(g => g.length > 0);
  if (nonEmpty.map(g => g.join('\0')).join('\n') === beforeSignature) return undefined;
  return canonicalizeChartGroups(nonEmpty, allLayers, resolvers);
}

/** A Layers row: one raster layer, one geometry layer, or all tabular layers of one feature. Geometry rows have no `featureId`. */
export interface LayerRow { id: string; featureId?: string; raster: boolean; geometry: boolean; layers: ViewerLayer[] }

export function groupLayerRows(layers: readonly ViewerLayer[], rasterIds: ReadonlySet<string> = new Set()): LayerRow[] {
  const rows: LayerRow[] = [];
  for (const layer of layers) {
    if (isGeometryLayer(layer)) { rows.push({ id: layer.id, raster: false, geometry: true, layers: [layer] }); continue; }
    if (isComputeLayer(layer)) { rows.push({ id: layer.id, raster: !isSeriesLayer(layer, layers), geometry: false, layers: [layer] }); continue; }
    const raster = rasterIds.has(layer.id);
    const row = raster ? undefined : rows.find(candidate => !candidate.raster && !candidate.geometry && candidate.featureId === layer.featureId);
    if (row) row.layers.push(layer);
    else rows.push({ id: layer.id, featureId: layer.featureId, raster, geometry: false, layers: [layer] });
  }
  return rows;
}

/** Moves a row (identified by its first layer) to the position of the target row. */
export function reorderLayerRows(rows: readonly LayerRow[], moving: string, target: string): ViewerLayer[] {
  const from = rows.findIndex(row => row.id === moving);
  const to = rows.findIndex(row => row.id === target);
  const reordered = [...rows];
  if (from >= 0 && to >= 0 && from !== to) reordered.splice(to, 0, ...reordered.splice(from, 1));
  return reordered.flatMap(row => row.layers);
}

export function reorderLayers<Layer extends ViewerLayer>(layers: readonly Layer[], moving: string, target: string): Layer[] {
  const from = layers.findIndex(layer => layer.id === moving);
  const to = layers.findIndex(layer => layer.id === target);
  if (from < 0 || to < 0 || from === to) return [...layers];
  const reordered = [...layers];
  const [layer] = reordered.splice(from, 1);
  reordered.splice(to, 0, layer!);
  return reordered;
}
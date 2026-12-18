import {
  expectedDlmStateCount, isComputeLayer, isDataLayer, isDlmSeasonalProcessGrouping, isDlmTrendComponent, isDlmTrendOperation,
  isGeometryLayer, isLinearTrendOperation, isSpatialReduction, isSpatialReductionOperation, isTrendObsNoiseMode,
  isUncertaintyBindingRole, validateDlmTrendOperation, validateLayerGraph, validateLinearTrendOperation,
  type ComputeOperation, type CorrelationAssumption, type DlmTrendOperation, type LayerUncertaintyBinding, type LayerUncertaintyInterval, type LinearTrendOperation, type ViewerLayer,
} from '@observatory/map-viewer/viewer/layers';
import { isCorrelationAssumption } from '@observatory/data/uncertainty';
import { parseTimeStep } from '@observatory/data/temporal';
import { parseGeometryDefinition } from '@observatory/map-viewer/viewer/geometry';
import {
  isChartUncertaintyMode, type ChartDisplayOptions, type ChartUncertaintySigma, type SeriesDisplayOptions,
} from '@observatory/map-viewer/viewer/series-protocol';
import { parseUnit } from '@observatory/data/units';


export interface FeatureReference { id: string; path: string[] }
/** A feature variable (`<feature alias>.<variable>`) or a standalone geometry such as `builtin(finland_administrative)`, optionally followed by `.<layer name>`. */
export type LayerReference = ViewerLayer;
export interface ViewerQuery {
  features: FeatureReference[];
  layers: LayerReference[];
  columnLayers?: string[];
  chartGroups?: string[][];
  chartOptions?: Record<string, ChartDisplayOptions>;
  seriesOptions?: Record<string, SeriesDisplayOptions>;
}

const aliasPattern = /^[a-z]{1,2}$/;
// Catalog IDs escape parentheses, so an unescaped call form is always a geometry definition.
const geometryPattern = /^[A-Za-z_]\w*\(/;
const nonNegativeNumberPattern = /^(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
const signedNumberPattern = /^-?(?:\d+(?:\.\d+)?|\.\d+)(?:e[+-]?\d+)?$/i;
const canonicalNonNegativeIntPattern = /^(?:0|[1-9]\d*)$/;
const encodePart = (value: string) => encodeURIComponent(value).replaceAll('.', '%2E').replaceAll('(', '%28').replaceAll(')', '%29');

function parseMultiscaleLevelToken(token: string, expectedKey: string, entryId: string): number {
  const eq = token.indexOf('=');
  if (eq < 1 || eq === token.length - 1) throw new Error(`Invalid computation in viewer entry: ${idText(entryId)}`);
  const key = token.slice(0, eq);
  const val = decodeURIComponent(token.slice(eq + 1));
  if (key !== expectedKey || !canonicalNonNegativeIntPattern.test(val)) {
    throw new Error(`Invalid ${expectedKey} in viewer entry: ${idText(entryId)}`);
  }
  const parsed = Number(val);
  if (!Number.isSafeInteger(parsed) || parsed < 0) {
    throw new Error(`Invalid ${expectedKey} in viewer entry: ${idText(entryId)}`);
  }
  return parsed;
}
const idText = (entryId: string) => entryId;

function parseSigmaToken(raw: string, context: string): ChartUncertaintySigma {
  if (raw === '1' || raw === '2') return raw;
  if (raw === '1-2') return '1+2';
  throw new Error(`Invalid uncertainty sigma in ${context}: ${raw}`);
}
function formatSigmaToken(sigma: ChartUncertaintySigma): string {
  return sigma === '1+2' ? '1-2' : sigma;
}

function parseColonFixedVector(raw: string, allowNegative: boolean, entryId: string, paramName: string): number | (number | null)[] {
  const numPattern = allowNegative ? signedNumberPattern : nonNegativeNumberPattern;
  if (!raw.includes(':')) {
    if (!numPattern.test(raw)) throw new Error(`Invalid dlm-trend ${paramName} in viewer entry: ${entryId}`);
    return Number(raw);
  }
  const parts = raw.split(':');
  return parts.map(part => {
    if (part === '_') return null;
    if (!numPattern.test(part)) throw new Error(`Invalid dlm-trend ${paramName} in viewer entry: ${entryId}`);
    return Number(part);
  });
}

export function parseLayerQuery(query: Record<string, unknown>): ViewerQuery {
  const entries = Object.entries(query).filter(([key]) => aliasPattern.test(key));
  const aliases = new Set(entries.map(([key]) => key));
  const features: FeatureReference[] = [];
  const layers: LayerReference[] = [];
  for (const [id, value] of entries) {
    if (typeof value !== 'string' || !value) throw new Error(`Invalid viewer entry: ${id}`);
    const computation = /^(mask|multiply|sum|mean|weighted-sum|weighted-mean|area|convert|linear-trend|dlm-trend)\(([^()]*)\)(?:\.(.+))?$/.exec(value);
    if (computation) {
      const [, kind, arguments_, name] = computation;
      const inputs = arguments_!.split(',');
      if (kind === 'dlm-trend') {
        if (inputs.length < 1 || !aliasPattern.test(inputs[0]!)) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        const seenKeys = new Set<string>();
        const compute: DlmTrendOperation = { kind: 'dlm-trend', input: inputs[0]! };
        for (let idx = 1; idx < inputs.length; idx++) {
          const token = inputs[idx]!;
          const eq = token.indexOf('=');
          if (eq < 1 || eq === token.length - 1) {
            throw new Error(`Invalid dlm-trend parameter in viewer entry: ${id}`);
          }
          const paramKey = token.slice(0, eq);
          const paramVal = decodeURIComponent(token.slice(eq + 1));
          if (seenKeys.has(paramKey)) {
            throw new Error(`Duplicate dlm-trend parameter "${paramKey}" in viewer entry: ${id}`);
          }
          seenKeys.add(paramKey);
          if (paramKey === 'out') {
            if (!isDlmTrendComponent(paramVal) || paramVal === 'level') {
              throw new Error(`Invalid dlm-trend output component in viewer entry: ${id}`);
            }
            compute.component = paramVal;
          } else if (paramKey === 'harmonics') {
            if (!/^\d+$/.test(paramVal)) {
              throw new Error(`Invalid dlm-trend harmonics in viewer entry: ${id}`);
            }
            const parsedHarmonics = Number(paramVal);
            if (parsedHarmonics === 2) {
              throw new Error(`Non-canonical default dlm-trend harmonics in viewer entry: ${id}`);
            }
            compute.harmonics = parsedHarmonics;
          } else if (paramKey === 'ar') {
            if (!/^\d+$/.test(paramVal)) {
              throw new Error(`Invalid dlm-trend ar in viewer entry: ${id}`);
            }
            const parsedAr = Number(paramVal);
            if (parsedAr === 1) {
              throw new Error(`Non-canonical default dlm-trend ar in viewer entry: ${id}`);
            }
            compute.arOrder = parsedAr;
          } else if (paramKey === 'noise') {
            if (seenKeys.has('fixedObs') || (paramVal !== 'input' && paramVal !== 'residuals')) {
              throw new Error(`Invalid dlm-trend noise in viewer entry: ${id}`);
            }
            compute.obsNoise = paramVal;
          } else if (paramKey === 'fixedObs') {
            if (seenKeys.has('noise') || !nonNegativeNumberPattern.test(paramVal)) {
              throw new Error(`Invalid dlm-trend fixedObs in viewer entry: ${id}`);
            }
            compute.obsNoise = 'fixed';
            compute.fixedObsStd = Number(paramVal);
          } else if (paramKey === 'groups') {
            if (paramVal === 'tied') {
              throw new Error(`Non-canonical default dlm-trend groups in viewer entry: ${id}`);
            }
            if (isDlmSeasonalProcessGrouping(paramVal)) {
              compute.seasonalProcessGrouping = paramVal;
            } else {
              const parts = paramVal.split(':');
              if (parts.length < 2 || parts.some(p => !/^\d+$/.test(p))) {
                throw new Error(`Invalid dlm-trend groups in viewer entry: ${id}`);
              }
              compute.processStdGroups = parts.map(Number);
            }
          } else if (paramKey === 'fixedProcess') {
            compute.fixedProcessStd = parseColonFixedVector(paramVal, false, id, 'fixedProcess');
          } else if (paramKey === 'fixedAr') {
            compute.fixedArCoefficients = parseColonFixedVector(paramVal, true, id, 'fixedAr');
          } else if (paramKey === 'period') {
            if (!nonNegativeNumberPattern.test(paramVal)) {
              throw new Error(`Invalid dlm-trend period in viewer entry: ${id}`);
            }
            compute.periodDays = Number(paramVal);
          } else if (paramKey === 'forecast') {
            if (!/^[1-9]\d*$/.test(paramVal)) {
              throw new Error(`Invalid dlm-trend forecast in viewer entry: ${id}`);
            }
            compute.forecastDays = Number(paramVal);
          } else if (paramKey === 'start') {
            compute.startDate = paramVal;
          } else if (paramKey === 'end') {
            compute.endDate = paramVal;
          } else {
            throw new Error(`Unknown dlm-trend parameter "${paramKey}" in viewer entry: ${id}`);
          }
        }
        if (Array.isArray(compute.fixedProcessStd)
          && compute.fixedProcessStd.length === expectedDlmStateCount(compute)
          && compute.fixedProcessStd[0] === 0
          && compute.fixedProcessStd.slice(1).every(v => v === null)) {
          throw new Error(`Non-canonical default dlm-trend fixedProcess in viewer entry: ${id}`);
        }
        validateDlmTrendOperation(compute);
        layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
        continue;
      }
      if (kind === 'linear-trend') {
        if (inputs.length < 1 || !aliasPattern.test(inputs[0]!)) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        let firstNamedIdx = inputs.findIndex((tok, idx) => idx >= 1 && tok.includes('='));
        if (firstNamedIdx < 0) firstNamedIdx = inputs.length;
        const positional = inputs.slice(0, firstNamedIdx);
        const named = inputs.slice(firstNamedIdx);
        if (positional.length > 4) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        if (positional.length > 1 && positional.at(-1) === '') {
          throw new Error(`Invalid trailing empty argument in viewer entry: ${id}`);
        }
        const rawStart = positional[1] ? decodeURIComponent(positional[1]) : undefined;
        const rawEnd = positional[2] ? decodeURIComponent(positional[2]) : undefined;
        const rawNoise = positional[3] !== undefined ? decodeURIComponent(positional[3]) : undefined;
        if (rawNoise !== undefined && rawNoise !== 'input' && rawNoise !== 'residuals') {
          throw new Error(`Invalid linear-trend obsNoise in viewer entry: ${id}`);
        }
        const compute: LinearTrendOperation = {
          kind: 'linear-trend',
          input: positional[0]!,
          ...(rawStart ? { startDate: rawStart } : {}),
          ...(rawEnd ? { endDate: rawEnd } : {}),
          ...(rawNoise ? { obsNoise: rawNoise } : {}),
        };
        const seenKeys = new Set<string>();
        for (const token of named) {
          const eq = token.indexOf('=');
          if (eq < 1 || eq === token.length - 1) {
            throw new Error(`Invalid linear-trend parameter in viewer entry: ${id}`);
          }
          const paramKey = token.slice(0, eq);
          const paramVal = decodeURIComponent(token.slice(eq + 1));
          if (seenKeys.has(paramKey)) {
            throw new Error(`Duplicate linear-trend parameter "${paramKey}" in viewer entry: ${id}`);
          }
          seenKeys.add(paramKey);
          if (paramKey === 'fixedObs') {
            if (rawNoise !== undefined || !nonNegativeNumberPattern.test(paramVal)) {
              throw new Error(`Invalid linear-trend fixedObs in viewer entry: ${id}`);
            }
            compute.obsNoise = 'fixed';
            compute.fixedObsStd = Number(paramVal);
          } else if (paramKey === 'forecast') {
            if (!/^[1-9]\d*$/.test(paramVal)) {
              throw new Error(`Invalid linear-trend forecast in viewer entry: ${id}`);
            }
            compute.forecastDays = Number(paramVal);
          } else {
            throw new Error(`Unknown linear-trend parameter "${paramKey}" in viewer entry: ${id}`);
          }
        }
        validateLinearTrendOperation(compute);
        layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
        continue;
      }
      if (isSpatialReduction(kind as ComputeOperation['kind'])) {
        if (inputs.length < 1 || inputs.length > 3 || !aliasPattern.test(inputs[0]!)) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        let spatialCorrelation: CorrelationAssumption | undefined;
        let multiscaleLevel: number | undefined;
        let nextIdx = 1;
        if (nextIdx < inputs.length && !inputs[nextIdx]!.includes('=')) {
          const decoded = decodeURIComponent(inputs[nextIdx]!);
          if (!isCorrelationAssumption(decoded)) throw new Error(`Invalid spatial correlation in viewer entry: ${id}`);
          spatialCorrelation = decoded;
          nextIdx++;
        }
        if (nextIdx < inputs.length) {
          multiscaleLevel = parseMultiscaleLevelToken(inputs[nextIdx]!, 'level', id);
          nextIdx++;
        }
        if (nextIdx < inputs.length) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        const compute: ComputeOperation = {
          kind: kind as Extract<ComputeOperation['kind'], 'sum' | 'mean' | 'weighted-sum' | 'weighted-mean'>,
          input: inputs[0]!,
          ...(spatialCorrelation ? { spatialCorrelation } : {}),
          ...(multiscaleLevel !== undefined ? { multiscaleLevel } : {}),
        };
        layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
        continue;
      }
      if (kind === 'mask') {
        if ((inputs.length !== 2 && inputs.length !== 3) || !aliasPattern.test(inputs[0]!) || !aliasPattern.test(inputs[1]!)) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        const multiscaleLevel = inputs.length === 3 ? parseMultiscaleLevelToken(inputs[2]!, 'level', id) : undefined;
        const compute: ComputeOperation = {
          kind: 'mask',
          input: inputs[0]!,
          geometry: inputs[1]!,
          ...(multiscaleLevel !== undefined ? { multiscaleLevel } : {}),
        };
        layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
        continue;
      }
      if (kind === 'area') {
        if ((inputs.length !== 1 && inputs.length !== 2) || !aliasPattern.test(inputs[0]!)) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        const multiscaleLevel = inputs.length === 2 ? parseMultiscaleLevelToken(inputs[1]!, 'level', id) : undefined;
        const compute: ComputeOperation = {
          kind: 'area',
          input: inputs[0]!,
          ...(multiscaleLevel !== undefined ? { multiscaleLevel } : {}),
        };
        layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
        continue;
      }
      if (kind === 'multiply') {
        if (inputs.length < 2 || inputs.length > 4 || !aliasPattern.test(inputs[0]!) || !aliasPattern.test(inputs[1]!)) {
          throw new Error(`Invalid computation in viewer entry: ${id}`);
        }
        let leftMultiscaleLevel: number | undefined;
        let rightMultiscaleLevel: number | undefined;
        const seenKeys = new Set<string>();
        for (let idx = 2; idx < inputs.length; idx++) {
          const token = inputs[idx]!;
          const eq = token.indexOf('=');
          if (eq < 1) throw new Error(`Invalid computation in viewer entry: ${id}`);
          const paramKey = token.slice(0, eq);
          if (seenKeys.has(paramKey)) throw new Error(`Duplicate multiply parameter "${paramKey}" in viewer entry: ${id}`);
          seenKeys.add(paramKey);
          if (paramKey === 'leftLevel') leftMultiscaleLevel = parseMultiscaleLevelToken(token, 'leftLevel', id);
          else if (paramKey === 'rightLevel') rightMultiscaleLevel = parseMultiscaleLevelToken(token, 'rightLevel', id);
          else throw new Error(`Unknown multiply parameter "${paramKey}" in viewer entry: ${id}`);
        }
        const compute: ComputeOperation = {
          kind: 'multiply',
          left: inputs[0]!,
          right: inputs[1]!,
          ...(leftMultiscaleLevel !== undefined ? { leftMultiscaleLevel } : {}),
          ...(rightMultiscaleLevel !== undefined ? { rightMultiscaleLevel } : {}),
        };
        layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
        continue;
      }
      if (inputs.length !== 4 || !aliasPattern.test(inputs[0]!)) throw new Error(`Invalid computation in viewer entry: ${id}`);
      const compute: ComputeOperation = { kind: 'convert', input: inputs[0]!, fromUnit: decodeURIComponent(inputs[1]!), toValue: decodeURIComponent(inputs[2]!), toUnit: decodeURIComponent(inputs[3]!) };
      layers.push({ id, compute, ...(name ? { name: decodeURIComponent(name) } : {}) });
      continue;
    }
    if (geometryPattern.test(value)) {
      const [, definition = value, name] = /^([^()]*\([^()]*\))\.(.+)$/.exec(value) ?? [];
      if (!parseGeometryDefinition(definition)) throw new Error(`Invalid geometry definition in viewer entry ${id}: ${value}`);
      layers.push(name === undefined ? { id, geometry: definition } : { id, geometry: definition, name: decodeURIComponent(name) });
      continue;
    }
    const parts = value.split('.').map(part => decodeURIComponent(part));
    if (parts.some(part => !part)) throw new Error(`Empty ID in viewer entry: ${id}`);
    if (aliases.has(parts[0]!)) {
      if (parts.length !== 2) throw new Error(`Invalid layer reference: ${id}`);
      layers.push({ id, featureId: parts[0]!, variable: parts[1]! });
    } else {
      features.push({ id, path: parts });
    }
  }
  for (const layer of layers.filter(isDataLayer)) {
    if (!features.some(feature => feature.id === layer.featureId)) throw new Error(`Layer ${layer.id} must reference a feature.`);
  }
  for (const [key, property] of [['hidden', 'hidden'], ['listed', 'keepListed'], ['noOutline', 'hideFootprint'], ['noLabels', 'hideLabel'], ['noFit', 'skipFit']] as const) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value) throw new Error(`Invalid ${key} layer list.`);
    for (const id of value.split(',')) {
      const layer = layers.find(layer => layer.id === id);
      if (!layer) throw new Error(`Unknown ${key} layer: ${id}`);
      layer[property] = true;
    }
  }
  // Saved color scales: colorMin=d:0,h:-3 and colorMax=d:15000 (layer alias : finite number).
  for (const [key, property] of [['colorMin', 'colorMinimum'], ['colorMax', 'colorMaximum']] as const) {
    const value = query[key];
    if (value === undefined) continue;
    if (typeof value !== 'string' || !value) throw new Error(`Invalid ${key} color scale list.`);
    for (const entry of value.split(',')) {
      const separator = entry.indexOf(':');
      const id = entry.slice(0, separator), number = Number(entry.slice(separator + 1));
      const layer = layers.find(layer => layer.id === id);
      if (separator < 1 || !layer || entry.slice(separator + 1).trim() === '' || !Number.isFinite(number)) throw new Error(`Invalid ${key} color scale entry: ${entry}`);
      layer[property] = number;
    }
  }
  if (query.units !== undefined) {
    if (typeof query.units !== 'string') throw new Error('Invalid unit overrides.');
    const units: unknown = JSON.parse(query.units);
    if (!units || typeof units !== 'object' || Array.isArray(units)) throw new Error('Invalid unit overrides.');
    for (const [id, value] of Object.entries(units)) {
      const layer = layers.find(layer => layer.id === id);
      if (!layer || !isComputeLayer(layer) || typeof value !== 'string') throw new Error(`Invalid unit override for layer: ${id}`);
      parseUnit(value);
      layer.unit = value;
    }
  }
  if (query.unc !== undefined) {
    if (typeof query.unc !== 'string') throw new Error('Invalid uncertainty bindings.');
    const unc: unknown = JSON.parse(query.unc);
    if (!unc || typeof unc !== 'object' || Array.isArray(unc)) throw new Error('Invalid uncertainty bindings.');
    for (const [id, rawList] of Object.entries(unc)) {
      const layer = layers.find(candidate => candidate.id === id);
      if (!layer || !isDataLayer(layer) || !Array.isArray(rawList)) throw new Error(`Invalid uncertainty binding for layer: ${id}`);
      layer.uncertainty = rawList.map(item => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Invalid uncertainty entry for layer: ${id}`);
        const { variable, role } = item as Record<string, unknown>;
        if (typeof variable !== 'string' || !variable.trim() || !isUncertaintyBindingRole(role)) {
          throw new Error(`Invalid uncertainty entry for layer: ${id}`);
        }
        return { variable, role };
      });
    }
  }
  if (query.uncBounds !== undefined) {
    if (typeof query.uncBounds !== 'string') throw new Error('Invalid uncertainty interval bindings.');
    const uncBounds: unknown = JSON.parse(query.uncBounds);
    if (!uncBounds || typeof uncBounds !== 'object' || Array.isArray(uncBounds)) throw new Error('Invalid uncertainty interval bindings.');
    for (const [id, rawList] of Object.entries(uncBounds)) {
      const layer = layers.find(candidate => candidate.id === id);
      if (!layer || !isDataLayer(layer) || !Array.isArray(rawList)) throw new Error(`Invalid uncertainty interval binding for layer: ${id}`);
      layer.uncertaintyIntervals = rawList.map((item): LayerUncertaintyInterval => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error(`Invalid uncertainty interval entry for layer: ${id}`);
        const { id: intId, lower, upper, coverage, label } = item as Record<string, unknown>;
        if (typeof lower !== 'string' || !lower.trim() || typeof upper !== 'string' || !upper.trim()) {
          throw new Error(`Invalid uncertainty interval entry for layer: ${id}`);
        }
        if (intId !== undefined && (typeof intId !== 'string' || !intId.trim())) {
          throw new Error(`Invalid uncertainty interval id for layer: ${id}`);
        }
        if (coverage !== undefined && (typeof coverage !== 'number' || !Number.isFinite(coverage) || coverage <= 0 || coverage >= 1)) {
          throw new Error(`Invalid uncertainty interval coverage for layer: ${id}`);
        }
        if (label !== undefined && (typeof label !== 'string' || !label.trim())) {
          throw new Error(`Invalid uncertainty interval label for layer: ${id}`);
        }
        return {
          ...(intId ? { id: intId } : {}),
          lower,
          upper,
          ...(coverage !== undefined ? { coverage } : {}),
          ...(label ? { label } : {}),
        };
      });
    }
  }
  validateLayerGraph(layers);
  let columnLayers: string[] | undefined;
  if (query.columns !== undefined) {
    if (typeof query.columns !== 'string' || !query.columns) throw new Error('Invalid columns layer list.');
    columnLayers = [...new Set(query.columns.split(','))];
    for (const id of columnLayers) if (!layers.some(layer => layer.id === id)) throw new Error(`Unknown columns layer: ${id}`);
  }
  let chartGroups: string[][] | undefined;
  if (query.charts !== undefined) {
    if (typeof query.charts !== 'string' || !query.charts) throw new Error('Invalid charts group list.');
    const seen = new Set<string>();
    chartGroups = query.charts.split(',').map(rawGroup => {
      if (!rawGroup) throw new Error('Invalid empty chart group.');
      const members = rawGroup.split('-');
      for (const id of members) {
        if (!aliasPattern.test(id)) throw new Error(`Invalid chart layer alias: ${id}`);
        const layer = layers.find(candidate => candidate.id === id);
        if (!layer || isGeometryLayer(layer)) throw new Error(`Unknown chart layer: ${id}`);
        if (seen.has(id)) throw new Error(`Duplicate chart layer: ${id}`);
        seen.add(id);
      }
      return members;
    });
  }
  let chartOptions: Record<string, ChartDisplayOptions> | undefined;
  if (query.chartOpts !== undefined) {
    if (typeof query.chartOpts !== 'string' || !query.chartOpts) throw new Error('Invalid chartOpts list.');
    const parsedMap: Record<string, ChartDisplayOptions> = {};
    for (const rawEntry of query.chartOpts.split(',')) {
      const tokens = rawEntry.split(':');
      const id = tokens[0] ?? '';
      if (!aliasPattern.test(id) || tokens.length < 2) throw new Error(`Invalid chartOpts entry: ${rawEntry}`);
      const layer = layers.find(candidate => candidate.id === id);
      if (!layer || isGeometryLayer(layer)) throw new Error(`Unknown chartOpts layer: ${id}`);
      if (Object.hasOwn(parsedMap, id)) throw new Error(`Duplicate chartOpts layer: ${id}`);
      const seenKeys = new Set<string>();
      const opts: {
        uncertaintyMode?: ChartDisplayOptions['uncertaintyMode'];
        uncertaintySigma?: ChartUncertaintySigma;
        aggregationStep?: string;
        aggregationMethod?: 'mean' | 'sum';
      } = {};
      for (let i = 1; i < tokens.length; i++) {
        const token = tokens[i]!;
        const eq = token.indexOf('=');
        if (eq < 1 || eq === token.length - 1) throw new Error(`Invalid chartOpts token in ${id}: ${token}`);
        const k = token.slice(0, eq);
        const v = decodeURIComponent(token.slice(eq + 1));
        if (seenKeys.has(k)) throw new Error(`Duplicate chartOpts key "${k}" for ${id}`);
        seenKeys.add(k);
        if (k === 'u') {
          if (v !== 'band' && v !== 'bars' && v !== 'hidden') throw new Error(`Invalid chartOpts u in ${id}: ${v}`);
          opts.uncertaintyMode = v;
        } else if (k === 'k') {
          opts.uncertaintySigma = parseSigmaToken(v, `chartOpts ${id}`);
        } else if (k === 'agg') {
          parseTimeStep(v);
          opts.aggregationStep = v;
        } else if (k === 'm') {
          if (v !== 'mean' && v !== 'sum') throw new Error(`Invalid chartOpts m in ${id}: ${v}`);
          opts.aggregationMethod = v;
        } else {
          throw new Error(`Unknown chartOpts key "${k}" for ${id}`);
        }
      }
      parsedMap[id] = opts;
    }
    if (Object.keys(parsedMap).length) chartOptions = parsedMap;
  }
  let seriesOptions: Record<string, SeriesDisplayOptions> | undefined;
  if (query.seriesOpts !== undefined) {
    if (typeof query.seriesOpts !== 'string' || !query.seriesOpts) throw new Error('Invalid seriesOpts list.');
    const parsedMap: Record<string, SeriesDisplayOptions> = {};
    for (const rawEntry of query.seriesOpts.split(',')) {
      const tokens = rawEntry.split(':');
      const id = tokens[0] ?? '';
      if (!aliasPattern.test(id) || tokens.length < 2) throw new Error(`Invalid seriesOpts entry: ${rawEntry}`);
      const layer = layers.find(candidate => candidate.id === id);
      if (!layer || isGeometryLayer(layer)) throw new Error(`Unknown seriesOpts layer: ${id}`);
      if (Object.hasOwn(parsedMap, id)) throw new Error(`Duplicate seriesOpts layer: ${id}`);
      const seenKeys = new Set<string>();
      const opts: {
        drawingMode?: SeriesDisplayOptions['drawingMode'];
        uncertaintyMode?: SeriesDisplayOptions['uncertaintyMode'];
        uncertaintySigma?: ChartUncertaintySigma;
        aggregationStep?: string;
        aggregationMethod?: 'mean' | 'sum';
        temporalCorrelation?: SeriesDisplayOptions['temporalCorrelation'];
      } = {};
      for (let i = 1; i < tokens.length; i++) {
        const token = tokens[i]!;
        const eq = token.indexOf('=');
        if (eq < 1 || eq === token.length - 1) throw new Error(`Invalid seriesOpts token in ${id}: ${token}`);
        const k = token.slice(0, eq);
        const v = decodeURIComponent(token.slice(eq + 1));
        if (seenKeys.has(k)) throw new Error(`Duplicate seriesOpts key "${k}" for ${id}`);
        seenKeys.add(k);
        if (k === 'draw') {
          if (v === 'line') opts.drawingMode = 'stepped-line';
          else if (v === 'columns') opts.drawingMode = 'columns';
          else throw new Error(`Invalid seriesOpts draw in ${id}: ${v}`);
        } else if (k === 'u') {
          if (!isChartUncertaintyMode(v)) throw new Error(`Invalid seriesOpts u in ${id}: ${v}`);
          opts.uncertaintyMode = v;
        } else if (k === 'k') {
          opts.uncertaintySigma = parseSigmaToken(v, `seriesOpts ${id}`);
        } else if (k === 'agg') {
          if (v !== 'native') parseTimeStep(v);
          opts.aggregationStep = v;
        } else if (k === 'm') {
          if (v !== 'mean' && v !== 'sum') throw new Error(`Invalid seriesOpts m in ${id}: ${v}`);
          opts.aggregationMethod = v;
        } else if (k === 'corr') {
          if (!isCorrelationAssumption(v)) throw new Error(`Invalid seriesOpts corr in ${id}: ${v}`);
          opts.temporalCorrelation = v;
        } else {
          throw new Error(`Unknown seriesOpts key "${k}" for ${id}`);
        }
      }
      parsedMap[id] = opts;
    }
    if (Object.keys(parsedMap).length) seriesOptions = parsedMap;
  }
  return {
    features,
    layers,
    ...(columnLayers ? { columnLayers } : {}),
    ...(chartGroups ? { chartGroups } : {}),
    ...(chartOptions ? { chartOptions } : {}),
    ...(seriesOptions ? { seriesOptions } : {}),
  };
}

export function serializeLayerQuery(value: ViewerQuery): Record<string, string> {
  const query: Record<string, string> = {};
  const used = new Set<string>();
  for (const entry of [...value.features, ...value.layers]) {
    if (!aliasPattern.test(entry.id) || used.has(entry.id)) throw new Error(`Invalid or duplicate viewer alias: ${entry.id}`);
    used.add(entry.id);
  }
  for (const feature of value.features) query[feature.id] = feature.path.map(encodePart).join('.');
  for (const layer of value.layers) {
    if (isComputeLayer(layer)) {
      const op = layer.compute;
      let inputs: string[];
      if (isDlmTrendOperation(op)) {
        validateDlmTrendOperation(op);
        inputs = [op.input];
        if (op.component && op.component !== 'level') inputs.push(`out=${encodePart(op.component)}`);
        if (op.harmonics !== undefined && op.harmonics !== 2) inputs.push(`harmonics=${op.harmonics}`);
        if (op.arOrder !== undefined && op.arOrder !== 1) inputs.push(`ar=${op.arOrder}`);
        if (op.fixedObsStd !== undefined) inputs.push(`fixedObs=${encodePart(String(op.fixedObsStd))}`);
        else if (op.obsNoise && op.obsNoise !== 'auto' && op.obsNoise !== 'fixed') inputs.push(`noise=${encodePart(op.obsNoise)}`);
        if (op.processStdGroups) inputs.push(`groups=${op.processStdGroups.join(':')}`);
        else if (op.seasonalProcessGrouping && op.seasonalProcessGrouping !== 'tied') inputs.push(`groups=${encodePart(op.seasonalProcessGrouping)}`);
        if (op.fixedProcessStd !== undefined) {
          const isDefaultFixed = Array.isArray(op.fixedProcessStd)
            && op.fixedProcessStd.length === expectedDlmStateCount(op)
            && op.fixedProcessStd[0] === 0
            && op.fixedProcessStd.slice(1).every(v => v === null);
          if (!isDefaultFixed) {
            const rawFixed = typeof op.fixedProcessStd === 'number'
              ? encodePart(String(op.fixedProcessStd))
              : op.fixedProcessStd.map(v => v === null ? '_' : encodePart(String(v))).join(':');
            inputs.push(`fixedProcess=${rawFixed}`);
          }
        }
        if (op.fixedArCoefficients !== undefined) {
          const rawAr = typeof op.fixedArCoefficients === 'number'
            ? encodePart(String(op.fixedArCoefficients))
            : op.fixedArCoefficients.map(v => v === null ? '_' : encodePart(String(v))).join(':');
          inputs.push(`fixedAr=${rawAr}`);
        }
        if (op.periodDays !== undefined) inputs.push(`period=${encodePart(String(op.periodDays))}`);
        if (op.forecastDays && op.forecastDays > 0) inputs.push(`forecast=${op.forecastDays}`);
        if (op.startDate) inputs.push(`start=${encodePart(op.startDate)}`);
        if (op.endDate) inputs.push(`end=${encodePart(op.endDate)}`);
      } else if (isLinearTrendOperation(op)) {
        validateLinearTrendOperation(op);
        inputs = [op.input];
        const noise = op.fixedObsStd === undefined && op.obsNoise && op.obsNoise !== 'auto' && op.obsNoise !== 'fixed'
          ? encodePart(op.obsNoise)
          : '';
        const end = op.endDate ? encodePart(op.endDate) : '';
        const start = op.startDate ? encodePart(op.startDate) : '';
        if (noise) inputs.push(start, end, noise);
        else if (end) inputs.push(start, end);
        else if (start) inputs.push(start);
        if (op.fixedObsStd !== undefined) inputs.push(`fixedObs=${encodePart(String(op.fixedObsStd))}`);
        if (op.forecastDays && op.forecastDays > 0) inputs.push(`forecast=${op.forecastDays}`);
      } else {
        inputs = op.kind === 'multiply'
          ? [
            op.left,
            op.right,
            ...(op.leftMultiscaleLevel !== undefined ? [`leftLevel=${op.leftMultiscaleLevel}`] : []),
            ...(op.rightMultiscaleLevel !== undefined ? [`rightLevel=${op.rightMultiscaleLevel}`] : []),
          ]
          : op.kind === 'mask'
            ? [op.input, op.geometry, ...(op.multiscaleLevel !== undefined ? [`level=${op.multiscaleLevel}`] : [])]
            : op.kind === 'convert'
              ? [op.input, encodePart(op.fromUnit), encodePart(op.toValue), encodePart(op.toUnit)]
              : isSpatialReductionOperation(op)
                ? [
                  op.input,
                  ...(op.spatialCorrelation ? [op.spatialCorrelation] : []),
                  ...(op.multiscaleLevel !== undefined ? [`level=${op.multiscaleLevel}`] : []),
                ]
                : [op.input, ...(op.multiscaleLevel !== undefined ? [`level=${op.multiscaleLevel}`] : [])];
      }
      query[layer.id] = `${op.kind}(${inputs.join(',')})${layer.name ? `.${encodePart(layer.name)}` : ''}`;
    } else query[layer.id] = isGeometryLayer(layer) ? layer.geometry + (layer.name ? `.${encodePart(layer.name)}` : '') : `${layer.featureId}.${encodePart(layer.variable)}`;
  }
  for (const [key, property] of [['hidden', 'hidden'], ['listed', 'keepListed'], ['noOutline', 'hideFootprint'], ['noLabels', 'hideLabel'], ['noFit', 'skipFit']] as const) {
    const ids = value.layers.filter(layer => layer[property]).map(layer => layer.id);
    if (ids.length) query[key] = ids.join(',');
  }
  for (const [key, property] of [['colorMin', 'colorMinimum'], ['colorMax', 'colorMaximum']] as const) {
    const entries = value.layers.filter(layer => layer[property] !== undefined).map(layer => `${layer.id}:${layer[property]}`);
    if (entries.length) query[key] = entries.join(',');
  }
  const units = Object.fromEntries(value.layers.filter(isComputeLayer).filter(layer => layer.unit !== undefined).map(layer => [layer.id, layer.unit]));
  if (Object.keys(units).length) query.units = JSON.stringify(units);
  const unc = Object.fromEntries(value.layers.filter(isDataLayer).filter(layer => layer.uncertainty !== undefined).map(layer => [layer.id, layer.uncertainty]));
  if (Object.keys(unc).length) query.unc = JSON.stringify(unc);
  const uncBounds = Object.fromEntries(value.layers.filter(isDataLayer).filter(layer => layer.uncertaintyIntervals !== undefined).map(layer => [layer.id, layer.uncertaintyIntervals]));
  if (Object.keys(uncBounds).length) query.uncBounds = JSON.stringify(uncBounds);
  if (value.columnLayers?.length) query.columns = [...new Set(value.columnLayers)].join(',');
  if (value.chartGroups?.length) {
    const groups = value.chartGroups.filter(group => group.length > 0);
    if (groups.length) query.charts = groups.map(group => group.join('-')).join(',');
  }
  if (value.chartOptions) {
    const entries: string[] = [];
    for (const [id, opts] of Object.entries(value.chartOptions)) {
      const tokens: string[] = [];
      if (opts.uncertaintyMode) tokens.push(`u=${opts.uncertaintyMode}`);
      if (opts.uncertaintySigma) tokens.push(`k=${formatSigmaToken(opts.uncertaintySigma)}`);
      if (opts.aggregationStep) tokens.push(`agg=${encodePart(opts.aggregationStep)}`);
      if (opts.aggregationMethod) tokens.push(`m=${opts.aggregationMethod}`);
      if (tokens.length) entries.push(`${id}:${tokens.join(':')}`);
    }
    if (entries.length) query.chartOpts = entries.join(',');
  }
  if (value.seriesOptions) {
    const entries: string[] = [];
    for (const [id, opts] of Object.entries(value.seriesOptions)) {
      const tokens: string[] = [];
      if (opts.drawingMode) tokens.push(`draw=${opts.drawingMode === 'stepped-line' ? 'line' : 'columns'}`);
      if (opts.uncertaintyMode) tokens.push(`u=${opts.uncertaintyMode}`);
      if (opts.uncertaintySigma) tokens.push(`k=${formatSigmaToken(opts.uncertaintySigma)}`);
      if (opts.aggregationStep) tokens.push(`agg=${opts.aggregationStep === 'native' ? 'native' : encodePart(opts.aggregationStep)}`);
      if (opts.aggregationMethod) tokens.push(`m=${opts.aggregationMethod}`);
      if (opts.temporalCorrelation) tokens.push(`corr=${opts.temporalCorrelation}`);
      if (tokens.length) entries.push(`${id}:${tokens.join(':')}`);
    }
    if (entries.length) query.seriesOpts = entries.join(',');
  }
  parseLayerQuery(query);
  return query;
}

export function nextViewerAlias(ids: Iterable<string>): string {
  const used = new Set(ids);
  const letters = 'abcdefghijklmnopqrstuvwxyz';
  for (const prefix of ['', ...letters]) {
    for (const suffix of letters) {
      const candidate = prefix + suffix;
      if (!used.has(candidate)) return candidate;
    }
  }
  throw new Error('The viewer URL supports at most 702 entries.');
}

export function featureViewerQuery(
  path: string[],
  variables: readonly string[],
  uncertainties?: Readonly<Record<string, readonly LayerUncertaintyBinding[] | undefined>>,
): Record<string, string> {
  const features = [{ id: 'a', path }];
  const layers: LayerReference[] = [];
  for (const variable of new Set(variables)) {
    const unc = uncertainties?.[variable];
    layers.push({
      id: nextViewerAlias(['a', ...layers.map(layer => layer.id)]),
      featureId: 'a',
      variable,
      ...(unc !== undefined ? { uncertainty: [...unc] } : {}),
    });
  }
  return serializeLayerQuery({ features, layers });
}
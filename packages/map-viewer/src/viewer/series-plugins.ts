import type { TemporalSeries } from '@observatory/data/computation';
import { concatenateUncertaintyStates, type CorrelationAssumption, type UncertaintyState } from '@observatory/data/uncertainty';
import { mergeAggregationSeries } from './chart-aggregation';
import type { TimeRange } from '../time-range';

export type TrendObsNoiseMode = 'auto' | 'input' | 'residuals' | 'fixed';

export function isTrendObsNoiseMode(value: unknown): value is TrendObsNoiseMode {
  return value === 'auto' || value === 'input' || value === 'residuals' || value === 'fixed';
}

export type DlmSeasonalProcessGrouping = 'tied' | 'per-harmonic' | 'free';

export function isDlmSeasonalProcessGrouping(value: unknown): value is DlmSeasonalProcessGrouping {
  return value === 'tied' || value === 'per-harmonic' || value === 'free';
}

export type DlmTrendComponent = 'level' | 'slope' | 'level+seasonal' | 'seasonal';

export function isDlmTrendComponent(value: unknown): value is DlmTrendComponent {
  return value === 'level' || value === 'slope' || value === 'level+seasonal' || value === 'seasonal';
}

export type PluggableSeriesOperationKind = 'linear-trend' | 'dlm-trend';

export interface LinearTrendPluginRequest {
  readonly series: TemporalSeries;
  readonly range?: TimeRange;
  readonly obsNoise?: TrendObsNoiseMode;
  readonly fixedObsStd?: number;
  readonly forecastDays?: number;
  readonly signal: AbortSignal;
}

export interface DlmTrendPluginRequest {
  readonly series: TemporalSeries;
  readonly range?: TimeRange;
  readonly component?: DlmTrendComponent;
  readonly harmonics?: number;
  readonly arOrder?: number;
  readonly obsNoise?: TrendObsNoiseMode;
  readonly fixedObsStd?: number;
  readonly periodDays?: number;
  readonly forecastDays?: number;
  readonly seasonalProcessGrouping?: DlmSeasonalProcessGrouping;
  readonly processStdGroups?: readonly number[];
  readonly fixedProcessStd?: number | readonly (number | null)[];
  readonly fixedArCoefficients?: number | readonly (number | null)[];
  readonly signal: AbortSignal;
}

export interface SeriesPluginWarmupRequest {
  readonly operation: PluggableSeriesOperationKind;
  readonly harmonics?: number;
  readonly arOrder?: number;
  readonly obsNoise?: TrendObsNoiseMode;
}

/**
 * Pluggable 1D time-series computation provider registered in a {@link index.ViewerContext}.
 *
 * Deployments that omit a plugin never show its operations in the compute UI and never bundle its runtime dependencies.
 */
export interface TimeSeriesComputationPlugin {
  readonly name: string;
  readonly operations: readonly PluggableSeriesOperationKind[];
  warmup?(request: SeriesPluginWarmupRequest): void;
  runLinearTrend?(request: LinearTrendPluginRequest): Promise<TemporalSeries>;
  runDlmTrend?(request: DlmTrendPluginRequest): Promise<TemporalSeries>;
}

export function validateTimeSeriesPlugins(plugins: readonly TimeSeriesComputationPlugin[]): void {
  const names = new Set<string>();
  for (const plugin of plugins) {
    if (!plugin || typeof plugin.name !== 'string' || !plugin.name.trim()) {
      throw new Error('Time-series computation plugin requires a non-empty name.');
    }
    if (names.has(plugin.name)) {
      throw new Error(`Duplicate time-series computation plugin: ${plugin.name}`);
    }
    names.add(plugin.name);
    if (!Array.isArray(plugin.operations) || plugin.operations.length === 0) {
      throw new Error(`Time-series computation plugin "${plugin.name}" must declare at least one operation.`);
    }
    for (const op of plugin.operations) {
      if (op !== 'linear-trend' && op !== 'dlm-trend') {
        throw new Error(`Unsupported time-series plugin operation "${String(op)}" in "${plugin.name}".`);
      }
      if (op === 'linear-trend' && typeof plugin.runLinearTrend !== 'function') {
        throw new Error(`Time-series plugin "${plugin.name}" declares "linear-trend" without implementing runLinearTrend.`);
      }
      if (op === 'dlm-trend' && typeof plugin.runDlmTrend !== 'function') {
        throw new Error(`Time-series plugin "${plugin.name}" declares "dlm-trend" without implementing runDlmTrend.`);
      }
    }
  }
}

export function findSeriesPlugin(
  plugins: readonly TimeSeriesComputationPlugin[],
  kind: PluggableSeriesOperationKind,
): TimeSeriesComputationPlugin | undefined {
  return plugins.find(plugin => plugin.operations.includes(kind));
}

/** Merges ordered/chunked univariate `TemporalSeries` parts (and their `UncertaintyState` slots) into one series. */
export function mergeTemporalSeriesParts(parts: readonly TemporalSeries[]): TemporalSeries | undefined {
  const nonempty = parts.filter(part => part.axis.values.length > 0);
  if (!nonempty.length) return undefined;
  if (nonempty.length === 1) return nonempty[0];

  // Fast path when non-empty parts are already strictly increasing in time with compatible axis metadata.
  const firstAxis = nonempty[0]!.axis;
  const hasNominal = nonempty.every(part => !!part.axis.nominalValues);
  const hasBounds = !!firstAxis.bounds;
  let strictlyOrdered = !firstAxis.requiresAggregationState;
  let totalLen = 0;
  let prevLastTime = -Infinity;
  let prevLastBoundEnd = -Infinity;
  for (let p = 0; strictlyOrdered && p < nonempty.length; p++) {
    const ax = nonempty[p]!.axis;
    if (!!ax.bounds !== hasBounds
      || ax.integration !== firstAxis.integration
      || (ax.timezoneOffsetMinutes ?? 0) !== (firstAxis.timezoneOffsetMinutes ?? 0)
      || ax.requiresAggregationState) {
      strictlyOrdered = false;
      break;
    }
    const vals = ax.values;
    for (let i = 0; i < vals.length; i++) {
      const t = vals[i]!;
      if (!(t > prevLastTime)) { strictlyOrdered = false; break; }
      prevLastTime = t;
      if (hasBounds) {
        const bs = ax.bounds!.start[i]!;
        const be = ax.bounds!.end[i]!;
        if (bs < prevLastBoundEnd) { strictlyOrdered = false; break; }
        prevLastBoundEnd = be;
      }
    }
    totalLen += vals.length;
  }

  if (strictlyOrdered) {
    const axisValues = new Float64Array(totalLen);
    const nominalValues = hasNominal ? new Float64Array(totalLen) : undefined;
    const boundStart = hasBounds ? new Float64Array(totalLen) : undefined;
    const boundEnd = hasBounds ? new Float64Array(totalLen) : undefined;
    const values = new Float64Array(totalLen);
    let offset = 0;
    for (const part of nonempty) {
      const len = part.axis.values.length;
      axisValues.set(part.axis.values, offset);
      values.set(part.values, offset);
      if (nominalValues) nominalValues.set(part.axis.nominalValues!, offset);
      if (boundStart && boundEnd) {
        boundStart.set(part.axis.bounds!.start, offset);
        boundEnd.set(part.axis.bounds!.end, offset);
      }
      offset += len;
    }
    const axis = {
      values: axisValues,
      integration: firstAxis.integration,
      timezoneOffsetMinutes: firstAxis.timezoneOffsetMinutes,
      ...(firstAxis.calendar ? { calendar: firstAxis.calendar } : {}),
      ...(nominalValues ? { nominalValues } : {}),
      ...(boundStart && boundEnd ? { bounds: { start: boundStart, end: boundEnd } } : {}),
    };

    let uncertainty: UncertaintyState | undefined;
    const allUncs = nonempty.map(p => p.uncertainty).filter((u): u is UncertaintyState => !!u);
    if (allUncs.length) {
      const effectIds = [...new Set(allUncs.flatMap(u => u.slots.map(s => s.effectId)))];
      const slots = effectIds.map(effectId => {
        const template = allUncs.flatMap(u => u.slots).find(s => s.effectId === effectId)!;
        const slotValues = new Float64Array(totalLen).fill(NaN);
        const signedValues = new Float64Array(totalLen).fill(NaN);
        const assumptions: Record<string, CorrelationAssumption> = {};
        let pos = 0;
        for (const part of nonempty) {
          const len = part.axis.values.length;
          const slot = part.uncertainty?.slots.find(s => s.effectId === effectId);
          if (slot) {
            Object.assign(assumptions, slot.assumptions);
            slotValues.set(slot.values, pos);
            signedValues.set(slot.signedValues ?? slot.values, pos);
          }
          pos += len;
        }
        return {
          ...template,
          values: slotValues,
          signedValues,
          ...(Object.keys(assumptions).length ? { assumptions } : {}),
        };
      });
      const finiteParts = nonempty.filter(p => {
        for (let i = 0; i < p.values.length; i++) if (Number.isFinite(p.values[i]!)) return true;
        return false;
      });
      const metaParts = finiteParts.length ? finiteParts : nonempty;
      const baseMeta = concatenateUncertaintyStates(
        metaParts.map(p => p.uncertainty),
        metaParts.map(p => p.values.length),
      );
      uncertainty = {
        characterisation: baseMeta?.characterisation ?? 'characterised',
        slots,
        ...(baseMeta?.neglected ? { neglected: baseMeta.neglected } : {}),
        ...(baseMeta?.uncharacterised ? { uncharacterised: baseMeta.uncharacterised } : {}),
      };
    }

    return {
      axis,
      values,
      width: 1,
      attrs: { ...nonempty[0]!.attrs },
      ...(uncertainty ? { uncertainty } : {}),
    };
  }

  const merged = mergeAggregationSeries(nonempty);
  if (!merged) return undefined;

  // Deduplicate identical timestamps (keeping the latest part, matching SeriesEngine).
  const keepIndices: number[] = [];
  for (let i = 0; i < merged.axis.values.length; i++) {
    if (i + 1 < merged.axis.values.length && merged.axis.values[i] === merged.axis.values[i + 1]) continue;
    keepIndices.push(i);
  }
  const axis = keepIndices.length === merged.axis.values.length ? merged.axis : {
    ...merged.axis,
    values: Float64Array.from(keepIndices, i => merged.axis.values[i]!),
    nominalValues: merged.axis.nominalValues && Float64Array.from(keepIndices, i => merged.axis.nominalValues![i]!),
    bounds: merged.axis.bounds && {
      start: Float64Array.from(keepIndices, i => merged.axis.bounds!.start[i]!),
      end: Float64Array.from(keepIndices, i => merged.axis.bounds!.end[i]!),
    },
  };
  const values = keepIndices.length === merged.values.length
    ? Float64Array.from(merged.values)
    : Float64Array.from(keepIndices, i => merged.values[i]!);

  let uncertainty: UncertaintyState | undefined;
  const allUncs = nonempty.map(p => p.uncertainty).filter((u): u is UncertaintyState => !!u);
  if (allUncs.length) {
    const timeIndex = new Map<number, number>();
    axis.values.forEach((t, idx) => timeIndex.set(t, idx));
    const effectIds = [...new Set(allUncs.flatMap(u => u.slots.map(s => s.effectId)))];
    const len = values.length;
    const slots = effectIds.map(effectId => {
      const template = allUncs.flatMap(u => u.slots).find(s => s.effectId === effectId)!;
      const slotValues = new Float64Array(len).fill(NaN);
      const signedValues = new Float64Array(len).fill(NaN);
      const assumptions: Record<string, CorrelationAssumption> = {};
      for (const part of nonempty) {
        const slot = part.uncertainty?.slots.find(s => s.effectId === effectId);
        if (!slot) continue;
        Object.assign(assumptions, slot.assumptions);
        for (let i = 0; i < part.axis.values.length; i++) {
          const targetIdx = timeIndex.get(part.axis.values[i]!);
          if (targetIdx !== undefined) {
            slotValues[targetIdx] = slot.values[i]!;
            signedValues[targetIdx] = (slot.signedValues ?? slot.values)[i]!;
          }
        }
      }
      return {
        ...template,
        values: slotValues,
        signedValues,
        ...(Object.keys(assumptions).length ? { assumptions } : {}),
      };
    });
    const finiteParts = nonempty.filter(p => Array.prototype.some.call(p.values, (v: number) => Number.isFinite(v)));
    const metaParts = finiteParts.length ? finiteParts : nonempty;
    const baseMeta = concatenateUncertaintyStates(
      metaParts.map(p => p.uncertainty),
      metaParts.map(p => p.values.length),
    );
    uncertainty = {
      characterisation: baseMeta?.characterisation ?? 'characterised',
      slots,
      ...(baseMeta?.neglected ? { neglected: baseMeta.neglected } : {}),
      ...(baseMeta?.uncharacterised ? { uncharacterised: baseMeta.uncharacterised } : {}),
    };
  }

  return {
    axis,
    values,
    width: 1,
    attrs: { ...nonempty[0]!.attrs },
    ...(uncertainty ? { uncertainty } : {}),
  };
}


import type { RasterSourceAdapter } from './source-adapters';

/**
 * Default display of raster variables with a known meaning. Colour scales are viewer configuration, not catalog
 * metadata: shared libraries offer presets for quantities whose meaning STAC states unambiguously, each observatory
 * lists the presets it wants (and its own) in its viewer context, and a view's saved scale overrides the default.
 *
 * A preset applies to a variable whose `cube:variables` entry has the preset's CF standard name (`cf:standard_name`,
 * including a modifier such as `standard_error`) and exactly its `unit`; ranges are not converted between units.
 * Display metadata a source supplies itself (`viewer:color-scale`, `viewer:color-range`, for example from a raster
 * source adapter) takes precedence.
 */
export interface VariableDisplayPreset {
  /** Unique id within a viewer context. */
  readonly id: string;
  /** CF standard name of the quantity, optionally with one modifier (`dry_atmosphere_mole_fraction_of_methane standard_error`). */
  readonly standardName: string;
  /** Unit of the range; the preset applies only to variables declaring exactly this unit. */
  readonly unit: string;
  /** `sequential` scales run from a minimum to a maximum; `divergent` scales are symmetric around zero. */
  readonly colorScale: 'sequential' | 'divergent';
  /** Default `[minimum, maximum]` in `unit`; symmetric (`[-m, m]`) for a divergent scale. */
  readonly colorRange?: readonly [number, number];
}

function presetFor(definition: Readonly<Record<string, unknown>>, presets: readonly VariableDisplayPreset[]): VariableDisplayPreset | undefined {
  const standardName = definition['cf:standard_name'];
  const unit = definition.unit;
  if (typeof standardName !== 'string' || typeof unit !== 'string') return undefined;
  return presets.find(preset => preset.standardName === standardName && preset.unit === unit);
}

/** Checks a preset's id and colour range (ordered finite bounds, symmetric for a divergent scale). */
export function validateVariableDisplayPreset(preset: VariableDisplayPreset): void {
  if (!preset.id.trim()) throw new Error('Display presets require an id');
  if (preset.colorRange && (preset.colorRange.length !== 2 || !preset.colorRange.every(Number.isFinite) || preset.colorRange[0] >= preset.colorRange[1]
    || (preset.colorScale === 'divergent' && preset.colorRange[0] !== -preset.colorRange[1]))) {
    throw new Error(`Invalid display preset ${preset.id}: expected ordered finite bounds (symmetric for a divergent scale)`);
  }
}

/** Display metadata (`viewer:color-scale`, `viewer:color-range`) of a variable definition from `presets`. */
export function variableDisplayDefaults(definition: Readonly<Record<string, unknown>>, presets: readonly VariableDisplayPreset[]): Record<string, unknown> | undefined {
  if (definition['viewer:color-scale'] !== undefined || definition['viewer:color-range'] !== undefined) return undefined;
  const preset = presetFor(definition, presets);
  if (!preset) return undefined;
  validateVariableDisplayPreset(preset);
  return {
    ...(preset.colorScale === 'sequential' ? { 'viewer:color-scale': 'sequential' } : {}),
    ...(preset.colorRange ? { 'viewer:color-range': [...preset.colorRange] } : {}),
  };
}

/** The raster source adapter applying `presets` to selectable variables; a viewer context appends it after its own adapters. */
export function variableDisplayPresetAdapter(presets: readonly VariableDisplayPreset[]): RasterSourceAdapter {
  return {
    name: 'observatory:variable-display-presets',
    variableMetadata: (_name, definition) => variableDisplayDefaults(definition, presets),
  };
}

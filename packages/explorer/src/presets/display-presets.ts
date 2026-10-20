import type { VariableDisplayPreset } from '@observatory/map-viewer/viewer/display-presets';

/**
 * Shared default colour scales for quantities identified by their CF standard name and unit, for a viewer context's
 * `displayPresets`. Ranges are display limits for typical values, not validity bounds or measured extremes.
 */
export const variableDisplayPresets: readonly VariableDisplayPreset[] = Object.freeze([
  // Column-averaged dry-air mole fraction of methane (XCH4), e.g. Sentinel-5P TROPOMI.
  { id: 'xch4-ppbv', standardName: 'dry_atmosphere_mole_fraction_of_methane', unit: 'ppbv', colorScale: 'sequential', colorRange: [1500, 2100] },
  { id: 'xch4-ppbv-standard-error', standardName: 'dry_atmosphere_mole_fraction_of_methane standard_error', unit: 'ppbv', colorScale: 'sequential', colorRange: [0, 15] },
]);
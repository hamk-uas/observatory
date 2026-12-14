/**
 * Viewer contexts: everything an application configures about the map viewer, in one immutable object. A viewer context
 * holds the data context its features load with, the named geometries layers may reference, raster source adapters,
 * display presets and unit-conversion presets. Several contexts can coexist in one page.
 *
 * @module
 */
import { inject, provide, type InjectionKey } from 'vue';
import { defaultDataContext, type DataContext } from '@observatory/data';
import { GeometryLibrary, type BuiltinGeometry } from './geometry';
import { validateRasterSourceAdapters, type RasterSourceAdapter } from './source-adapters';
import { validateVariableDisplayPreset, variableDisplayPresetAdapter, type VariableDisplayPreset } from './display-presets';
import { validateUnitConversionPreset, type UnitConversionPreset } from './unit-conversion';
import { validateTimeSeriesPlugins, type TimeSeriesComputationPlugin } from './series-plugins';
import {
  defaultVariableSemanticsResolvers, validateVariableSemanticsResolvers, type VariableSemanticsResolver,
} from './variable-semantics';

/** What {@link createViewerContext} configures. */
export interface ViewerContextOptions {
  /** Resolvers, mirrors, repairs and schemas STAC documents load with; `defaultDataContext` by default. */
  data?: DataContext;
  /** Named geometries, referenced in layers as `builtin(<name>)`. */
  geometries?: Readonly<Record<string, BuiltinGeometry>>;
  /** Dataset-specific raster repairs and interpretations, in order. */
  sourceAdapters?: readonly RasterSourceAdapter[];
  /** Default colour scales of variables with a known meaning; applied after `sourceAdapters`. */
  displayPresets?: readonly VariableDisplayPreset[];
  /** Conversions offered in the compute panel. */
  unitConversions?: readonly UnitConversionPreset[];
  /** Optional 1D time-series computation plugins (for example `dlmTimeSeriesPlugin()`). */
  seriesPlugins?: readonly TimeSeriesComputationPlugin[];
  /**
   * Semantic variable resolvers used to combine 1D time-series charts by meaning; defaults to
   * {@link defaultVariableSemanticsResolvers} (`cf:standard_name` / `standard_name`, then STAC `sem:concepts`).
   */
  variableSemantics?: readonly VariableSemanticsResolver[];
}

/** An immutable map-viewer configuration; see {@link createViewerContext}. */
export interface ViewerContext {
  readonly data: DataContext;
  readonly geometries: GeometryLibrary;
  /** The listed adapters, followed by the one applying {@link displayPresets}. */
  readonly sourceAdapters: readonly RasterSourceAdapter[];
  readonly displayPresets: readonly VariableDisplayPreset[];
  readonly unitConversions: readonly UnitConversionPreset[];
  readonly seriesPlugins: readonly TimeSeriesComputationPlugin[];
  readonly variableSemantics: readonly VariableSemanticsResolver[];
}

/** A viewer context for `MapDataViewer`, `createFeatureSource` and the viewer composables. Its lists cannot change. */
export function createViewerContext(options: ViewerContextOptions = {}): ViewerContext {
  const adapters = [...options.sourceAdapters ?? []];
  const displayPresets = Object.freeze([...options.displayPresets ?? []]);
  const presetIds = new Set<string>();
  for (const preset of displayPresets) {
    validateVariableDisplayPreset(preset);
    if (presetIds.has(preset.id)) throw new Error(`Duplicate display preset: ${preset.id}`);
    presetIds.add(preset.id);
  }
  if (displayPresets.length) adapters.push(variableDisplayPresetAdapter(displayPresets));
  validateRasterSourceAdapters(adapters);
  const conversionIds = new Set<string>();
  for (const preset of options.unitConversions ?? []) {
    validateUnitConversionPreset(preset);
    if (conversionIds.has(preset.id)) throw new Error(`Duplicate unit conversion preset: ${preset.id}`);
    conversionIds.add(preset.id);
  }
  const seriesPlugins = Object.freeze([...options.seriesPlugins ?? []]);
  validateTimeSeriesPlugins(seriesPlugins);
  const variableSemantics = options.variableSemantics
    ? Object.freeze([...options.variableSemantics])
    : defaultVariableSemanticsResolvers;
  validateVariableSemanticsResolvers(variableSemantics);
  return Object.freeze({
    data: options.data ?? defaultDataContext,
    geometries: new GeometryLibrary(options.geometries),
    sourceAdapters: Object.freeze(adapters),
    displayPresets,
    unitConversions: Object.freeze((options.unitConversions ?? []).map(preset => Object.freeze({ ...preset }))),
    seriesPlugins,
    variableSemantics,
  });
}

/** The context of viewers given none: `defaultDataContext`, no geometries, adapters or presets. */
export const defaultViewerContext: ViewerContext = createViewerContext();

// A registered symbol, so the bundled and the source copies of this package (`dist` and `src` subpath imports in one app) agree.
export const viewerContextKey: InjectionKey<ViewerContext> = Symbol.for('@observatory/map-viewer/viewer-context') as InjectionKey<ViewerContext>;

/** Makes `context` the viewer context of the calling component's descendants. */
export function provideViewerContext(context: ViewerContext): void {
  provide(viewerContextKey, context);
}

/** The viewer context provided by an ancestor component (or the app), else {@link defaultViewerContext}. */
export function useViewerContext(): ViewerContext {
  return inject(viewerContextKey, defaultViewerContext);
}

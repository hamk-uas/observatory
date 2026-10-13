/**
 * Raster source adapters: a registry of optional hooks through which applications repair or interpret
 * specific published datasets while their rasters are inspected, without changing the viewer for any other data.
 *
 * Adapters run in registration order. Every hook is optional, and a feature that no adapter applies to is inspected
 * exactly as without adapters. Metadata changes must be reported through the provided {@link MetadataRewriteSession}
 * (or as returned reasons and messages), so the viewer shows them as session-only metadata fixes with a diff.
 *
 * @module
 */
import { createPatch } from 'diff';
import type { DataCollection, DataFeature } from '@observatory/data';
import type { MetadataRewriteSession } from '@observatory/data/metadata';
import type { NetCDFClient, NetCDFInfo, RasterOpenOptions } from './netcdf-client';
import type { MetadataRewrite, NetCDFSource, RasterAsset, RasterGroup } from './netcdf-source';
import type { CollectionRasterFeature } from './collection-source';

export type { MetadataRewriteSession } from '@observatory/data/metadata';
export type { NetCDFClient, NetCDFInfo, RasterOpenOptions, ZarrMetadataRewrite } from './netcdf-client';
export type { MetadataRewrite, NetCDFSource, RasterAsset, RasterGroup } from './netcdf-source';
export type { CollectionRasterFeature } from './collection-source';

/** The STAC Item (or Collection-level feature) whose rasters are being inspected. */
export interface RasterFeatureContext {
  readonly feature: DataFeature;
}

/** Context of hooks that may change metadata; report every change through `session.apply`. */
export interface RasterRewriteContext extends RasterFeatureContext {
  /** Applies a JSON change and reports it as a session-only STAC metadata fix with a diff. */
  readonly session: MetadataRewriteSession;
}

/** Context of per-asset hooks. */
export interface RasterAssetContext extends RasterFeatureContext {
  readonly asset: Readonly<RasterAsset>;
}

/** Context of {@link RasterSourceAdapter.repairInfo}. */
export interface RasterOpenContext extends RasterAssetContext {
  /** Reader of the opened asset, for example to read small chunks of auxiliary variables. */
  readonly client: NetCDFClient;
}

/** Context of {@link RasterSourceAdapter.groupAsset}. */
export interface RasterGroupingContext extends RasterFeatureContext {
  /** All raster assets of the feature, in catalog order. */
  readonly assets: readonly RasterAsset[];
}

/** Context of the hooks that run on the grouped assets of a feature. */
export interface RasterInspectionContext extends RasterRewriteContext {
  /**
   * The feature's raster assets with their catalog hrefs and primary metadata. Grouped assets are copies whose hrefs
   * went through the viewer's href resolver; update those (in `groups`) to change what the viewer uses.
   */
  readonly assets: readonly RasterAsset[];
  /** Selectable groups by id. Hooks may update their assets' `start`, `end`, `times` and `metadata`. */
  readonly groups: ReadonlyMap<string, RasterGroup>;
  /** The published STAC `assets` object (do not modify). */
  readonly originalAssets: Readonly<Record<string, unknown>>;
  /** Session metadata of rewritten assets by key, shown as the effective STAC asset; set entries for changed assets. */
  readonly rewrittenAssets: Record<string, unknown>;
  /** Opens a grouped asset (once) and recovers its native metadata. */
  open(asset: RasterAsset): Promise<NetCDFInfo>;
}

/** Context of {@link RasterSourceAdapter.resolveSelection}. */
export interface RasterSelectionContext extends RasterFeatureContext {
  readonly assets: readonly RasterAsset[];
  readonly groups: ReadonlyMap<string, RasterGroup>;
}

/** Context of {@link RasterSourceAdapter.defaultColorRange}. */
export interface RasterColorRangeContext {
  /** Feature that provides the layer's scale, when known. */
  readonly feature?: DataFeature;
  /** `group::variable` selection of the layer that owns the scale. */
  readonly selection: string;
  /** Units of the displayed frame (native units, else declared units). */
  readonly units: string;
  /** Whether the scale is sequential (`viewer:color-scale: sequential`) rather than divergent around zero. */
  readonly sequential: boolean;
}

/** Context of {@link RasterSourceAdapter.inspectCollection}. */
export interface RasterCollectionContext {
  readonly resolveHref: (href: string) => string;
  readonly client: NetCDFClient;
  /** Reports a metadata fix or diagnostic to the viewer. */
  readonly report: (rewrite: MetadataRewrite) => void;
  /** Aborted when the viewer no longer needs the source. */
  readonly signal: AbortSignal;
  /** Loads every Item of the collection, following STAC API pages and verifying their count, sorted by id. */
  items(): Promise<DataFeature[]>;
  /** Visits values at most four at a time; the first failure stops scheduling and rejects. */
  forEachConcurrent<T>(values: readonly T[], visit: (value: T) => Promise<void>): Promise<void>;
}

/** A repaired asset href and why it is correct; reported as a session-only metadata fix of `<asset>:href`. */
export interface RasterHrefRepair {
  href: string;
  reason: string;
}

/** Group of an asset: assets with the same group id form one selectable series of file partitions. */
export interface RasterGroupAssignment {
  id: string;
  /** Label of the group in the viewer's asset selector and variable titles. Defaults to the asset title. */
  label?: string;
}

/** How an asset's native metadata relates to its catalog metadata. Each field defaults to `false`. */
export interface NativeMetadataPolicy {
  /**
   * The native time coverage replaces the catalog's `start_datetime`/`end_datetime` even when those are valid.
   * The asset is opened during inspection.
   */
  timeCoverage?: boolean;
  /**
   * `cube:variables` are always recovered from the opened asset; declared definitions must match native variables
   * (and their units) and are merged over them. The asset is opened during inspection.
   */
  variables?: boolean;
  /** Format name used in errors about declared variables, for example `Declared <label> variable x does not match a native band`. */
  label?: string;
}

/** Display range of a default color scale. */
export interface RasterColorRange {
  maximum: number;
  /** Minimum of a sequential scale; defaults to 0. Divergent scales are symmetric around zero. */
  minimum?: number;
}

/** Collection-level description of the rasters of a STAC Collection. */
export interface RasterCollectionDescription {
  /** `item_assets` used for the Collection's Items during this session, replacing the published ones. */
  templates?: Record<string, unknown>;
  /** Template keys whose Item assets are the Collection's raster layers. Defaults to the cloud-optimized GeoTIFF data templates. */
  assetKeys?: string[];
  /** Complete notice text reported when `templates` differ from the published `item_assets`. */
  message?: string;
}

/**
 * Optional hooks that repair or interpret specific published raster datasets.
 *
 * Feature-level hooks run only for features accepted by {@link appliesTo}. Hooks that transform a value
 * (`filterAssets`, `repairAssetHref`, `repairInfo`, `openOptions`, `variableDefaults`, `variableMetadata`, `notice`,
 * `describeCollection`) are chained in registration order; hooks that answer a question (`groupAsset`,
 * `resolveSelection`, `defaultColorRange`, `inspectCollection`) use the first adapter that answers.
 * Open options reach Web Workers and must stay structured-clone serializable.
 */
export interface RasterSourceAdapter {
  /** Unique name. Registering another adapter with the same name replaces it in place (for example on hot reload). */
  readonly name: string;
  /** Whether the feature-level hooks apply to a feature; all features when omitted. Collection-level hooks are not filtered. */
  appliesTo?(feature: DataFeature): boolean;

  /**
   * Filters or repairs the feature's STAC `assets` before raster assets are listed. Return the (possibly changed)
   * object; apply each change through `context.session.apply` so it is reported.
   */
  filterAssets?(assets: Record<string, unknown>, context: RasterRewriteContext): Record<string, unknown>;
  /** Repairs an asset href (for example an unexpanded template). Each repair is reported with its reason. */
  repairAssetHref?(asset: Readonly<RasterAsset>, context: RasterFeatureContext): RasterHrefRepair | undefined;
  /**
   * Assigns an asset to a group of file partitions. Assets with different valid `cube:variables` are still kept apart.
   * Without an assignment, `YYYY-hourly` / `YYYY-yearly` keys form `hourly` / `yearly` groups and other assets their own.
   */
  groupAsset?(asset: Readonly<RasterAsset>, context: RasterGroupingContext): RasterGroupAssignment | undefined;
  /** Repairs grouped assets' metadata, coverage or availability before any asset is opened. */
  repairGroups?(context: RasterInspectionContext): void;
  /** Extra open options of an asset, merged over the viewer's (`format`, `variables`). */
  openOptions?(asset: Readonly<RasterAsset>, context: RasterFeatureContext): Partial<RasterOpenOptions> | undefined;
  /** Repairs the native metadata of an opened asset, for example a time coordinate stored as auxiliary variables. */
  repairInfo?(info: NetCDFInfo, context: RasterOpenContext): NetCDFInfo | undefined | Promise<NetCDFInfo | undefined>;
  /** Whether native metadata is authoritative over the catalog's for an asset. */
  nativeMetadata?(asset: Readonly<RasterAsset>, context: RasterFeatureContext): NativeMetadataPolicy | undefined;
  /**
   * Defaults of a `cube:variables` definition recovered from an opened asset, such as `viewer:color-scale` or
   * `viewer:color-range`. Declared properties take precedence; the result is part of the reported metadata fix.
   */
  variableDefaults?(name: string, context: RasterAssetContext): Record<string, unknown> | undefined;
  /** Extra viewer metadata of a selectable variable, overriding its definition (for example `viewer:color-scale`). */
  variableMetadata?(name: string, definition: Readonly<Record<string, unknown>>, context: RasterFeatureContext & { readonly group: RasterGroup }): Record<string, unknown> | undefined;
  /** A sentence appended to the metadata-fix notice of an asset whose metadata was recovered from the asset. */
  notice?(asset: Readonly<RasterAsset>, context: RasterFeatureContext): string | undefined;
  /** Runs last, once variables are known, for example to infer availability of unopened partitions. */
  inferAvailability?(context: RasterInspectionContext): void | Promise<void>;
  /** Maps a selection (`group::variable`), for example of an earlier grouping, to its current equivalent. */
  resolveSelection?(selection: string, context: RasterSelectionContext): string | undefined;
  /** Default color scale of a layer without a stored `viewer:color-range`; otherwise a generic default applies. */
  defaultColorRange?(context: RasterColorRangeContext): RasterColorRange | undefined;

  /** Describes a STAC Collection's rasters, for example by supplying missing `item_assets`. */
  describeCollection?(collection: DataCollection, templates: Readonly<Record<string, unknown>>): RasterCollectionDescription | undefined;
  /** Inspects a Collection-level raster feature completely, replacing the generic COG mosaic inspection. */
  inspectCollection?(feature: CollectionRasterFeature, context: RasterCollectionContext): Promise<NetCDFSource> | undefined;
}

// Shared through globalThis: bundled and source copies of this package (for example `dist` and `src` subpath imports
// in one app) must see the same adapters.
const registryKey = Symbol.for('@observatory/map-viewer/raster-source-adapters');
const registry: RasterSourceAdapter[] = ((globalThis as Record<symbol, unknown>)[registryKey] ??= []) as RasterSourceAdapter[];

/**
 * Registers a raster source adapter, after those already registered. An adapter with the same name is replaced in place.
 *
 * @returns A function that unregisters the adapter.
 */
export function registerRasterSourceAdapter(adapter: RasterSourceAdapter): () => void {
  if (!adapter.name?.trim()) throw new Error('Raster source adapters require a name');
  const existing = registry.findIndex(candidate => candidate.name === adapter.name);
  if (existing >= 0) registry[existing] = adapter;
  else registry.push(adapter);
  return () => {
    const index = registry.indexOf(adapter);
    if (index >= 0) registry.splice(index, 1);
  };
}

/** The registered adapters, in registration order. */
export function rasterSourceAdapters(): readonly RasterSourceAdapter[] {
  return [...registry];
}

/** The registered adapters whose feature-level hooks apply to a feature. */
export function rasterSourceAdaptersFor(feature: DataFeature | undefined): readonly RasterSourceAdapter[] {
  return registry.filter(adapter => !adapter.appliesTo || (!!feature && adapter.appliesTo(feature)));
}

/** A reported metadata fix or diagnostic with a JSON diff of `before` and `after`, for {@link RasterCollectionContext.report}. */
export function metadataRewriteNotice(asset: string, message: string, file: string, before: unknown, after: unknown): MetadataRewrite {
  return { asset, message, diff: createPatch(file, JSON.stringify(before, null, 2) + '\n', JSON.stringify(after, null, 2) + '\n') };
}

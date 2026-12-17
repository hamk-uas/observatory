import {
  epsgNumber, extractProjJsonCRS, extractWktEpsgCode, isWGS84GeographicCRS, normalizeCRSCode, parseCFGridMapping,
  type DataFeature, type RasterMosaicPlan, type RasterWindow,
} from '@observatory/data';
import type { ChunkVariable, NdCoordinate, NetCDFVariable } from '@observatory/data/ndarray';
import { createTimeAxis, decodeCFTime, readTemporalMetadata, readVariableTemporalMetadata, timeAxisCoverage, type TimeAxis } from '@observatory/data/temporal';
import { discoverVariableUncertainties, type UncertaintyState } from '@observatory/data/uncertainty';
import { MetadataRewriteSession } from '@observatory/data/metadata';
import { ensureProjection } from '../catalog/spatial';
import { createNetCDFClient, type NetCDFClient, type NetCDFInfo, type RasterMetadataRewrite, type RasterMultiscaleLevel, type RasterOpenOptions } from './netcdf-client';
import { rasterSourceAdaptersFor, type NativeMetadataPolicy, type RasterGroupAssignment, type RasterInspectionContext, type RasterSourceAdapter } from './source-adapters';
import { asRecord as record } from '@observatory/data/utils';

export type { RasterMultiscaleLevel };

export type MetadataRewrite = RasterMetadataRewrite;
/** A raster data asset of a feature: its href, catalog coverage (ms, end exclusive) and effective metadata, plus native times once opened. */
export interface RasterAsset { key: string; href: string; start: number; end: number; metadata: Record<string, unknown>; times?: readonly number[]; timeAxis?: TimeAxis; timeAxes?: ReadonlyMap<string, TimeAxis>; coverage?: readonly [number, number] }
/** Assets that form one selectable series of file partitions, and their selectable `group::variable` variables. */
export interface RasterGroup { id: string; label: string; assets: RasterAsset[]; variables: ChunkVariable[]; companions?: ChunkVariable[] }
export interface RasterVariable extends ChunkVariable { group: string; variable: string }
const datacube = 'https://stac-extensions.github.io/datacube/v2.2.0/schema.json';

/**
 * The store path of a Zarr asset whose href is the root of a virtual-hosted-style bucket (`https://<bucket>.<host>/`)
 * while its `alternate.s3.href` names the store in that bucket (`s3://<bucket>/<path>.zarr`): `https://<bucket>.<host>/<path>.zarr`.
 */
export function zarrBucketRootHref(asset: Pick<RasterAsset, 'href' | 'metadata'>): string | undefined {
  const alternate = record(record(asset.metadata.alternate)?.s3)?.href;
  if (!isZarrAsset(asset) || typeof alternate !== 'string') return undefined;
  const url = parseURL(asset.href);
  const s3 = parseURL(alternate);
  if (!url || !s3 || url.pathname !== '/' || s3.protocol !== 's3:' || !s3.hostname || !url.hostname.startsWith(`${s3.hostname}.`) || !/\.zarr\/?$/.test(s3.pathname)) return undefined;
  return new URL(s3.pathname, url).href;
}

function parseURL(href: string): URL | undefined {
  try { return new URL(href); } catch { return undefined; }
}

export function isAnnualRasterGroup(group: RasterGroup): boolean {
  return group.id === 'yearly' && group.assets.every(asset => {
    const temporal = readTemporalMetadata(asset.metadata);
    return temporal?.origin === undefined && temporal?.integration !== 'instantaneous' && !temporal?.timezoneOffsetMinutes;
  });
}

export function isZarrAsset(asset: Pick<RasterAsset, 'href' | 'metadata'>): boolean {
  return /^(?:application\/(?:vnd\+zarr|vnd\.zarr|x-zarr))(?:;|$)/i.test(String(asset.metadata.type ?? '')) || /\.zarr(?:\/|[?#]|$)/i.test(asset.href);
}

export function isCOGAsset(asset: Pick<RasterAsset, 'href' | 'metadata'>): boolean {
  return /^image\/tiff(?:;|$)/i.test(String(asset.metadata.type ?? '')) || /\.tiff?(?:[?#]|$)/i.test(asset.href);
}

/** The feature's raster data assets, after the `filterAssets` hooks of `adapters` (a viewer context's `sourceAdapters`). */
export function rasterAssets(feature: DataFeature, adapters: readonly RasterSourceAdapter[] = [], session = new MetadataRewriteSession(feature.href, 'STAC')): RasterAsset[] {
  const templates = record(feature.effectiveProperties.item_assets);
  let retained = record(feature.stac.raw.assets) ?? {};
  for (const adapter of rasterSourceAdaptersFor(adapters, feature)) if (adapter.filterAssets) retained = adapter.filterAssets(retained, { feature, session });
  return feature.dataAssets.flatMap(asset => {
    if (!Object.hasOwn(retained, asset.key)) return [];
    const metadata = { ...feature.effectiveProperties, ...record(templates?.[asset.key]), ...asset.ownProperties };
    if (!isCOGAsset({ href: asset.href, metadata }) && !isZarrAsset({ href: asset.href, metadata }) && !/^(application\/(?:x-)?netcdf(?:4)?)(?:;|$)/i.test(String(metadata.type ?? '')) && !/\.nc(?:4)?(?:\.gz)?(?:[?#]|$)/i.test(asset.href)) return [];
    return [{ key: asset.key, href: asset.href, start: Date.parse(String(metadata.start_datetime ?? metadata.datetime)),
      end: Date.parse(String(metadata.end_datetime ?? metadata.datetime)) + 1000, metadata }];
  });
}

export function validCubeVariables(value: unknown): value is Record<string, Record<string, unknown>> {
  const variables = record(value);
  return !!variables && Object.keys(variables).length > 0 && Object.values(variables).every(variable => {
    const definition = record(variable);
    return !!definition && Array.isArray(definition.dimensions) && definition.dimensions.every(dim => typeof dim === 'string');
  });
}

/**
 * Name-keyed `cube:variables` for a legacy array declaring a single variable whose dimensions are exactly the declared
 * x, y and temporal `cube:dimensions` (its own `dimensions`, when present, must name the same three). No asset is read.
 */
function singleLegacyCubeVariable(declared: unknown, dimensions: Record<string, unknown> | undefined) {
  if (!Array.isArray(declared) || declared.length !== 1 || !dimensions) return undefined;
  const declaration = record(declared[0]);
  const names = Object.keys(dimensions);
  const kinds = names.map(name => {
    const dimension = record(dimensions[name]);
    return dimension?.type === 'temporal' ? 'time' : dimension?.axis === 'x' || dimension?.axis === 'y' ? dimension.axis : undefined;
  });
  if (!declaration || typeof declaration.name !== 'string' || !declaration.name || names.length !== 3 || [...kinds].sort().join() !== 'time,x,y') return undefined;
  const { name, ...definition } = declaration;
  if (definition.dimensions !== undefined && (!Array.isArray(definition.dimensions)
    || JSON.stringify([...definition.dimensions].sort()) !== JSON.stringify([...names].sort()))) return undefined;
  const variables = { [name]: { ...definition, dimensions: definition.dimensions ?? names } };
  if (!validCubeVariables(variables)) return undefined;
  return { variables, reason: `cube:variables is an array instead of a name-keyed object. Its single ${name} variable uses the declared ${names.join(', ')} cube:dimensions (x, y and time). Units and description are preserved from STAC. No NetCDF metadata was read for this repair.` };
}

export function coordinateAxis(coordinate: NdCoordinate): 'x' | 'y' | 'time' | undefined {
  if (coordinate.attrs.standard_name === 'longitude' || /^degrees?_e(?:ast)?$/i.test(String(coordinate.attrs.units))) return 'x';
  if (coordinate.attrs.standard_name === 'latitude' || /^degrees?_n(?:orth)?$/i.test(String(coordinate.attrs.units))) return 'y';
  if (coordinate.attrs.axis === 'T' || coordinate.attrs.standard_name === 'time' || / since /i.test(String(coordinate.attrs.units))) return 'time';
}

function projectedCoordinateAxis(coordinate: NdCoordinate): 'x' | 'y' | undefined {
  if (coordinate.attrs.axis === 'X' || coordinate.attrs.standard_name === 'projection_x_coordinate') return 'x';
  if (coordinate.attrs.axis === 'Y' || coordinate.attrs.standard_name === 'projection_y_coordinate') return 'y';
  return undefined;
}

function resolveDeclaredReferenceSystem(value: unknown): { crs: string; proj4Defs?: Readonly<Record<string, string>> } | undefined {
  if (value === undefined || value === null) return undefined;
  const direct = normalizeCRSCode(value) ?? extractProjJsonCRS(value)
    ?? (typeof value === 'string' ? extractWktEpsgCode(value) : undefined);
  if (direct) return { crs: direct };
  if (typeof value === 'string' && value.trim()) {
    const parsed = parseCFGridMapping({ crs_wkt: value });
    if (parsed) {
      const def = parsed.proj4 ?? parsed.wkt;
      return { crs: parsed.crs, ...(def ? { proj4Defs: { [parsed.crs]: def } } : {}) };
    }
  }
  return undefined;
}

function stacDeclaredCRS(metadata: Readonly<Record<string, unknown>>): { crs: string; proj4Defs?: Readonly<Record<string, string>> } | undefined {
  const fromProj = normalizeCRSCode(metadata['proj:code'] ?? metadata['proj:epsg'])
    ?? extractProjJsonCRS(metadata['proj:projjson'])
    ?? (typeof metadata['proj:wkt2'] === 'string' ? extractWktEpsgCode(metadata['proj:wkt2']) : undefined);
  if (fromProj) return { crs: fromProj };
  if (typeof metadata['proj:wkt2'] === 'string' && metadata['proj:wkt2'].trim()) {
    const resolved = resolveDeclaredReferenceSystem(metadata['proj:wkt2']);
    if (resolved) return resolved;
  }
  const dimensions = record(metadata['cube:dimensions']);
  if (dimensions) {
    for (const dim of Object.values(dimensions)) {
      const entry = record(dim);
      if (entry?.type === 'spatial' && (entry.axis === 'x' || entry.axis === 'y') && entry.reference_system !== undefined) {
        const resolved = resolveDeclaredReferenceSystem(entry.reference_system);
        if (resolved) return resolved;
      }
    }
  }
  return undefined;
}

export function netCDFTimes(coordinate: NdCoordinate): number[] {
  return Array.from(createTimeAxis(decodeCFTime(coordinate.values, String(coordinate.attrs.units), String(coordinate.attrs.calendar ?? 'standard'))).values);
}

export function nearestTimeIndex(times: readonly number[], instant: number): number {
  let low = 0; let high = times.length - 1;
  while (low < high) { const middle = Math.floor((low + high) / 2); if (times[middle]! < instant) low = middle + 1; else high = middle; }
  return low > 0 && Math.abs(times[low - 1]! - instant) <= Math.abs(times[low]! - instant) ? low - 1 : low;
}

export function rasterAxes(info: NetCDFInfo, variable: NetCDFVariable, dimensions?: Record<string, unknown>) {
  const varProjection = variable.crs ?? info.projection;
  const axis = (kind: 'x' | 'y' | 'time') => variable.dims.findIndex(dim => info.coords.some(coord => {
    if (coord.dim !== dim) return false;
    if (varProjection && projectedCoordinateAxis(coord)) return projectedCoordinateAxis(coord) === kind;
    const native = coordinateAxis(coord);
    if (native) return native === kind;
    if (coord.attrs.units != null || coord.attrs.standard_name != null || coord.attrs.axis != null) return false;
    const declared = record(dimensions?.[dim]);
    if (declared?.type !== 'spatial' || declared.axis !== kind) return false;
    if (declared.reference_system == null) return !varProjection || isWGS84GeographicCRS(varProjection);
    const declaredRef = resolveDeclaredReferenceSystem(declared.reference_system);
    return !!declaredRef && (!varProjection || declaredRef.crs === varProjection);
  }));
  const x = axis('x'); const y = axis('y'); const time = axis('time');
  if (x < 0 || y < 0 || variable.shape.some((size, index) => index !== x && index !== y && index !== time && size !== 1)) return undefined;
  return { x, y, time };
}

function axisStepMagnitude(values: Float64Array, fallback?: number): number | undefined {
  if (values.length >= 2) {
    const step = Math.abs((values[values.length - 1]! - values[0]!) / (values.length - 1));
    return Number.isFinite(step) && step > 0 ? step : undefined;
  }
  if (fallback !== undefined && Number.isFinite(Math.abs(fallback)) && Math.abs(fallback) > 0) return Math.abs(fallback);
  return undefined;
}

export function extractMultiscaleLevels(
  info: NetCDFInfo,
  variable: NetCDFVariable,
  dimensions?: Record<string, unknown>,
  fallbackCrs?: string,
): RasterMultiscaleLevel[] | undefined {
  if (!info.overviews?.length) return undefined;
  const baseAxes = rasterAxes(info, variable, dimensions);
  if (!baseAxes) return undefined;
  const baseHeight = variable.shape[baseAxes.y]!;
  const baseWidth = variable.shape[baseAxes.x]!;
  const out: RasterMultiscaleLevel[] = [];
  for (let level = 0; level <= info.overviews.length; level++) {
    const lvlInfo = level === 0 ? info : info.overviews[level - 1]!;
    const lvlVar = level === 0 ? variable : lvlInfo.variables.find(v => v.name === variable.name);
    if (!lvlVar) return undefined;
    const axes = rasterAxes(lvlInfo, lvlVar, dimensions);
    if (!axes) return undefined;
    const lon = lvlInfo.coords.find(c => c.dim === lvlVar.dims[axes.x])?.values;
    const lat = lvlInfo.coords.find(c => c.dim === lvlVar.dims[axes.y])?.values;
    if (!lon || !lat) return undefined;
    const dx = axisStepMagnitude(lon, lvlInfo.gridStep?.[0]);
    const dy = axisStepMagnitude(lat, lvlInfo.gridStep?.[1]);
    if (!dx || !dy) return undefined;
    const height = lvlVar.shape[axes.y]!;
    const width = lvlVar.shape[axes.x]!;
    const crs = lvlVar.crs ?? lvlInfo.projection ?? fallbackCrs ?? 'EPSG:4326';
    const rawScale = lvlInfo.scale ?? (height > 0 && width > 0 ? [baseHeight / height, baseWidth / width] as const : undefined);
    const scale = rawScale && rawScale.every(s => Number.isFinite(s) && s > 0) ? [rawScale[0], rawScale[1]] as const : undefined;
    out.push({
      level,
      ...(lvlInfo.levelId ? { id: lvlInfo.levelId } : {}),
      shape: [height, width],
      resolution: [dy, dx],
      ...(scale ? { scale } : {}),
      crs,
      ...(lvlInfo.resamplingMethod ? { resamplingMethod: lvlInfo.resamplingMethod } : {}),
    });
  }
  return out.length > 1 ? out : undefined;
}

export function cubeMetadata(info: NetCDFInfo) {
  const dimensions: Record<string, unknown> = {};
  const epsg = epsgNumber(info.projection);
  const wkt = info.projection && info.proj4Defs?.[info.projection] && /^\s*(?:PROJ|GEOG|GEOD)/i.test(info.proj4Defs[info.projection]!)
    ? info.proj4Defs[info.projection] : undefined;
  const referenceSystem: number | string = epsg ?? wkt ?? 4326;
  for (const coord of info.coords) {
    const projectedKind = info.projection ? projectedCoordinateAxis(coord) : undefined;
    const kind = projectedKind ?? coordinateAxis(coord);
    if (!coord.values.length) continue;
    const first = coord.values[0]!; const last = coord.values.at(-1)!;
    if (kind === 'time') {
      const times = netCDFTimes(coord);
      const step = times.length > 1 && times.every((time, index) => !index || time - times[index - 1]! === times[1]! - times[0]!) ? `PT${(times[1]! - times[0]!) / 1000}S` : null;
      dimensions[coord.name] = { type: 'temporal', extent: [new Date(times[0]!).toISOString(), new Date(times.at(-1)!).toISOString()], ...(step ? { step } : {}) };
    } else if (kind) dimensions[coord.name] = { type: 'spatial', axis: kind, extent: [Math.min(first, last), Math.max(first, last)], reference_system: referenceSystem,
      ...(coord.values.length > 1 ? { step: (last - first) / (coord.values.length - 1) } : {}) };
    else dimensions[coord.name] = { type: 'additional', extent: [Math.min(first, last), Math.max(first, last)], ...(coord.attrs.units ? { unit: coord.attrs.units } : {}) };
  }
  const variables = Object.fromEntries(info.variables.filter(variable => rasterAxes(info, variable)).map(variable => [variable.name, {
    type: 'data', dimensions: [...variable.dims],
    ...(variable.attrs.long_name || variable.attrs.cell_methods ? { description: [variable.attrs.long_name, variable.attrs.cell_methods ? `CF cell_methods: ${variable.attrs.cell_methods}` : undefined].filter(Boolean).join('; ') } : {}),
    ...(variable.attrs.units ? { unit: variable.attrs.units } : {}),
  }]));
  return { 'cube:dimensions': dimensions, 'cube:variables': variables };
}

/** Inspects a feature's raster assets with the hooks of `sourceAdapters` (a viewer context's `sourceAdapters`). */
export async function inspectNetCDFFeature(feature: DataFeature, resolveHref: (href: string) => string, client: NetCDFClient,
  report: (rewrite: MetadataRewrite) => void, sourceAdapters: readonly RasterSourceAdapter[] = []) {
  const groups = new Map<string, RasterGroup>();
  const rewriteSession = new MetadataRewriteSession(feature.href, 'STAC', report);
  const assets = rasterAssets(feature, sourceAdapters, rewriteSession);
  const adapters = rasterSourceAdaptersFor(sourceAdapters, feature);
  const rewrittenAssets: Record<string, unknown> = {};
  const rewrites: MetadataRewrite[] = rewriteSession.rewrites;
  const originalAssets = record(feature.stac.raw.assets) ?? {};
  const repairHref = (asset: RasterAsset, href: string, reason: string) => {
    const before = record(rewrittenAssets[asset.key] ?? originalAssets[asset.key]) ?? {};
    const metadata = rewriteSession.apply({ asset: `${asset.key}:href`, reason }, before, draft => ({ ...draft, href }));
    asset.href = String(metadata.href);
    rewrittenAssets[asset.key] = metadata;
  };
  for (const asset of assets) {
    for (const adapter of adapters) {
      const repair = adapter.repairAssetHref?.(asset, { feature });
      if (repair && repair.href !== asset.href) repairHref(asset, repair.href, repair.reason);
    }
    const bucketStore = zarrBucketRootHref(asset);
    if (bucketStore) repairHref(asset, bucketStore, 'The Zarr asset href is the root of a virtual-hosted-style bucket. The store path explicitly published in alternate.s3.href (s3://<bucket>/<path>.zarr) is used on the same host.');
  }
  const compatibility = assets.some(asset => /^\d{4}-(hourly|yearly)$/.test(asset.key));
  for (const asset of assets) {
    const match = /^(\d{4})-(hourly|yearly)$/.exec(asset.key);
    let assigned: RasterGroupAssignment | undefined;
    for (const adapter of adapters) if ((assigned = adapter.groupAsset?.(asset, { feature, assets }))) break;
    let id = assigned?.id ?? match?.[2] ?? asset.key;
    const candidate = groups.get(id)?.assets[0];
    if (candidate && validCubeVariables(candidate.metadata['cube:variables']) && validCubeVariables(asset.metadata['cube:variables'])
      && JSON.stringify(candidate.metadata['cube:variables']) !== JSON.stringify(asset.metadata['cube:variables'])) id = asset.key;
    let group = groups.get(id);
    if (!group) groups.set(id, group = { id, label: id === 'yearly' ? 'YEAR (annual)' : id === 'hourly' ? 'HOUR (hourly)' : assigned?.label ?? String(asset.metadata.title ?? id), assets: [], variables: [] });
    group.assets.push({ ...asset, href: resolveHref(asset.href) });
  }
  const infos = new Map<string, Promise<NetCDFInfo>>();
  const groupGrids = new Map<string, string>();
  const nominalYearReported = new Set<string>();
  const declaredVariables = feature.effectiveProperties['cube:variables'];
  const declaredDimensions = record(feature.effectiveProperties['cube:dimensions']);
  const legacyVariables = singleLegacyCubeVariable(declaredVariables, declaredDimensions);
  if (legacyVariables) {
    const metadata = rewriteSession.apply<Record<string, unknown>>({ asset: 'cube:variables', reason: legacyVariables.reason },
      { 'cube:variables': declaredVariables }, () => ({ 'cube:variables': legacyVariables.variables }));
    for (const group of groups.values()) for (const asset of group.assets) {
      if (validCubeVariables(asset.metadata['cube:variables'])) continue;
      asset.metadata = { ...asset.metadata, ...metadata };
      rewrittenAssets[asset.key] = { ...record(originalAssets[asset.key]), ...metadata };
    }
  }
  const context: RasterInspectionContext = { feature, session: rewriteSession, assets, groups, originalAssets, rewrittenAssets, open: asset => open(asset) };
  for (const adapter of adapters) adapter.repairGroups?.(context);
  const nativePolicy = (asset: RasterAsset): NativeMetadataPolicy => {
    const policy: NativeMetadataPolicy = {};
    for (const adapter of adapters) {
      const answer = adapter.nativeMetadata?.(asset, { feature });
      if (answer?.timeCoverage) policy.timeCoverage = true;
      if (answer?.variables) { policy.variables = true; policy.label ??= answer.label; }
    }
    return policy;
  };
  function variableAxis(asset: RasterAsset, info: NetCDFInfo, variable: NetCDFVariable): TimeAxis | undefined {
    const coordinate = info.coords.find(coord => variable.dims.includes(coord.dim) && coordinateAxis(coord) === 'time');
    if (!coordinate) return undefined;
    const primaryMetadata = assets.find(candidate => candidate.key === asset.key)!.metadata;
    const declared = readTemporalMetadata(primaryMetadata, coordinate.name) ?? readTemporalMetadata(primaryMetadata);
    const definition = record(record(primaryMetadata['cube:variables'])?.[variable.name]) ?? {};
    const semantics = readVariableTemporalMetadata({ ...variable.attrs, ...definition }, coordinate.dim, declared);
    const times = netCDFTimes(coordinate);
    const sampling = declared?.step ? { step: declared.step, origin: declared.origin ?? times[0]!,
      timezoneOffsetMinutes: declared.timezoneOffsetMinutes, toleranceMilliseconds: declared.toleranceMilliseconds } : undefined;
    if (semantics.boundsColumns) throw new Error('Raster integration requires native CF bounds or offsets, not CSV column names');
    return createTimeAxis(times, { sampling, timezoneOffsetMinutes: declared?.timezoneOffsetMinutes,
      calendar: typeof coordinate.attrs.calendar === 'string' ? coordinate.attrs.calendar : undefined,
      cellBounds: coordinate.cellBounds ?? coordinate.bounds, ...semantics });
  }
  async function open(asset: RasterAsset) {
    let pending = infos.get(asset.href);
    if (!pending) {
      const declared = asset.metadata['cube:variables'];
      const names = Array.isArray(declared) ? declared.map(value => record(value)?.name).filter((name): name is string => typeof name === 'string') : Object.keys(record(declared) ?? {});
      // A Zarr group without consolidated metadata (e.g. one resolution of a Sentinel-2 product) names its arrays as bands.
      if (!names.length && isZarrAsset(asset) && Array.isArray(asset.metadata.bands)) {
        names.push(...asset.metadata.bands.map(band => record(band)?.name).filter((name): name is string => typeof name === 'string' && name.length > 0));
      }
      // Declared CF-style `missing_value`s of single-band GeoTIFFs are masked by the reader like the native nodata.
      const missing = Object.values(record(declared) ?? {}).flatMap(value => [record(value)?.missing_value].flat())
        .filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
      let options: RasterOpenOptions | undefined = isCOGAsset(asset) ? { format: 'geotiff', ...(missing.length ? { missing } : {}) } : isZarrAsset(asset) ? { format: 'zarr', variables: names } : undefined;
      for (const adapter of adapters) {
        const extra = adapter.openOptions?.(asset, { feature });
        if (extra) options = { ...options, ...extra };
      }
      const policy = nativePolicy(asset);
      pending = (options ? client.open(asset.href, options) : client.open(asset.href)).then(async info => {
        for (const adapter of adapters) if (adapter.repairInfo) info = await adapter.repairInfo(info, { feature, asset, client }) ?? info;
        for (const native of info.rewrites ?? []) {
          const rewrite = { ...native, asset: `${asset.key}/${native.asset}` };
          rewrites.push(rewrite); report(rewrite);
          console.warn(rewrite.message, { source: asset.href, diff: rewrite.diff });
        }
        if (!info.projection) {
          const stacCrs = stacDeclaredCRS(asset.metadata);
          if (stacCrs) {
            const defs = stacCrs.proj4Defs ? { ...info.proj4Defs, ...stacCrs.proj4Defs } : info.proj4Defs;
            await ensureProjection(stacCrs.crs, defs);
            info = {
              ...info,
              projection: stacCrs.crs,
              ...(defs ? { proj4Defs: defs } : {}),
              variables: info.variables.map(v => v.crs ? v : { ...v, crs: stacCrs.crs }),
            };
          } else {
            info = { ...info, projection: 'EPSG:4326' };
          }
        }
        const group = [...groups.values()].find(group => group.assets.includes(asset));
        if (group && group.assets.length > 1) {
          const grid = JSON.stringify({
            projection: info.projection ?? 'EPSG:4326',
            coordinates: info.coords.filter(coord => coordinateAxis(coord) !== 'time').map(coord => ({ name: coord.name, dim: coord.dim, attrs: coord.attrs, values: Array.from(coord.values) })),
            variables: info.variables.filter(variable => rasterAxes(info, variable)).map(variable => ({ name: variable.name, dims: variable.dims, unit: variable.attrs.units, cellMethods: variable.attrs.cell_methods })),
          });
          const previous = groupGrids.get(group.id);
          if (previous !== undefined && previous !== grid) throw new Error(`Raster partitions in ${group.id} have incompatible grids or variable semantics; keep them as separate series`);
          groupGrids.set(group.id, grid);
        }
        const coverage: Record<string, string> = {};
        const temporal = info.coords.find(coord => coordinateAxis(coord) === 'time');
        if (temporal) {
          const times = netCDFTimes(temporal);
          const primaryMetadata = assets.find(candidate => candidate.key === asset.key)!.metadata;
          const declared = readTemporalMetadata(primaryMetadata, temporal.name) ?? readTemporalMetadata(primaryMetadata);
          const sampling = declared?.step ? { step: declared.step, origin: declared.origin ?? times[0]!,
            timezoneOffsetMinutes: declared.timezoneOffsetMinutes, toleranceMilliseconds: declared.toleranceMilliseconds } : undefined;
          asset.timeAxis = createTimeAxis(times, { sampling, timezoneOffsetMinutes: declared?.timezoneOffsetMinutes,
            calendar: typeof temporal.attrs.calendar === 'string' ? temporal.attrs.calendar : undefined,
            cellBounds: temporal.cellBounds ?? temporal.bounds });
          asset.times = times;
        }
        const timeAxes = new Map<string, TimeAxis>();
        for (const variable of info.variables.filter(variable => rasterAxes(info, variable, record(asset.metadata['cube:dimensions'])))) {
          const axis = variableAxis(asset, info, variable);
          if (axis) timeAxes.set(variable.name, axis);
          const extent = axis && timeAxisCoverage(axis);
          if (extent) asset.coverage = asset.coverage ? [Math.min(asset.coverage[0], extent[0]), Math.max(asset.coverage[1], extent[1])] : extent;
        }
        asset.timeAxes = timeAxes;
        if (temporal && (policy.timeCoverage || !Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start)) {
          const bounds = info.variables.find(variable => variable.name === temporal.attrs.bounds && variable.dims.includes(temporal.dim)
            && variable.shape.length === 2 && variable.shape[variable.dims.findIndex(dim => dim !== temporal.dim)] === 2);
          let extent: number[];
          const nativeBounds = temporal.cellBounds ?? temporal.bounds;
          if (nativeBounds) {
            extent = [nativeBounds.start.reduce((min, value) => Math.min(min, value), Infinity), nativeBounds.end.reduce((max, value) => Math.max(max, value), -Infinity)];
          } else if (bounds) {
            const firstIndices = bounds.dims.map(() => 0);
            const lastIndices = bounds.shape.map((size, axis) => Math.floor((size - 1) / bounds.chunks[axis]!));
            const first = await client.chunk(asset.href, bounds.name, firstIndices);
            const last = lastIndices.every(index => index === 0) ? first : await client.chunk(asset.href, bounds.name, lastIndices);
            extent = netCDFTimes({ ...temporal, values: new Float64Array([first.values[0]!, last.values.at(-1)!]) });
          } else {
            const times = netCDFTimes(temporal);
            extent = [times[0]!, times.at(-1)! + (times.length > 1 ? times.at(-1)! - times.at(-2)! : 1)];
          }
          if (policy.timeCoverage || !Number.isFinite(asset.start)) { asset.start = extent[0]!; coverage.start_datetime = new Date(asset.start).toISOString(); }
          if (policy.timeCoverage || !Number.isFinite(asset.end) || asset.end <= asset.start) {
            asset.end = extent[1]!;
            coverage.end_datetime = new Date(asset.end - 1000).toISOString();
          }
          if (asset.end <= asset.start) throw new Error(`${asset.key}: NetCDF time bounds conflict with catalog coverage`);
        }
        const missingVariables = !validCubeVariables(asset.metadata['cube:variables']);
        if (missingVariables || policy.variables || isCOGAsset(asset) || Object.keys(coverage).length) {
          const recovered = cubeMetadata(info);
          if ((isCOGAsset(asset) || policy.variables) && record(declared)) {
            const format = isCOGAsset(asset) ? 'GeoTIFF' : policy.label ?? 'native';
            for (const [name, value] of Object.entries(record(declared)!)) {
              const definition = record(value);
              const native = recovered['cube:variables'][name];
              if (!definition || !native) throw new Error(`Declared ${format} variable ${name} does not match a native band`);
              if (native.unit && definition.unit && native.unit !== definition.unit) throw new Error(`Conflicting ${format} units for ${name}`);
              recovered['cube:variables'][name] = { ...native, ...definition, dimensions: native.dimensions, type: 'data' };
            }
          }
          if (Array.isArray(declared)) {
            const variables: typeof recovered['cube:variables'] = {};
            for (const value of declared) {
              const definition = record(value);
              if (!definition || typeof definition.name !== 'string' || !definition.name || variables[definition.name]) throw new Error('Invalid or duplicate legacy cube:variables entry');
              const { name, ...properties } = definition;
              const native = recovered['cube:variables'][name];
              if (!native) throw new Error(`Declared variable ${name} is not a supported native raster`);
              variables[name] = { ...native, ...properties, dimensions: native.dimensions, type: 'data' };
            }
            recovered['cube:variables'] = variables;
          }
          for (const adapter of adapters) {
            if (!adapter.variableDefaults) continue;
            for (const [name, definition] of Object.entries(recovered['cube:variables'])) {
              recovered['cube:variables'][name] = { ...adapter.variableDefaults(name, { feature, asset }), ...definition };
            }
          }
          const notices = adapters.map(adapter => adapter.notice?.(asset, { feature })).filter(Boolean).map(text => ` ${text}`).join('');
          const metadata = { ...(missingVariables || policy.variables || isCOGAsset(asset) ? recovered : {}), ...coverage };
          const before = { stac_extensions: Array.isArray(feature.stac.raw.stac_extensions) ? feature.stac.raw.stac_extensions : [], assets: { [asset.key]: rewrittenAssets[asset.key] ?? originalAssets[asset.key] } };
          const reason = [missingVariables ? 'missing or invalid cube:variables (including inherited metadata)' : '', Object.keys(coverage).length ? `invalid temporal coverage, recovered from ${isZarrAsset(asset) ? 'Zarr' : 'NetCDF'} time coordinates/bounds` : ''].filter(Boolean).join('; ');
          const rule = { asset: asset.key, reason: isCOGAsset(asset)
            ? `${asset.key} uses band_1 and spatial dimensions read from the GeoTIFF headers (${info.projection}). ${info.overviews?.length ?? 0} resolution overviews are available; only requested tiles are fetched using HTTP ranges, never a full-file download. Native nodata, scale and offset are honored. Declared STAC or file units are preserved and conflicting units are rejected; no carbon-stock units or temporal aggregation have been guessed.`
            : `${asset.key} has ${reason}. Metadata was read from this ${isZarrAsset(asset) ? 'Zarr' : 'NetCDF'} asset to keep it usable in the viewer.${Array.isArray(declared) ? ' Datacube v2.2.0 requires a name-keyed cube:variables object, not an array; published names, units and descriptions are preserved, with dimensions verified from the asset.' : ''}${notices}${/\.nc\.gz(?:[?#]|$)/i.test(asset.href) ? ' Gzip NetCDF requires a complete download and decompression before chunk reads.' : ''} This fix covers only this inspected asset.`,
          };
          const after = rewriteSession.apply(rule, before, draft => ({
            stac_extensions: [...new Set([...draft.stac_extensions, datacube])],
            assets: { [asset.key]: { ...record(draft.assets[asset.key]), ...metadata } },
          }));
          rewrittenAssets[asset.key] = after.assets[asset.key];
          asset.metadata = { ...asset.metadata, ...record(after.assets[asset.key]) };
        }
        if (group) {
          const dimsMeta = record(asset.metadata['cube:dimensions']);
          for (const cv of [...group.variables, ...(group.companions ?? [])]) {
            const varName = cv.name.slice(group.id.length + 2);
            const nv = info.variables.find(v => v.name === varName);
            if (!nv || !cv.metadata) continue;
            const mutable = cv.metadata as Record<string, unknown>;
            const resolvedCrs = nv.crs ?? info.projection ?? 'EPSG:4326';
            mutable['viewer:crs'] = resolvedCrs;
            mutable['viewer:dims'] = [...nv.dims];
            mutable['viewer:shape'] = [...nv.shape];
            if (nv.dtype) mutable['viewer:dtype'] = nv.dtype;
            if (nv.storageDtype) mutable['viewer:storage-dtype'] = nv.storageDtype;
            const multiscales = extractMultiscaleLevels(info, nv, dimsMeta, resolvedCrs);
            if (multiscales) mutable['viewer:multiscales'] = multiscales;
            else delete mutable['viewer:multiscales'];
          }
        }
        return info;
      }).catch(error => { infos.delete(asset.href); throw error; });
      infos.set(asset.href, pending);
    }
    return pending;
  }
  // An asset group that cannot be opened (for example a whole Zarr product root next to its raster groups) is left out
  // when others work; the feature fails only when no group opens.
  const failures: unknown[] = [];
  for (const group of [...groups.values()]) try {
    for (const asset of group.assets) {
      const policy = nativePolicy(asset);
      if (policy.timeCoverage || policy.variables || isZarrAsset(asset)) await open(asset);
    }
    for (const asset of group.assets) if ((asset.metadata.start_datetime != null || asset.metadata.end_datetime != null)
      && (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start)) await open(asset);
    group.assets.sort((left, right) => left.start - right.start);
    const asset = group.assets[0]!;
    let metadata = asset.metadata['cube:variables'];
    let dimensions = record(asset.metadata['cube:dimensions']) ?? {};
    if (!validCubeVariables(metadata) || isCOGAsset(asset)) {
      await open(asset);
      metadata = asset.metadata['cube:variables']; dimensions = record(asset.metadata['cube:dimensions']) ?? {};
    }
    // Zarr sources offer each channel of a variable with one extra (band or embedding) dimension as `name[dim=index]`.
    const native = isZarrAsset(asset) ? await open(asset) : infos.get(asset.href) ? await open(asset) : undefined;
    const declaredEntries = Object.entries(metadata as Record<string, Record<string, unknown>>).flatMap(([name, definition]): [string, Record<string, unknown>][] => {
      const channels = native && !native.variables.some(variable => variable.name === name)
        ? native.variables.filter(variable => variable.name.startsWith(`${name}[`) && variable.name.endsWith(']')) : [];
      if (!channels.length) return [[name, definition]];
      return channels.map(variable => [variable.name, { ...definition, dimensions: [...variable.dims],
        ...(typeof variable.attrs.long_name === 'string' ? { description: variable.attrs.long_name } : {}) }]);
    });
    // Also expose native raster companion arrays opened via Zarr/NetCDF CF/UNC attributes even if omitted from STAC cube:variables.
    const allEntries = [...declaredEntries];
    if (native) {
      for (const nv of native.variables) {
        if (!allEntries.some(([name]) => name === nv.name) && rasterAxes(native, nv, dimensions)) {
          allEntries.push([nv.name, { dimensions: [...nv.dims], ...(nv.attrs.units ? { unit: nv.attrs.units } : {}), ...(nv.attrs.long_name ? { description: nv.attrs.long_name } : {}) }]);
        }
      }
    }
    const spatialDims = Object.entries(dimensions).filter(([, dim]) => record(dim)?.type === 'spatial' || ['x', 'y'].includes(String(record(dim)?.axis))).map(([dim]) => dim);
    const discovered = discoverVariableUncertainties(allEntries.map(([name, definition]) => {
      const nativeVar = native?.variables.find(v => v.name === name);
      const dims = Array.isArray(definition.dimensions) ? definition.dimensions.map(String) : nativeVar ? [...nativeVar.dims] : undefined;
      return { name, dims, attrs: { ...nativeVar?.attrs, ...definition } };
    }));
    const stacCrs = stacDeclaredCRS(asset.metadata);
    const buildChunkVar = ([name, definition]: [string, Record<string, unknown>]): ChunkVariable => {
      const nativeVar = native?.variables.find(v => v.name === name);
      const varSpatialDims = spatialDims.length ? spatialDims
        : (native && nativeVar ? (() => { const ax = rasterAxes(native, nativeVar, dimensions); return ax ? [nativeVar.dims[ax.y]!, nativeVar.dims[ax.x]!] : []; })() : []);
      const comps = discovered.get(name);
      const related = comps?.map(comp => ({
        column: `${group.id}::${comp.variable}`,
        relation: comp.role === 'random' ? 'random_uncertainty' : comp.role === 'systematic' ? 'systematic_uncertainty' : 'standard_error',
        ...(comp.representation !== 'absolute' ? { uncertainty_type: comp.representation === 'percent' ? 'percent' : 'relative' } : {}),
        ...(comp.coverageFactor !== 1 ? { multiplier: comp.coverageFactor } : {}),
        ...(comp.convention ? { convention: comp.convention } : {}),
        spatialCorrelationDeclared: varSpatialDims.length > 0 && varSpatialDims.every(dim => comp.correlation[dim] !== undefined),
        temporalCorrelationDeclared: comp.correlation.time !== undefined,
      }));
      const declaredDims = Array.isArray(definition.dimensions) ? definition.dimensions.map(String) : undefined;
      const resolvedCrs = nativeVar?.crs ?? native?.projection ?? stacCrs?.crs ?? 'EPSG:4326';
      const resolvedDims = nativeVar ? [...nativeVar.dims] : declaredDims;
      const multiscales = native && nativeVar ? extractMultiscaleLevels(native, nativeVar, dimensions, resolvedCrs) : undefined;
      return {
        name: `${group.id}::${name}`,
        metadata: {
          ...nativeVar?.attrs,
          ...definition,
          title: `${name} - ${group.label}`,
          'viewer:kind': 'raster',
          'viewer:crs': resolvedCrs,
          ...(resolvedDims ? { 'viewer:dims': resolvedDims } : {}),
          ...(nativeVar ? { 'viewer:shape': [...nativeVar.shape] } : {}),
          ...(nativeVar?.dtype ? { 'viewer:dtype': nativeVar.dtype } : {}),
          ...(nativeVar?.storageDtype ? { 'viewer:storage-dtype': nativeVar.storageDtype } : {}),
          ...(multiscales ? { 'viewer:multiscales': multiscales } : {}),
          ...Object.assign({}, ...adapters.map(adapter => adapter.variableMetadata?.(name, definition, { feature, group }))),
          'viewer:time-dependent': Array.isArray(definition.dimensions) && definition.dimensions.some(dim => record(dimensions[String(dim)])?.type === 'temporal'),
        },
        ...(related?.length ? { related } : {}),
      };
    };
    group.companions = allEntries.map(buildChunkVar);
    group.variables = declaredEntries.filter(([, value]) => value.type !== 'auxiliary' && value.variable_type !== 'auxiliary').map(buildChunkVar);
  } catch (error) {
    failures.push(error);
    groups.delete(group.id);
    console.warn(`Raster asset group ${group.id} of ${feature.href} could not be opened and is not offered`, error);
  }
  if (!groups.size && failures.length) throw failures[0];
  for (const adapter of adapters) await adapter.inferAvailability?.(context);
  const ordered = [...groups.values()].sort((left, right) => Number(right.id === 'yearly') - Number(left.id === 'yearly'));
  function resolveSelection(selection: string) {
    for (const adapter of adapters) {
      const resolved = adapter.resolveSelection?.(selection, { feature, assets, groups });
      if (resolved !== undefined) return resolved;
    }
    return selection;
  }
  return { groups: ordered, open, client,
    rewrittenAssets, rewrites, compatibility, resolveSelection,
    variables: ordered.flatMap(group => group.variables),
    async frame(selection: string, instant: number) {
      selection = resolveSelection(selection);
      const group = [...groups.values()].find(group => group.variables.some(variable => variable.name === selection) || group.companions?.some(variable => variable.name === selection));
      if (!group) throw new Error(`Unknown raster selection: ${selection}`);
      const variableName = selection.slice(group.id.length + 2);
      const timed = (group.variables.find(variable => variable.name === selection) ?? group.companions?.find(variable => variable.name === selection))?.metadata?.['viewer:time-dependent'];
      const covers = (asset: RasterAsset) => instant >= asset.start && instant < asset.end;
      const candidates = timed ? [...group.assets].sort((left, right) => Number(covers(right)) - Number(covers(left))) : group.assets.slice(0, 1);
      for (const asset of candidates) {
        if (timed && asset.coverage && !covers(asset) && (instant < asset.coverage[0] || instant >= asset.coverage[1])) continue;
        const info = await open(asset);
        const variable = info.variables.find(variable => variable.name === variableName);
        if (!variable) throw new Error(`${asset.key} lacks variable ${variableName}`);
        const definition = record(record(asset.metadata['cube:variables'])?.[variableName]);
        const displayVariable: NetCDFVariable = { ...variable, attrs: {
          ...(typeof definition?.unit === 'string' ? { units: definition.unit } : {}),
          ...(typeof definition?.description === 'string' ? { description: definition.description } : {}),
          ...variable.attrs,
        } };
        const axes = rasterAxes(info, variable, record(asset.metadata['cube:dimensions']));
        if (!axes) throw new Error(`${variableName}: only regular geographic or projected rasters with optional time and singleton extra axes are supported`);
        const timeAxis = asset.timeAxes?.get(variable.name);
        const times = timeAxis ? Array.from(timeAxis.values) : [];
        const bounds = timeAxis?.bounds;
        let timeIndex = times.length ? nearestTimeIndex(times, instant) : 0;
        // Annual timeline dots denote a year, not necessarily the start of its native integration interval.
        const nominalYear = isAnnualRasterGroup(group) && covers(asset) && times.length === 1
          && timeAxis?.integration !== 'instantaneous'
          && instant === Date.UTC(new Date(times[0]!).getUTCFullYear(), 0, 1);
        if (!nominalYear && times.length && bounds && times[timeIndex] !== instant) {
          let best = -1;
          for (let index = 0; index < times.length; index++) {
            if (bounds.start[index]! <= instant && instant < bounds.end[index]!
              && (best < 0 || Math.abs(times[index]! - instant) < Math.abs(times[best]! - instant))) best = index;
          }
          if (best < 0) continue;
          timeIndex = best;
        } else if (timed && !bounds && !covers(asset)) {
          const coverage = timeAxis && timeAxisCoverage(timeAxis);
          if (coverage && (instant < coverage[0] || instant >= coverage[1])) continue;
        }
        if (nominalYear && bounds && !(bounds.start[0]! <= instant && instant < bounds.end[0]!) && !nominalYearReported.has(asset.key)) {
          nominalYearReported.add(asset.key);
          const iso = (time: number) => new Date(time).toISOString();
          rewriteSession.apply<Record<string, unknown>>({ asset: asset.key, reason: `${asset.key} is catalogued as a whole calendar year, but its native time bounds (${iso(bounds.start[0]!)} to ${iso(bounds.end[0]!)}) do not cover it. Under the legacy annual compatibility rule the year is selected as one frame at its nominal start; native timestamps, bounds, data and units are unchanged. The producer should declare matching asset coverage or explicit obs:origin / obs:integration metadata.` },
            { start_datetime: iso(asset.start), end_datetime: iso(asset.end - 1000) },
            () => ({ 'native time bounds': [iso(bounds.start[0]!), iso(bounds.end[0]!)] }));
        }
        return { asset, info, variable: displayVariable, axes, timeIndex, times, timeAxis, selection, client };
      }
      return undefined;
    },
  };
}
export type NetCDFSource = Awaited<ReturnType<typeof inspectNetCDFFeature>> & {
  sourceFeatures?: readonly DataFeature[];
  frames?: (selection: string, instant: number) => Promise<NetCDFFrame[]>;
  mosaics?: ReadonlyMap<string, RasterMosaicPlan>;
  readWindow?: (selection: string, instant: number, window: RasterWindow, signal?: AbortSignal) => Promise<Float64Array>;
};
export type NetCDFFrame = NonNullable<Awaited<ReturnType<Awaited<ReturnType<typeof inspectNetCDFFeature>>['frame']>>> & {
  /** Original asset identity, independent of a derived frame's cache key. */
  sourceAssetHref?: string;
  /** Effective cell-edge footprint in WGS84; null means no geometry-selected cells. */
  footprint?: number[] | null;
  /** Lazy chunk-level propagated uncertainty state aligned with `client.chunk`. */
  uncertaintyChunk?: (
    indices: readonly number[],
    signal: AbortSignal,
    preloadedData?: { readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }
      | Promise<{ readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }>,
  ) => Promise<UncertaintyState | undefined>;
  /** Lazy overview-level propagated uncertainty state for multiscale rasters (`level >= 0`). */
  uncertaintyChunkAtLevel?: (
    level: number,
    indices: readonly number[],
    signal: AbortSignal,
    preloadedData?: { readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }
      | Promise<{ readonly values: ArrayLike<number>; readonly origin: readonly number[]; readonly shape: readonly number[] }>,
  ) => Promise<UncertaintyState | undefined>;
  /** Metadata-only slot descriptors (`name` + per-axis `correlation`) for validating axis correlation without chunk I/O. */
  uncertaintyDescriptors?: readonly { readonly name: string; readonly correlation: Readonly<Record<string, UncertaintyState['slots'][number]['correlation'][string]>> }[];
  /** Cache key component identifying the uncertainty bindings of a source frame when uncertainty is active. */
  uncertaintyKey?: unknown;
};
export function sourceAssetHref(frame: NetCDFFrame): string { return frame.sourceAssetHref ?? frame.asset.href; }
export { createNetCDFClient };
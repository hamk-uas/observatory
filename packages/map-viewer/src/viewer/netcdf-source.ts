import type { DataFeature, RasterMosaicPlan, RasterWindow } from '@observatory/data';
import type { ChunkVariable, NdCoordinate, NetCDFVariable } from '@observatory/data/ndarray';
import { createTimeAxis, decodeCFTime, readTemporalMetadata, readVariableTemporalMetadata, timeAxisCoverage, type TimeAxis } from '@observatory/data/temporal';
import { createPatch } from 'diff';
import { createNetCDFClient, type NetCDFClient, type NetCDFInfo, type RasterMetadataRewrite } from './netcdf-client';
import { tropomiDisplayDefaults } from './tropomi-metadata';

export type MetadataRewrite = RasterMetadataRewrite;
export interface RasterAsset { key: string; href: string; start: number; end: number; metadata: Record<string, unknown>; times?: readonly number[]; timeAxis?: TimeAxis; timeAxes?: ReadonlyMap<string, TimeAxis>; coverage?: readonly [number, number] }
export interface RasterGroup { id: string; label: string; assets: RasterAsset[]; variables: ChunkVariable[] }
export interface RasterVariable extends ChunkVariable { group: string; variable: string }
const datacube = 'https://stac-extensions.github.io/datacube/v2.2.0/schema.json';
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function tropomiProduct(collectionId: string): string | undefined {
  return /^tropomi-l3-(ch4|co|no2|sif)$/.exec(collectionId)?.[1];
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

function isPaituliRoihu(feature: DataFeature, key: string): boolean {
  return feature.stac.raw.collection === 'luke_carbon_stock_at_paituli' && key === 'luke_carbon_stock_at_roihu_tiff';
}

export function rasterAssets(feature: DataFeature): RasterAsset[] {
  const templates = record(feature.effectiveProperties.item_assets);
  return feature.dataAssets.flatMap(asset => {
    if (isPaituliRoihu(feature, asset.key)) return [];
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

export function coordinateAxis(coordinate: NdCoordinate): 'x' | 'y' | 'time' | undefined {
  if (coordinate.attrs.standard_name === 'longitude' || /^degrees?_e(?:ast)?$/i.test(String(coordinate.attrs.units))) return 'x';
  if (coordinate.attrs.standard_name === 'latitude' || /^degrees?_n(?:orth)?$/i.test(String(coordinate.attrs.units))) return 'y';
  if (coordinate.attrs.axis === 'T' || coordinate.attrs.standard_name === 'time' || / since /i.test(String(coordinate.attrs.units))) return 'time';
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
  const axis = (kind: 'x' | 'y' | 'time') => variable.dims.findIndex(dim => info.coords.some(coord => {
    if (coord.dim !== dim) return false;
    if (info.projection && (coord.attrs.axis === 'X' || coord.attrs.axis === 'Y')) return coord.attrs.axis.toLowerCase() === kind;
    const native = coordinateAxis(coord);
    if (native) return native === kind;
    if (coord.attrs.units != null || coord.attrs.standard_name != null || coord.attrs.axis != null) return false;
    const declared = record(dimensions?.[dim]);
    return declared?.type === 'spatial' && declared.axis === kind && (declared.reference_system == null || declared.reference_system === 4326);
  }));
  const x = axis('x'); const y = axis('y'); const time = axis('time');
  if (x < 0 || y < 0 || variable.shape.some((size, index) => index !== x && index !== y && index !== time && size !== 1)) return undefined;
  return { x, y, time };
}

export function cubeMetadata(info: NetCDFInfo) {
  const dimensions: Record<string, unknown> = {};
  for (const coord of info.coords) {
    const kind = info.projection && coord.attrs.axis === 'X' ? 'x' : info.projection && coord.attrs.axis === 'Y' ? 'y' : coordinateAxis(coord);
    if (!coord.values.length) continue;
    const first = coord.values[0]!; const last = coord.values.at(-1)!;
    if (kind === 'time') {
      const times = netCDFTimes(coord);
      const step = times.length > 1 && times.every((time, index) => !index || time - times[index - 1]! === times[1]! - times[0]!) ? `PT${(times[1]! - times[0]!) / 1000}S` : null;
      dimensions[coord.name] = { type: 'temporal', extent: [new Date(times[0]!).toISOString(), new Date(times.at(-1)!).toISOString()], ...(step ? { step } : {}) };
    } else if (kind) dimensions[coord.name] = { type: 'spatial', axis: kind, extent: [Math.min(first, last), Math.max(first, last)], reference_system: info.projection ? Number(info.projection.slice(5)) : 4326,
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

export async function inspectNetCDFFeature(feature: DataFeature, resolveHref: (href: string) => string, client: NetCDFClient,
  report: (rewrite: MetadataRewrite) => void) {
  const groups = new Map<string, RasterGroup>();
  const assets = rasterAssets(feature);
  const product = tropomiProduct(String(feature.stac.raw.collection ?? ''));
  const tropomi = !!product && new RegExp(`^${product}-\\d{4}(?:-\\d{2})?$`).test(feature.id);
  const rewrittenAssets: Record<string, unknown> = {};
  const rewrites: MetadataRewrite[] = [];
  const originalAssets = record(feature.stac.raw.assets) ?? {};
  for (const key of Object.keys(originalAssets).filter(key => isPaituliRoihu(feature, key))) {
    const rewrite = { asset: key, message: 'Emergency STAC metadata fix for this viewer session: the Roihu /dataset path is a non-public duplicate of the working Paituli COG. It is excluded from viewer selection; the public Paituli asset is used through the configured CORS proxy. Published STAC is unchanged.',
      diff: createPatch('item.json (viewer assets excerpt)', JSON.stringify({ assets: { [key]: originalAssets[key] } }, null, 2) + '\n', JSON.stringify({ assets: {} }, null, 2) + '\n') };
    rewrites.push(rewrite); report(rewrite);
    console.warn(rewrite.message, { source: feature.href, diff: rewrite.diff });
  }
  for (const asset of assets) {
    if (!tropomi) continue;
    const before = record(originalAssets[asset.key]) ?? {};
    let href = asset.href;
    const monthly = new RegExp(`^${product}-(\\d{4})-(\\d{2})$`).exec(feature.id);
    if (monthly && new URL(href).hostname === `tropomi-${product}-l3.data.lit.fmi.fi` && /(?:\{date\}|%7Bdate%7D)/i.test(href)) {
      if (+monthly[2]! < 1 || +monthly[2]! > 12) throw new Error(`Invalid TROPOMI month: ${feature.id}`);
      href = href.replace(/\{date\}|%7Bdate%7D/gi, monthly[1]! + monthly[2]!);
    }
    const alternate = record(record(asset.metadata.alternate)?.s3)?.href;
    if (isZarrAsset(asset) && new URL(href).pathname === '/' && typeof alternate === 'string') {
      const s3 = new URL(alternate);
      if (s3.protocol === 's3:' && new URL(href).hostname === `${s3.hostname}.lake.fmi.fi` && /\.zarr\/?$/.test(s3.pathname)) href = new URL(s3.pathname, href).href;
    }
    if (href === asset.href) continue;
    asset.href = href;
    rewrittenAssets[asset.key] = { ...before, href };
    const rewrite = { asset: `${asset.key}:href`, message: 'Emergency STAC asset URL fix for this viewer session: the TROPOMI monthly {date} placeholder is expanded to YYYYMM from the Item ID, or the Zarr bucket root is replaced by the store path explicitly published in alternate.s3.href. Published STAC is unchanged.',
      diff: createPatch('item.json (asset URL excerpt)', JSON.stringify({ assets: { [asset.key]: before } }, null, 2) + '\n', JSON.stringify({ assets: { [asset.key]: rewrittenAssets[asset.key] } }, null, 2) + '\n') };
    rewrites.push(rewrite); report(rewrite);
    console.warn(rewrite.message, { source: feature.href, diff: rewrite.diff });
  }
  const cifMonthly = feature.id === 'cif-flexpart-co2' && assets.length > 0 && assets.every(asset => /^\d{4}$/.test(asset.key));
  const compatibility = assets.some(asset => /^\d{4}-(hourly|yearly)$/.test(asset.key));
  for (const asset of assets) {
    const match = /^(\d{4})-(hourly|yearly)$/.exec(asset.key);
    let id = cifMonthly ? 'monthly' : match?.[2] ?? asset.key;
    const candidate = groups.get(id)?.assets[0];
    if (candidate && validCubeVariables(candidate.metadata['cube:variables']) && validCubeVariables(asset.metadata['cube:variables'])
      && JSON.stringify(candidate.metadata['cube:variables']) !== JSON.stringify(asset.metadata['cube:variables'])) id = asset.key;
    let group = groups.get(id);
    if (!group) groups.set(id, group = { id, label: id === 'yearly' ? 'YEAR (annual)' : id === 'hourly' ? 'HOUR (hourly)' : cifMonthly ? 'MONTH (monthly)' : String(asset.metadata.title ?? id), assets: [], variables: [] });
    group.assets.push({ ...asset, href: resolveHref(asset.href) });
  }
  const infos = new Map<string, Promise<NetCDFInfo>>();
  const groupGrids = new Map<string, string>();
  const nominalYearReported = new Set<string>();
  const declaredVariables = feature.effectiveProperties['cube:variables'];
  const declaredDimensions = record(feature.effectiveProperties['cube:dimensions']);
  if (feature.id === 'cif-flexpart-co2' && Array.isArray(declaredVariables) && declaredVariables.length === 1 && declaredDimensions) {
    const declaration = record(declaredVariables[0]);
    const dimensionNames = Object.keys(declaredDimensions);
    if (declaration?.name === 'Optimized_CO2_flux' && dimensionNames.length === 3
      && record(declaredDimensions.lat)?.axis === 'y' && record(declaredDimensions.lon)?.axis === 'x' && record(declaredDimensions.time)?.type === 'temporal') {
      const { name, ...definition } = declaration;
      const variables = { [name]: { ...definition, dimensions: definition.dimensions ?? dimensionNames } };
      if (validCubeVariables(variables)) {
        const metadata = { 'cube:variables': variables };
        for (const group of groups.values()) for (const asset of group.assets) {
          if (validCubeVariables(asset.metadata['cube:variables'])) continue;
          asset.metadata = { ...asset.metadata, ...metadata };
          rewrittenAssets[asset.key] = { ...record(originalAssets[asset.key]), ...metadata };
        }
        const collection = feature.stac.raw.type === 'Collection';
        const before = collection ? { 'cube:variables': declaredVariables } : { properties: { 'cube:variables': declaredVariables } };
        const after = collection ? metadata : { properties: metadata };
        const rewrite = { asset: 'cube:variables', message: 'Emergency STAC metadata fix for this viewer session: CIF-FLEXPART cube:variables is an array instead of a name-keyed object. The single Optimized_CO2_flux variable uses the declared lat, lon and time cube:dimensions. Units and description are preserved from STAC. No NetCDF metadata was read for this repair; the source STAC has NOT been changed. The diff shows the temporary variable map used by the viewer.',
          diff: createPatch(`${collection ? 'collection' : 'item'}.json (variable metadata excerpt)`, JSON.stringify(before, null, 2) + '\n', JSON.stringify(after, null, 2) + '\n') };
        rewrites.push(rewrite); report(rewrite);
        console.warn(rewrite.message, { source: feature.href, diff: rewrite.diff });
      }
    }
  }
  if (cifMonthly) {
    const beforeAssets: Record<string, unknown> = {};
    const afterAssets: Record<string, unknown> = {};
    for (const asset of groups.get('monthly')!.assets) {
      const year = Number(asset.key);
      if (!Number.isFinite(asset.start)) asset.start = Date.UTC(year, 0, 1);
      if (!Number.isFinite(asset.end) || asset.end <= asset.start) asset.end = Date.UTC(year + 1, 0, 1);
      asset.times = Array.from({ length: 12 }, (_, month) => Date.UTC(year, month, 1)).filter(time => time >= asset.start && time < asset.end);
      const values = asset.times.map(time => new Date(time).toISOString());
      const dimensions = record(asset.metadata['cube:dimensions']) ?? {};
      const coverage = { start_datetime: new Date(asset.start).toISOString(), end_datetime: new Date(asset.end - 1000).toISOString(),
        'cube:dimensions': { ...dimensions, time: { ...record(dimensions.time), type: 'temporal', extent: [values[0], values.at(-1)], step: 'P1M', values } } };
      asset.metadata = { ...asset.metadata, ...coverage };
      beforeAssets[asset.key] = originalAssets[asset.key];
      afterAssets[asset.key] = { ...record(originalAssets[asset.key]), ...coverage };
      rewrittenAssets[asset.key] = { ...record(rewrittenAssets[asset.key] ?? originalAssets[asset.key]), ...coverage };
    }
    const rewrite = { asset: 'monthly', message: 'Emergency STAC grouping fix for this viewer session: CIF-FLEXPART year-keyed assets are yearly file partitions of one monthly time series, not separate selectable datasets or annual aggregates. All years are included together. Missing asset coverage and month-start availability values with P1M cadence are filled from the year keys under this dataset-specific rule, so all monthly markers are available immediately. Native frame timestamps replace these availability values when a file is used. No NetCDF metadata was read for this repair; the source STAC has NOT been changed.',
      diff: createPatch(`${feature.stac.raw.type === 'Collection' ? 'collection' : 'item'}.json (yearly file coverage excerpt)`, JSON.stringify({ assets: beforeAssets }, null, 2) + '\n', JSON.stringify({ assets: afterAssets }, null, 2) + '\n') };
    rewrites.push(rewrite); report(rewrite);
    console.warn(rewrite.message, { source: feature.href, diff: rewrite.diff });
  }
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
      cellBounds: coordinate.cellBounds ?? coordinate.bounds, ...semantics });
  }
  async function open(asset: RasterAsset) {
    let pending = infos.get(asset.href);
    if (!pending) {
      const declared = asset.metadata['cube:variables'];
      const names = Array.isArray(declared) ? declared.map(value => record(value)?.name).filter((name): name is string => typeof name === 'string') : Object.keys(record(declared) ?? {});
      pending = (isCOGAsset(asset) ? client.open(asset.href, { format: 'geotiff' }) : isZarrAsset(asset) ? client.open(asset.href, { format: 'zarr', variables: names, tropomi }) : client.open(asset.href)).then(async info => {
        for (const native of info.rewrites ?? []) {
          const rewrite = { ...native, asset: `${asset.key}/${native.asset}` };
          rewrites.push(rewrite); report(rewrite);
          console.warn(rewrite.message, { source: asset.href, diff: rewrite.diff });
        }
        if (tropomi && !isZarrAsset(asset) && !info.coords.some(coord => coordinateAxis(coord) === 'time')) {
          const start = info.variables.find(variable => variable.name === 'datetime_start');
          const end = info.variables.find(variable => variable.name === 'datetime_stop');
          if (!start || !end || start.dims.length !== 1 || start.shape[0] !== 1 || end.dims[0] !== start.dims[0] || end.shape[0] !== 1) throw new Error('TROPOMI monthly NetCDF must declare singleton datetime_start and datetime_stop variables');
          const first = await client.chunk(asset.href, start.name, [0]);
          const last = await client.chunk(asset.href, end.name, [0]);
          const from = decodeCFTime(first.values, String(start.attrs.units));
          const until = decodeCFTime(last.values, String(end.attrs.units));
          createTimeAxis(from, { cellBounds: { start: from, end: until } });
          info = { ...info, coords: [...info.coords, { name: start.dims[0]!, dim: start.dims[0]!, values: from,
            attrs: { standard_name: 'time', units: 'milliseconds since 1970-01-01T00:00:00Z' }, cellBounds: { start: from, end: until } }] };
        }
        const group = [...groups.values()].find(group => group.assets.includes(asset));
        if (group && group.assets.length > 1) {
          const grid = JSON.stringify({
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
          asset.timeAxis = createTimeAxis(times, { sampling, timezoneOffsetMinutes: declared?.timezoneOffsetMinutes, cellBounds: temporal.cellBounds ?? temporal.bounds });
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
        if (temporal && (tropomi || !Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start)) {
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
          if (tropomi || !Number.isFinite(asset.start)) { asset.start = extent[0]!; coverage.start_datetime = new Date(asset.start).toISOString(); }
          if (tropomi || !Number.isFinite(asset.end) || asset.end <= asset.start) {
            asset.end = extent[1]!;
            coverage.end_datetime = new Date(asset.end - 1000).toISOString();
          }
          if (asset.end <= asset.start) throw new Error(`${asset.key}: NetCDF time bounds conflict with catalog coverage`);
        }
        const missingVariables = !validCubeVariables(asset.metadata['cube:variables']);
        if (missingVariables || tropomi || isCOGAsset(asset) || Object.keys(coverage).length) {
          const recovered = cubeMetadata(info);
          if ((isCOGAsset(asset) || tropomi) && record(declared)) {
            const format = isCOGAsset(asset) ? 'GeoTIFF' : 'TROPOMI';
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
          if (tropomi) {
            for (const [name, definition] of Object.entries(recovered['cube:variables'])) {
              recovered['cube:variables'][name] = { ...tropomiDisplayDefaults(name), ...definition };
            }
          }
          const metadata = { ...(missingVariables || tropomi || isCOGAsset(asset) ? recovered : {}), ...coverage };
          const before = { stac_extensions: Array.isArray(feature.stac.raw.stac_extensions) ? feature.stac.raw.stac_extensions : [], assets: { [asset.key]: rewrittenAssets[asset.key] ?? originalAssets[asset.key] } };
          const after = { stac_extensions: [...new Set([...before.stac_extensions, datacube])], assets: { [asset.key]: { ...record(before.assets[asset.key]), ...metadata } } };
          rewrittenAssets[asset.key] = after.assets[asset.key];
          asset.metadata = { ...asset.metadata, ...metadata };
          const reason = [missingVariables ? 'missing or invalid cube:variables (including inherited metadata)' : '', Object.keys(coverage).length ? `invalid temporal coverage, recovered from ${isZarrAsset(asset) ? 'Zarr' : 'NetCDF'} time coordinates/bounds` : ''].filter(Boolean).join('; ');
          const rewrite = { asset: asset.key, message: isCOGAsset(asset)
            ? `Emergency STAC metadata fix for this viewer session: ${asset.key} uses band_1 and spatial dimensions read from the GeoTIFF headers (${info.projection}). ${info.overviews?.length ?? 0} resolution overviews are available; only requested tiles are fetched using HTTP ranges, never a full-file download. Native nodata, scale and offset are honored. Declared STAC or file units are preserved and conflicting units are rejected; no carbon-stock units or temporal aggregation have been guessed. The source STAC has NOT been changed.`
            : `Emergency STAC metadata fix for this viewer session: ${asset.key} has ${reason}. Metadata was read from this ${isZarrAsset(asset) ? 'Zarr' : 'NetCDF'} asset to keep it usable in the viewer.${Array.isArray(declared) ? ' Datacube v2.2.0 requires a name-keyed cube:variables object, not an array; published names, units and descriptions are preserved, with dimensions verified from the asset.' : ''}${tropomi ? ' TROPOMI uses stored display presets, not sampled data extrema. Monthly NetCDF retains native coordinates and datetime_start/datetime_stop. Verified yearly Zarr grids use a separately reported Zarr metadata rewrite; other layouts retain native coordinate validation. Dates always come from native date chunks. A yearly Zarr Item is a daily file partition, not an annual average.' : ''}${/\.nc\.gz(?:[?#]|$)/i.test(asset.href) ? ' Gzip NetCDF requires a complete download and decompression before chunk reads.' : ''} The diff shows the temporary asset metadata; the source STAC has NOT been changed. This fix covers only this inspected asset.`,
            diff: createPatch(`${feature.stac.raw.type === 'Collection' ? 'collection' : 'item'}.json (inspected asset excerpt)`, JSON.stringify(before, null, 2) + '\n', JSON.stringify(after, null, 2) + '\n') };
          rewrites.push(rewrite); report(rewrite);
          console.warn(rewrite.message, { source: feature.href, asset: asset.href, diff: rewrite.diff });
        }
        return info;
      }).catch(error => { infos.delete(asset.href); throw error; });
      infos.set(asset.href, pending);
    }
    return pending;
  }
  for (const group of groups.values()) {
    for (const asset of group.assets) if (tropomi || isZarrAsset(asset)) await open(asset);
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
    group.variables = Object.entries(metadata as Record<string, Record<string, unknown>>).filter(([, value]) => value.type !== 'auxiliary' && value.variable_type !== 'auxiliary').map(([name, definition]) => ({
      name: `${group.id}::${name}`, metadata: { ...definition, title: `${name} - ${group.label}`, 'viewer:kind': 'raster',
        ...(tropomi ? { 'viewer:color-scale': 'sequential' } : {}),
        'viewer:time-dependent': Array.isArray(definition.dimensions) && definition.dimensions.some(dim => record(dimensions[String(dim)])?.type === 'temporal') },
    }));
  }
  const hourly = groups.get('hourly');
  if (feature.id === 'jsbach-himmeli-co2-flux' && hourly?.assets.length) {
    const first = hourly.assets[0]!;
    await open(first);
    const nativeTimes = first.times ?? [];
    const hour = 3600000;
    if (nativeTimes.length > 1 && nativeTimes.every((time, index) => index === 0 || time - nativeTimes[index - 1]! === hour)) {
      const offset = ((nativeTimes[0]! % hour) + hour) % hour;
      const beforeAssets: Record<string, unknown> = {};
      const afterAssets: Record<string, unknown> = {};
      for (const asset of hourly.assets) {
        if (asset.times || !Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start || asset.end - asset.start > 366 * 86400000) continue;
        const start = Math.ceil((asset.start - offset) / hour) * hour + offset;
        const count = Math.max(0, Math.ceil((asset.end - start) / hour));
        if (!count) continue;
        asset.times = Array.from({ length: count }, (_, index) => start + index * hour);
        const dimensions = record(asset.metadata['cube:dimensions']) ?? {};
        const temporal = Object.keys(dimensions).find(name => record(dimensions[name])?.type === 'temporal') ?? 'time';
        const metadata = { 'cube:dimensions': { ...dimensions, [temporal]: { ...record(dimensions[temporal]), type: 'temporal',
          extent: [new Date(start).toISOString(), new Date(asset.times.at(-1)!).toISOString()], step: 'PT1H' } } };
        asset.metadata = { ...asset.metadata, ...metadata };
        beforeAssets[asset.key] = rewrittenAssets[asset.key] ?? originalAssets[asset.key];
        afterAssets[asset.key] = { ...record(beforeAssets[asset.key]), ...metadata };
        rewrittenAssets[asset.key] = afterAssets[asset.key];
      }
      if (Object.keys(afterAssets).length) {
        const rewrite = { asset: 'hourly', message: `Emergency STAC metadata fix for this viewer session: JSBACH-HIMMELI hourly availability is inferred for unopened yearly files from their declared coverage and the regular one-hour cadence and timestamp offset in ${first.key}. All hourly markers are available immediately, including leap days. This dataset-specific assumption does not verify missing frames in unopened files. Native frame timestamps replace inferred availability when a file is used. No additional yearly files were opened for this repair; published STAC, data and units are unchanged.`,
          diff: createPatch('item.json (hourly availability excerpt)', JSON.stringify({ assets: beforeAssets }, null, 2) + '\n', JSON.stringify({ assets: afterAssets }, null, 2) + '\n') };
        rewrites.push(rewrite); report(rewrite);
        console.warn(rewrite.message, { source: feature.href, diff: rewrite.diff });
      }
    }
  }
  const ordered = [...groups.values()].sort((left, right) => Number(right.id === 'yearly') - Number(left.id === 'yearly'));
  function resolveSelection(selection: string) {
    if (!cifMonthly) return selection;
    const separator = selection.indexOf('::');
    if (!assets.some(asset => asset.key === selection.slice(0, separator))) return selection;
    const canonical = `monthly::${selection.slice(separator + 2)}`;
    return groups.get('monthly')!.variables.some(variable => variable.name === canonical) ? canonical : selection;
  }
  return { groups: ordered, open, client,
    rewrittenAssets, rewrites, compatibility, resolveSelection,
    variables: ordered.flatMap(group => group.variables),
    async frame(selection: string, instant: number) {
      selection = resolveSelection(selection);
      const group = [...groups.values()].find(group => group.variables.some(variable => variable.name === selection));
      if (!group) throw new Error(`Unknown raster selection: ${selection}`);
      const variableName = selection.slice(group.id.length + 2);
      const timed = group.variables.find(variable => variable.name === selection)?.metadata?.['viewer:time-dependent'];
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
        if (!axes) throw new Error(`${variableName}: only regular geographic rasters with optional time and singleton extra axes are supported`);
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
          const rewrite = { asset: asset.key, message: `Emergency STAC metadata fix for this viewer session: ${asset.key} is catalogued as a whole calendar year, but its native time bounds (${iso(bounds.start[0]!)} to ${iso(bounds.end[0]!)}) do not cover it. Under the legacy annual compatibility rule the year is selected as one frame at its nominal start; native timestamps, bounds, data and units are unchanged. The producer should declare matching asset coverage or explicit obs:origin / obs:integration metadata. The source STAC has NOT been changed.`,
            diff: createPatch(`${feature.stac.raw.type === 'Collection' ? 'collection' : 'item'}.json (annual coverage excerpt)`,
              JSON.stringify({ assets: { [asset.key]: { start_datetime: iso(asset.start), end_datetime: iso(asset.end - 1000) } } }, null, 2) + '\n',
              JSON.stringify({ assets: { [asset.key]: { 'native time bounds': [iso(bounds.start[0]!), iso(bounds.end[0]!)] } } }, null, 2) + '\n') };
          rewrites.push(rewrite); report(rewrite);
          console.warn(rewrite.message, { source: feature.href, asset: asset.href, diff: rewrite.diff });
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
};
export function sourceAssetHref(frame: NetCDFFrame): string { return frame.sourceAssetHref ?? frame.asset.href; }
export { createNetCDFClient };
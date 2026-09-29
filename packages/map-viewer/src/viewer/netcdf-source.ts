import type { DataFeature } from '@observatory/data';
import type { ChunkVariable, NdCoordinate, NetCDFVariable } from '@observatory/data/ndarray';
import { createPatch } from 'diff';
import { createNetCDFClient, type NetCDFClient, type NetCDFInfo } from './netcdf-client';

export interface MetadataRewrite { asset: string; message: string; diff: string }
export interface RasterAsset { key: string; href: string; start: number; end: number; metadata: Record<string, unknown>; times?: readonly number[] }
export interface RasterGroup { id: string; label: string; assets: RasterAsset[]; variables: ChunkVariable[] }
export interface RasterVariable extends ChunkVariable { group: string; variable: string }
const datacube = 'https://stac-extensions.github.io/datacube/v2.2.0/schema.json';
const record = (value: unknown): Record<string, unknown> | undefined => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;

export function netCDFAssets(feature: DataFeature): RasterAsset[] {
  const templates = record(feature.effectiveProperties.item_assets);
  return feature.dataAssets.flatMap(asset => {
    const metadata = { ...feature.effectiveProperties, ...record(templates?.[asset.key]), ...asset.ownProperties };
    if (!/^(application\/(?:x-)?netcdf(?:4)?)(?:;|$)/i.test(String(metadata.type ?? '')) && !/\.nc(?:4)?(?:[?#]|$)/i.test(asset.href)) return [];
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
  const calendar = String(coordinate.attrs.calendar ?? 'standard');
  if (!['standard', 'gregorian', 'proleptic_gregorian'].includes(calendar)) throw new Error(`Unsupported CF calendar: ${calendar}. No Gregorian dates have been invented.`);
  const units = /^(seconds?|minutes?|hours?|days?|milliseconds?) since (\d{4})-(\d{1,2})-(\d{1,2})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}(?:\.\d+)?))?)?\s*(Z|[+-]\d{2}:?\d{2})?$/i.exec(String(coordinate.attrs.units));
  if (!units) throw new Error(`Unsupported CF time units: ${coordinate.attrs.units}`);
  const epoch = Date.parse(`${units[2]}-${units[3]!.padStart(2, '0')}-${units[4]!.padStart(2, '0')}T${(units[5] ?? '00').padStart(2, '0')}:${units[6] ?? '00'}:${units[7] ?? '00'}${units[8] ?? 'Z'}`);
  if (!Number.isFinite(epoch) || (calendar !== 'proleptic_gregorian' && epoch < Date.UTC(1582, 9, 15))) throw new Error('Unsupported CF time epoch');
  const multiplier = units[1]!.toLowerCase().startsWith('millisecond') ? 1 : units[1]!.toLowerCase().startsWith('second') ? 1000 : units[1]!.toLowerCase().startsWith('minute') ? 60000 : units[1]!.toLowerCase().startsWith('hour') ? 3600000 : 86400000;
  const times = Array.from(coordinate.values, value => Math.round(epoch + value * multiplier));
  if (times.some((value, index) => !Number.isFinite(value) || (index > 0 && value <= times[index - 1]!))) throw new Error('NetCDF time coordinates must be finite and strictly increasing');
  return times;
}

export function nearestTimeIndex(times: readonly number[], instant: number): number {
  let low = 0; let high = times.length - 1;
  while (low < high) { const middle = Math.floor((low + high) / 2); if (times[middle]! < instant) low = middle + 1; else high = middle; }
  return low > 0 && Math.abs(times[low - 1]! - instant) <= Math.abs(times[low]! - instant) ? low - 1 : low;
}

export function rasterAxes(info: NetCDFInfo, variable: NetCDFVariable, dimensions?: Record<string, unknown>) {
  const axis = (kind: 'x' | 'y' | 'time') => variable.dims.findIndex(dim => info.coords.some(coord => {
    if (coord.dim !== dim) return false;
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
    const kind = coordinateAxis(coord);
    if (!coord.values.length) continue;
    const first = coord.values[0]!; const last = coord.values.at(-1)!;
    if (kind === 'time') {
      const times = netCDFTimes(coord);
      const step = times.length > 1 && times.every((time, index) => !index || time - times[index - 1]! === times[1]! - times[0]!) ? `PT${(times[1]! - times[0]!) / 1000}S` : null;
      dimensions[coord.name] = { type: 'temporal', extent: [new Date(times[0]!).toISOString(), new Date(times.at(-1)!).toISOString()], ...(step ? { step } : {}) };
    } else if (kind) dimensions[coord.name] = { type: 'spatial', axis: kind, extent: [Math.min(first, last), Math.max(first, last)], reference_system: 4326,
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
  const assets = netCDFAssets(feature);
  const cifMonthly = feature.id === 'cif-flexpart-co2' && assets.length > 0 && assets.every(asset => /^\d{4}$/.test(asset.key));
  const compatibility = assets.some(asset => /^\d{4}-(hourly|yearly)$/.test(asset.key));
  for (const asset of assets) {
    const match = /^(\d{4})-(hourly|yearly)$/.exec(asset.key);
    const id = cifMonthly ? 'monthly' : match?.[2] ?? asset.key;
    let group = groups.get(id);
    if (!group) groups.set(id, group = { id, label: id === 'yearly' ? 'YEAR (annual)' : id === 'hourly' ? 'HOUR (hourly)' : cifMonthly ? 'MONTH (monthly)' : String(asset.metadata.title ?? id), assets: [], variables: [] });
    group.assets.push({ ...asset, href: resolveHref(asset.href) });
  }
  const infos = new Map<string, Promise<NetCDFInfo>>();
  const rewrittenAssets: Record<string, unknown> = {};
  const rewrites: MetadataRewrite[] = [];
  const originalAssets = record(feature.stac.raw.assets) ?? {};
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
  async function open(asset: RasterAsset) {
    let pending = infos.get(asset.href);
    if (!pending) {
      pending = client.open(asset.href).then(async info => {
        const coverage: Record<string, string> = {};
        const temporal = info.coords.find(coord => coordinateAxis(coord) === 'time');
        if (temporal) asset.times = netCDFTimes(temporal);
        if (temporal && (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start)) {
          const bounds = info.variables.find(variable => variable.name === temporal.attrs.bounds && variable.dims.includes(temporal.dim)
            && variable.shape.length === 2 && variable.shape[variable.dims.findIndex(dim => dim !== temporal.dim)] === 2);
          let extent: number[];
          if (bounds) {
            const firstIndices = bounds.dims.map(() => 0);
            const lastIndices = bounds.shape.map((size, axis) => Math.floor((size - 1) / bounds.chunks[axis]!));
            const first = await client.chunk(asset.href, bounds.name, firstIndices);
            const last = lastIndices.every(index => index === 0) ? first : await client.chunk(asset.href, bounds.name, lastIndices);
            extent = netCDFTimes({ ...temporal, values: new Float64Array([first.values[0]!, last.values.at(-1)!]) });
          } else {
            const times = netCDFTimes(temporal);
            extent = [times[0]!, times.at(-1)! + (times.length > 1 ? times.at(-1)! - times.at(-2)! : 1)];
          }
          if (!Number.isFinite(asset.start)) { asset.start = extent[0]!; coverage.start_datetime = new Date(asset.start).toISOString(); }
          if (!Number.isFinite(asset.end) || asset.end <= asset.start) {
            asset.end = extent[1]!;
            coverage.end_datetime = new Date(asset.end - 1000).toISOString();
          }
          if (asset.end <= asset.start) throw new Error(`${asset.key}: NetCDF time bounds conflict with catalog coverage`);
        }
        const missingVariables = !validCubeVariables(asset.metadata['cube:variables']);
        if (missingVariables || Object.keys(coverage).length) {
          const metadata = { ...(missingVariables ? cubeMetadata(info) : {}), ...coverage };
          const before = { stac_extensions: Array.isArray(feature.stac.raw.stac_extensions) ? feature.stac.raw.stac_extensions : [], assets: { [asset.key]: originalAssets[asset.key] } };
          const after = { stac_extensions: [...new Set([...before.stac_extensions, datacube])], assets: { [asset.key]: { ...record(originalAssets[asset.key]), ...metadata } } };
          rewrittenAssets[asset.key] = after.assets[asset.key];
          const reason = [missingVariables ? 'missing or invalid cube:variables (including inherited metadata)' : '', Object.keys(coverage).length ? 'invalid temporal coverage, recovered from NetCDF time coordinates/bounds' : ''].filter(Boolean).join('; ');
          const rewrite = { asset: asset.key, message: `Emergency STAC metadata fix for this viewer session: ${asset.key} has ${reason}. Metadata was read from this NetCDF asset to keep it usable in the viewer. The diff shows the temporary asset metadata; the source STAC has NOT been changed. This fix covers only this inspected asset.`,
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
    for (const asset of group.assets) if ((asset.metadata.start_datetime != null || asset.metadata.end_datetime != null)
      && (!Number.isFinite(asset.start) || !Number.isFinite(asset.end) || asset.end <= asset.start)) await open(asset);
    group.assets.sort((left, right) => left.start - right.start);
    const asset = group.assets[0]!;
    let metadata = asset.metadata['cube:variables'];
    let dimensions = record(asset.metadata['cube:dimensions']) ?? {};
    if (!validCubeVariables(metadata)) {
      const recovered = cubeMetadata(await open(asset));
      metadata = recovered['cube:variables']; dimensions = recovered['cube:dimensions'];
    }
    group.variables = Object.entries(metadata as Record<string, Record<string, unknown>>).filter(([, value]) => value.type !== 'auxiliary' && value.variable_type !== 'auxiliary').map(([name, definition]) => ({
      name: `${group.id}::${name}`, metadata: { ...definition, title: `${name} - ${group.label}`, 'viewer:kind': 'raster',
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
      const asset = timed ? group.assets.find(asset => instant >= asset.start && instant < asset.end) ?? (!Number.isFinite(group.assets[0]!.start) ? group.assets[0] : undefined) : group.assets[0];
      if (!asset) return undefined;
      const info = await open(asset);
      const variable = info.variables.find(variable => variable.name === variableName);
      if (!variable) throw new Error(`${asset.key} lacks variable ${variableName}`);
      const axes = rasterAxes(info, variable, record(asset.metadata['cube:dimensions']));
      if (!axes) throw new Error(`${variableName}: only regular geographic rasters with optional time and singleton extra axes are supported`);
      const times = axes.time < 0 ? [] : netCDFTimes(info.coords.find(coord => coord.dim === variable.dims[axes.time])!);
      const timeIndex = times.length ? nearestTimeIndex(times, instant) : 0;
      return { asset, info, variable, axes, timeIndex, times, selection, client };
    },
  };
}
export type NetCDFSource = Awaited<ReturnType<typeof inspectNetCDFFeature>>;
export type NetCDFFrame = NonNullable<Awaited<ReturnType<NetCDFSource['frame']>>>;
export { createNetCDFClient };
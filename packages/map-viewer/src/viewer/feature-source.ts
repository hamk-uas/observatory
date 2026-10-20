import { buildDataFrom, DataCollection, DataFeature, STACFeature, type DataComponent } from '@observatory/data';
import { csvSampleTime, listFeatureVariables, parseCSVTimestamp, readCSVDocument, type CSVDocument, type CSVSampling } from '@observatory/data/csv';
import { readTemporalMetadata, readVariableTemporalMetadata, sampleIndex } from '@observatory/data/temporal';
import type { ChunkVariable } from '@observatory/data/ndarray';
import { createNetCDFClient, inspectNetCDFFeature, rasterAssets, type MetadataRewrite, type NetCDFSource } from './netcdf-source';
import type { NetCDFClient } from './netcdf-client';
import { asCollectionRasterFeature, CollectionRasterFeature, inspectCollectionRasters } from './collection-source';
import { loadCollection } from './collection-metadata';
import { defaultViewerContext, type ViewerContext } from './context';
import type { RasterSourceAdapter } from './source-adapters';

/** Maps an asset href to the URL to request. `report` receives a warning when the mapping is a temporary fix for the published STAC. */
export type HrefResolver = (href: string, report?: (message: string) => void) => string;

export interface InspectedCSV {
  key: string;
  document: CSVDocument;
  loadDocument: typeof readCSVDocument;
  variables: readonly ChunkVariable[];
  sampling: CSVSampling;
  interval?: { start: number; end: number };
  warnings: string[];
}

/** The feature the viewer shows for a component, judged with `adapters` (a viewer context's `sourceAdapters`). */
export function asViewerFeature(component: DataComponent | null | undefined, adapters: readonly RasterSourceAdapter[] = []): DataFeature | undefined {
  if (component instanceof DataFeature) return component;
  if (!(component instanceof DataCollection)) return undefined;
  const collection = asCollectionRasterFeature(component, adapters);
  if (collection) return collection;
  const feature = new DataFeature(new STACFeature({ ...component.stac.raw, sourceHref: component.href }, component.context), component.effectiveProperties);
  return rasterAssets(feature, adapters).length ? feature : undefined;
}

/**
 * Loads and inspects the features of viewers sharing it, with `context`: its data context loads the STAC documents and
 * its raster source adapters inspect the rasters. Features stay cached while a viewer holds them.
 */
export function createFeatureSource(context: ViewerContext = defaultViewerContext) {
const remembered = new Map<string, { feature: DataFeature; inspection?: Promise<InspectedCSV>; raster?: Promise<NetCDFSource>; client?: NetCDFClient; controller: AbortController }>();
const pendingFeatures = new Map<string, Promise<DataFeature>>();
// Viewers sharing this source retain the features they show; a feature's clients are disposed when its last holder lets go.
const holders = new Map<string, number>();

function rememberFeature(feature: DataFeature) {
  if (remembered.has(feature.href)) return;
  remembered.set(feature.href, { feature, controller: new AbortController() });
}

/** Keeps `href` (and its inspection and raster clients) alive until a matching `forgetFeature`. */
function retainFeature(href: string) {
  holders.set(href, (holders.get(href) ?? 0) + 1);
}

/** Releases one hold on `href`; the last release, or a release without holds, aborts its loads and disposes its clients. */
function forgetFeature(href: string) {
  const held = holders.get(href) ?? 0;
  if (held > 1) { holders.set(href, held - 1); return; }
  holders.delete(href);
  for (const key of [...pendingFeatures.keys()]) if (key.startsWith(`${href}\n`)) pendingFeatures.delete(key);
  remembered.get(href)?.controller.abort();
  remembered.get(href)?.client?.dispose();
  remembered.delete(href);
}

function inspectFeatureNetCDF(feature: DataFeature, resolveHref: (href: string) => string, report: (rewrite: MetadataRewrite) => void) {
  rememberFeature(feature);
  const entry = remembered.get(feature.href)!;
  entry.client ??= createNetCDFClient();
  entry.raster ??= (feature instanceof CollectionRasterFeature
    ? inspectCollectionRasters(feature, resolveHref, entry.client, report, entry.controller.signal, context.sourceAdapters)
    : inspectNetCDFFeature(feature, resolveHref, entry.client, report, context.sourceAdapters)).catch(error => { entry.raster = undefined; throw error; });
  return entry.raster;
}

async function loadViewerFeature(href: string, collectionHref?: string, signal?: AbortSignal): Promise<DataFeature> {
  signal?.throwIfAborted();
  const existing = remembered.get(href);
  if (existing) return existing.feature;
  const key = `${href}\n${collectionHref ?? ''}`;
  let pending = pendingFeatures.get(key);
  if (!pending) {
    pending = (async () => {
      const component = await buildDataFrom(href, { context: context.data });
      let feature = asViewerFeature(component, context.sourceAdapters);
      if (!feature) throw new Error('Select a STAC Item or a Collection with CSV, GeoTIFF, NetCDF or Zarr data assets to open the data viewer.');
      const links = feature.stac.raw.links;
      const parentLink = Array.isArray(links) ? links.find(link => link && link.rel === 'collection' && typeof link.href === 'string') : undefined;
      const parent = collectionHref ?? parentLink?.href;
      if (parent) {
        const collection = await loadCollection(new URL(parent, feature.href).href, context.data);
        if (collection) feature = new DataFeature(feature.stac, collection.effectiveProperties);
      }
      // A feature forgotten while loading is not resurrected; callers still holding it remember it when inspecting.
      if (pendingFeatures.get(key) === pending) rememberFeature(feature);
      return feature;
    })().finally(() => { if (pendingFeatures.get(key) === pending) pendingFeatures.delete(key); });
    pendingFeatures.set(key, pending);
  }
  const feature = await pending;
  signal?.throwIfAborted();
  return feature;
}

function inspectFeatureCSV(feature: DataFeature, resolveHref: HrefResolver = href => href): Promise<InspectedCSV> {
  rememberFeature(feature);
  const entry = remembered.get(feature.href)!;
  if (entry.inspection) return entry.inspection;
  entry.inspection = (async (): Promise<InspectedCSV> => {
    const asset = csvAssets(feature)[0];
    if (!asset) throw new Error(unsupportedDataMessage(feature));
    const documents = new Map<string, Promise<CSVDocument>>();
    const loadDocument: InspectedCSV['loadDocument'] = (href, options) => {
      let pending = documents.get(href);
      if (!pending) {
        pending = readCSVDocument(href, { ...options, signal: entry.controller.signal }).catch(error => { documents.delete(href); throw error; });
        documents.set(href, pending);
      }
      return pending;
    };
    const warnings: string[] = [];
    const document = await loadDocument(resolveHref(asset.href, message => { if (!warnings.includes(message)) warnings.push(message); }), { signal: entry.controller.signal });
    const advertised = listFeatureVariables(feature);
    const declaredTime = readTemporalMetadata(assetMetadata(feature, asset.key));
    for (const other of csvAssets(feature).slice(1)) {
      const temporal = readTemporalMetadata(assetMetadata(feature, other.key));
      if (!declaredTime && !temporal) continue;
      const { origin: firstOrigin, ...firstMetadata } = declaredTime ?? {};
      const { origin: otherOrigin, ...otherMetadata } = temporal ?? {};
      const samePhase = firstOrigin === otherOrigin || (firstOrigin !== undefined && otherOrigin !== undefined && declaredTime?.step
        && Number.isInteger(sampleIndex({ origin: firstOrigin, step: declaredTime.step, timezoneOffsetMinutes: declaredTime.timezoneOffsetMinutes }, otherOrigin)));
      if (!samePhase || JSON.stringify(firstMetadata) !== JSON.stringify(otherMetadata)) throw new Error(`CSV assets ${asset.key} and ${other.key} declare different temporal semantics; select separate series or harmonize their metadata before combining them`);
    }
    const startColumn = declaredTime?.column ?? document.header.find(name => name === 'TIMESTAMP_START')
      ?? advertised.find(variable => variable.metadata?.['obs:role'] === 'time' && document.header.includes(variable.name))?.name
      ?? document.header.find(name => /^(time|timestamp|datetime|date|year)$/i.test(name)) ?? document.header[0]!;
    const endColumn = document.header.includes('TIMESTAMP_END') ? 'TIMESTAMP_END' : undefined;
    const first = document.rows.find(row => row[document.header.indexOf(startColumn)]?.trim());
    const stamp = first?.[document.header.indexOf(startColumn)]?.trim() ?? '';
    const timeColumn = /^(time|timestamp|datetime|date|year)$/i.test(startColumn) || advertised.some(variable => variable.name === startColumn && variable.metadata?.['obs:role'] === 'time');
    const annual = timeColumn && /^\d{4}$/.test(stamp) && document.rows.every(row => !row[document.header.indexOf(startColumn)]?.trim() || /^\d{4}$/.test(row[document.header.indexOf(startColumn)]!.trim()));
    const timestampFormat = declaredTime?.timestampFormat ?? (annual ? 'yyyy' : /^\d{12}$/.test(stamp) ? 'yyyyMMddHHmm' : 'iso8601');
    const dimensions = assetMetadata(feature, asset.key)['cube:dimensions'];
    const temporal = dimensions && typeof dimensions === 'object' ? Object.values(dimensions).find(value => value?.type === 'temporal') : undefined;
    if (annual && temporal?.step != null && !/^P[1-9]\d*Y$/.test(temporal.step)) throw new Error('Year-only CSV labels conflict with the declared temporal step. Review the STAC metadata.');
    const calendarStep = declaredTime?.step ?? (annual && !declaredTime?.irregular ? 'P1Y' : undefined);
    const timezoneOffsetMinutes = declaredTime?.timezoneOffsetMinutes;
    const timezoneDescription = timezoneOffsetMinutes === undefined || timezoneOffsetMinutes === 0 ? 'UTC'
      : `UTC${timezoneOffsetMinutes < 0 ? '-' : '+'}${String(Math.floor(Math.abs(timezoneOffsetMinutes) / 60)).padStart(2, '0')}:${String(Math.abs(timezoneOffsetMinutes) % 60).padStart(2, '0')}`;
    const warnTimezone = () => {
      const warning = 'CSV timestamps have no timezone; UTC is assumed. Confirm the source timezone before interpreting results.';
      if (!warnings.includes(warning)) warnings.push(warning);
    };
    const parseSample = (value: string) => parseCSVTimestamp(value, { startColumn, timestampFormat, periodMilliseconds: 0, calendarStep, origin: declaredTime?.origin, timezoneOffsetMinutes }, warnTimezone);
    const duration = typeof temporal?.step === 'string' ? /^PT(?:(\d+(?:\.\d+)?)H)?(?:(\d+(?:\.\d+)?)M)?(?:(\d+(?:\.\d+)?)S)?$/.exec(temporal.step) : null;
    let periodMilliseconds = duration ? (Number(duration[1] ?? 0) * 3600 + Number(duration[2] ?? 0) * 60 + Number(duration[3] ?? 0)) * 1000 : 0;
    if (!declaredTime?.irregular && !calendarStep && !periodMilliseconds && temporal?.step == null && !endColumn && timeColumn && timestampFormat === 'iso8601') {
      const dates = document.rows.map(row => row[document.header.indexOf(startColumn)]?.trim() ?? '');
      const times = dates.map(date => /^\d{4}-\d{2}-\d{2}$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN);
      if (times.length > 1 && times.every((time, index) => Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === dates[index]
        && (index === 0 || time - times[index - 1]! === 86400000))) {
        periodMilliseconds = 86400000;
        warnings.push(`Emergency sampling fix for this viewer session: Daily CSV sampling inferred from consecutive calendar dates in ${asset.key}. Dates are interpreted at midnight ${timezoneDescription} with a one-day sampling interval and plotted in UTC; every date in this inspected asset was checked. Empty measurement cells remain missing values. This is a temporary viewer assumption; source STAC and measurement units have NOT been changed.`);
      }
    }
    if (!declaredTime?.irregular && !calendarStep && !periodMilliseconds && endColumn && first) {
      periodMilliseconds = parseSample(first[document.header.indexOf(endColumn)]!) - parseSample(stamp);
      if (periodMilliseconds > 0) warnings.push('Sampling period is taken from the first timestamp interval; every loaded row is checked against it. Verify the sampling settings.');
    }
    if (!declaredTime?.irregular && !calendarStep && (!Number.isSafeInteger(periodMilliseconds) || periodMilliseconds <= 0)) {
      periodMilliseconds = 0;
      warnings.push('Sampling period is not defined. Enter the period before loading data.');
    }
    if (timezoneOffsetMinutes === undefined && !annual && (timestampFormat === 'yyyyMMddHHmm' || !/(?:Z|[+-]\d{2}:\d{2})$/.test(stamp))) warnTimezone();
    let interval: InspectedCSV['interval'];
    if (annual && !declaredTime?.step && !declaredTime?.irregular) {
      const years = document.rows.map(row => row[document.header.indexOf(startColumn)]!.trim()).filter(Boolean).map(Number);
      const firstYear = years.reduce((minimum, year) => Math.min(minimum, year), Infinity);
      const lastYear = years.reduce((maximum, year) => Math.max(maximum, year), -Infinity);
      const start = parseSample(String(firstYear).padStart(4, '0'));
      interval = { start, end: csvSampleTime(start, lastYear - firstYear + 1, { startColumn, timestampFormat, periodMilliseconds: 0, calendarStep, timezoneOffsetMinutes }) };
      warnings.push(`Emergency sampling fix for this viewer session: Annual CSV sampling inferred from year-only labels in ${asset.key}. Years use the declared origin or January 1 ${timezoneDescription} using calendar step P1Y, not fixed 365-day intervals, and are plotted in UTC. This asset's displayed coverage is ${firstYear}-${lastYear}, read from the CSV. These are temporary viewer assumptions. Source STAC and measurement units have NOT been changed.`);
    }
    if (advertised.some(variable => !document.header.includes(variable.name))) warnings.push('CSV headers differ from the catalog metadata. Actual column names are shown; no aliases or quality-code meanings have been inferred.');
    const boundsColumns = new Set([...(declaredTime?.boundsColumns ?? []), ...advertised.flatMap(variable => readVariableTemporalMetadata(variable.metadata ?? {}, 'time', declaredTime).boundsColumns ?? [])]);
    const variables = document.header.filter(name => name !== startColumn && name !== endColumn && !boundsColumns.has(name)).map(name => {
      const metadata = advertised.find(variable => variable.name === name);
      return metadata ?? { name };
    });
    return { key: asset.key, document, loadDocument, variables, sampling: { startColumn, endColumn, timestampFormat, periodMilliseconds, calendarStep,
      origin: declaredTime?.origin, timezoneOffsetMinutes, irregular: declaredTime?.irregular, toleranceMilliseconds: declaredTime?.toleranceMilliseconds,
      integration: declaredTime?.integration, boundsColumns: declaredTime?.boundsColumns }, interval, warnings };
  })().catch(error => { if (remembered.get(feature.href) === entry) entry.inspection = undefined; throw error; });
  return entry.inspection;
}

return { context, rememberFeature, retainFeature, forgetFeature, loadViewerFeature, inspectFeatureCSV, inspectFeatureNetCDF };
}

export type FeatureSource = ReturnType<typeof createFeatureSource>;

export function assetMetadata(feature: DataFeature, key: string) {
  const templates = feature.effectiveProperties.item_assets as Record<string, Record<string, unknown>> | undefined;
  const asset = feature.dataAssets.find(candidate => candidate.key === key);
  return { ...feature.effectiveProperties, ...templates?.[key], ...asset?.ownProperties };
}

export function csvAssets(feature: DataFeature) {
  return feature.dataAssets.filter(asset => /^text\/csv(?:;|$)/i.test(String(assetMetadata(feature, asset.key).type ?? '')))
    .sort((left, right) => String(assetMetadata(feature, left.key).start_datetime).localeCompare(String(assetMetadata(feature, right.key).start_datetime)));
}

/**
 * Why the viewer cannot open an Item: it names the Item's data assets (which may be of any kind, e.g. spreadsheets or
 * documents) and the formats the viewer reads, rather than implying the Item has no data.
 */
export function unsupportedDataMessage(feature: DataFeature): string {
  const assets = feature.dataAssets.map(asset => {
    const type = assetMetadata(feature, asset.key).type;
    return typeof type === 'string' && type ? `${asset.key} (${type})` : asset.key;
  });
  return assets.length
    ? `The Data viewer cannot open this Item's data assets: ${assets.join(', ')}. It reads CSV tables and GeoTIFF, NetCDF and Zarr rasters.`
    : 'This Item has no data assets. The Data viewer reads CSV tables and GeoTIFF, NetCDF and Zarr rasters.';
}

/** True when the Item has a CSV table or a GeoTIFF, NetCDF or Zarr raster asset the viewer can open. */
export function hasViewerAssets(feature: DataFeature, adapters: readonly RasterSourceAdapter[] = []): boolean {
  return hasRasterAssets(feature, adapters) || csvAssets(feature).length > 0;
}

export function hasRasterAssets(feature: DataFeature, adapters: readonly RasterSourceAdapter[] = []): boolean {
  return feature instanceof CollectionRasterFeature || rasterAssets(feature, adapters).length > 0;
}
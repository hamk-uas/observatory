import { computed, onScopeDispose, reactive, watch, type Ref } from 'vue';
import { unzipSync, strFromU8 } from 'fflate';
import { DataItemNode, resolveS3Href } from '@observatory/data';
import { s3Endpoint } from './local-catalog';

export interface ObservationSiteDefinition {
  id: string;
  label: string;
  href: string;
}

export interface ObservationSite extends ObservationSiteDefinition {
  coordinates: readonly [number, number];
}

export interface ObservationPoint {
  date: string;
  value: number;
}

/** A site can later publish several entries here (for example CO2, CH4, and meteorology). */
export interface ObservationVariableSeries {
  id: string;
  label: string;
  unit: string;
  points: readonly ObservationPoint[];
}

export interface ObservationSeriesState {
  status: 'idle' | 'loading' | 'ready' | 'error';
  error: string;
  sourceHref?: string;
  series: readonly ObservationVariableSeries[];
}

export const observationSiteDefinitions: readonly ObservationSiteDefinition[] = [
  {
    id: 'pallas',
    label: 'Pallas',
    href: 'https://lake.fmi.fi/hiket-stac/in-situ-observations/fmi/fmi-icos-stac/icos_kbkn3WqGL9QDSidxT6ZFtKel/icos_kbkn3WqGL9QDSidxT6ZFtKel.json',
  },
  {
    id: 'hyytiala',
    label: 'Hyytiälä',
    href: 'https://lake.fmi.fi/hiket-stac/in-situ-observations/uh/inar-data-stac/smear-data/Hyytiala_2_flux/Hyytiala_2_flux.json',
  },
  {
    id: 'varrio',
    label: 'Värriö',
    href: 'https://lake.fmi.fi/hiket-stac/in-situ-observations/uh/inar-data-stac/smear-data/Varrio_1_flux/Varrio_1_flux.json',
  },
];

const featureNodes = new Map(observationSiteDefinitions.map(site => [site.id,
  new DataItemNode({ rel: 'item', href: site.href, title: site.label }),
]));
const siteCache = new Map<string, Promise<ObservationSite>>();
const seriesCache = new Map<string, Promise<readonly ObservationVariableSeries[]>>();

function pointCoordinates(feature: Awaited<ReturnType<DataItemNode['get']>>): readonly [number, number] {
  const geometry = feature.stac.raw.geometry;
  if (!geometry || typeof geometry !== 'object' || !Array.isArray(Reflect.get(geometry, 'coordinates'))) {
    throw new Error(`${feature.id} does not provide a Point geometry`);
  }
  const coordinates = Reflect.get(geometry, 'coordinates');
  if (Reflect.get(geometry, 'type') !== 'Point' || typeof coordinates[0] !== 'number' || typeof coordinates[1] !== 'number') {
    throw new Error(`${feature.id} does not provide a usable Point geometry`);
  }
  return [coordinates[0], coordinates[1]];
}

export function loadObservationSite(definition: ObservationSiteDefinition): Promise<ObservationSite> {
  let site = siteCache.get(definition.id);
  if (!site) {
    const node = featureNodes.get(definition.id);
    if (!node) throw new Error(`Unknown observation site ${definition.id}`);
    site = node.get().then(feature => ({ ...definition, coordinates: pointCoordinates(feature) }));
    site.catch(() => siteCache.delete(definition.id));
    siteCache.set(definition.id, site);
  }
  return site;
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '"') {
      if (quoted && text[index + 1] === '"') { field += char; index += 1; }
      else quoted = !quoted;
    } else if (!quoted && (char === ',' || char === ';')) {
      row.push(field); field = '';
    } else if (!quoted && (char === '\n' || char === '\r')) {
      if (char === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field); field = '';
      if (row.some(value => value.trim())) rows.push(row);
      row = [];
    } else field += char;
  }
  row.push(field);
  if (row.some(value => value.trim())) rows.push(row);
  return rows;
}

function headerIndex(header: readonly string[], names: readonly string[]): number {
  return header.findIndex(value => {
    const normalized = value.trim().toLowerCase().replaceAll(/[^a-z0-9]/g, '');
    return names.some(name => normalized === name || normalized.startsWith(name));
  });
}

/** Aggregates rows after loading so monthly files can be combined without a second fetch. */
export function dailyMeanCO2(csvTexts: readonly string[]): readonly ObservationPoint[] {
  const totals = new Map<string, { sum: number; count: number }>();
  for (const text of csvTexts) {
    const [header, ...rows] = parseCsv(text);
    if (!header) continue;
    const timestamp = headerIndex(header, ['timestamp', 'datetime', 'time', 'date']);
    const co2 = headerIndex(header, ['co2', 'co2dry', 'co2ppm']);
    if (timestamp < 0 || co2 < 0) continue;
    for (const row of rows) {
      const rawDate = row[timestamp]?.trim() ?? '';
      const date = /^\d{8}/.test(rawDate)
        ? `${rawDate.slice(0, 4)}-${rawDate.slice(4, 6)}-${rawDate.slice(6, 8)}`
        : rawDate.slice(0, 10);
      const value = Number(row[co2]?.trim().replace(',', '.'));
      if (!date || !Number.isFinite(value) || value <= -9990) continue;
      const total = totals.get(date) ?? { sum: 0, count: 0 };
      total.sum += value;
      total.count += 1;
      totals.set(date, total);
    }
  }
  return [...totals.entries()].sort(([left], [right]) => left.localeCompare(right)).map(([date, total]) => ({ date, value: total.sum / total.count }));
}

async function fetchText(href: string): Promise<string> {
  // INAR's current STAC documents encode Finnish characters twice; repair only that
  // published mojibake before the shared S3 resolver turns the path into HTTPS.
  const repairedHref = /%C3%83%C2/i.test(href)
    ? new TextDecoder().decode(Uint8Array.from(decodeURIComponent(href), char => char.charCodeAt(0)))
    : href;
  const response = await fetch(resolveS3Href(repairedHref, s3Endpoint));
  if (!response.ok) throw new Error(`Failed to load observation data: ${response.status} ${response.statusText}`);
  return response.text();
}

export function csvTextsFromArchive(data: Uint8Array): readonly string[] {
  if (data[0] !== 0x50 || data[1] !== 0x4b) throw new Error('ICOS data download did not return a ZIP archive; accept the ICOS data licence and retry');
  const files = unzipSync(data);
  return Object.entries(files).flatMap(([name, content]) => {
    if (name.toLowerCase().endsWith('.csv')) return [strFromU8(content)];
    // ICOS packages the data ZIP inside an outer release ZIP; retain recursion for future releases.
    return name.toLowerCase().endsWith('.zip') ? csvTextsFromArchive(content) : [];
  });
}

async function loadCsvTexts(site: ObservationSiteDefinition): Promise<readonly string[]> {
  const node = featureNodes.get(site.id);
  if (!node) throw new Error(`Unknown observation site ${site.id}`);
  const feature = await node.get();
  const assets = Object.entries(feature.stac.assets).filter(([, asset]) => asset.type === 'text/csv').sort(([left], [right]) => left.localeCompare(right));
  if (assets.length) return Promise.all(assets.map(([, asset]) => fetchText(asset.href)));

  const archive = Object.values(feature.stac.assets).find(asset => asset.type === 'application/zip');
  if (!archive) throw new Error(`${site.label} has no CSV or ZIP data asset`);
  const response = await fetch(archive.href);
  if (!response.ok) throw new Error(`Failed to load ICOS archive: ${response.status} ${response.statusText}`);
  const csvTexts = csvTextsFromArchive(new Uint8Array(await response.arrayBuffer()));
  if (!csvTexts.length) throw new Error('ICOS archive does not contain a CSV file');
  return csvTexts;
}

export function loadObservationSeries(site: ObservationSiteDefinition): Promise<readonly ObservationVariableSeries[]> {
  let series = seriesCache.get(site.id);
  if (!series) {
    series = loadCsvTexts(site).then(csvTexts => [{ id: 'co2', label: 'CO2', unit: 'ppm', points: dailyMeanCO2(csvTexts) }]);
    series.catch(() => seriesCache.delete(site.id));
    seriesCache.set(site.id, series);
  }
  return series;
}

export function observationDataHref(site: ObservationSiteDefinition): string | undefined {
  return site.id === 'pallas'
    ? 'https://data.icos-cp.eu/licence_accept?ids=%5B%22kbkn3WqGL9QDSidxT6ZFtKel%22%5D&fileName=ICOS_ATC_L2_L2-2025.1_PAL_12.0_CTS_CO2.zip'
    : undefined;
}

export function useObservationSites(active: Ref<boolean>) {
  const state = reactive<{ status: 'idle' | 'loading' | 'ready' | 'error'; error: string; sites: readonly ObservationSite[] }>({ status: 'idle', error: '', sites: [] });
  let started = false;
  watch(active, enabled => {
    if (!enabled || started) return;
    started = true;
    state.status = 'loading';
    Promise.all(observationSiteDefinitions.map(loadObservationSite)).then(sites => {
      state.sites = sites; state.status = 'ready';
    }, error => { state.error = error instanceof Error ? error.message : String(error); state.status = 'error'; });
  }, { immediate: true });
  return { state };
}

export function useObservationSeries(selected: Ref<ObservationSite | null>) {
  const state = reactive<ObservationSeriesState>({ status: 'idle', error: '', series: [] });
  let generation = 0;
  function run(site: ObservationSite | null) {
    const current = ++generation;
    state.series = [];
    if (!site) { state.status = 'idle'; return; }
    state.status = 'loading'; state.error = ''; state.sourceHref = observationDataHref(site);
    void loadObservationSeries(site).then(series => {
      if (current === generation) { state.series = series; state.status = 'ready'; }
    }, error => {
      if (current === generation) { state.error = error instanceof Error ? error.message : String(error); state.status = 'error'; }
    });
  }
  watch(selected, run, { immediate: true });
  onScopeDispose(() => { generation += 1; });
  return { state, selectedSeries: computed(() => state.series[0] ?? null), retry: () => {
    const site = selected.value;
    if (site) seriesCache.delete(site.id);
    run(site);
  } };
}
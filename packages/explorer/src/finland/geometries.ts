import type { BuiltinGeometry } from '@observatory/map-viewer/viewer/geometry';
import '@observatory/map-viewer/catalog/spatial';
import { locale, type Locale } from '../i18n';
import boundaries from './boundaries-2025/metadata.json';

const finlandAdministrativeTitle = { en: 'Finland (administrative area, 2025)', fi: 'Suomi (hallinnollinen alue, 2025)', sv: 'Finland (administrativt område, 2025)' };
const regionsTitle = { en: 'Finland regions (2025)', fi: 'Suomen maakunnat (2025)', sv: 'Finlands landskap (2025)' };
const regionLabel = { en: 'Region', fi: 'Maakunta', sv: 'Landskap' };
export function boundaryName(boundary: typeof boundaries.boundaries[number], language: Locale): string {
  return { en: boundary.nameEn, fi: boundary.nameFi, sv: boundary.nameSv }[language];
}
export const finlandRegionOptions = [
  { value: 'FI', key: 'finland', title: { en: 'Finland', fi: 'Suomi', sv: 'Finland' }[locale], definition: 'builtin(finland_administrative)' },
  ...boundaries.boundaries.filter(boundary => boundary.kind === 'region')
    .map(boundary => ({ value: boundary.code, key: `region-${boundary.code}`, title: boundaryName(boundary, locale),
      definition: `builtin(finland_regions,${boundary.code})` }))
    .sort((a, b) => a.title.localeCompare(b.title, locale)),
];
/** Finland without Åland, for data whose national totals cover mainland Finland only (PREBAS NBE, Random Forest OCO-2 MIP). */
export const finlandMainland = { definition: 'builtin(finland_mainland)', title: { en: 'Mainland Finland', fi: 'Manner-Suomi', sv: 'Fastlandsfinland' }[locale] };
const alandCode = '21';
const mainlandTitle = { en: 'Mainland Finland (administrative area without Åland, 2025)', fi: 'Manner-Suomi (hallinnollinen alue ilman Ahvenanmaata, 2025)', sv: 'Fastlandsfinland (administrativt område utan Åland, 2025)' };
const metadata = {
  title: boundaries.title, date: boundaries.date, crs: boundaries.crs, license: boundaries.license, attribution: boundaries.attribution,
  use_constraints: boundaries.description,
  english_names_source: boundaries.englishNamesSource,
  providers: [{ name: 'National Land Survey of Finland', roles: ['producer', 'licensor'], url: boundaries.source }],
  links: [{ rel: 'license', href: boundaries.licenseUrl, title: 'Creative Commons Attribution 4.0 International' },
    { rel: 'cite-as', href: boundaries.source, title: boundaries.title }],
};

async function loadBoundary(boundary: typeof boundaries.boundaries[number]) {
  const response = await fetch(new URL(`./boundaries-2025/${boundary.file.split('/').pop()}`, import.meta.url).href);
  if (!response.ok) throw new Error(`HTTP ${response.status} loading ${boundary.nameFi} (${boundaries.date})`);
  if (!response.body) throw new Error(`Empty response loading ${boundary.nameFi}`);
  const payload = new Uint8Array(await response.arrayBuffer());
  // Some static hosts send Content-Encoding: gzip and Fetch has already decoded the file.
  const compressed = payload[0] === 0x1f && payload[1] === 0x8b;
  const [bytes, { default: WKB }, { default: GeoJSON }] = await Promise.all([
    compressed ? new Response(new Response(payload).body!.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : payload.buffer,
    import('ol/format/WKB'), import('ol/format/GeoJSON'),
  ]);
  const format = new WKB();
  if (format.readProjection(bytes)?.getCode() !== boundaries.crs) throw new Error(`Unexpected boundary CRS: ${boundary.id}`);
  const geometry = format.readGeometry(bytes, { dataProjection: boundaries.crs, featureProjection: 'EPSG:4326' });
  if (!['Polygon', 'MultiPolygon'].includes(geometry.getType()) || !geometry.getExtent().every(Number.isFinite)) {
    throw new Error(`Invalid boundary geometry: ${boundary.id}`);
  }
  return { type: 'Feature', properties: { ...boundary.properties,
    'name:en': boundary.nameEn, 'name:fi': boundary.nameFi, 'name:sv': boundary.nameSv },
    geometry: new GeoJSON().writeGeometryObject(geometry, { rightHanded: true }) };
}

/**
 * Finland's administrative area, its regions (one selectable at a time) and mainland Finland, for a viewer context's
 * `geometries` (`createViewerContext({ geometries: finlandGeometries })`); layers name them as `builtin(<name>)`.
 */
export const finlandGeometries: Readonly<Record<string, BuiltinGeometry>> = Object.freeze({
  finland_administrative: {
    title: finlandAdministrativeTitle[locale],
    href: boundaries.source, metadata,
    load() {
      const country = boundaries.boundaries.find(boundary => boundary.kind === 'country');
      if (!country) throw new Error('Missing Finland boundary in the 2025 manifest');
      return loadBoundary(country);
    },
  },
  finland_regions: {
    title: regionsTitle[locale],
    href: boundaries.source, metadata,
    selector: {
      label: regionLabel[locale],
      options: finlandRegionOptions.slice(1).map(({ value, title }) => ({ value, title })),
    },
    load(code) {
      const region = boundaries.boundaries.find(boundary => boundary.kind === 'region' && boundary.code === code);
      if (!region) throw new Error(`Unknown Finland region: ${code}`);
      return loadBoundary(region);
    },
  },
  finland_mainland: {
    title: mainlandTitle[locale],
    href: boundaries.source, metadata,
    async load() {
      const country = boundaries.boundaries.find(boundary => boundary.kind === 'country');
      const aland = boundaries.boundaries.find(boundary => boundary.kind === 'region' && boundary.code === alandCode);
      if (!country || !aland) throw new Error('Missing Finland or Åland boundary in the 2025 manifest');
      // Both boundaries include water and Finland is a single polygon, so Åland is removed by polygon difference.
      const [countryFeature, alandFeature, { default: clipping }] = await Promise.all([loadBoundary(country), loadBoundary(aland), import('polygon-clipping')]);
      type Rings = Parameters<typeof clipping.difference>[0];
      const mainland = clipping.difference(countryFeature.geometry.coordinates as Rings, alandFeature.geometry.coordinates as Rings);
      if (!mainland.length) throw new Error('Could not separate Åland from the Finland boundary');
      return { ...countryFeature, properties: { ...countryFeature.properties,
        'name:en': 'Mainland Finland', 'name:fi': 'Manner-Suomi', 'name:sv': 'Fastlandsfinland' },
        geometry: { type: 'MultiPolygon', coordinates: mainland } };
    },
  },
});

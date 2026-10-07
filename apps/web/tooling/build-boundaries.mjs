import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { open } from 'shapefile';
import GeoJSON from 'ol/format/GeoJSON.js';
import WKB from 'ol/format/WKB.js';

const input = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../temp', import.meta.url)));
const output = fileURLToPath(new URL('../public/data/boundaries-2025', import.meta.url));
const manifestPath = new URL('../src/viewer/boundaries-2025.json', import.meta.url);
const geojson = new GeoJSON();
const wkb = new WKB({ hex: false, ewkb: true, srid: 3067 });
const sources = [];
const boundaries = [];
const assets = [];
const englishNames = {
  FI: 'Finland', '01': 'Uusimaa', '02': 'Southwest Finland', '04': 'Satakunta', '05': 'Kanta-Häme', '06': 'Pirkanmaa',
  '07': 'Päijät-Häme', '08': 'Kymenlaakso', '09': 'South Karelia', '10': 'South Savo', '11': 'North Savo',
  '12': 'North Karelia', '13': 'Central Finland', '14': 'South Ostrobothnia', '15': 'Ostrobothnia',
  '16': 'Central Ostrobothnia', '17': 'North Ostrobothnia', '18': 'Kainuu', '19': 'Lapland', '21': 'Åland',
};
for (const [stem, kind, expected] of [
  ['SuomenMaakuntajako_2025_10k', 'region', 19],
  ['SuomenValtakunta_2025_10k', 'country', 1],
]) {
  const hashes = {};
  for (const extension of ['shp', 'shx', 'dbf', 'prj']) {
    const bytes = await readFile(resolve(input, `${stem}.${extension}`));
    hashes[extension] = createHash('sha256').update(bytes).digest('hex');
    if (extension === 'prj' && !/AUTHORITY\["EPSG",\s*3067\]/.test(bytes.toString())) throw new Error(`${stem}: expected EPSG:3067`);
  }
  sources.push({ name: stem, sha256: hashes });
  const source = await open(resolve(input, `${stem}.shp`), resolve(input, `${stem}.dbf`), { encoding: 'windows-1252' });
  let count = 0;
  for (let item = await source.read(); !item.done; item = await source.read()) {
    const { properties, geometry } = item.value;
    if (!geometry || !['Polygon', 'MultiPolygon'].includes(geometry.type)) throw new Error(`${stem}: expected polygon geometry`);
    if (typeof properties.NATCODE !== 'string' || !/^(?:\d{2}|FI)$/.test(properties.NATCODE)
      || !properties.NAMEFIN || !properties.NAMESWE) throw new Error(`${stem}: missing or invalid region code/names`);
    const id = `${kind}-${properties.NATCODE}`;
    const nameEn = englishNames[properties.NATCODE];
    if (!nameEn) throw new Error(`${id}: missing English name`);
    if (boundaries.some(boundary => boundary.id === id)) throw new Error(`Duplicate boundary: ${id}`);
    const shape = geojson.readGeometry(geometry);
    const binary = wkb.writeGeometry(shape);
    if (!(binary instanceof ArrayBuffer)) throw new Error('Expected binary WKB output');
    const restored = wkb.readGeometry(binary);
    if (JSON.stringify(geojson.writeGeometryObject(restored)) !== JSON.stringify(geometry)) throw new Error(`${id}: WKB round trip changed coordinates or rings`);
    const bytes = gzipSync(new Uint8Array(binary), { level: 9 });
    const file = `${id}.wkb.gz`;
    const positions = shape.getFlatCoordinates();
    if (!positions.every(Number.isFinite)) throw new Error(`${id}: invalid coordinates`);
    boundaries.push({
      id, kind, code: properties.NATCODE, nameEn, nameFi: properties.NAMEFIN, nameSv: properties.NAMESWE, properties,
      file: `data/boundaries-2025/${file}`, extent: shape.getExtent(), vertices: positions.length / 2,
      bytes: bytes.length, wkbBytes: binary.byteLength, sha256: createHash('sha256').update(bytes).digest('hex'),
    });
    assets.push({ file, bytes });
    count++;
  }
  if (count !== expected) throw new Error(`${stem}: expected ${expected} features, got ${count}`);
}
boundaries.sort((a, b) => a.id.localeCompare(b.id, 'en'));
const manifest = {
  title: 'National Land Survey of Finland: Division into administrative areas (vector), 1:10 000, 2025',
  date: '2025-01-01',
  crs: 'EPSG:3067',
  encoding: 'gzip-compressed EWKB, XY float64, SRID 3067',
  license: 'CC-BY-4.0',
  attribution: 'Contains National Land Survey of Finland Division into administrative areas (vector) 1:10 000 data, 2025 edition. Distributed via Paituli. Converted to lossless compressed WKB; no coordinate rounding or simplification.',
  description: 'Administrative areas as of 1 January 2025, based on cadastral boundaries. Region boundaries omit enclaves according to the product specification. Includes water: no coastline or land/water separation.',
  source: 'https://www.maanmittauslaitos.fi/en/maps-and-spatial-data/datasets-and-interfaces/product-descriptions/division-administrative-areas-vector',
  licenseUrl: 'https://creativecommons.org/licenses/by/4.0/',
  licenseInformation: 'https://www.maanmittauslaitos.fi/en/opendata-licence-cc40',
  specification: 'tietotuoteseloste_kuntajako_2025_10k.pdf',
  englishNamesSource: 'Mainland region names from PREBAS NBEave.xlsx (region column), https://zenodo.org/records/7850309. Finland and Åland supplied by the app. Original NLS attributes are unchanged.',
  sources,
  boundaries,
};
await mkdir(output, { recursive: true });
for (const asset of assets) await writeFile(resolve(output, asset.file), asset.bytes);
await writeFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);
await writeFile(resolve(output, 'metadata.json'), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${boundaries.length} boundaries, ${assets.reduce((sum, asset) => sum + asset.bytes.length, 0)} compressed bytes.`);

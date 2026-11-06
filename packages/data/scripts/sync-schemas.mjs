// Copies the documented STAC core, extension and embedded-metadata schemas from the stac-schema-explorer submodule into
// src/schemas/ and adds Finnish and Swedish translations to STAC core (see schema-i18n.mjs).
//
//   node scripts/sync-schemas.mjs           update the copies
//   node scripts/sync-schemas.mjs --check   fail if a copy is out of date or a STAC core text has no translation
import { existsSync, globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { applyI18n, untranslated } from './schema-i18n.mjs';

const check = process.argv.includes('--check');
const source = fileURLToPath(new URL('../../../schemas/stac-schema-explorer/schemas/', import.meta.url));
const target = fileURLToPath(new URL('../src/schemas/', import.meta.url));

if (!existsSync(source)) {
  console.error('stac-schema-explorer submodule is missing. Run: git submodule update --init --recursive');
  process.exit(1);
}

/** stac-schema-explorer location (host/path) → location under src/schemas/. */
const LAYOUT = [
  ['schemas.stacspec.org/', 'stacspec/'],
  ['stac-extensions.github.io/', 'stac-extensions/'],
  ['geojson.org/schema/', 'geojson/'],
  ['proj.org/schemas/', 'proj/'],
  ['raw.githubusercontent.com/zarr-conventions/', 'zarr-conventions/'],
  // Zarr conventions published by their authors rather than the zarr-conventions organisation.
  ['raw.githubusercontent.com/R-CF/', 'zarr-conventions/R-CF/'],
  ['raw.githubusercontent.com/clbarnes/', 'zarr-conventions/clbarnes/'],
  ['hamk-uas.github.io/stac-schema-explorer/schemas/', 'embedded/'],
];

/** Format and convention schemas of embedded metadata, with their registry and STAC crosswalk; loaded lazily (src/embedded). */
const EMBEDDED = [
  ...['proj/refs/tags/v0.1', 'spatial/refs/tags/v0.1', 'multiscales/refs/tags/v0.1', 'nz/7c923cf7b5467c1a873ca93c9223bf08d60efc07', 'geo-proj/main']
    .map((name) => `raw.githubusercontent.com/zarr-conventions/${name}/schema.json`),
  ...['zarr_conventions_cs/33df41a6164e5af1761b32c6686b342bfe4beb3c', 'zarr_convention_geolocation/refs/tags/v1.0.0', 'zarr_convention_geolocation/main',
    'zarr_convention_ref/refs/tags/v2.0.0', 'zarr_convention_ref/main'].map((name) => `raw.githubusercontent.com/R-CF/${name}/schema.json`),
  'raw.githubusercontent.com/clbarnes/zarr-convention-uom/refs/tags/v1/schema.json',
  ...['zarr/v3', 'zarr/v2', 'netcdf/v0.1.0', 'tiff/v0.1.0', 'cf/v1.13', 'acdd/v1.3', 'unc/v0.1', 'unc/draft-v0.2', 'geotiff/v1.1', 'gdal/v0.1.0',
    'xarray/v0.1.0', 'eopf/v0.1.0'].map((name) => `hamk-uas.github.io/stac-schema-explorer/schemas/${name}/schema.json`),
  ...['registry.json', 'crosswalk.json'].map((name) => `hamk-uas.github.io/stac-schema-explorer/schemas/${name}`),
];

/** The vendored schemas: STAC core with its dependencies and the supported extensions (docs/stac-conventions.md). */
const SCHEMAS = [
  ...['v1.0.0', 'v1.1.0'].flatMap((version) => [
    'catalog-spec/json-schema/catalog.json',
    'collection-spec/json-schema/collection.json',
    ...['basics', 'datetime', 'instrument', 'item', 'licensing', 'provider', ...(version === 'v1.1.0' ? ['bands', 'common', 'data-values'] : [])]
      .map((name) => `item-spec/json-schema/${name}.json`),
  ].map((path) => `schemas.stacspec.org/${version}/${path}`)),
  ...['attribution/v0.1.0', 'cf/v1.0.0', 'classification/v2.0.0', 'datacube/v2.3.0', 'eo/v2.0.0', 'file/v2.1.0', 'grid/v1.1.0', 'language/v1.0.0',
    'mgrs/v1.0.0', 'processing/v1.2.0', 'product/v1.0.0', 'projection/v2.0.0', 'raster/v2.0.0', 'sat/v1.2.0', 'scientific/v1.0.0',
    'table/v1.2.0', 'table/v1.3.0', 'timestamps/v1.1.0', 'version/v1.2.0', 'view/v1.1.0', 'zarr/v1.1.0']
    .map((extension) => `stac-extensions.github.io/${extension}/schema.json`),
  'geojson.org/schema/Feature.json',
  'geojson.org/schema/Geometry.json',
  'proj.org/schemas/v0.7/projjson.schema.json',
  ...EMBEDDED,
];

const local = (path) => {
  const [from, to] = LAYOUT.find(([prefix]) => path.startsWith(prefix));
  return to + path.slice(from.length);
};
const normalize = (text) => text.replace(/^\uFEFF/, '').replaceAll('\r\n', '\n');

let outdated = 0;
const missing = new Set();
const expected = new Set();
for (const path of SCHEMAS) {
  const schema = JSON.parse(readFileSync(join(source, path), 'utf8'));
  if (path.startsWith('schemas.stacspec.org/')) {
    applyI18n(schema);
    for (const text of untranslated(schema)) missing.add(text);
  }
  // A schema without `$id` is identified by the URL it is retrieved from (its base URI in JSON Schema); the lazy loaders
  // (generate-schemas.mjs) are keyed by `$id`.
  if (path.endsWith('/schema.json') && schema.$id === undefined) Object.assign(schema, { $id: `https://${path}` });
  const content = `${JSON.stringify(schema, null, 2)}\n`;
  const file = join(target, local(path));
  expected.add(local(path));
  if (existsSync(file) && normalize(readFileSync(file, 'utf8')) === content) continue;
  outdated += 1;
  if (check) console.log(`out of date: ${local(path)}`);
  else {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
}
for (const path of globSync('**/*.json', { cwd: target }).map((p) => p.replaceAll('\\', '/'))) {
  if (path.startsWith('observatory/') || expected.has(path)) continue;
  outdated += 1;
  if (check) console.log(`not vendored any more: ${path}`);
  else rmSync(join(target, path));
}

console.log(check ? `Schema copies out of date: ${outdated}` : `Updated schema copies: ${outdated}`);
if (missing.size > 0) {
  console.log(`STAC core texts without a Finnish and Swedish translation (add them to scripts/schema-i18n.mjs):\n  ${[...missing].join('\n  ')}`);
}
if (check && (outdated > 0 || missing.size > 0)) process.exitCode = 1;

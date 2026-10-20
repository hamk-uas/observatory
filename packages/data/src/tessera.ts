/**
 * The built-in TESSERA catalog: the TESSERA geospatial foundation-model embeddings published as Zarr v3 stores on Source
 * Cooperative (https://source.coop/tessera/tessera), described as STAC on the fly. Each store version becomes a Collection
 * and each of its groups an Item: one per UTM zone (`utm01`–`utm60`, annual 10 m embeddings) plus the `global_rgb`
 * multiscales preview. Versions and zones are listed from the public bucket, so new ones appear without code changes.
 *
 * @module
 */
import { DataCatalog, DataChildNode, DataCollection, DataFeature, DataItemNode, type DataComponent } from './data.js';
import { buildSTACFromJSON, STACCatalog, STACCollection, STACFeature } from './stac.js';
import { defaultDataContext, type DataContext } from './context.js';
import { resolveS3Href } from './asset-href.js';
import { fetchResource } from './utils.js';

/** Bucket and key prefix of the TESSERA Zarr stores. */
export const tesseraStores = { bucket: 'us-west-2.opendata.source.coop', prefix: 'tessera/tessera/zarr/' } as const;

const datacube = 'https://stac-extensions.github.io/datacube/v2.3.0/schema.json';
const projection = 'https://stac-extensions.github.io/projection/v2.0.0/schema.json';
const zarrType = 'application/vnd.zarr; version=3';
const homepage = 'https://source.coop/tessera/tessera';
const description = 'TESSERA is a pixel-wise foundation model for Earth observation by the University of Cambridge: every 10 m pixel has one 128-dimensional embedding per year, learned from Sentinel-1 and Sentinel-2 time series. The int8 embeddings are dequantized by multiplying them with the per-pixel `scales`. This catalog is constructed by the viewer from the public Zarr stores on [Source Cooperative](https://source.coop/tessera/tessera); see the [GeoTessera documentation](https://geotessera.readthedocs.io) for the method and terms of use.';

const s3Uri = (path: string) => `s3://${tesseraStores.bucket}/${tesseraStores.prefix}${path}`;
const httpsHref = (path: string) => resolveS3Href(s3Uri(path));
const urn = (...parts: string[]) => `urn:observatory:builtin:tessera${parts.map(part => `:${encodeURIComponent(part)}`).join('')}`;

/** Lists the sub-prefixes ("directories") below `path` in the public bucket with S3 ListObjectsV2. */
async function listPrefixes(path: string): Promise<string[]> {
  const bucketHref = resolveS3Href(`s3://${tesseraStores.bucket}/x`).replace(/\/x$/, '');
  const names: string[] = [];
  let token: string | undefined;
  for (let page = 0; page < 20; page++) {
    const query = new URLSearchParams({ 'list-type': '2', delimiter: '/', prefix: `${tesseraStores.prefix}${path}` });
    if (token) query.set('continuation-token', token);
    const response = await fetchResource(`${bucketHref}?${query}`);
    if (!response.ok) throw new Error(`Failed to list TESSERA stores at ${response.url}: ${response.status} ${response.statusText}`);
    const text = await response.text();
    for (const match of text.matchAll(/<CommonPrefixes>\s*<Prefix>([^<]*)<\/Prefix>/g)) {
      const name = match[1]!.slice(tesseraStores.prefix.length + path.length).replace(/\/$/, '');
      if (name) names.push(decodeXml(name));
    }
    token = /<IsTruncated>true<\/IsTruncated>/.test(text) ? /<NextContinuationToken>([^<]*)<\/NextContinuationToken>/.exec(text)?.[1] : undefined;
    if (!token) break;
    token = decodeXml(token);
  }
  return names;
}

function decodeXml(text: string): string {
  return text.replace(/&(lt|gt|quot|apos|amp);/g, (_, name: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[name]!);
}

async function component<T>(raw: Record<string, unknown>, href: string, type: abstract new (...args: never[]) => T, context: DataContext): Promise<T> {
  const stac = await buildSTACFromJSON(raw, href, { context });
  if (!(stac instanceof type)) throw new Error(`Constructed TESSERA document ${href} is not a ${type.name}`);
  return stac;
}

/** Approximate latitude of a UTM northing on the central meridian (WGS 84 meridian arc), for footprints only. */
const latitude = (northing: number) => Math.max(-90, Math.min(90, northing / 111134.86));

async function zoneItem(version: string, zone: string): Promise<Record<string, unknown>> {
  const { openZarrStore, readZarrGrid } = await import('./zarr.js');
  const store = await openZarrStore(httpsHref(`${version}/${zone}`));
  const grid = readZarrGrid(store.attributes);
  if (!grid?.crs) throw new Error(`TESSERA ${version}/${zone} lacks spatial:/proj: grid metadata`);
  const listed = new Set(await listPrefixes(`${version}/${zone}/`));
  const names = ['embeddings', 'embeddings_d16', 'embeddings_d4', 'scales', 's2_obs_count', 's1_asc_obs_count', 's1_desc_obs_count'].filter(name => listed.has(name));
  const arrays = await Promise.all(names.map(async name => ({ name, array: await store.array(name) })));
  const time = await store.array('time');
  const years = Array.from((await time.getChunk([0])).data as ArrayLike<number | bigint>, Number);
  const dimensions: Record<string, unknown> = {
    time: { type: 'temporal', extent: [`${years[0]}-01-01T00:00:00Z`, `${years.at(-1)}-01-01T00:00:00Z`], step: 'P1Y',
      values: years.map(year => `${year}-01-01T00:00:00Z`), description: 'Calendar year of the embedding' },
  };
  const [a, , c, , e, f] = grid.transform;
  const [height, width] = grid.shape;
  const epsg = Number(/^EPSG:(\d+)$/.exec(grid.crs)?.[1]);
  const xs = [c, c + a * width].sort((left, right) => left - right);
  const ys = [f, f + e * height].sort((left, right) => left - right);
  dimensions[grid.dimensions[1]] = { type: 'spatial', axis: 'x', extent: xs, step: a, reference_system: epsg };
  dimensions[grid.dimensions[0]] = { type: 'spatial', axis: 'y', extent: ys, step: e, reference_system: epsg };
  const variables: Record<string, unknown> = {};
  for (const { name, array } of arrays) {
    const dims = array.dimensionNames;
    if (!dims || dims.length !== array.shape.length) continue;
    dims.forEach((dim, axis) => {
      if (!dim || dimensions[dim]) return;
      dimensions[dim] = { type: 'embedding', extent: [0, array.shape[axis]! - 1], step: 1, description: 'Embedding dimension (channel)' };
    });
    variables[name] = { type: 'data', dimensions: dims,
      description: name === 'scales' ? 'Per-pixel dequantization scale of the int8 embeddings'
        : name.startsWith('embeddings') ? `Quantized ${array.shape[1]}-dimensional embeddings (int8; multiply by scales)`
        : `Number of ${name.startsWith('s2') ? 'Sentinel-2' : 'Sentinel-1'} observations`,
      ...(name === 'scales' || name.startsWith('embeddings') ? {} : { unit: '1' }) };
  }
  const zoneNumber = Number(/^utm(\d{2})$/.exec(zone)?.[1]);
  const west = Number.isFinite(zoneNumber) ? zoneNumber * 6 - 186 : -180, east = Number.isFinite(zoneNumber) ? zoneNumber * 6 - 180 : 180;
  const south = latitude(ys[0]!), north = latitude(ys[1]!);
  return {
    type: 'Feature', stac_version: '1.1.0', stac_extensions: [datacube, projection], id: zone,
    bbox: [west, south, east, north],
    geometry: { type: 'Polygon', coordinates: [[[west, south], [east, south], [east, north], [west, north], [west, south]]] },
    properties: {
      title: `TESSERA ${version} – UTM zone ${zone.replace(/^utm0?/, '')}`, datetime: null,
      start_datetime: `${years[0]}-01-01T00:00:00Z`, end_datetime: `${years.at(-1)}-12-31T23:59:59Z`,
      'proj:code': grid.crs, gsd: Math.abs(a), 'cube:dimensions': dimensions, 'cube:variables': variables,
    },
    links: [{ rel: 'about', href: homepage, type: 'text/html', title: 'TESSERA on Source Cooperative' }],
    assets: {
      data: { href: s3Uri(`${version}/${zone}`), type: zarrType, roles: ['data'], title: 'Zarr group', 'zarr:node_type': 'group' },
      metadata: { href: httpsHref(`${version}/${zone}/zarr.json`), type: 'application/json', roles: ['metadata'], title: 'Zarr group metadata' },
    },
  };
}

async function globalItem(version: string): Promise<Record<string, unknown>> {
  return {
    type: 'Feature', stac_version: '1.1.0', stac_extensions: [datacube, projection], id: 'global_rgb',
    bbox: [-180, -90, 180, 90],
    geometry: { type: 'Polygon', coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]] },
    properties: {
      title: `TESSERA ${version} – global RGB preview`, datetime: null, start_datetime: '2017-01-01T00:00:00Z', end_datetime: '2025-12-31T23:59:59Z', 'proj:code': 'EPSG:4326',
      'cube:dimensions': {
        lon: { type: 'spatial', axis: 'x', extent: [-180, 180], reference_system: 4326 },
        lat: { type: 'spatial', axis: 'y', extent: [-90, 90], reference_system: 4326 },
        band: { type: 'embedding', extent: [0, 3], step: 1, description: 'Red, green, blue and alpha samples' },
      },
      'cube:variables': { rgb: { type: 'data', dimensions: ['lat', 'lon', 'band'], description: 'False-colour RGBA preview of three embedding dimensions (multiscales pyramid)', unit: '1' } },
    },
    links: [{ rel: 'about', href: homepage, type: 'text/html', title: 'TESSERA on Source Cooperative' }],
    assets: { data: { href: s3Uri(`${version}/global_rgb`), type: zarrType, roles: ['data'], title: 'Zarr multiscales group', 'zarr:node_type': 'group' } },
  };
}

async function versionCollection(version: string, context: DataContext): Promise<DataCollection> {
  const href = urn(version);
  const groups = await listPrefixes(`${version}/`);
  const raw = {
    type: 'Collection', stac_version: '1.1.0', id: version, title: `TESSERA ${version}`, description,
    license: 'other',
    extent: { spatial: { bbox: [[-180, -90, 180, 90]] }, temporal: { interval: [['2017-01-01T00:00:00Z', null]] } },
    links: [
      { rel: 'about', href: homepage, type: 'text/html', title: 'TESSERA on Source Cooperative' },
      { rel: 'describedby', href: httpsHref(`${version}/zarr.json`), type: 'application/json', title: 'Zarr store metadata (several MB)' },
    ],
  };
  const collection = new DataCollection(await component(raw, href, STACCollection, context));
  for (const group of groups.filter(name => /^utm\d{2}$/.test(name) || name === 'global_rgb').sort((left, right) => (left === 'global_rgb' ? -1 : right === 'global_rgb' ? 1 : left.localeCompare(right)))) {
    const itemHref = urn(version, group);
    const title = group === 'global_rgb' ? `Global RGB preview` : `UTM zone ${group.replace(/^utm0?/, '')}`;
    collection.addItemNode(new DataItemNode({ rel: 'item', href: itemHref, title }, itemHref, collection.properties, {
      context,
      feature: async () => new DataFeature(await component(group === 'global_rgb' ? await globalItem(version) : await zoneItem(version, group), itemHref, STACFeature, context), collection.properties),
    }));
  }
  return collection;
}

/** Builds the TESSERA catalog, listing the published store versions; versions and their items load lazily with `context`. */
export async function createTesseraCatalog(context: DataContext = defaultDataContext): Promise<DataComponent> {
  const versions = await listPrefixes('');
  const href = urn();
  const catalog = new DataCatalog(await component({
    type: 'Catalog', stac_version: '1.1.0', id: 'tessera', title: 'TESSERA embeddings', description,
    links: [{ rel: 'about', href: homepage, type: 'text/html', title: 'TESSERA on Source Cooperative' }],
  }, href, STACCatalog, context));
  for (const version of versions) catalog.addChildNode(DataChildNode.create(urn(version), { title: `TESSERA ${version}`, context, load: () => versionCollection(version, context) }));
  return catalog;
}

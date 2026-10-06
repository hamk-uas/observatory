import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import WKB from 'ol/format/WKB';
import GeoJSON from 'ol/format/GeoJSON';
import SimpleGeometry from 'ol/geom/SimpleGeometry';
import { geometrySource, listBuiltinLayers, loadGeometry } from '@observatory/map-viewer/viewer/geometry';
import { rightsFields } from '@observatory/map-viewer/viewer/layer-info.ts';
import { registerBuiltinGeometries } from '../src/viewer/builtin-geometries';
import boundaries from '../src/viewer/boundaries-2025.json';

afterEach(() => vi.unstubAllGlobals());
const bytes = (file: string) => readFile(resolve('public', ...file.split('/')));

it('ships 19 regions and one country as lossless projected WKB with checksums, source attributes and metadata', async () => {
  expect(boundaries.boundaries.filter(boundary => boundary.kind === 'region')).toHaveLength(19);
  expect(boundaries.boundaries.filter(boundary => boundary.kind === 'country')).toHaveLength(1);
  expect(JSON.parse(await readFile(resolve('public', 'data', 'boundaries-2025', 'metadata.json'), 'utf8'))).toEqual(boundaries);
  const format = new WKB();
  let total = 0;
  for (const boundary of boundaries.boundaries) {
    const compressed = await bytes(boundary.file);
    total += compressed.length;
    expect(compressed.length).toBe(boundary.bytes);
    expect(createHash('sha256').update(compressed).digest('hex')).toBe(boundary.sha256);
    const binary = gunzipSync(compressed);
    expect(binary.length).toBe(boundary.wkbBytes);
    expect(format.readProjection(binary)?.getCode()).toBe('EPSG:3067');
    const geometry = format.readGeometry(binary);
    expect(geometry.getExtent()).toEqual(boundary.extent);
    expect(['Polygon', 'MultiPolygon']).toContain(geometry.getType());
    if (!(geometry instanceof SimpleGeometry)) throw new Error('Expected a simple polygon geometry');
    expect(geometry.getFlatCoordinates().length / 2).toBe(boundary.vertices);
    expect(boundary.properties.NATCODE).toBe(boundary.code);
    expect(boundary.properties.NAMEFIN).toBe(boundary.nameFi);
    expect(boundary.properties.NAMESWE).toBe(boundary.nameSv);
    const geographic = format.readGeometry(binary, { dataProjection: 'EPSG:3067', featureProjection: 'EPSG:4326' });
    const [west, south, east, north] = geographic.getExtent();
    expect(west).toBeGreaterThan(18); expect(east).toBeLessThan(32);
    expect(south).toBeGreaterThan(58); expect(north).toBeLessThan(71);
  }
  expect(total).toBeLessThan(3_100_000);
  expect(boundaries.boundaries.find(boundary => boundary.code === 'FI')!.bytes).toBeLessThan(240_000);
});

it('loads only selected assets, reprojects correctly, retains Unicode names and exposes source rights', async () => {
  const fetcher = vi.fn(async (href: string) => new Response(Uint8Array.from(await bytes(href.replace(/^\//, '')))));
  vi.stubGlobal('fetch', fetcher);
  registerBuiltinGeometries();
  const regions = listBuiltinLayers().find(option => option.name === 'finland_regions')!;
  expect(regions.selector?.label).toBe('Region');
  expect(regions.selector?.options).toHaveLength(19);
  expect(regions.selector?.options).toContainEqual({ value: '21', title: 'Ahvenanmaa' });
  const [country, uusimaa, again, aland] = await Promise.all([
    loadGeometry('builtin(finland_administrative)'), loadGeometry('builtin(finland_regions,01)'),
    loadGeometry('builtin(finland_regions,01)'), loadGeometry('builtin(finland_regions,21)'),
  ]);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls.map(([href]) => href).sort()).toEqual([
    '/data/boundaries-2025/country-FI.wkb.gz', '/data/boundaries-2025/region-01.wkb.gz', '/data/boundaries-2025/region-21.wkb.gz',
  ]);
  expect(uusimaa.features).toBe(again.features);
  expect(uusimaa.title).toBe('Uusimaa');
  expect(aland.features[0]!.properties?.NAMESWE).toBe('Åland');
  const read = (value: typeof country) => new GeoJSON().readGeometry(value.features[0]!.geometry);
  expect(read(country).intersectsCoordinate([24.938, 60.169])).toBe(true);
  expect(read(country).intersectsCoordinate([19.938, 60.097])).toBe(true);
  expect(read(country).intersectsCoordinate([18.06, 59.33])).toBe(false);
  expect(read(uusimaa).intersectsCoordinate([24.938, 60.169])).toBe(true);
  expect(read(uusimaa).intersectsCoordinate([22.267, 60.452])).toBe(false);
  expect(read(aland).intersectsCoordinate([19.938, 60.097])).toBe(true);
  for (const definition of ['builtin(finland_administrative)', 'builtin(finland_regions,01)']) {
    const source = geometrySource(definition)!;
    expect(source.href).toBe(boundaries.source);
    expect(rightsFields(source.metadata!)).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'license', text: 'CC-BY-4.0' }),
      expect.objectContaining({ key: 'attribution', text: expect.stringContaining('National Land Survey of Finland') }),
      expect.objectContaining({ key: 'use_constraints', text: expect.stringContaining('Includes water') }),
    ]));
  }
});

it('reports invalid selections and failed or corrupt assets, allowing a failed selection to retry', async () => {
  registerBuiltinGeometries();
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('missing', { status: 404 }))
    .mockResolvedValueOnce(new Response('not gzip'))
    .mockImplementation(async () => new Response(Uint8Array.from(await bytes('data/boundaries-2025/region-01.wkb.gz'))));
  vi.stubGlobal('fetch', fetcher);
  await expect(loadGeometry('builtin(finland_regions,99)')).rejects.toThrow('Invalid selection');
  await expect(loadGeometry('builtin(finland_regions)')).rejects.toThrow('Invalid selection');
  expect(fetcher).not.toHaveBeenCalled();
  await expect(loadGeometry('builtin(finland_regions,01)')).rejects.toThrow('HTTP 404');
  await expect(loadGeometry('builtin(finland_regions,01)')).rejects.toThrow();
  await expect(loadGeometry('builtin(finland_regions,01)')).resolves.toMatchObject({ title: 'Uusimaa' });
});

it('accepts WKB already decompressed by Fetch on hosts that send Content-Encoding: gzip', async () => {
  registerBuiltinGeometries();
  const decoded = Uint8Array.from(gunzipSync(await bytes('data/boundaries-2025/country-FI.wkb.gz')));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(decoded, { headers: { 'Content-Encoding': 'gzip' } })));
  await expect(loadGeometry('builtin(finland_administrative)')).resolves.toMatchObject({
    features: [{ properties: { NATCODE: 'FI' } }],
  });
});

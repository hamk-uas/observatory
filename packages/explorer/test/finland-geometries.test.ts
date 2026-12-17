import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { resolve } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import WKB from 'ol/format/WKB';
import GeoJSON from 'ol/format/GeoJSON';
import SimpleGeometry from 'ol/geom/SimpleGeometry';
import { exportGeometryGeoJSON, GeometryLibrary } from '@observatory/map-viewer/viewer/geometry';
import { signedArea2 } from '@observatory/map-viewer/viewer/polygon-normalize';
import { rightsFields } from '@observatory/map-viewer/viewer/layer-info.ts';
import { boundaryName, finlandGeometries } from '../src/finland/geometries';
import boundaries from '../src/finland/boundaries-2025/metadata.json';

afterEach(() => vi.unstubAllGlobals());
// The package bundles the boundary files next to their manifest; apps resolve them as assets relative to the module.
const bytes = (file: string) => readFile(resolve('src', 'finland', 'boundaries-2025', file.split('/').pop()!));

it('localizes all boundaries using PREBAS English region names while preserving Finnish and Swedish', () => {
  expect(Object.fromEntries(boundaries.boundaries.map(boundary => [boundary.code, boundaryName(boundary, 'en')]))).toEqual({
    FI: 'Finland', '01': 'Uusimaa', '02': 'Southwest Finland', '04': 'Satakunta', '05': 'Kanta-Häme', '06': 'Pirkanmaa',
    '07': 'Päijät-Häme', '08': 'Kymenlaakso', '09': 'South Karelia', '10': 'South Savo', '11': 'North Savo',
    '12': 'North Karelia', '13': 'Central Finland', '14': 'South Ostrobothnia', '15': 'Ostrobothnia',
    '16': 'Central Ostrobothnia', '17': 'North Ostrobothnia', '18': 'Kainuu', '19': 'Lapland', '21': 'Åland',
  });
  for (const boundary of boundaries.boundaries) {
    expect(boundaryName(boundary, 'fi')).toBe(boundary.properties.NAMEFIN);
    expect(boundaryName(boundary, 'sv')).toBe(boundary.properties.NAMESWE);
  }
});

it('ships 19 regions and one country as lossless projected WKB with checksums, source attributes and metadata', async () => {
  expect(boundaries.boundaries.filter(boundary => boundary.kind === 'region')).toHaveLength(19);
  expect(boundaries.boundaries.filter(boundary => boundary.kind === 'country')).toHaveLength(1);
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
  const fetcher = vi.fn(async (href: string) => new Response(Uint8Array.from(await bytes(href))));
  vi.stubGlobal('fetch', fetcher);
  const library = new GeometryLibrary(finlandGeometries);
  const regions = library.list().find(option => option.name === 'finland_regions')!;
  expect(regions.selector?.label).toBe('Region');
  expect(regions.selector?.options).toHaveLength(19);
  expect(regions.selector?.options).toContainEqual({ value: '21', title: 'Åland' });
  expect(regions.selector?.options).toContainEqual({ value: '02', title: 'Southwest Finland' });
  expect(regions.selector?.options).toContainEqual({ value: '19', title: 'Lapland' });
  const [country, uusimaa, again, aland] = await Promise.all([
    library.load('builtin(finland_administrative)'), library.load('builtin(finland_regions,01)'),
    library.load('builtin(finland_regions,01)'), library.load('builtin(finland_regions,21)'),
  ]);
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(fetcher.mock.calls.map(([href]) => href.slice(href.indexOf('/boundaries-2025/'))).sort()).toEqual([
    '/boundaries-2025/country-FI.wkb.gz', '/boundaries-2025/region-01.wkb.gz', '/boundaries-2025/region-21.wkb.gz',
  ]);
  expect(uusimaa.features).toBe(again.features);
  expect(uusimaa.title).toBe('Uusimaa');
  expect(aland.features[0]!.properties?.NAMESWE).toBe('Åland');
  expect(aland.features[0]!.properties).toMatchObject({
    'name:en': 'Åland', 'name:fi': 'Ahvenanmaa', 'name:sv': 'Åland',
    NAMEFIN: 'Ahvenanmaa', NAMESWE: 'Åland',
  });
  const read = (value: typeof country) => new GeoJSON().readGeometry(value.features[0]!.geometry);
  expect(read(country).intersectsCoordinate([24.938, 60.169])).toBe(true);
  expect(read(country).intersectsCoordinate([19.938, 60.097])).toBe(true);
  expect(read(country).intersectsCoordinate([18.06, 59.33])).toBe(false);
  expect(read(uusimaa).intersectsCoordinate([24.938, 60.169])).toBe(true);
  expect(read(uusimaa).intersectsCoordinate([22.267, 60.452])).toBe(false);
  expect(read(aland).intersectsCoordinate([19.938, 60.097])).toBe(true);
  for (const definition of ['builtin(finland_administrative)', 'builtin(finland_regions,01)']) {
    const source = library.source(definition)!;
    expect(source.href).toBe(boundaries.source);
    expect(source.metadata?.english_names_source).toBe(boundaries.englishNamesSource);
    expect(rightsFields(source.metadata!)).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'license', text: 'CC-BY-4.0' }),
      expect.objectContaining({ key: 'attribution', text: expect.stringContaining('National Land Survey of Finland') }),
      expect.objectContaining({ key: 'use_constraints', text: expect.stringContaining('Includes water') }),
    ]));
  }
});

it('derives mainland Finland by removing Åland from the national boundary, keeping Turku and Helsinki', async () => {
  vi.stubGlobal('fetch', vi.fn(async (href: string) => new Response(Uint8Array.from(await bytes(href.replace(/^\//, ''))))));
  const library = new GeometryLibrary(finlandGeometries);
  const [country, mainland] = await Promise.all([library.load('builtin(finland_administrative)'), library.load('builtin(finland_mainland)')]);
  const read = (value: typeof country) => new GeoJSON().readGeometry(value.features[0]!.geometry);
  expect(mainland.title).toBe('Mainland Finland (administrative area without Åland, 2025)');
  expect(mainland.features[0]!.properties).toMatchObject({ 'name:en': 'Mainland Finland', 'name:fi': 'Manner-Suomi', 'name:sv': 'Fastlandsfinland' });
  for (const place of [[24.938, 60.169], [22.267, 60.452], [25.47, 65.01], [27.73, 68.66]]) expect(read(mainland).intersectsCoordinate(place)).toBe(true);
  // Mariehamn and Eckerö are in Åland: part of Finland, not of mainland Finland.
  for (const place of [[19.938, 60.097], [19.6, 60.22]]) {
    expect(read(country).intersectsCoordinate(place)).toBe(true);
    expect(read(mainland).intersectsCoordinate(place)).toBe(false);
  }
  expect(read(mainland).getExtent()[0]).toBeGreaterThan(20);
  for (const loaded of [country, mainland]) {
    const exported = exportGeometryGeoJSON(loaded);
    expect(exported.type).toBe('Feature');
    const geom = exported.geometry as { type: string; coordinates: unknown };
    const polys = geom.type === 'Polygon'
      ? [geom.coordinates as [number, number][][]]
      : (geom.coordinates as [number, number][][][]);
    for (const rings of polys) {
      expect(signedArea2(rings[0]!.slice(0, -1))).toBeGreaterThan(0);
      for (const hole of rings.slice(1)) {
        expect(signedArea2(hole.slice(0, -1))).toBeLessThan(0);
      }
    }
  }
});

it('reports invalid selections and failed or corrupt assets, allowing a failed selection to retry', async () => {
  const library = new GeometryLibrary(finlandGeometries);
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('missing', { status: 404 }))
    .mockResolvedValueOnce(new Response('not gzip'))
    .mockImplementation(async () => new Response(Uint8Array.from(await bytes('data/boundaries-2025/region-01.wkb.gz'))));
  vi.stubGlobal('fetch', fetcher);
  await expect(library.load('builtin(finland_regions,99)')).rejects.toThrow('Invalid selection');
  await expect(library.load('builtin(finland_regions)')).rejects.toThrow('Invalid selection');
  expect(fetcher).not.toHaveBeenCalled();
  await expect(library.load('builtin(finland_regions,01)')).rejects.toThrow('HTTP 404');
  await expect(library.load('builtin(finland_regions,01)')).rejects.toThrow();
  await expect(library.load('builtin(finland_regions,01)')).resolves.toMatchObject({ title: 'Uusimaa' });
});

it('accepts WKB already decompressed by Fetch on hosts that send Content-Encoding: gzip', async () => {
  const library = new GeometryLibrary(finlandGeometries);
  const decoded = Uint8Array.from(gunzipSync(await bytes('data/boundaries-2025/country-FI.wkb.gz')));
  vi.stubGlobal('fetch', vi.fn(async () => new Response(decoded, { headers: { 'Content-Encoding': 'gzip' } })));
  await expect(library.load('builtin(finland_administrative)')).resolves.toMatchObject({
    features: [{ properties: { NATCODE: 'FI' } }],
  });
});

import { afterEach, expect, it, vi } from 'vitest';
import { buildDataFrom } from '@observatory/data';
import { createFeaturePathResolver } from '../src/viewer/resolve-feature-path';
import { createFeatureSource } from '@observatory/map-viewer/viewer/feature-source';
import { featureViewerQuery, nextViewerAlias, parseLayerQuery, serializeLayerQuery } from '../src/viewer/layer-query';

afterEach(() => vi.unstubAllGlobals());

it('persists only non-default chart modes by layer alias without changing graph definitions', () => {
  const query = { a: 'catalog.item', b: 'a.flux', c: 'a.temperature', d: 'mean(b)', columns: 'b,d' };
  const parsed = parseLayerQuery(query);
  expect(parsed.columnLayers).toEqual(['b', 'd']);
  expect(serializeLayerQuery(parsed)).toEqual(query);
  const defaults = { a: query.a, b: query.b, c: query.c, d: query.d };
  expect(parseLayerQuery(defaults).layers).toEqual(parsed.layers);
  expect(serializeLayerQuery({ ...parsed, columnLayers: [] })).toEqual(defaults);
  expect(parseLayerQuery(defaults)).not.toHaveProperty('columnLayers');
  expect(parseLayerQuery({ ...query, columns: 'b,b' }).columnLayers).toEqual(['b']);
  for (const columns of ['', 'a', 'z', 'b,', ['b'], null]) expect(() => parseLayerQuery({ ...query, columns })).toThrow(/columns/);
  expect(() => serializeLayerQuery({ ...parsed, columnLayers: ['z'] })).toThrow(/columns/);
});

it.each(['mean', 'weighted-sum', 'weighted-mean'])('round-trips %s computations and rejects invalid reduction inputs', kind => {
  const query = { a: 'catalog.item', b: 'a.flux', c: `${kind}(b).Spatial%20result`, d: 'convert(c,mol,2,kg)' };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers[1]).toEqual({ id: 'c', name: 'Spatial result', compute: { kind, input: 'b' } });
  expect(serializeLayerQuery(parsed)).toEqual(query);
  for (const changes of [{ c: `${kind}(b,b)` }, { c: `${kind}()` }, { e: 'sum(c)' }, { e: 'multiply(b,c)' }, { e: 'mask(b,c)' }]) {
    expect(() => parseLayerQuery({ ...query, ...changes })).toThrow();
  }
});

it('persists region codes, Unicode display names and masks without confusing selection codes with aliases', () => {
  const query = { a: 'catalog.item', b: 'a.flux', c: 'builtin(finland_regions,21).%C3%85land', d: 'mask(b,c)', hidden: 'b,c', noOutline: 'c' };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers[1]).toMatchObject({ geometry: 'builtin(finland_regions,21)', name: 'Åland', hidden: true });
  expect(serializeLayerQuery(parsed)).toEqual(query);
  for (const value of ['builtin(finland_regions,)', 'builtin(finland_regions,01,02)', 'builtin(finland_regions,a/b)']) {
    expect(() => parseLayerQuery({ c: value })).toThrow('Invalid geometry definition');
  }
});

it('round-trips inline WGS84 custom rect, polygon, multipolygon, and geojson URL definitions with holes and masks', () => {
  const query = {
    a: 'catalog.item',
    b: 'a.flux',
    c: 'polygon(-10.5,60.25,25.5,60.25,25.5,68.75,-10.5,68.75;0,62,10,62,10,66,0,66).Arctic%20box',
    d: 'multipolygon(20,60,25,60,25,65|26,60,30,60,30,65).Two%20parts',
    e: 'geojson(https%3A%2F%2Fexample.org%2Farea.geojson).Remote%20GeoJSON',
    f: 'rect(20,60,30,65).My%20rect',
    g: 'mask(b,c)',
    h: 'mask(b,e)',
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers[1]).toEqual({
    id: 'c',
    geometry: 'polygon(-10.5,60.25,25.5,60.25,25.5,68.75,-10.5,68.75;0,62,10,62,10,66,0,66)',
    name: 'Arctic box',
  });
  expect(parsed.layers[2]).toEqual({
    id: 'd',
    geometry: 'multipolygon(20,60,25,60,25,65|26,60,30,60,30,65)',
    name: 'Two parts',
  });
  expect(parsed.layers[3]).toEqual({
    id: 'e',
    geometry: 'geojson(https%3A%2F%2Fexample.org%2Farea.geojson)',
    name: 'Remote GeoJSON',
  });
  expect(parsed.layers[4]).toEqual({
    id: 'f',
    geometry: 'rect(20,60,30,65)',
    name: 'My rect',
  });
  expect(serializeLayerQuery(parsed)).toEqual(query);
  for (const value of ['rect()', 'rect(30,60,20,65)', 'polygon()', 'polygon(20,60,30,60)', 'polygon(200,60,30,60,30,65)', 'multipolygon()', 'geojson()', 'geojson(file%3A%2F%2F%2Fa.geojson)']) {
    expect(() => parseLayerQuery({ c: value })).toThrow('Invalid geometry definition');
  }
});
it('round-trips visibility and per-computation unit overrides, rejecting stale or invalid aliases', () => {
  const query = { a: 'catalog.item', b: 'a.flux', c: 'builtin(finland_administrative)', d: 'mask(b,c)', e: 'sum(d)',
    hidden: 'b,c,e', listed: 'b,c,d,e', noOutline: 'b,c,d,e', noLabels: 'b,c,d,e', noFit: 'b,d', units: JSON.stringify({ d: 'mol(CO2) / m2 / s', e: 'kg' }) };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers.filter(layer => layer.hidden).map(layer => layer.id)).toEqual(['b', 'c', 'e']);
  expect(parsed.layers.filter(layer => layer.keepListed).map(layer => layer.id)).toEqual(['b', 'c', 'd', 'e']);
  expect(parsed.layers.filter(layer => layer.hideFootprint).map(layer => layer.id)).toEqual(['b', 'c', 'd', 'e']);
  expect(parsed.layers.filter(layer => layer.hideLabel).map(layer => layer.id)).toEqual(['b', 'c', 'd', 'e']);
  expect(parsed.layers.filter(layer => layer.skipFit).map(layer => layer.id)).toEqual(['b', 'd']);
  expect(parsed.layers.find(layer => layer.id === 'd')).toMatchObject({ unit: 'mol(CO2) / m2 / s' });
  expect(serializeLayerQuery(parsed)).toEqual(query);
  expect(parseLayerQuery({ a: 'catalog.item', b: 'a.flux' }).layers[0]).not.toHaveProperty('hidden');
  for (const noOutline of ['a', 'z', ['b'], '']) expect(() => parseLayerQuery({ ...query, noOutline })).toThrow();
  for (const noLabels of ['a', 'z', ['b'], '']) expect(() => parseLayerQuery({ ...query, noLabels })).toThrow();
  for (const noFit of ['a', 'z', ['b'], '']) expect(() => parseLayerQuery({ ...query, noFit })).toThrow();
  for (const changes of [{ hidden: 'a' }, { hidden: 'z' }, { hidden: ['b'] }, { listed: 'a' }, { listed: 'z' }, { listed: ['b'] }, { listed: '' }, { units: '{"b":"kg"}' }, { units: '{"d":"mol /"}' }, { units: '[]' }]) {
    expect(() => parseLayerQuery({ ...query, ...changes })).toThrow();
  }
});
it('round-trips saved color scales as alias:value lists, rejecting unknown aliases and non-finite values', () => {
  const query = { a: 'catalog.item', b: 'a.flux', c: 'builtin(finland_administrative)', d: 'mask(b,c)', colorMin: 'b:-3.5', colorMax: 'b:12000,d:0.00001' };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers.find(layer => layer.id === 'b')).toMatchObject({ colorMinimum: -3.5, colorMaximum: 12000 });
  expect(parsed.layers.find(layer => layer.id === 'd')).toMatchObject({ colorMaximum: 0.00001 });
  expect(parsed.layers.find(layer => layer.id === 'd')).not.toHaveProperty('colorMinimum');
  expect(serializeLayerQuery(parsed)).toEqual({ ...query, colorMax: 'b:12000,d:0.00001' });
  expect(parseLayerQuery(serializeLayerQuery(parsed)).layers).toEqual(parsed.layers);
  for (const colorMax of ['z:1', 'b:', ':1', 'b:abc', 'b:Infinity', 'b', '']) expect(() => parseLayerQuery({ ...query, colorMax })).toThrow();
});
it('round-trips computation DAGs, names and forward references in URL order', () => {
  const query = { a: 'catalog.item', f: 'sum(e).Finland%20total', e: 'multiply(d,b)', d: 'mask(b,c)', b: 'a.flux', c: 'builtin(finland_administrative)' };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers[0]).toEqual({ id: 'f', name: 'Finland total', compute: { kind: 'sum', input: 'e' } });
  expect(serializeLayerQuery(parsed)).toEqual(query);
  for (const invalid of [
    { a: 'sum(b)' }, { a: 'sum(a)' }, { a: 'multiply(b)' }, { a: 'sum(b,c)' },
    { a: 'builtin(finland_administrative)', b: 'sum(a)' },
    { a: 'catalog.item', b: 'a.flux', c: 'sum(b)', d: 'multiply(b,c)' },
  ]) expect(() => parseLayerQuery(invalid)).toThrow();
});

it('resolves IDs through links instead of filenames, retaining inherited properties', async () => {
  const documents: Record<string, unknown> = {
    'root.json': { stac_version: '1.1.0', type: 'Catalog', id: 'not-in-path', description: 'Root', links: [{ rel: 'child', href: 'different-file.json' }] },
    'different-file.json': { stac_version: '1.1.0', type: 'Collection', id: 'observations', description: 'Stations', license: 'proprietary',
      extent: { spatial: { bbox: [[24, 61, 24, 61]] }, temporal: { interval: [[null, null]] } },
      'table:columns': [{ name: 'NEE', unit: 'mol' }], links: [{ rel: 'item', href: 'item-file.json' }] },
    'item-file.json': { stac_version: '1.1.0', type: 'Feature', id: 'station', properties: { datetime: '2020-01-01T00:00:00Z' },
      geometry: { type: 'Point', coordinates: [24, 61] }, bbox: [24, 61, 24, 61], links: [], assets: {} },
  };
  const fetcher = vi.fn(async (href: string) => new Response(JSON.stringify(documents[href.split('/').at(-1)!])));
  vi.stubGlobal('fetch', fetcher);
  const resolve = createFeaturePathResolver(() => buildDataFrom('https://example.org/root.json'));
  const feature = await resolve(['observations', 'station']);
  expect(feature.href).toBe('https://example.org/item-file.json');
  expect(feature.effectiveProperties['table:columns']).toEqual([{ name: 'NEE', unit: 'mol' }]);
  await resolve(['observations', 'station']);
  expect(fetcher).toHaveBeenCalledTimes(3);
  await expect(resolve(['different-file', 'item-file'])).rejects.toThrow('Unknown catalog ID');
  await expect(resolve(['observations', 'missing'])).rejects.toThrow('Unknown catalog ID');
  await expect(resolve(['observations'])).rejects.toThrow('not a catalog');
});

it('resolves IDs of items listed only by a collection\'s STAC API items endpoint', async () => {
  const items = 'https://api.example.org/collections/tiles/items';
  const documents: Record<string, unknown> = {
    'https://example.org/root.json': { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [{ rel: 'child', href: 'https://api.example.org/collections/tiles' }] },
    'https://api.example.org/collections/tiles': { stac_version: '1.1.0', type: 'Collection', id: 'tiles', description: 'Tiles', license: 'proprietary',
      extent: { spatial: { bbox: [[19, 59, 32, 70]] }, temporal: { interval: [[null, null]] } }, links: [{ rel: 'items', type: 'application/geo+json', href: items }] },
    [`${items}/k2444f`]: { stac_version: '1.1.0', type: 'Feature', id: 'k2444f', properties: { datetime: '2023-01-01T00:00:00Z' }, geometry: null, links: [], assets: { tiff: { href: 'https://files.example.org/k2444f.tif', roles: ['data'] } } },
  };
  vi.stubGlobal('fetch', vi.fn(async (href: string) => documents[href] ? new Response(JSON.stringify(documents[href])) : new Response('{}', { status: 404 })));
  const resolve = createFeaturePathResolver(() => buildDataFrom('https://example.org/root.json'));
  const feature = await resolve(['tiles', 'k2444f']);
  expect(feature.dataAssets[0]!.href).toBe('https://files.example.org/k2444f.tif');
  await expect(resolve(['tiles', 'missing'])).rejects.toThrow('Unknown catalog ID');
});

it('follows a path directly by URL hints instead of loading sibling documents', async () => {
  const stub = (id: string, extra: Record<string, unknown> = {}) => ({ stac_version: '1.1.0', type: 'Catalog', id, description: id, links: [], ...extra });
  const documents: Record<string, unknown> = {
    'https://example.org/root.json': stub('root', { links: ['a', 'b', 'c'].map(name => ({ rel: 'child', href: `./${name}/catalog.json` })) }),
    'https://example.org/a/catalog.json': stub('a'),
    'https://example.org/b/catalog.json': stub('b', { links: [{ rel: 'item', href: './x.json' }, { rel: 'item', href: './y.json' }] }),
    'https://example.org/c/catalog.json': stub('c'),
    'https://example.org/b/x.json': { stac_version: '1.1.0', type: 'Feature', id: 'x', properties: { datetime: '2020-01-01T00:00:00Z' }, geometry: null, links: [], assets: {} },
    'https://example.org/b/y.json': { stac_version: '1.1.0', type: 'Feature', id: 'y', properties: { datetime: '2020-01-01T00:00:00Z' }, geometry: null, links: [], assets: {} },
  };
  const fetcher = vi.fn(async (href: string) => new Response(JSON.stringify(documents[href])));
  vi.stubGlobal('fetch', fetcher);
  const resolve = createFeaturePathResolver(() => buildDataFrom('https://example.org/root.json'));
  await resolve(['b', 'y']).catch(() => undefined);
  expect(fetcher.mock.calls.map(call => call[0])).toEqual(['https://example.org/root.json', 'https://example.org/b/catalog.json', 'https://example.org/b/y.json']);
});

it('opens Collection-level NetCDF assets through catalog paths and direct viewer loading without changing raw STAC', async () => {
  const collection = { stac_version: '1.1.0', type: 'Collection', id: 'cif-flexpart-co2', description: 'Posterior CO2', title: 'CIF-FLEXPART', license: 'CC-BY-4.0', links: [],
    extent: { spatial: { bbox: [[14, 58, 32, 73]] }, temporal: { interval: [['2019-01-01T00:00:00Z', null]] } },
    'cube:variables': [{ name: 'Optimized_CO2_flux', unit: 'gC m-2 hr-1' }],
    'cube:dimensions': { lat: { type: 'spatial', axis: 'y' }, lon: { type: 'spatial', axis: 'x' } },
    assets: { '2019': { href: '2019.nc', type: 'application/netcdf', roles: ['data'] } } };
  vi.stubGlobal('fetch', vi.fn(async (href: string) => new Response(JSON.stringify(href.endsWith('root.json')
    ? { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [{ rel: 'child', href: 'collection.json' }] } : collection))));
  const resolve = createFeaturePathResolver(() => buildDataFrom('https://example.org/root.json'));
  const source = createFeatureSource();
  for (const feature of [await resolve(['cif-flexpart-co2']), await source.loadViewerFeature('https://example.org/collection.json')]) {
    expect(feature.href).toBe('https://example.org/collection.json');
    expect(feature.dataAssets[0]!.href).toBe('https://example.org/2019.nc');
    expect(feature.effectiveProperties['cube:variables']).toEqual(collection['cube:variables']);
    expect(feature.effectiveProperties['cube:dimensions']).toEqual(collection['cube:dimensions']);
    expect(feature.stac.raw).toEqual(collection);
  }
  source.forgetFeature('https://example.org/collection.json');
});

it('reads root-relative feature paths and layers in query order', () => {
  const query = { a: 'in-situ-observations.uh.inar-data-stac.smear-data.Hyytiala_2_flux', c: 'a.CO2', b: 'a.NEE' };
  const parsed = parseLayerQuery(query);
  expect(parsed.features[0]?.path).toEqual(['in-situ-observations', 'uh', 'inar-data-stac', 'smear-data', 'Hyytiala_2_flux']);
  expect(parsed.layers.map(layer => layer.variable)).toEqual(['CO2', 'NEE']);
  expect(serializeLayerQuery(parsed)).toEqual(query);
});

it('round-trips linear-trend layers over tabular or reduced series and rejects invalid dates or raster/geometry inputs', () => {
  const query = {
    a: 'catalog.station',
    b: 'a.ch4',
    c: 'linear-trend(b).Full%20trend',
    d: 'linear-trend(b,2020-01-01,2024-12-31,residuals).Window%20trend',
    e: 'linear-trend(b,,2023-06-30)',
    f: 'linear-trend(b,2021-03-15)',
    g: 'linear-trend(b,,,input)',
    h: 'convert(c,ppbv,0%2E001,ppmv)',
    i: 'linear-trend(b,forecast=1826).Linear%20forecast',
    j: 'linear-trend(b,2020-01-01,2024-12-31,fixedObs=1%2E5,forecast=365)',
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers.find(l => l.id === 'c')).toEqual({
    id: 'c',
    name: 'Full trend',
    compute: { kind: 'linear-trend', input: 'b' },
  });
  expect(parsed.layers.find(l => l.id === 'd')).toEqual({
    id: 'd',
    name: 'Window trend',
    compute: { kind: 'linear-trend', input: 'b', startDate: '2020-01-01', endDate: '2024-12-31', obsNoise: 'residuals' },
  });
  expect(parsed.layers.find(l => l.id === 'e')?.compute).toEqual({ kind: 'linear-trend', input: 'b', endDate: '2023-06-30' });
  expect(parsed.layers.find(l => l.id === 'f')?.compute).toEqual({ kind: 'linear-trend', input: 'b', startDate: '2021-03-15' });
  expect(parsed.layers.find(l => l.id === 'g')?.compute).toEqual({ kind: 'linear-trend', input: 'b', obsNoise: 'input' });
  expect(parsed.layers.find(l => l.id === 'i')).toEqual({
    id: 'i',
    name: 'Linear forecast',
    compute: { kind: 'linear-trend', input: 'b', forecastDays: 1826 },
  });
  expect(parsed.layers.find(l => l.id === 'j')?.compute).toEqual({
    kind: 'linear-trend',
    input: 'b',
    startDate: '2020-01-01',
    endDate: '2024-12-31',
    obsNoise: 'fixed',
    fixedObsStd: 1.5,
    forecastDays: 365,
  });
  expect(serializeLayerQuery(parsed)).toEqual(query);

  for (const bad of [
    { a: 'catalog.station', b: 'a.ch4', c: 'linear-trend(b,)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'linear-trend(b,2024-01-01,2020-01-01)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'linear-trend(b,2023-02-29)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'linear-trend(b,,,auto)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'linear-trend(b,,,bogus)' },
    { a: 'builtin(finland_administrative)', b: 'linear-trend(a)' },
    { a: 'catalog.raster', b: 'a.flux', g: 'builtin(finland_administrative)', m: 'mask(b,g)', t: 'linear-trend(m)' },
  ]) {
    expect(() => parseLayerQuery(bad)).toThrow();
  }
});

it('round-trips dlm-trend layers with canonical key=value parameters and rejects invalid or duplicate options', () => {
  const query = {
    a: 'catalog.station',
    b: 'a.ch4',
    c: 'dlm-trend(b).Default%20DLM',
    d: 'dlm-trend(b,out=slope).Growth%20rate',
    e: 'dlm-trend(b,out=level%2Bseasonal,harmonics=1,ar=0,noise=residuals,period=365%2E25,forecast=1826,start=2020-01-01,end=2024-12-31).Custom%20DLM',
    f: 'convert(d,ppbv%20year%5E-1,0%2E001,ppmv%20year%5E-1)',
    g: 'dlm-trend(b,fixedObs=0%2E8,groups=per-harmonic,fixedProcess=0:0%2E00174:0%2E0951:0%2E0951:0%2E0951:0%2E0951:18%2E6,fixedAr=0%2E423).Transferred%20DLM',
    h: 'dlm-trend(b,harmonics=3,ar=2,groups=0:1:2:2:3:3:4:4:5:6,fixedProcess=0:_:0%2E05:0%2E05:_:_:_:_:_:0%2E1,fixedAr=0%2E6:-0%2E2)',
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers.find(l => l.id === 'c')).toEqual({
    id: 'c',
    name: 'Default DLM',
    compute: { kind: 'dlm-trend', input: 'b' },
  });
  expect(parsed.layers.find(l => l.id === 'd')).toEqual({
    id: 'd',
    name: 'Growth rate',
    compute: { kind: 'dlm-trend', input: 'b', component: 'slope' },
  });
  expect(parsed.layers.find(l => l.id === 'e')).toEqual({
    id: 'e',
    name: 'Custom DLM',
    compute: {
      kind: 'dlm-trend',
      input: 'b',
      component: 'level+seasonal',
      harmonics: 1,
      arOrder: 0,
      obsNoise: 'residuals',
      periodDays: 365.25,
      forecastDays: 1826,
      startDate: '2020-01-01',
      endDate: '2024-12-31',
    },
  });
  expect(parsed.layers.find(l => l.id === 'g')).toEqual({
    id: 'g',
    name: 'Transferred DLM',
    compute: {
      kind: 'dlm-trend',
      input: 'b',
      obsNoise: 'fixed',
      fixedObsStd: 0.8,
      seasonalProcessGrouping: 'per-harmonic',
      fixedProcessStd: [0, 0.00174, 0.0951, 0.0951, 0.0951, 0.0951, 18.6],
      fixedArCoefficients: 0.423,
    },
  });
  expect(parsed.layers.find(l => l.id === 'h')?.compute).toEqual({
    kind: 'dlm-trend',
    input: 'b',
    harmonics: 3,
    arOrder: 2,
    processStdGroups: [0, 1, 2, 2, 3, 3, 4, 4, 5, 6],
    fixedProcessStd: [0, null, 0.05, 0.05, null, null, null, null, null, 0.1],
    fixedArCoefficients: [0.6, -0.2],
  });
  expect(serializeLayerQuery(parsed)).toEqual(query);

  for (const bad of [
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,out=level)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,harmonics=2)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,ar=1)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,noise=auto)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,noise=fixed)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,noise=input,fixedObs=1)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,groups=tied)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,fixedProcess=0:_:_:_:_:_:_)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,ar=0,fixedAr=0.5)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,out=seasonal,harmonics=0)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,out=slope,out=slope)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,forecast=0)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,period=-10)' },
    { a: 'catalog.station', b: 'a.ch4', c: 'dlm-trend(b,unknown=1)' },
    { a: 'builtin(finland_administrative)', b: 'dlm-trend(a)' },
  ]) {
    expect(() => parseLayerQuery(bad)).toThrow();
  }
});

it('resolves a Collection COG layer directly without turning its Items into collection assets', async () => {
  const collection = { stac_version: '1.1.0', type: 'Collection', id: 'carbon_stock', description: 'Carbon stock', license: 'CC-BY-4.0',
    item_assets: { carbon_stock_tiff: { type: 'image/tiff; application=geotiff; profile=cloud-optimized', roles: ['data'] } },
    extent: { spatial: { bbox: [[19, 59, 32, 70]] }, temporal: { interval: [['2017-01-01T00:00:00Z', '2017-12-31T00:00:00Z']] } },
    links: [{ rel: 'items', href: 'https://example.org/items', type: 'application/geo+json' }] };
  const fetcher = vi.fn(async (href: string) => new Response(JSON.stringify(href.endsWith('root.json')
    ? { stac_version: '1.1.0', type: 'Catalog', id: 'root', description: 'Root', links: [{ rel: 'child', href: 'collection.json' }] } : collection)));
  vi.stubGlobal('fetch', fetcher);
  const resolve = createFeaturePathResolver(() => buildDataFrom('https://example.org/root.json'));
  const source = createFeatureSource();
  for (const feature of [await resolve([collection.id]), await source.loadViewerFeature('https://example.org/collection.json')]) {
    expect(feature.stac.raw).toEqual(collection);
    expect(feature.dataAssets).toEqual([]);
    expect(feature.effectiveProperties.item_assets).toMatchObject({ carbon_stock_tiff: { roles: ['data'] } });
    const query = featureViewerQuery([collection.id], ['carbon_stock_tiff::band_1']);
    expect(parseLayerQuery(query).features[0]?.path).toEqual([collection.id]);
    expect(parseLayerQuery(query).layers).toHaveLength(1);
  }
  expect(fetcher.mock.calls.every(([href]) => !href.endsWith('/items'))).toBe(true);
  source.forgetFeature('https://example.org/collection.json');
});

it('supports forward references and multiple features with the same variable name', () => {
  const parsed = parseLayerQuery({ b: 'a.NEE', d: 'c.NEE', a: 'observations.station-one', c: 'observations.station-two' });
  expect(parsed.layers.map(layer => layer.featureId)).toEqual(['a', 'c']);
  expect(parsed.features).toHaveLength(2);
});

it('round-trips conversion equivalences with escaped units and keeps all layer settings', () => {
  const parsed = parseLayerQuery({ a: 'model.flux', b: 'a.flux', c: 'sum(b)',
    d: 'convert(c,mol%28CO2%29%20%2F%20year,4%2E40095e-11,Mt%20%2F%20year).CO2%20mass', hidden: 'c', listed: 'd', noOutline: 'd', units: '{"d":"Mt a-1"}' });
  expect(parsed.layers.at(-1)).toMatchObject({ id: 'd', compute: { kind: 'convert', input: 'c', fromUnit: 'mol(CO2) / year', toValue: '4.40095e-11', toUnit: 'Mt / year' } });
  expect(parseLayerQuery(serializeLayerQuery(parsed))).toEqual(parsed);
  for (const d of ['convert(b)', 'convert(b,mol,1)', 'convert(b,mol,1,kg,extra)', 'convert(b,mol,NaN,kg)', 'convert(b,,1,kg)', 'convert(b,mol,0,kg)']) {
    expect(() => parseLayerQuery({ a: 'model.flux', b: 'a.flux', d })).toThrow();
  }
});

it('round-trips unary cell areas with masks, products, overrides and layer flags', () => {
  const query = { a: 'ecosystem-models.jsbach', b: 'a.flux', c: 'area(d).Cell%20area',
    d: 'mask(b,g)', g: 'builtin(finland_administrative)', e: 'multiply(b,c)', f: 'sum(e)',
    hidden: 'c', listed: 'c', noOutline: 'c', units: '{"c":"m2"}' };
  expect(serializeLayerQuery(parseLayerQuery(query))).toEqual(query);
  expect(parseLayerQuery(query).layers.find(layer => layer.id === 'c')).toMatchObject({ compute: { kind: 'area', input: 'd' } });
  for (const expression of ['area()', 'area(b,d)', 'area(g)', 'area(f)', 'area(c)']) {
    expect(() => parseLayerQuery({ ...query, c: expression })).toThrow();
  }
});

it('round-trips literal dots, percent signs and Unicode within IDs and variables', () => {
  const path = ['observations', 'station.with.dots', '50%'];
  const query = featureViewerQuery(path, ['flux.mean', '\u00e4']);
  expect(parseLayerQuery(query).features[0]?.path).toEqual(path);
  expect(parseLayerQuery(query).layers.map(layer => layer.variable)).toEqual(['flux.mean', '\u00e4']);
});

it('rejects duplicate values, empty paths, malformed escapes and alias cycles', () => {
  for (const query of [{ a: ['one', 'two'] }, { a: 'one..two' }, { a: '%GG' }, { a: 'b.NEE', b: 'a.CO2' }]) expect(() => parseLayerQuery(query)).toThrow();
  expect(() => serializeLayerQuery({ features: [{ id: 'a', path: ['one'] }], layers: [{ id: 'a', featureId: 'a', variable: 'NEE' }] })).toThrow();
});

it('round-trips layer uncertainty bindings and spatial-reduction correlation assumptions in URLs', () => {
  const query = {
    a: 'arctic-tropomi-ch4.arctic-tropomi-ch4-l3-2021',
    b: 'a.data%3A%3ACH4_column_volume_mixing_ratio_dry_air',
    c: 'weighted-mean(b,independent).Arctic%20mean',
    d: 'sum(b,correlated)',
    unc: JSON.stringify({
      b: [
        { variable: 'data::u_ran', role: 'random' },
        { variable: 'data::u_sys', role: 'systematic' },
      ],
    }),
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers[0]).toEqual({
    id: 'b',
    featureId: 'a',
    variable: 'data::CH4_column_volume_mixing_ratio_dry_air',
    uncertainty: [
      { variable: 'data::u_ran', role: 'random' },
      { variable: 'data::u_sys', role: 'systematic' },
    ],
  });
  expect(parsed.layers[1]).toEqual({ id: 'c', name: 'Arctic mean', compute: { kind: 'weighted-mean', input: 'b', spatialCorrelation: 'independent' } });
  expect(parsed.layers[2]).toEqual({ id: 'd', compute: { kind: 'sum', input: 'b', spatialCorrelation: 'correlated' } });
  expect(serializeLayerQuery(parsed)).toEqual(query);

  // Explicit empty array disables metadata-declared uncertainty cleanly.
  const detached = parseLayerQuery({ a: 'cat.item', b: 'a.xch4', unc: '{"b":[]}' });
  expect(detached.layers[0]).toMatchObject({ uncertainty: [] });
  expect(serializeLayerQuery(detached)).toEqual({ a: 'cat.item', b: 'a.xch4', unc: '{"b":[]}' });

  // Asymmetric lower/upper bound intervals round-trip cleanly via uncBounds.
  const boundsQuery = {
    a: 'data-driven-methods.fmi-ml-fluxes-satellite.rf-mip-yearly-20180501-20251231',
    b: 'a.predicted_flux',
    uncBounds: JSON.stringify({
      b: [{ id: 'prediction', lower: 'estimated_prediction_lower', upper: 'estimated_prediction_upper', label: 'Prediction bounds' }],
    }),
  };
  const parsedBounds = parseLayerQuery(boundsQuery);
  expect(parsedBounds.layers[0]).toEqual({
    id: 'b',
    featureId: 'a',
    variable: 'predicted_flux',
    uncertaintyIntervals: [{ id: 'prediction', lower: 'estimated_prediction_lower', upper: 'estimated_prediction_upper', label: 'Prediction bounds' }],
  });
  expect(serializeLayerQuery(parsedBounds)).toEqual(boundsQuery);

  // Reject invalid correlation keywords, self-referencing uncertainty variables, or non-data layer bindings.
  for (const bad of [
    { ...query, c: 'weighted-mean(b,unknown)' },
    { ...query, c: 'weighted-mean(b,independent,extra)' },
    { ...query, unc: '{"c":[]}' },
    { ...query, unc: JSON.stringify({ b: [{ variable: 'data::CH4_column_volume_mixing_ratio_dry_air', role: 'standard_error' }] }) },
    { ...query, unc: JSON.stringify({ b: [{ variable: 'data::u', role: 'invalid' }] }) },
    { ...boundsQuery, uncBounds: JSON.stringify({ b: [{ lower: 'predicted_flux', upper: 'estimated_prediction_upper' }] }) },
    { ...boundsQuery, uncBounds: JSON.stringify({ b: [{ lower: 'same', upper: 'same' }] }) },
  ]) {
    expect(() => parseLayerQuery(bad)).toThrow();
  }
});

it('round-trips multiscale level selections for mask, area, spatial reductions and multiply in URLs', () => {
  const query = {
    a: 'arctic-tropomi-ch4.arctic-tropomi-ch4-l3-lpcodec-multiscales',
    b: 'a.data%3A%3ACH4_column_volume_mixing_ratio_dry_air',
    g: 'builtin(finland_administrative)',
    m: 'mask(b,g,level=0).Finest%20Finland',
    ar: 'area(b,level=2)',
    p: 'multiply(b,ar,leftLevel=2)',
    sa: 'weighted-mean(b,independent,level=3).Arctic%208x8',
    sb: 'mean(b,level=1)',
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers).toEqual([
    { id: 'b', featureId: 'a', variable: 'data::CH4_column_volume_mixing_ratio_dry_air' },
    { id: 'g', geometry: 'builtin(finland_administrative)' },
    { id: 'm', name: 'Finest Finland', compute: { kind: 'mask', input: 'b', geometry: 'g', multiscaleLevel: 0 } },
    { id: 'ar', compute: { kind: 'area', input: 'b', multiscaleLevel: 2 } },
    { id: 'p', compute: { kind: 'multiply', left: 'b', right: 'ar', leftMultiscaleLevel: 2 } },
    { id: 'sa', name: 'Arctic 8x8', compute: { kind: 'weighted-mean', input: 'b', spatialCorrelation: 'independent', multiscaleLevel: 3 } },
    { id: 'sb', compute: { kind: 'mean', input: 'b', multiscaleLevel: 1 } },
  ]);
  expect(serializeLayerQuery(parsed)).toEqual(query);

  for (const bad of [
    { ...query, m: 'mask(b,g,level=-1)' },
    { ...query, m: 'mask(b,g,level=01)' },
    { ...query, m: 'mask(b,g,other=1)' },
    { ...query, ar: 'area(b,level=1.5)' },
    { ...query, p: 'multiply(b,ar,leftLevel=1,leftLevel=2)' },
    { ...query, sa: 'weighted-mean(b,level=2,independent)' },
  ]) {
    expect(() => parseLayerQuery(bad)).toThrow();
  }
});


it('allocates one-letter then two-letter aliases and preserves an empty layer list', () => {
  expect(nextViewerAlias('abcdefghijklmnopqrstuvwxyz')).toBe('aa');
  expect(parseLayerQuery(featureViewerQuery(['station'], [])).layers).toEqual([]);
});

it('reads standalone geometry layers in query order and keeps parenthesized catalog IDs as paths', () => {
  const query = { c: 'builtin(finland_administrative)', a: 'observations.station', b: 'a.NEE' };
  const parsed = parseLayerQuery(query);
  expect(parsed.layers).toEqual([{ id: 'c', geometry: 'builtin(finland_administrative)' }, { id: 'b', featureId: 'a', variable: 'NEE' }]);
  expect(parsed.features).toEqual([{ id: 'a', path: ['observations', 'station'] }]);
  expect(serializeLayerQuery(parsed)).toEqual(query);
  expect(parseLayerQuery({ g: 'builtin(finland_administrative)' })).toEqual({ features: [], layers: [{ id: 'g', geometry: 'builtin(finland_administrative)' }] });
  const path = ['builtin(finland_administrative)'];
  expect(parseLayerQuery(featureViewerQuery(path, ['f(x)']))).toEqual({ features: [{ id: 'a', path }], layers: [{ id: 'b', featureId: 'a', variable: 'f(x)' }] });
  for (const value of ['builtin()', 'other(finland)', 'builtin(a b)']) expect(() => parseLayerQuery({ a: value })).toThrow('Invalid geometry definition');
  const named = serializeLayerQuery({ features: [], layers: [{ id: 'g', geometry: 'builtin(finland_administrative)', name: 'Region. (50%)' }] });
  expect(named).toEqual({ g: 'builtin(finland_administrative).Region%2E%20%2850%25%29' });
  expect(parseLayerQuery(named).layers).toEqual([{ id: 'g', geometry: 'builtin(finland_administrative)', name: 'Region. (50%)' }]);
  expect(() => parseLayerQuery({ g: 'builtin(finland_administrative).' })).toThrow('Invalid geometry definition');
});

it('round-trips custom chart groups in charts= query parameter and rejects invalid or duplicate aliases', () => {
  const query = {
    a: 'observations.station-one',
    c: 'observations.station-two',
    b: 'a.ch4',
    d: 'c.ch4',
    e: 'linear-trend(b)',
    g: 'builtin(finland_administrative)',
    charts: 'b-e,d',
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.chartGroups).toEqual([['b', 'e'], ['d']]);
  expect(serializeLayerQuery(parsed)).toEqual(query);

  // Empty chartGroups omits charts from URL.
  expect(serializeLayerQuery({ ...parsed, chartGroups: [] }).charts).toBeUndefined();

  for (const badCharts of ['', 'b,,d', 'b-b', 'b-d,b', 'b-z', 'b-g', '123']) {
    expect(() => parseLayerQuery({ ...query, charts: badCharts })).toThrow();
  }
});

it('round-trips chartOpts= and seriesOpts= URL parameters and rejects invalid entries', () => {
  const query = {
    a: 'observations.station-one',
    b: 'a.ch4',
    d: 'linear-trend(b)',
    g: 'builtin(finland_administrative)',
    charts: 'd-b',
    chartOpts: 'd:u=bars:k=1-2:agg=P1M:m=sum',
    seriesOpts: 'b:draw=columns:corr=independent,d:draw=line:u=band:k=2:agg=native',
  };
  const parsed = parseLayerQuery(query);
  expect(parsed.chartOptions).toEqual({
    d: { uncertaintyMode: 'bars', uncertaintySigma: '1+2', aggregationStep: 'P1M', aggregationMethod: 'sum' },
  });
  expect(parsed.seriesOptions).toEqual({
    b: { drawingMode: 'columns', temporalCorrelation: 'independent' },
    d: { drawingMode: 'stepped-line', uncertaintyMode: 'band', uncertaintySigma: '2', aggregationStep: 'native' },
  });
  expect(serializeLayerQuery(parsed)).toEqual(query);

  for (const bad of [
    { ...query, chartOpts: '' },
    { ...query, chartOpts: 'g:k=1' },
    { ...query, chartOpts: 'b:u=auto' },
    { ...query, chartOpts: 'b:k=3' },
    { ...query, chartOpts: 'b:agg=P1W' },
    { ...query, chartOpts: 'b:k=1,b:k=2' },
    { ...query, seriesOpts: '' },
    { ...query, seriesOpts: 'g:draw=line' },
    { ...query, seriesOpts: 'b:draw=dots' },
    { ...query, seriesOpts: 'b:corr=unknown' },
  ]) {
    expect(() => parseLayerQuery(bad)).toThrow();
  }
});
// @vitest-environment node
import { expect, it } from 'vitest';
import { transform } from 'ol/proj';
import { register } from 'ol/proj/proj4';
import proj4 from 'proj4';
import { geographicCellArea, GRS80, projectionEllipsoid, rasterCellAreas, WGS84, type Ellipsoid } from '../src/viewer/raster-cell-area';
import type { NetCDFFrame } from '../src/viewer/netcdf-source';

function frame(projection: string, x: number[], y: number[]): NetCDFFrame {
  const variable = { name: 'v', dims: ['y', 'x'], shape: [y.length, x.length], chunks: [2, 2], attrs: {} };
  const info = { projection, variables: [variable], coords: [
    { name: 'x', dim: 'x', values: Float64Array.from(x), attrs: {} },
    { name: 'y', dim: 'y', values: Float64Array.from(y), attrs: {} },
  ] };
  return { variable, info, axes: { x: 1, y: 0, time: -1 }, times: [], timeIndex: 0, selection: 'v',
    asset: { key: 'v', href: 'test', start: 0, end: 1, metadata: {}, times: [] },
    client: { open: async () => info, dispose() {}, chunk: async () => { throw new Error('Must not read raster values'); } } };
}

// Independent Simpson integration of meridional * prime-vertical radii of curvature.
function integrateArea(west: number, south: number, east: number, north: number, ellipsoid: Ellipsoid = WGS84): number {
  const a = ellipsoid.semiMajorAxis;
  const f = ellipsoid.inverseFlattening ? 1 / ellipsoid.inverseFlattening
    : ellipsoid.semiMinorAxis ? (a - ellipsoid.semiMinorAxis) / a : 0;
  const e2 = f * (2 - f), rad = Math.PI / 180, n = 64;
  const step = (north - south) * rad / n;
  let total = 0;
  for (let index = 0; index <= n; index++) {
    const latitude = south * rad + index * step;
    const denominator = 1 - e2 * Math.sin(latitude) ** 2;
    const meridional = a * (1 - e2) / denominator ** 1.5, primeVertical = a / Math.sqrt(denominator);
    total += (index === 0 || index === n ? 1 : index % 2 ? 4 : 2) * meridional * primeVertical * Math.cos(latitude);
  }
  return Math.abs(total * step / 3 * (east - west) * rad);
}

it('integrates WGS84 cells, including dateline and polar cells, and the whole ellipsoid', () => {
  for (const latitude of [-89.9, -60, 0, 60, 89.9]) {
    const expected = integrateArea(179.9, latitude - 0.05, 180.1, latitude + 0.05);
    expect(geographicCellArea(179.9, latitude - 0.05, 180.1, latitude + 0.05) / expected).toBeCloseTo(1, 9);
  }
  expect(geographicCellArea(-180, -90, 180, 90) / 510065621724088.5).toBeCloseTo(1, 14);
  expect(() => geographicCellArea(0, 89.9, 1, 91)).toThrow('cell edges');
  expect(() => geographicCellArea(0, 0, Infinity, 1)).toThrow('longitude span');
});

it('accounts for Mercator scale distortion instead of multiplying projected spacing', () => {
  const origin = transform([25, 60], 'EPSG:4326', 'EPSG:3857');
  const grid = frame('EPSG:3857', [origin[0]!, origin[0]! + 1000], [origin[1]!, origin[1]! + 1000]);
  const lo = transform([origin[0]! - 500, origin[1]! - 500], 'EPSG:3857', 'EPSG:4326');
  const hi = transform([origin[0]! + 500, origin[1]! + 500], 'EPSG:3857', 'EPSG:4326');
  const areas = rasterCellAreas(grid);
  expect(areas.ellipsoid).toEqual(WGS84);
  expect(areas.area(0, 0) / integrateArea(lo[0]!, lo[1]!, hi[0]!, hi[1]!)).toBeCloseTo(1, 9);
  expect(areas.area(0, 0)).toBeGreaterThan(250000);
  expect(areas.area(0, 0)).toBeLessThan(251000);
});

it('integrates curved UTM cell edges on GRS 80 with the central-meridian scale correction', () => {
  const areas = rasterCellAreas(frame('EPSG:3067', [500000, 501000], [6650000, 6651000]));
  expect(areas.ellipsoid).toEqual(GRS80);
  expect(projectionEllipsoid('EPSG:3067')).toEqual(GRS80);
  expect(projectionEllipsoid('EPSG:4326')).toEqual(WGS84);
  expect(projectionEllipsoid('EPSG:3857')).toEqual(WGS84);
  expect(areas.area(0, 0) / (1000 / 0.9996) ** 2).toBeCloseTo(1, 7);
  expect(areas.maximum).toBeGreaterThan(areas.area(0, 0));
  expect(() => rasterCellAreas(frame('EPSG:unknown', [0, 1], [0, 1]))).toThrow('unsupported projection');
});

it('preserves ellipsoidal area when projected cells are subdivided', () => {
  const coarse = rasterCellAreas(frame('EPSG:3067', [400000, 500000], [6600000, 6700000]));
  const fine = rasterCellAreas(frame('EPSG:3067', [375000, 425000], [6575000, 6625000]));
  const sum = fine.area(0, 0) + fine.area(1, 0) + fine.area(0, 1) + fine.area(1, 1);
  expect(coarse.area(0, 0) / sum).toBeCloseTo(1, 8);
});

it('integrates GRS 80 geographic, GRS 80 LAEA, non-WGS84 datum, and spherical CRSs on their own ellipsoids', () => {
  proj4.defs('EPSG:4258', '+proj=longlat +ellps=GRS80 +no_defs +type=crs');
  proj4.defs('EPSG:3035', '+proj=laea +lat_0=52 +lon_0=10 +x_0=4321000 +y_0=3210000 +ellps=GRS80 +units=m +no_defs +type=crs');
  proj4.defs('EPSG:2393', '+proj=tmerc +lat_0=0 +lon_0=27 +k=1 +x_0=3500000 +y_0=0 +ellps=intl +towgs84=-96.062,-82.428,-121.753,4.801,0.345,-1.376,1.496 +units=m +no_defs');
  proj4.defs('TEST:SPHERE_LAEA', '+proj=laea +lat_0=52 +lon_0=10 +x_0=0 +y_0=0 +R=6371007.181 +units=m +no_defs');
  proj4.defs('TEST:SPHERE_SINU', '+proj=sinu +lon_0=0 +x_0=0 +y_0=0 +R=6371007.181 +units=m +no_defs');
  register(proj4);

  // ETRS89 geographic (GRS 80): exact closed-form integration on GRS 80.
  const etrsGeo = rasterCellAreas(frame('EPSG:4258', [24.5, 25.5], [60.5, 61.5]));
  expect(etrsGeo.ellipsoid).toEqual(GRS80);
  expect(etrsGeo.area(0, 0)).toBe(geographicCellArea(24, 60, 25, 61, GRS80));

  // ETRS89 / LAEA Europe (EPSG:3035, equal-area on GRS 80): a 10 km x 10 km cell has exact area 1e8 m2.
  const laea = rasterCellAreas(frame('EPSG:3035', [4500000, 4510000], [4200000, 4210000]));
  expect(laea.ellipsoid).toEqual(GRS80);
  expect(laea.area(0, 0) / 1e8).toBeCloseTo(1, 8);

  // KKJ / Finland Zone 3 (EPSG:2393, International 1924 with +towgs84): central meridian has scale k=1 on intl ellipsoid.
  const kkj = rasterCellAreas(frame('EPSG:2393', [3500000, 3501000], [6700000, 6701000]));
  expect(kkj.ellipsoid).toEqual({ name: 'intl', semiMajorAxis: 6378388, inverseFlattening: 297 });
  expect(kkj.area(0, 0) / 1e6).toBeCloseTo(1, 7);

  // Equal-area projections on the GRS 1980 Authalic Sphere (R = 6371007.181 m) must reproduce 1e8 m2 for 10 km cells
  // (integrating on WGS 84 instead of the sphere would be off by ~0.3% at mid/high latitudes).
  for (const code of ['TEST:SPHERE_LAEA', 'TEST:SPHERE_SINU']) {
    const sphere = rasterCellAreas(frame(code, [100000, 110000], [500000, 510000]));
    expect(sphere.ellipsoid).toEqual({ semiMajorAxis: 6371007.181 });
    expect(sphere.area(0, 0) / 1e8).toBeCloseTo(1, 8);
  }
});

it('matches independent ellipsoidal integration for every cell of a 0.1 degree north-up grid', () => {
  const [west, north, width, height, step] = [14, 73, 180, 150, 0.1];
  const areas = rasterCellAreas(frame('EPSG:4326',
    Array.from({ length: width }, (_, index) => west + (index + 0.5) * step),
    Array.from({ length: height }, (_, index) => north - (index + 0.5) * step)));
  for (let row = 0; row < height; row++) {
    const expected = integrateArea(west, north - (row + 1) * step, west + step, north - row * step);
    for (let column = 0; column < width; column++) expect(areas.area(column, row) / expected).toBeCloseTo(1, 10);
  }
});
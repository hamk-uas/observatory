// @vitest-environment node
import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { fromArrayBuffer } from 'geotiff';
import { transform } from 'ol/proj';
import { geographicCellArea, rasterCellAreas } from '../src/viewer/raster-cell-area';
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
function integrateArea(west: number, south: number, east: number, north: number): number {
  const a = 6378137, f = 1 / 298.257223563, e2 = f * (2 - f), rad = Math.PI / 180, n = 64;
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
  expect(areas.area(0, 0) / integrateArea(lo[0]!, lo[1]!, hi[0]!, hi[1]!)).toBeCloseTo(1, 9);
  expect(areas.area(0, 0)).toBeGreaterThan(250000);
  expect(areas.area(0, 0)).toBeLessThan(251000);
});

it('integrates curved UTM cell edges with the central-meridian scale correction', () => {
  const areas = rasterCellAreas(frame('EPSG:3067', [500000, 501000], [6650000, 6651000]));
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

it('verifies every JSBACH reference pixel against ellipsoidal integration and quantifies the spherical discrepancy', async () => {
  const bytes = await readFile(new URL('../../../apps/web/public/data/pixel-area.tif', import.meta.url));
  const tiff = await fromArrayBuffer(Uint8Array.from(bytes).buffer);
  try {
    const image = await tiff.getImage();
    expect(image.getGeoKeys().GeographicTypeGeoKey).toBe(4326);
    const [west, north] = image.getOrigin(), [dx, dy] = image.getResolution();
    const width = image.getWidth(), height = image.getHeight();
    const values = await image.readRasters({ interleave: true });
    const areas = rasterCellAreas(frame('EPSG:4326',
      Array.from({ length: width }, (_, index) => west! + (index + 0.5) * dx!),
      Array.from({ length: height }, (_, index) => north! + (index + 0.5) * dy!)));
    let minimum = Infinity, maximum = -Infinity;
    for (let row = 0; row < height; row++) {
      const expected = integrateArea(west!, north! + (row + 1) * dy!, west! + dx!, north! + row * dy!);
      for (let column = 0; column < width; column++) {
        const area = areas.area(column, row);
        expect(area / expected).toBeCloseTo(1, 10);
        const relative = area / Number(values[row * width + column]) - 1;
        minimum = Math.min(minimum, relative); maximum = Math.max(maximum, relative);
      }
    }
    expect(minimum).toBeCloseTo(0.0051963271, 9);
    expect(maximum).toBeCloseTo(0.0078258630, 9);
    console.info(`JSBACH: ${width * height} cells verified; ellipsoid areas exceed TIFF by ${(minimum * 100).toFixed(6)}–${(maximum * 100).toFixed(6)}%.`);
  } finally { await tiff.close(); }
});

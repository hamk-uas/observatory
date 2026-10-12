import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import WKB from 'ol/format/WKB';
import type Geometry from 'ol/geom/Geometry';
import MultiPolygon from 'ol/geom/MultiPolygon';
import Polygon from 'ol/geom/Polygon';
import { rasterizePolygonMask } from '../src/viewer/mask-raster';

/** The reference definition: OpenLayers' cell-centre test, intersecting groups and uniting polygons. */
function reference(groups: Geometry[][], xs: ArrayLike<number>, ys: ArrayLike<number>) {
  const mask = new Uint8Array(xs.length * ys.length);
  for (let row = 0; row < ys.length; row++) for (let column = 0; column < xs.length; column++) {
    const point = [xs[column]!, ys[row]!];
    mask[row * xs.length + column] = Number(groups.every(group => group.some(polygon => polygon.intersectsCoordinate(point))));
  }
  return mask;
}
const range = (start: number, step: number, count: number) => Float64Array.from({ length: count }, (_, index) => start + step * index);

it('matches OpenLayers cell-centre selection exactly, including holes, overlaps, boundary points and axis order', () => {
  const holed = new Polygon([
    [[0, 0], [10, 0], [10, 10], [5, 6], [0, 10], [0, 0]],
    [[2, 2], [4, 2], [4, 4], [2, 4], [2, 2]],
  ]);
  const overlapping = new MultiPolygon([
    [[[1, 1], [8, 1], [8, 8], [1, 8], [1, 1]]],
    [[[6, 6], [12, 6], [9, 12], [6, 6]]],
    [[[3, 3], [7, 3], [7, 7], [3, 7], [3, 3]], [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]],
  ]);
  const diagonal = new Polygon([[[0.5, -1], [11, 4.25], [3.3, 11.7], [-1, 5], [0.5, -1]]]);
  // Integer cell centres put many points exactly on vertices and edges; quarter steps put them between.
  for (const [xs, ys] of [[range(-1, 1, 14), range(-1, 1, 14)], [range(-1, 0.25, 53), range(12, -0.25, 53)], [range(12, -0.5, 27), range(-1, 0.5, 27)]]) {
    for (const groups of [[[holed]], [[overlapping]], [[diagonal]], [[holed, diagonal]], [[holed], [overlapping]], [], [[holed], [diagonal], [overlapping]]]) {
      expect(rasterizePolygonMask(groups, xs, ys)).toEqual(reference(groups, xs, ys));
    }
  }
});

it.each([
  ['country-FI', [24.94, 60.17]],
  ['region-19', [25.7, 66.5]],
])('matches OpenLayers on the published %s boundary over a projected 1 km grid', async (name, [longitude, latitude]) => {
  const bytes = gunzipSync(await readFile(resolve('..', '..', 'packages', 'explorer', 'src', 'finland', 'boundaries-2025', `${name}.wkb.gz`)));
  const geometry = new WKB().readGeometry(bytes, { dataProjection: 'EPSG:3067', featureProjection: 'EPSG:3067' });
  const [west, south, east, north] = geometry.getExtent();
  // A coarse grid over the whole boundary and a fine grid around a coastal or boundary area.
  const coarse = [range(west! - 500, 5000, Math.ceil((east! - west!) / 5000) + 1), range(north! + 500, -5000, Math.ceil((north! - south!) / 5000) + 1)] as const;
  expect(rasterizePolygonMask([[geometry]], ...coarse)).toEqual(reference([[geometry]], ...coarse));
  const [x, y] = new WKB().readGeometry(new WKB().writeGeometry(new Polygon([[[longitude!, latitude!], [longitude!, latitude!], [longitude!, latitude!], [longitude!, latitude!]]])),
    { dataProjection: 'EPSG:4326', featureProjection: 'EPSG:3067' }).getExtent();
  const fine = [range(x! - 60000, 1000, 120), range(y! - 60000, 1000, 120)] as const;
  expect(rasterizePolygonMask([[geometry]], ...fine)).toEqual(reference([[geometry]], ...fine));
});

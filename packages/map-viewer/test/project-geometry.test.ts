import { expect, it } from 'vitest';
import Polygon from 'ol/geom/Polygon';
import MultiPolygon from 'ol/geom/MultiPolygon';
import { transform } from 'ol/proj';
import { projectGeometry } from '../src/catalog/spatial';

const ring = [[0, 50], [40, 50], [40, 70], [0, 70], [0, 50]];

it('subdivides polygon edges until the midpoint error is within half a pixel', () => {
  const resolution = 5000;
  const projected = projectGeometry(new Polygon([ring]), 'EPSG:3857', resolution) as Polygon;
  const points = projected.getCoordinates()[0]!;
  expect(points.length).toBeGreaterThan(ring.length);
  expect(points.length).toBeLessThanOrEqual(1 + 4 * 32);
  for (let index = 1; index < points.length; index++) {
    const [a, b] = [points[index - 1]!, points[index]!];
    const from = transform(a, 'EPSG:3857', 'EPSG:4326');
    const to = transform(b, 'EPSG:3857', 'EPSG:4326');
    const middle = transform([(from[0]! + to[0]!) / 2, (from[1]! + to[1]!) / 2], 'EPSG:4326', 'EPSG:3857');
    expect(Math.hypot(middle[0]! - (a[0]! + b[0]!) / 2, middle[1]! - (a[1]! + b[1]!) / 2) / resolution).toBeLessThanOrEqual(0.5);
  }
});

it('keeps vertices when the projection is already accurate, and handles multipolygons and same-CRS', () => {
  const coarse = projectGeometry(new Polygon([ring]), 'EPSG:3857', 1e9) as Polygon;
  expect(coarse.getCoordinates()[0]).toHaveLength(ring.length);
  const multi = projectGeometry(new MultiPolygon([[ring], [ring]]), 'EPSG:3857', 1000) as MultiPolygon;
  expect(multi.getPolygons()).toHaveLength(2);
  const same = projectGeometry(new Polygon([ring]), 'EPSG:4326', 1000) as Polygon;
  expect(same.getCoordinates()[0]).toEqual(ring);
});

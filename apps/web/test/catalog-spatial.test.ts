import { expect, it } from 'vitest';
import { finlandExtent, spatialFrame, spatialGeometries } from '../src/catalog/spatial';

it('keeps Finnish locations at the same Finland-wide frame', () => {
  for (const geometry of [{ type: 'Point', coordinates: [25, 61] }, { type: 'MultiPoint', coordinates: [[20, 60], [30, 69]] }]) {
    const shapes = spatialGeometries({ geometry });
    expect(shapes).toHaveLength(1);
    expect(spatialFrame(shapes)).toEqual({ extent: finlandExtent, projection: 'EPSG:3067' });
  }
});

it('prefers footprints over bounding boxes and reads multiple collection extents', () => {
  expect(spatialGeometries({ geometry: { type: 'Point', coordinates: [25, 61] }, bbox: [19, 59, 32, 70] })[0]!.getType()).toBe('Point');
  const shapes = spatialGeometries({ extent: { spatial: { bbox: [[-180, -90, 180, 90], [20, 60, 21, 61], [24, 62, 25, 63]] } } });
  expect(shapes).toHaveLength(2);
  expect(shapes[1]!.getExtent()).toEqual([24, 62, 25, 63]);
});

it('handles 3D boxes, point boxes and antimeridian extents', () => {
  expect(spatialGeometries({ bbox: [20, 60, 0, 30, 69, 100] })[0]!.getExtent()).toEqual([20, 60, 30, 69]);
  expect(spatialGeometries({ bbox: [25, 61, 25, 61] })[0]!.getType()).toBe('Point');
  expect(spatialFrame(spatialGeometries({ bbox: [170, -10, -170, 10] }))).toEqual({ extent: [170, -10, 190, 10], projection: 'EPSG:4326' });
});

it('skips malformed metadata and uses a valid bbox when geometry is invalid', () => {
  for (const value of [null, {}, { bbox: [20, 70, 30, 60] }, { bbox: [20, NaN, 30, 60] }, { geometry: { type: 'Point', coordinates: [25, 100] } }]) {
    expect(spatialGeometries(value)).toEqual([]);
  }
  expect(spatialGeometries({ geometry: { type: 'Polygon', coordinates: [] }, bbox: [20, 60, 30, 69] })).toHaveLength(1);
});

it('transforms projected asset extents and reads datacube axes', () => {
  const shapes = spatialGeometries({ 'proj:bbox': [500000, 6651411, 501000, 6652411] }, { properties: { 'proj:code': 'EPSG:3067' } });
  expect(shapes[0]!.getExtent()[0]).toBeCloseTo(27, 1);
  expect(shapes[0]!.getExtent()[1]).toBeCloseTo(60, 1);
  expect(spatialGeometries({ 'proj:code': 'EPSG:999999', 'proj:bbox': [0, 0, 1, 1] })).toEqual([]);
  expect(spatialGeometries({ 'cube:dimensions': {
    lon: { type: 'spatial', axis: 'x', extent: [20, 30] }, lat: { type: 'spatial', axis: 'y', extent: [60, 69] },
  } })[0]!.getExtent()).toEqual([20, 60, 30, 69]);
});

it('unwraps antimeridian polygons without collapsing a world footprint', () => {
  const shapes = spatialGeometries({ geometry: { type: 'Polygon', coordinates: [[[170, -10], [-170, -10], [-170, 10], [170, 10], [170, -10]]] } });
  expect(shapes[0]!.getExtent()).toEqual([170, -10, 190, 10]);
  const world = spatialGeometries({ geometry: { type: 'Polygon', coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]] } });
  expect(world[0]!.getExtent()).toEqual([-180, -90, 180, 90]);
  expect(spatialFrame(world)).toEqual({ extent: [-180, -90, 180, 90], projection: 'EPSG:4326' });
});

it('derives a projected raster footprint from shape and affine transform', () => {
  const shapes = spatialGeometries({ 'proj:code': 'EPSG:3067', 'proj:shape': [100, 100],
    'proj:transform': [10, 0, 500000, 0, -10, 6652411] });
  expect(shapes).toHaveLength(1);
  expect(shapes[0]!.getExtent()[0]).toBeCloseTo(27, 1);
  expect(shapes[0]!.getExtent()[1]).toBeCloseTo(60, 1);
});
import { expect, it } from 'vitest';
import GeoJSON from 'ol/format/GeoJSON';
import { finlandExtent, isGlobalSpatialRecord, mapGeometryKey, spatialFrame, spatialGeometries, unionExtents } from '../src/catalog/spatial';
import Polygon from 'ol/geom/Polygon';
import MultiPolygon from 'ol/geom/MultiPolygon';

it('groups Pallas points by their displayed location, not their measurement altitude', () => {
  const keys = [undefined, 567, 572, 574, 577].map(altitude => {
    const coordinates = altitude === undefined ? [24.1157, 67.9733] : [24.1157, 67.9733, altitude];
    const geometry = spatialGeometries({ geometry: { type: 'Point', coordinates } })[0]!;
    const before = new GeoJSON().writeGeometry(geometry);
    const key = mapGeometryKey(geometry);
    expect(new GeoJSON().writeGeometry(geometry)).toBe(before);
    return key;
  });
  expect(new Set(keys).size).toBe(1);
  const nearby = spatialGeometries({ geometry: { type: 'Point', coordinates: [24.1158, 67.9733, 577] } })[0]!;
  expect(mapGeometryKey(nearby)).not.toBe(keys[0]);
});

it('ignores altitude in polygon and collection selection keys too', () => {
  const makeGeometry = (altitude: number) => spatialGeometries({ geometry: { type: 'GeometryCollection', geometries: [
    { type: 'Polygon', coordinates: [[[24, 67, altitude], [25, 67, altitude], [25, 68, altitude], [24, 67, altitude]]] },
    { type: 'MultiPoint', coordinates: [[24, 67, altitude], [25, 68, altitude]] },
  ] } })[0]!;
  expect(mapGeometryKey(makeGeometry(567))).toBe(mapGeometryKey(makeGeometry(577)));
});

it('reuses parsed record footprints and keys, distinguishing structure and invalidating on mutation', () => {
  const feature = { type: 'Feature', geometry: { type: 'MultiPolygon', coordinates: [
    [[[24, 60], [25, 60], [25, 61], [24, 60]]], [[[26, 62], [27, 62], [27, 63], [26, 62]]],
  ] } };
  const first = spatialGeometries(feature);
  expect(spatialGeometries(feature)).toBe(first);
  const edited = structuredClone(feature);
  const original = spatialGeometries(edited);
  edited.geometry = { ...edited.geometry, coordinates: [[[[24, 60], [25.5, 60], [25, 61], [24, 60]]]] };
  expect(spatialGeometries(edited)).not.toBe(original);
  expect(mapGeometryKey(spatialGeometries(edited)[0]!)).not.toBe(mapGeometryKey(original[0]!));
  const replaced = spatialGeometries(edited);
  edited.geometry.coordinates = [[[[24, 60], [26, 60], [25, 61], [24, 60]]]];
  expect(spatialGeometries(edited)).not.toBe(replaced);
  const copy = spatialGeometries(structuredClone(feature))[0]!;
  expect(copy).not.toBe(first[0]);
  expect(mapGeometryKey(copy)).toBe(mapGeometryKey(first[0]!));
  const regrouped = spatialGeometries({ geometry: { type: 'MultiPolygon', coordinates: [
    [[[24, 60], [25, 60], [25, 61], [24, 60]], [[26, 62], [27, 62], [27, 63], [26, 62]]],
  ] } })[0]!;
  expect(mapGeometryKey(regrouped)).not.toBe(mapGeometryKey(first[0]!));
  expect(mapGeometryKey(spatialGeometries({ geometry: { type: 'Point', coordinates: [-0, 0] } })[0]!))
    .toBe(mapGeometryKey(spatialGeometries({ geometry: { type: 'Point', coordinates: [0, 0] } })[0]!));
  const moved = copy.clone();
  const before = mapGeometryKey(moved);
  moved.translate(1, 0);
  expect(mapGeometryKey(moved)).not.toBe(before);
});

it('keeps Finnish locations at the same Finland-wide frame', () => {
  for (const geometry of [{ type: 'Point', coordinates: [25, 61] }, { type: 'MultiPoint', coordinates: [[20, 60], [30, 69]] }]) {
    const shapes = spatialGeometries({ geometry });
    expect(shapes).toHaveLength(1);
    expect(spatialFrame(shapes)).toEqual({ extent: finlandExtent, projection: 'EPSG:3067' });
  }
});

it('recognizes world footprints without mistaking regional, antimeridian or detailed collection footprints for global data', () => {
  expect(isGlobalSpatialRecord({ bbox: [-180, -90, 180, 90] })).toBe(true);
  expect(isGlobalSpatialRecord({ extent: { spatial: { bbox: [[-180, -90, 180, 90]] } } })).toBe(true);
  expect(isGlobalSpatialRecord({ geometry: { type: 'Polygon', coordinates: [[[-180, -90], [180, -90], [180, 90], [-180, 90], [-180, -90]]] } })).toBe(true);
  for (const record of [{ bbox: [20, 60, 30, 70] }, { bbox: [170, -10, -170, 10] }, {},
    { extent: { spatial: { bbox: [[-180, -90, 180, 90], [20, 60, 30, 70]] } } }]) expect(isGlobalSpatialRecord(record)).toBe(false);
});

it('honours an explicit map projection without changing the data footprint', () => {
  const wide = spatialGeometries({ bbox: [14, 58, 32, 73] });
  expect(spatialFrame(wide)).toEqual({ extent: [14, 58, 32, 73], projection: 'EPSG:4326' });
  expect(spatialFrame(wide, 'EPSG:3067')).toEqual({ extent: [14, 58, 32, 73], projection: 'EPSG:3067' });
  expect(wide[0]!.getExtent()).toEqual([14, 58, 32, 73]);
  const local = spatialGeometries({ geometry: { type: 'Point', coordinates: [25, 61] } });
  expect(spatialFrame(local, 'EPSG:4326')).toEqual({ extent: finlandExtent, projection: 'EPSG:4326' });
  expect(spatialFrame(local, 'EPSG:3857').projection).toBe('EPSG:3857');
  expect(spatialFrame([], 'EPSG:3067')).toEqual({ extent: finlandExtent, projection: 'EPSG:3067' });
  expect(() => spatialFrame(wide, 'EPSG:999999')).toThrow('Unknown map projection');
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

it('dissolves axis-aligned tile extents into exact outer boundaries, handling staircases, holes and disconnected parts', () => {
  // 2x2 grid of touching tiles collapses to a single 4-corner rectangle with no collinear seam vertices.
  const grid = unionExtents([[0, 0, 10, 10], [10, 0, 20, 10], [0, 10, 10, 20], [10, 10, 20, 20]]);
  expect(grid).toBeInstanceOf(Polygon);
  expect((grid as Polygon).getCoordinates()[0]).toHaveLength(5);
  expect(grid.getExtent()).toEqual([0, 0, 20, 20]);
  expect((grid as Polygon).getArea()).toBe(400);

  // L-shaped staircase preserves the 6-vertex outline (excludes the empty corner).
  const lShape = unionExtents([[0, 0, 10, 10], [10, 0, 20, 10], [0, 10, 10, 20]]);
  expect(lShape).toBeInstanceOf(Polygon);
  expect((lShape as Polygon).getCoordinates()[0]).toHaveLength(7);
  expect((lShape as Polygon).getArea()).toBe(300);
  expect(lShape.intersectsCoordinate([15, 15])).toBe(false);
  expect(lShape.intersectsCoordinate([5, 15])).toBe(true);

  // Ring of tiles around an empty center produces a Polygon with one hole.
  const donut = unionExtents([
    [0, 0, 30, 10], [0, 20, 30, 30], [0, 10, 10, 20], [20, 10, 30, 20],
  ]);
  expect(donut).toBeInstanceOf(Polygon);
  expect((donut as Polygon).getCoordinates()).toHaveLength(2);
  expect((donut as Polygon).getArea()).toBe(800);
  expect(donut.intersectsCoordinate([15, 15])).toBe(false);

  // Disconnected and diagonally-touching tiles become separate simple parts in a MultiPolygon.
  const diagonal = unionExtents([[0, 0, 10, 10], [10, 10, 20, 20]]);
  expect(diagonal).toBeInstanceOf(MultiPolygon);
  expect((diagonal as MultiPolygon).getPolygons()).toHaveLength(2);
  expect((diagonal as MultiPolygon).getArea()).toBe(200);
});

it('pre-registers Nordic, European, Polar, Global and UTM CRSs and reads proj:wkt2 / proj:projjson footprints synchronously', () => {
  const wide = spatialGeometries({ bbox: [14, 58, 32, 73] });
  for (const crs of ['EPSG:4258', 'EPSG:3035', 'EPSG:3034', 'EPSG:3006', 'EPSG:25835', 'EPSG:3879', 'EPSG:3413', 'EPSG:3995', 'EPSG:3031', 'EPSG:6933', 'EPSG:32635']) {
    expect(spatialFrame(wide, crs).projection).toBe(crs);
  }
  const byWkt = spatialGeometries({
    'proj:wkt2': 'PROJCRS["ETRS89-extended / LAEA Europe",BASEGEOGCRS["ETRS89",ID["EPSG",4258]],ID["EPSG",3035]]',
    'proj:bbox': [4321000, 3210000, 4331000, 3220000],
  });
  expect(byWkt).toHaveLength(1);
  expect(byWkt[0]!.getExtent()[0]).toBeCloseTo(10, 0);
  expect(byWkt[0]!.getExtent()[1]).toBeCloseTo(52, 0);

  const byProjJson = spatialGeometries({
    'proj:projjson': { type: 'ProjectedCRS', id: { authority: 'EPSG', code: 3879 } },
    'proj:bbox': [25496000, 6670000, 25504000, 6678000],
  });
  expect(byProjJson).toHaveLength(1);
  expect(byProjJson[0]!.getExtent()[0]).toBeCloseTo(25, 0);
  expect(byProjJson[0]!.getExtent()[1]).toBeCloseTo(60.15, 0);
});
import GeoJSON from 'ol/format/GeoJSON';
import type Geometry from 'ol/geom/Geometry';
import Point from 'ol/geom/Point';
import MultiPolygon from 'ol/geom/MultiPolygon';
import Polygon, { fromExtent } from 'ol/geom/Polygon';
import { containsExtent, createEmpty, extend, getCenter, type Extent } from 'ol/extent';
import { get as getProjection, getTransform } from 'ol/proj';
import { register } from 'ol/proj/proj4';
import proj4 from 'proj4';

export const finlandExtent = [19, 59, 32, 70.2];
proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numbers(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(number => typeof number === 'number' && Number.isFinite(number));
}

function projection(value: unknown): string | undefined {
  const code = typeof value === 'number' ? `EPSG:${value}` : typeof value === 'string' ? value : undefined;
  if (!code) return undefined;
  if (getProjection(code)) return code;
  const utm = /^EPSG:(326|327)(\d{2})$/.exec(code);
  if (utm && Number(utm[2]) >= 1 && Number(utm[2]) <= 60) {
    proj4.defs(code, `+proj=utm +zone=${Number(utm[2])} ${utm[1] === '327' ? '+south ' : ''}+datum=WGS84 +units=m +no_defs`);
    register(proj4);
    return code;
  }
  return undefined;
}

function position(value: unknown): boolean {
  return numbers(value) && value.length >= 2 && Math.abs(value[0]!) <= 180 && Math.abs(value[1]!) <= 90;
}

function sequence(value: unknown, minimum: number, ring = false): boolean {
  if (!Array.isArray(value) || value.length < minimum || !value.every(position)) return false;
  return !ring || (value[0][0] === value.at(-1)[0] && value[0][1] === value.at(-1)[1]);
}

function validGeometry(value: unknown): boolean {
  if (!record(value)) return false;
  const coordinates = value.coordinates;
  switch (value.type) {
    case 'Point': return position(coordinates);
    case 'MultiPoint': return sequence(coordinates, 1);
    case 'LineString': return sequence(coordinates, 2);
    case 'MultiLineString': return Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(line => sequence(line, 2));
    case 'Polygon': return Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(ring => sequence(ring, 4, true));
    case 'MultiPolygon': return Array.isArray(coordinates) && coordinates.length > 0 && coordinates.every(polygon =>
      Array.isArray(polygon) && polygon.length > 0 && polygon.every(ring => sequence(ring, 4, true)));
    case 'GeometryCollection': return Array.isArray(value.geometries) && value.geometries.length > 0 && value.geometries.every(validGeometry);
    default: return false;
  }
}

function bboxGeometry(value: unknown, source = 'EPSG:4326'): Geometry[] {
  if (!numbers(value) || (value.length !== 4 && value.length !== 6)) return [];
  const half = value.length / 2;
  const [west, south, east, north] = [value[0]!, value[1]!, value[half]!, value[half + 1]!];
  if (south > north) return [];
  const geographic = source === 'EPSG:4326';
  if (geographic && (!position([west, south]) || !position([east, north]))) return [];
  if (!geographic && west > east) return [];
  const bounds = [west, south, geographic && east < west ? east + 360 : east, north];
  const geometry = west === east && south === north ? new Point([west, south]) : fromExtent(bounds);
  try {
    geometry.transform(source, 'EPSG:4326');
    return geometry.getExtent().every(Number.isFinite) ? [geometry] : [];
  } catch { return []; }
}

export function spatialGeometries(value: unknown, inherited?: unknown): Geometry[] {
  if (!record(value)) return [];
  if (validGeometry(value.geometry)) {
    const geometry = new GeoJSON().readGeometry(value.geometry as object);
    geometry.applyTransform((input, output = input, dimension = 2, stride = dimension) => {
      let previous = input[0]!;
      let offset = 0;
      for (let index = 0; index < input.length; index += stride) {
        const longitude = input[index]!;
        const difference = longitude - previous;
        if (Math.abs(difference) > 180 && Math.abs(difference) < 360) offset -= Math.sign(difference) * 360;
        output[index] = longitude + offset;
        for (let axis = 1; axis < stride; axis++) output[index + axis] = input[index + axis]!;
        previous = longitude;
      }
      return output;
    });
    return [geometry];
  }
  const bounds = bboxGeometry(value.bbox);
  if (bounds.length) return bounds;
  if (record(value.extent) && record(value.extent.spatial) && Array.isArray(value.extent.spatial.bbox)) {
    const boxes = value.extent.spatial.bbox;
    const detailed = boxes.slice(1).flatMap(box => bboxGeometry(box));
    if (detailed.length) return detailed;
    const overall = boxes.flatMap(box => bboxGeometry(box));
    if (overall.length) return overall;
  }
  const properties = record(value.properties) ? value.properties : value;
  const parent = record(inherited) ? (record(inherited.properties) ? inherited.properties : inherited) : {};
  const source = projection(properties['proj:code'] ?? properties['proj:epsg'] ?? parent['proj:code'] ?? parent['proj:epsg']);
  if (source) {
    if (record(properties['proj:geometry'])) {
      try {
        const geometry = new GeoJSON().readGeometry(properties['proj:geometry'], { dataProjection: source, featureProjection: 'EPSG:4326' });
        if (geometry.getExtent().every(Number.isFinite)) return [geometry];
      } catch {}
    }
    const projected = bboxGeometry(properties['proj:bbox'], source);
    if (projected.length) return projected;
    const shape = properties['proj:shape'];
    const transform = properties['proj:transform'];
    if (numbers(shape) && shape.length === 2 && shape.every(size => Number.isInteger(size) && size > 0)
      && numbers(transform) && (transform.length === 6 || (transform.length === 9 && transform[6] === 0 && transform[7] === 0 && transform[8] === 1))) {
      const footprint = fromExtent([0, 0, shape[1]!, shape[0]!]);
      footprint.applyTransform((input, output = input, stride = 2) => {
        for (let index = 0; index < input.length; index += stride) {
          const column = input[index]!;
          const row = input[index + 1]!;
          output[index] = transform[0]! * column + transform[1]! * row + transform[2]!;
          output[index + 1] = transform[3]! * column + transform[4]! * row + transform[5]!;
        }
        return output;
      });
      footprint.transform(source, 'EPSG:4326');
      if (footprint.getExtent().every(Number.isFinite)) return [footprint];
    }
  }
  const centroid = properties['proj:centroid'];
  if (record(centroid) && position([centroid.lon, centroid.lat])) return [new Point([centroid.lon as number, centroid.lat as number])];
  const dimensions = properties['cube:dimensions'];
  if (record(dimensions)) {
    const horizontal = Object.values(dimensions).filter(record).filter(dimension => dimension.type === 'spatial');
    const longitude = horizontal.find(dimension => dimension.axis === 'x');
    const latitude = horizontal.find(dimension => dimension.axis === 'y');
    const crs = projection(longitude?.reference_system ?? latitude?.reference_system ?? 4326);
    if (crs && longitude && latitude && numbers(longitude.extent) && numbers(latitude.extent)
      && longitude.extent.length === 2 && latitude.extent.length === 2) {
      return bboxGeometry([longitude.extent[0], latitude.extent[0], longitude.extent[1], latitude.extent[1]], crs);
    }
  }
  return [];
}

const maxSubdivisions = 5;
const maxPixelError = 0.5;

export function isGlobalSpatialRecord(value: unknown): boolean {
  return spatialGeometries(value).some(geometry => {
    const [west, south, east, north] = geometry.getExtent();
    return east! - west! >= 360 - 1e-8 && south! <= -90 && north! >= 90;
  });
}

/**
 * Projects a geometry from `source` to `target`. Polygon segments are bisected (at most
 * `maxSubdivisions` times) until the projected midpoint is within half a pixel of the chord midpoint;
 * `resolution` is target units per pixel.
 */
export function projectGeometry(geometry: Geometry, target: string, resolution: number, source = 'EPSG:4326'): Geometry {
  const polygons = geometry instanceof Polygon ? [geometry.getCoordinates()]
    : geometry instanceof MultiPolygon ? geometry.getCoordinates() : undefined;
  if (!polygons || source === target || !(resolution > 0)) return geometry.clone().transform(source, target);
  const project = getTransform(source, target);
  const at = (coordinate: number[]) => project([coordinate[0]!, coordinate[1]!], undefined, 2);
  const refine = (from: number[], projectedFrom: number[], to: number[], projectedTo: number[], depth: number, out: number[][]) => {
    if (depth >= maxSubdivisions) return;
    const middle = [(from[0]! + to[0]!) / 2, (from[1]! + to[1]!) / 2];
    const projectedMiddle = at(middle);
    const error = Math.hypot(projectedMiddle[0]! - (projectedFrom[0]! + projectedTo[0]!) / 2, projectedMiddle[1]! - (projectedFrom[1]! + projectedTo[1]!) / 2) / resolution;
    if (!(error > maxPixelError)) return;
    refine(from, projectedFrom, middle, projectedMiddle, depth + 1, out);
    out.push(projectedMiddle);
    refine(middle, projectedMiddle, to, projectedTo, depth + 1, out);
  };
  const ring = (coordinates: number[][]) => {
    const out: number[][] = [];
    let previous = coordinates[0]!;
    let projectedPrevious = at(previous);
    out.push(projectedPrevious);
    for (const next of coordinates.slice(1)) {
      const projectedNext = at(next);
      refine(previous, projectedPrevious, next, projectedNext, 0, out);
      out.push(projectedNext);
      previous = next;
      projectedPrevious = projectedNext;
    }
    return out;
  };
  const projected = polygons.map(rings => rings.map(ring));
  return geometry instanceof Polygon ? new Polygon(projected[0]!) : new MultiPolygon(projected);
}

export function mapGeometryKey(geometry: Geometry): string {
  return JSON.stringify(new GeoJSON().writeGeometryObject(geometry), (_key, value: unknown) =>
    Array.isArray(value) && typeof value[0] === 'number' ? value.slice(0, 2) : value);
}

/** One anchor per geometry, inside the largest part of a multipart area rather than on an island. */
export function geometryLabelPoint(geometry: Geometry): Point {
  if (geometry instanceof Polygon) return geometry.getInteriorPoint();
  if (geometry instanceof MultiPolygon) {
    const largest = geometry.getPolygons().reduce((largest, polygon) => polygon.getArea() > largest.getArea() ? polygon : largest);
    return largest.getInteriorPoint();
  }
  return new Point(geometry.getClosestPoint(getCenter(geometry.getExtent())));
}

export function spatialFrame(geometries: Geometry[], targetProjection?: string): { extent: Extent; projection: string } {
  const extent = createEmpty();
  for (const geometry of geometries) extend(extent, geometry.getExtent());
  const inFinland = containsExtent(finlandExtent, extent);
  const selectedProjection = targetProjection === undefined ? (inFinland ? 'EPSG:3067' : 'EPSG:4326') : projection(targetProjection);
  if (!selectedProjection) throw new Error(`Unknown map projection: ${targetProjection}. Register the projection before using it.`);
  return { extent: inFinland ? [...finlandExtent] : extent, projection: selectedProjection };
}
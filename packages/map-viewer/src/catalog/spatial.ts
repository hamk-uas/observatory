import GeoJSON from 'ol/format/GeoJSON';
import type Geometry from 'ol/geom/Geometry';
import GeometryCollection from 'ol/geom/GeometryCollection';
import SimpleGeometry from 'ol/geom/SimpleGeometry';
import Point from 'ol/geom/Point';
import LineString from 'ol/geom/LineString';
import MultiPolygon from 'ol/geom/MultiPolygon';
import Polygon, { fromExtent } from 'ol/geom/Polygon';
import { containsExtent, createEmpty, extend, getCenter, type Extent } from 'ol/extent';
import { get as getProjection, getTransform } from 'ol/proj';
import { fromEPSGCode, register } from 'ol/proj/proj4';
import proj4 from 'proj4';
import {
  builtinProj4Definition, extractProjJsonCRS, extractWktEpsgCode, normalizeCRSCode,
} from '@observatory/data';
import { isRecord as record } from '@observatory/data/utils';

export const finlandExtent = [19, 59, 32, 70.2];

/** Shared pre-registered CRSs available synchronously without network access. */
export const PREREGISTERED_CRS_CODES = Object.freeze([
  'EPSG:4258',
  'EPSG:3067',
  'EPSG:3006',
  'EPSG:3035',
  'EPSG:3034',
  'EPSG:3413',
  'EPSG:3995',
  'EPSG:3031',
  'EPSG:6933',
  'EPSG:6931',
]);

for (const code of PREREGISTERED_CRS_CODES) {
  const def = builtinProj4Definition(code);
  if (def) proj4.defs(code, def);
}
register(proj4);

function numbers(value: unknown): value is number[] {
  return Array.isArray(value) && value.every(number => typeof number === 'number' && Number.isFinite(number));
}

/**
 * Registers custom PROJ.4 or WKT1 definitions (for example synthesized from NetCDF CF `grid_mapping` variables)
 * with `proj4` and OpenLayers. Rejects definitions that `proj4`/OpenLayers cannot parse into a usable CRS.
 */
export function registerProj4Definitions(defs?: Readonly<Record<string, string>>): void {
  if (!defs) return;
  let added = false;
  for (const [code, def] of Object.entries(defs)) {
    if (!code || !def || getProjection(code)) continue;
    try {
      proj4.defs(code, def);
      added = true;
    } catch (cause) {
      throw new Error(`Unsupported CRS definition for ${code}`, { cause });
    }
  }
  if (added) register(proj4);
  for (const code of Object.keys(defs)) {
    if (!getProjection(code)) throw new Error(`Unsupported CRS definition for ${code}`);
  }
}

/**
 * Resolves a CRS identifier synchronously if it is built into OpenLayers, already registered, or covered by
 * Observatory's shared pre-registered CRS definitions (including WGS84 UTM, ETRS89 UTM, and Finnish GK zones).
 */
export function resolveRegisteredProjection(value: unknown): string | undefined {
  const code = normalizeCRSCode(value) ?? (typeof value === 'string' && getProjection(value.trim()) ? value.trim() : undefined);
  if (!code) return undefined;
  if (getProjection(code)) return code;
  const builtin = builtinProj4Definition(code);
  if (builtin) {
    proj4.defs(code, builtin);
    register(proj4);
    return getProjection(code) ? code : undefined;
  }
  if (proj4.defs(code)) {
    register(proj4);
    return getProjection(code) ? code : undefined;
  }
  return undefined;
}

const pendingEpsgLookups = new Map<string, Promise<string>>();

/**
 * Makes a CRS known to OpenLayers: shared pre-registrations and supplied `defs` (such as CF `grid_mapping` PROJ/WKT)
 * resolve locally without network traffic; unknown `EPSG:<code>` identifiers are looked up once from `epsg.io`.
 * Rejects codes whose definition cannot be loaded.
 */
export async function ensureProjection(code: string, defs?: Readonly<Record<string, string>>): Promise<string> {
  if (defs) registerProj4Definitions(defs);
  const resolved = resolveRegisteredProjection(code);
  if (resolved) return resolved;
  const normalized = normalizeCRSCode(code) ?? code.trim();
  if (!/^EPSG:\d+$/.test(normalized)) throw new Error(`Unsupported projection ${code}`);
  let lookup = pendingEpsgLookups.get(normalized);
  if (!lookup) {
    lookup = (async () => {
      try { await fromEPSGCode(normalized); }
      catch { throw new Error(`Unknown projection ${normalized}: its definition could not be loaded`); }
      if (!getProjection(normalized)) throw new Error(`Unknown projection ${normalized}: its definition could not be loaded`);
      return normalized;
    })();
    pendingEpsgLookups.set(normalized, lookup);
    lookup.catch(() => { if (pendingEpsgLookups.get(normalized) === lookup) pendingEpsgLookups.delete(normalized); });
  }
  return lookup;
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

// GeoJSON footprints are memoised per record object and invalidated when its `geometry` object or
// top-level coordinate array is replaced. Treat coordinates as immutable: replace them to change a footprint.
const parsedGeometries = new WeakMap<object, { geometry: unknown; coordinates: unknown; plain?: Geometry[]; inherited: WeakMap<object, Geometry[]> }>();

/** Footprint geometries of a STAC record or GeoJSON feature in WGS84. Results are shared: clone before mutating. */
export function spatialGeometries(value: unknown, inherited?: unknown): Geometry[] {
  if (!record(value)) return [];
  const geometry = value.geometry;
  if (!record(geometry)) return parseSpatialGeometries(value, inherited);
  const coordinates = geometry.coordinates ?? geometry.geometries;
  let entry = parsedGeometries.get(value);
  if (entry?.geometry !== geometry || entry.coordinates !== coordinates) {
    entry = { geometry, coordinates, inherited: new WeakMap() };
    parsedGeometries.set(value, entry);
  }
  if (record(inherited)) {
    let geometries = entry.inherited.get(inherited);
    if (!geometries) { geometries = parseSpatialGeometries(value, inherited); entry.inherited.set(inherited, geometries); }
    return geometries;
  }
  return entry.plain ??= parseSpatialGeometries(value);
}

function parseSpatialGeometries(value: Record<string, unknown>, inherited?: unknown): Geometry[] {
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
  const declaredSource = properties['proj:code'] ?? properties['proj:epsg']
    ?? extractProjJsonCRS(properties['proj:projjson'])
    ?? (typeof properties['proj:wkt2'] === 'string' ? extractWktEpsgCode(properties['proj:wkt2']) : undefined)
    ?? parent['proj:code'] ?? parent['proj:epsg']
    ?? extractProjJsonCRS(parent['proj:projjson'])
    ?? (typeof parent['proj:wkt2'] === 'string' ? extractWktEpsgCode(parent['proj:wkt2']) : undefined);
  const source = resolveRegisteredProjection(declaredSource);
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
    const rawRef = longitude?.reference_system ?? latitude?.reference_system ?? 4326;
    const refCode = typeof rawRef === 'string' ? (normalizeCRSCode(rawRef) ?? extractWktEpsgCode(rawRef) ?? rawRef)
      : record(rawRef) ? extractProjJsonCRS(rawRef) : rawRef;
    const crs = resolveRegisteredProjection(refCode);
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
  const line = geometry instanceof LineString ? geometry.getCoordinates() : undefined;
  if ((!polygons && !line) || source === target || !(resolution > 0)) return geometry.clone().transform(source, target);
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
  if (line) return new LineString(ring(line));
  const projected = polygons!.map(rings => rings.map(ring));
  return geometry instanceof Polygon ? new Polygon(projected[0]!) : new MultiPolygon(projected);
}

const geometryKeys = new WeakMap<Geometry, { revision: number; key: string }>();
const hashScratch = new Float64Array(1);
const hashWords = new Uint32Array(hashScratch.buffer);

/** Identity of a geometry's XY coordinates and structure, ignoring Z/M; cached until the geometry changes. */
export function mapGeometryKey(geometry: Geometry): string {
  const cached = geometryKeys.get(geometry);
  if (cached?.revision === geometry.getRevision()) return cached.key;
  const key = geometryKey(geometry);
  geometryKeys.set(geometry, { revision: geometry.getRevision(), key });
  return key;
}

function geometryKey(geometry: Geometry): string {
  if (geometry instanceof GeometryCollection) return `${geometry.getType()}(${geometry.getGeometriesArray().map(geometryKey).join(';')})`;
  if (!(geometry instanceof SimpleGeometry)) return JSON.stringify(new GeoJSON().writeGeometryObject(geometry));
  const flat = geometry.getFlatCoordinates();
  const stride = geometry.getStride();
  // Two independent 32-bit FNV-1a streams over the XY float64 bits; -0 is normalised like JSON did.
  let first = 0x811c9dc5, second = 0x01000193 ^ flat.length / stride;
  for (let index = 0; index < flat.length; index += stride) {
    for (let axis = 0; axis < 2; axis++) {
      const coordinate = flat[index + axis]!;
      hashScratch[0] = coordinate === 0 ? 0 : coordinate;
      for (let half = 0; half < 2; half++) {
        const word = hashWords[half]!;
        first = Math.imul(first ^ word, 0x01000193);
        second = Math.imul(second ^ (word >>> 16 | word << 16), 0x01000193) ^ (second >>> 13);
      }
    }
  }
  const ends = 'getEndss' in geometry && typeof geometry.getEndss === 'function' ? JSON.stringify((geometry.getEndss() as number[][]).map(ends => ends.map(end => end / stride)))
    : 'getEnds' in geometry && typeof geometry.getEnds === 'function' ? JSON.stringify((geometry.getEnds() as number[]).map(end => end / stride)) : '';
  return `${geometry.getType()}|${flat.length / stride}|${ends}|${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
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
  const selectedProjection = targetProjection === undefined ? (inFinland ? 'EPSG:3067' : 'EPSG:4326') : resolveRegisteredProjection(targetProjection);
  if (!selectedProjection) throw new Error(`Unknown map projection: ${targetProjection}. Register the projection before using it.`);
  return { extent: inFinland ? [...finlandExtent] : extent, projection: selectedProjection };
}

/**
 * Dissolves axis-aligned rectangles in a shared CRS into their exact outer boundary (`Polygon` or `MultiPolygon`),
 * removing interior seams while preserving non-rectangular outlines, disconnected parts and holes.
 */
export function unionExtents(extents: readonly Extent[]): Polygon | MultiPolygon {
  const valid = extents.filter(extent => extent.length >= 4 && extent[2]! > extent[0]! && extent[3]! > extent[1]!);
  if (valid.length <= 1) return fromExtent(valid[0] ?? extents[0]!);
  const xs = [...new Set(valid.flatMap(extent => [extent[0]!, extent[2]!]))].sort((a, b) => a - b);
  const ys = [...new Set(valid.flatMap(extent => [extent[1]!, extent[3]!]))].sort((a, b) => a - b);
  const nx = xs.length - 1, ny = ys.length - 1, stride = nx + 1;
  const xIndex = new Map(xs.map((value, index) => [value, index]));
  const yIndex = new Map(ys.map((value, index) => [value, index]));
  const filled = new Uint8Array(nx * ny);
  for (const [x0, y0, x1, y1] of valid) {
    const ix0 = xIndex.get(x0!)!, ix1 = xIndex.get(x1!)!, iy0 = yIndex.get(y0!)!, iy1 = yIndex.get(y1!)!;
    for (let iy = iy0; iy < iy1; iy++) filled.fill(1, iy * nx + ix0, iy * nx + ix1);
  }
  const has = (ix: number, iy: number) => ix >= 0 && ix < nx && iy >= 0 && iy < ny && filled[iy * nx + ix] === 1;
  // Directed boundary edges keep filled cells on the left (CCW outer rings, CW holes).
  type Edge = { from: number; to: number; dir: number; used: boolean };
  const outgoing = new Map<number, Edge[]>();
  const add = (fx: number, fy: number, tx: number, ty: number, dir: number) => {
    const from = fy * stride + fx, to = ty * stride + tx;
    const list = outgoing.get(from);
    const edge: Edge = { from, to, dir, used: false };
    if (list) list.push(edge); else outgoing.set(from, [edge]);
  };
  for (let iy = 0; iy < ny; iy++) for (let ix = 0; ix < nx; ix++) {
    if (!filled[iy * nx + ix]) continue;
    if (!has(ix, iy - 1)) add(ix, iy, ix + 1, iy, 0);
    if (!has(ix + 1, iy)) add(ix + 1, iy, ix + 1, iy + 1, 1);
    if (!has(ix, iy + 1)) add(ix + 1, iy + 1, ix, iy + 1, 2);
    if (!has(ix - 1, iy)) add(ix, iy + 1, ix, iy, 3);
  }
  const outers: { ring: number[][]; area: number; polygon: Polygon; holes: number[][][] }[] = [];
  const holes: { ring: number[][]; probe: [number, number] }[] = [];
  for (const edges of outgoing.values()) for (const start of edges) {
    if (start.used) continue;
    const loop: Edge[] = [];
    let current: Edge | undefined = start;
    while (current && !current.used) {
      current.used = true;
      loop.push(current);
      const next: Edge[] | undefined = outgoing.get(current.to)?.filter(edge => !edge.used);
      if (!next?.length) break;
      // At a diagonal-touch vertex (out-degree 2), turning left keeps the two touching components separate and simple.
      const left: number = (current.dir + 1) & 3;
      current = next.length === 1 ? next[0] : next.find(edge => edge.dir === left) ?? next[0];
    }
    const ring: number[][] = [];
    for (let index = 0; index < loop.length; index++) {
      const edge = loop[index]!, previous = loop[(index - 1 + loop.length) % loop.length]!;
      if (edge.dir !== previous.dir) ring.push([xs[edge.from % stride]!, ys[Math.floor(edge.from / stride)]!]);
    }
    if (ring.length < 3) continue;
    ring.push([...ring[0]!]);
    let twiceArea = 0;
    for (let index = 0; index < ring.length - 1; index++) {
      const [ax, ay] = ring[index]!, [bx, by] = ring[index + 1]!;
      twiceArea += ax! * by! - bx! * ay!;
    }
    if (twiceArea > 0) outers.push({ ring, area: twiceArea / 2, polygon: new Polygon([ring]), holes: [] });
    else if (twiceArea < 0) {
      const first = loop[0]!;
      const fx = first.from % stride, fy = Math.floor(first.from / stride);
      const cx = first.dir === 0 || first.dir === 1 ? fx : fx - 1;
      const cy = first.dir === 1 || first.dir === 2 ? fy : fy - 1;
      holes.push({ ring, probe: [(xs[cx]! + xs[cx + 1]!) / 2, (ys[cy]! + ys[cy + 1]!) / 2] });
    }
  }
  outers.sort((left, right) => left.area - right.area);
  for (const hole of holes) {
    const parent = outers.find(outer => outer.polygon.intersectsCoordinate(hole.probe));
    parent?.holes.push(hole.ring);
  }
  return outers.length === 1 ? new Polygon([outers[0]!.ring, ...outers[0]!.holes])
    : new MultiPolygon(outers.map(outer => [outer.ring, ...outer.holes]));
}
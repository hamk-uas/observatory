import { isRecord as record } from '@observatory/data/utils';
import type { GeometryFeature } from './geometry';
import { normalizeCustomPolygons, isOgcSimplePolygons, toRfcOgcPolygons, type PolygonRings, type WindingRule } from './polygon-normalize';

export { hasSelfIntersection, isOgcSimplePolygons, normalizeCustomPolygons, toRfcOgcPolygons, type PolygonRings, type WindingRule } from './polygon-normalize';

/** Supported custom geometry creation modes. */
export type CustomPolygonMode = 'rectangle' | 'polygon' | 'geojson';

/** A WGS84 `[longitude, latitude]` coordinate pair in degrees. */
export type LonLat = readonly [number, number];

export interface RectangleBoundsInput {
  minLon: string;
  maxLon: string;
  minLat: string;
  maxLat: string;
}

export interface CornerInput {
  lon: string;
  lat: string;
}

export interface PolygonPartDraft {
  outer: CornerInput[];
  holes: CornerInput[][];
}

export interface ActivePolygonTarget {
  partIndex: number;
  holeIndex?: number;
}

export interface MapHoverTarget {
  kind: 'corner' | 'edge';
  /** Index into the active ring's valid vertices (or edges). */
  index: number;
}

/** Live WGS84 preview state rendered on the map while authoring a custom geometry. */
export interface CustomPolygonPreview {
  mode: CustomPolygonMode;
  points: readonly LonLat[];
  /** Open path connecting placed vertices of the active ring in order. */
  polyline?: readonly LonLat[];
  /** Whether the active ring being edited (`points`/`polyline`) is a hole. */
  activeIsHole?: boolean;
  /** Consolidated covered polygons (each `[outer, ...holes]`) for live map fill rendering. */
  polygons?: readonly PolygonRings[];
  /** Raw valid hole outlines across all parts, rendered stroke-only in a distinct hole color. */
  holeOutlines?: readonly (readonly LonLat[])[];
  /** Ghost preview of the active ring if a new vertex were added at the hovered cursor position. */
  hoverRing?: readonly LonLat[];
  /** Whether `hoverRing` previews a hole rather than an outer ring. */
  hoverIsHole?: boolean;
  /** Currently hovered/focused corner coordinate to emphasize on the map. */
  highlightedPoint?: LonLat;
  /** Index of an edge on the active ring highlighted for click-to-insert. */
  highlightedEdgeIndex?: number;
}

export function isValidLon(value: number): boolean {
  return Number.isFinite(value) && value >= -180 && value <= 180;
}

export function isValidLat(value: number): boolean {
  return Number.isFinite(value) && value >= -90 && value <= 90;
}

export function parseCoordinate(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : undefined;
}

export function formatCoordinate(value: number, precision = 5): string {
  if (!Number.isFinite(value)) return '';
  const rounded = Number(value.toFixed(precision));
  return String(Object.is(rounded, -0) ? 0 : rounded);
}

export function clampLonLat(coordinate: LonLat): [number, number] {
  return [
    Math.max(-180, Math.min(180, coordinate[0])),
    Math.max(-90, Math.min(90, coordinate[1])),
  ];
}

function polygonArea2(coordinates: readonly LonLat[]): number {
  let sum = 0;
  for (let index = 0; index < coordinates.length; index++) {
    const [x1, y1] = coordinates[index]!;
    const [x2, y2] = coordinates[(index + 1) % coordinates.length]!;
    sum += x1 * y2 - x2 * y1;
  }
  return Math.abs(sum);
}

function formatRing(coordinates: readonly LonLat[], precision: number): string {
  const open = coordinates.length > 1
    && coordinates[0]![0] === coordinates.at(-1)![0]
    && coordinates[0]![1] === coordinates.at(-1)![1]
    ? coordinates.slice(0, -1)
    : coordinates;
  return open.flatMap(([lon, lat]) => [formatCoordinate(lon, precision), formatCoordinate(lat, precision)]).join(',');
}

function parseRing(raw: string): readonly LonLat[] | undefined {
  const parts = raw.split(',');
  if (parts.length < 6 || parts.length % 2 !== 0) return undefined;
  const coordinates: [number, number][] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const lon = parseCoordinate(parts[index]!);
    const lat = parseCoordinate(parts[index + 1]!);
    if (lon === undefined || lat === undefined || !isValidLon(lon) || !isValidLat(lat)) return undefined;
    coordinates.push([lon, lat]);
  }
  if (coordinates.length > 1
    && coordinates[0]![0] === coordinates.at(-1)![0]
    && coordinates[0]![1] === coordinates.at(-1)![1]) {
    coordinates.pop();
  }
  if (coordinates.length < 3 || !(polygonArea2(coordinates) > 0)) return undefined;
  return coordinates;
}

function closeRing(coordinates: readonly LonLat[]): number[][] {
  const first = coordinates[0]!;
  const last = coordinates.at(-1)!;
  return first[0] === last[0] && first[1] === last[1]
    ? coordinates.map(([lon, lat]) => [lon, lat])
    : [...coordinates.map(([lon, lat]) => [lon, lat]), [first[0], first[1]]];
}

/** Formats a WGS84 rectangle as `rect(minLon,minLat,maxLon,maxLat)` so editing reopens rectangle mode. */
export function formatRectDefinition(bounds: readonly [number, number, number, number], precision = 6): string {
  const [minLon, minLat, maxLon, maxLat] = bounds;
  return `rect(${[minLon, minLat, maxLon, maxLat].map(value => formatCoordinate(value, precision)).join(',')})`;
}

/** Parses `rect(minLon,minLat,maxLon,maxLat)` into validated WGS84 bounds. */
export function parseRectDefinition(definition: string): readonly [number, number, number, number] | undefined {
  const match = /^rect\(([^()]+)\)$/.exec(definition);
  if (!match) return undefined;
  const parts = match[1]!.split(',');
  if (parts.length !== 4) return undefined;
  const nums = parts.map(parseCoordinate);
  if (nums.some(value => value === undefined)) return undefined;
  const [minLon, minLat, maxLon, maxLat] = nums as [number, number, number, number];
  if (!isValidLon(minLon) || !isValidLon(maxLon) || !isValidLat(minLat) || !isValidLat(maxLat)
    || !(minLon < maxLon) || !(minLat < maxLat)) return undefined;
  return [minLon, minLat, maxLon, maxLat];
}

/** Converts `[minLon, minLat, maxLon, maxLat]` to a CCW WGS84 4-vertex ring. */
export function rectToRing(bounds: readonly [number, number, number, number]): readonly LonLat[] {
  const [minLon, minLat, maxLon, maxLat] = bounds;
  return [[minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat]];
}

/** Formats one or more WGS84 polygons (with optional holes) as `polygon(...)` or `multipolygon(...)`. */
export function formatCustomGeometryDefinition(polygons: readonly PolygonRings[], precision = 6): string {
  const formatPart = (rings: PolygonRings) => rings.map(ring => formatRing(ring, precision)).join(';');
  if (polygons.length === 1) return `polygon(${formatPart(polygons[0]!)})`;
  return `multipolygon(${polygons.map(formatPart).join('|')})`;
}

/** Formats a single WGS84 polygon ring as an inline `polygon(lon1,lat1,...)` geometry definition. */
export function formatPolygonDefinition(coordinates: readonly LonLat[], precision = 6): string {
  return formatCustomGeometryDefinition([[coordinates]], precision);
}

/** Parses an inline `polygon(outer;hole1;...)` or `multipolygon(part1|part2)` WGS84 geometry definition. */
export function parseCustomGeometryDefinition(definition: string): readonly PolygonRings[] | undefined {
  const poly = /^polygon\(([^()]+)\)$/.exec(definition);
  if (poly) {
    const rings = poly[1]!.split(';').map(parseRing);
    if (!rings.length || rings.some(ring => !ring)) return undefined;
    return [rings as readonly (readonly LonLat[])[]];
  }
  const multi = /^multipolygon\(([^()]+)\)$/.exec(definition);
  if (!multi) return undefined;
  const parts = multi[1]!.split('|').map(part => {
    const rings = part.split(';').map(parseRing);
    return rings.length && rings.every(Boolean) ? (rings as readonly (readonly LonLat[])[]) : undefined;
  });
  if (parts.length < 1 || parts.some(part => !part)) return undefined;
  return parts as readonly PolygonRings[];
}

/** Parses a single-ring `polygon(lon1,lat1,...)` WGS84 geometry definition. */
export function parsePolygonDefinition(definition: string): readonly LonLat[] | undefined {
  const parsed = parseCustomGeometryDefinition(definition);
  return parsed?.length === 1 && parsed[0]!.length === 1 ? parsed[0]![0] : undefined;
}

/** Converts one or more WGS84 polygons (with optional holes) into a GeoJSON Polygon or MultiPolygon Feature. */
export function customGeometryToFeature(polygons: readonly PolygonRings[]): GeometryFeature {
  if (polygons.length === 1) {
    return {
      type: 'Feature',
      geometry: { type: 'Polygon', coordinates: polygons[0]!.map(closeRing) },
      properties: null,
    };
  }
  return {
    type: 'Feature',
    geometry: { type: 'MultiPolygon', coordinates: polygons.map(rings => rings.map(closeRing)) },
    properties: null,
  };
}

/** Converts an open or closed WGS84 coordinate ring into a GeoJSON Polygon Feature. */
export function polygonDefinitionToFeature(coordinates: readonly LonLat[]): GeometryFeature {
  return customGeometryToFeature([[coordinates]]);
}

function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

/** Formats an `http(s)` GeoJSON URL as an inline `geojson(<encodedUrl>)` geometry definition. */
export function formatGeoJsonUrlDefinition(href: string): string {
  const trimmed = href.trim();
  if (!isHttpUrl(trimmed)) throw new Error('GeoJSON URL must be a valid http(s) URL.');
  return `geojson(${encodeURIComponent(trimmed).replaceAll('(', '%28').replaceAll(')', '%29')})`;
}

/** Parses an inline `geojson(<encodedUrl>)` geometry definition into its `http(s)` URL. */
export function parseGeoJsonUrlDefinition(definition: string): string | undefined {
  const match = /^geojson\(([^()]+)\)$/.exec(definition);
  if (!match) return undefined;
  try {
    const href = decodeURIComponent(match[1]!);
    return isHttpUrl(href) ? href : undefined;
  } catch {
    return undefined;
  }
}

/** Derives a human-readable default layer name from a GeoJSON filename or URL. */
export function geoJsonDisplayName(source: string): string | undefined {
  const clean = source.split(/[?#]/)[0] ?? '';
  const segment = clean.split(/[/\\]/).pop() ?? '';
  try {
    const decoded = decodeURIComponent(segment).replace(/\.(geo)?json$/i, '').trim();
    return decoded || undefined;
  } catch {
    const stripped = segment.replace(/\.(geo)?json$/i, '').trim();
    return stripped || undefined;
  }
}

function extractGeoJsonRing(value: unknown): LonLat[] | undefined {
  if (!Array.isArray(value) || value.length < 4) return undefined;
  const coordinates: [number, number][] = [];
  for (const position of value) {
    if (!Array.isArray(position) || position.length < 2) return undefined;
    const lon = position[0], lat = position[1];
    if (typeof lon !== 'number' || typeof lat !== 'number' || !isValidLon(lon) || !isValidLat(lat)) return undefined;
    coordinates.push([lon, lat]);
  }
  const first = coordinates[0]!, last = coordinates.at(-1)!;
  if (first[0] === last[0] && first[1] === last[1]) coordinates.pop();
  if (coordinates.length < 3 || !(polygonArea2(coordinates) > 0)) return undefined;
  return coordinates;
}

function extractGeoJsonPolygonRings(value: unknown): PolygonRings | undefined {
  if (!Array.isArray(value) || !value.length) return undefined;
  const rings: LonLat[][] = [];
  for (const ring of value) {
    const parsed = extractGeoJsonRing(ring);
    if (!parsed) return undefined;
    rings.push(parsed);
  }
  return rings;
}

/**
 * Extracts all valid WGS84 `Polygon` and `MultiPolygon` geometries from a GeoJSON FeatureCollection,
 * Feature, GeometryCollection, Polygon, or MultiPolygon.
 */
export function parseGeoJsonPolygons(value: unknown): PolygonRings[] {
  if (!record(value) || typeof value.type !== 'string') return [];
  switch (value.type) {
    case 'FeatureCollection':
      return Array.isArray(value.features) ? value.features.flatMap(parseGeoJsonPolygons) : [];
    case 'Feature':
      return parseGeoJsonPolygons(value.geometry);
    case 'GeometryCollection':
      return Array.isArray(value.geometries) ? value.geometries.flatMap(parseGeoJsonPolygons) : [];
    case 'Polygon': {
      const rings = extractGeoJsonPolygonRings(value.coordinates);
      return rings ? [rings] : [];
    }
    case 'MultiPolygon': {
      if (!Array.isArray(value.coordinates)) return [];
      const result: PolygonRings[] = [];
      for (const polygon of value.coordinates) {
        const rings = extractGeoJsonPolygonRings(polygon);
        if (rings) result.push(rings);
      }
      return result;
    }
    default:
      return [];
  }
}

export function emptyRectangleBounds(): RectangleBoundsInput {
  return { minLon: '', maxLon: '', minLat: '', maxLat: '' };
}

/** Populates WGS84 min/max rectangle bounds text fields from `[lon1, lat1, lon2, lat2]`. */
export function rectangleBoundsFromDrag(bounds: readonly [number, number, number, number], precision = 5): RectangleBoundsInput {
  const [lon1, lat1] = clampLonLat([bounds[0], bounds[1]]);
  const [lon2, lat2] = clampLonLat([bounds[2], bounds[3]]);
  return {
    minLon: formatCoordinate(Math.min(lon1, lon2), precision),
    maxLon: formatCoordinate(Math.max(lon1, lon2), precision),
    minLat: formatCoordinate(Math.min(lat1, lat2), precision),
    maxLat: formatCoordinate(Math.max(lat1, lat2), precision),
  };
}

/** Builds a live WGS84 map preview (valid corner points and closed rectangle when complete) from min/max bounds. */
export function rectanglePreview(bounds: RectangleBoundsInput): CustomPolygonPreview {
  const minLon = parseCoordinate(bounds.minLon);
  const maxLon = parseCoordinate(bounds.maxLon);
  const minLat = parseCoordinate(bounds.minLat);
  const maxLat = parseCoordinate(bounds.maxLat);
  const lons = [minLon, maxLon].filter((value): value is number => value !== undefined && isValidLon(value));
  const lats = [minLat, maxLat].filter((value): value is number => value !== undefined && isValidLat(value));
  const points: [number, number][] = [];
  for (const lat of lats) {
    for (const lon of lons) {
      if (!points.some(([x, y]) => x === lon && y === lat)) points.push([lon, lat]);
    }
  }
  if (minLon !== undefined && maxLon !== undefined && minLat !== undefined && maxLat !== undefined
    && isValidLon(minLon) && isValidLon(maxLon) && isValidLat(minLat) && isValidLat(maxLat)
    && minLon < maxLon && minLat < maxLat) {
    const ring: readonly LonLat[] = [[minLon, minLat], [maxLon, minLat], [maxLon, maxLat], [minLon, maxLat]];
    return {
      mode: 'rectangle',
      points: [[minLon, maxLat], [maxLon, maxLat], [maxLon, minLat], [minLon, minLat]],
      polygons: [[ring]],
    };
  }
  return { mode: 'rectangle', points };
}

/** Returns the validated `[minLon, minLat, maxLon, maxLat]` bounds for a rectangle, or `undefined` if invalid. */
export function rectangleBounds(bounds: RectangleBoundsInput): readonly [number, number, number, number] | undefined {
  const minLon = parseCoordinate(bounds.minLon);
  const maxLon = parseCoordinate(bounds.maxLon);
  const minLat = parseCoordinate(bounds.minLat);
  const maxLat = parseCoordinate(bounds.maxLat);
  if (minLon === undefined || maxLon === undefined || minLat === undefined || maxLat === undefined
    || !isValidLon(minLon) || !isValidLon(maxLon) || !isValidLat(minLat) || !isValidLat(maxLat)
    || !(minLon < maxLon) || !(minLat < maxLat)) return undefined;
  return [minLon, minLat, maxLon, maxLat];
}

/** Returns the validated 4-vertex WGS84 ring for a rectangle, or `undefined` if incomplete or invalid. */
export function rectangleCoordinates(bounds: RectangleBoundsInput): readonly LonLat[] | undefined {
  return rectanglePreview(bounds).polygons?.[0]?.[0];
}

/** Creates `count` empty vertex input rows (default 3) for authoring an arbitrary polygon. */
export function emptyPolygonVertices(count = 3): CornerInput[] {
  return Array.from({ length: count }, () => ({ lon: '', lat: '' }));
}

export function emptyPolygonParts(): PolygonPartDraft[] {
  return [{ outer: emptyPolygonVertices(3), holes: [] }];
}

/** Converts stored polygon rings back into editable `PolygonPartDraft[]` inputs. */
export function polygonPartsFromRings(polygons: readonly PolygonRings[], precision = 6): PolygonPartDraft[] {
  const toInputs = (ring: readonly LonLat[]): CornerInput[] =>
    ring.map(([lon, lat]) => ({ lon: formatCoordinate(lon, precision), lat: formatCoordinate(lat, precision) }));
  return polygons.map(rings => ({
    outer: toInputs(rings[0]!),
    holes: rings.slice(1).map(toInputs),
  }));
}

/**
 * Inserts a clicked WGS84 coordinate at `insertAt` (above the movable "+ Add corner" button):
 * - When `insertAt` is at the end (`>= vertices.length`), fills the first empty row if any, else appends.
 * - Otherwise, if the row immediately above `insertAt` is empty, fills it; else splices a new row at `insertAt`.
 * Returns the updated vertices and the new button slot position (`nextSlot`).
 */
export function insertPolygonPointAt(
  vertices: readonly CornerInput[],
  point: LonLat,
  insertAt: number,
  precision = 5,
): { vertices: CornerInput[]; nextSlot: number } {
  const [lon, lat] = clampLonLat(point);
  const entry: CornerInput = { lon: formatCoordinate(lon, precision), lat: formatCoordinate(lat, precision) };
  const clamped = Math.max(0, Math.min(vertices.length, insertAt));
  if (clamped === vertices.length) {
    const emptyIndex = vertices.findIndex(vertex => vertex.lon.trim() === '' && vertex.lat.trim() === '');
    if (emptyIndex >= 0) {
      return {
        vertices: vertices.map((vertex, index) => index === emptyIndex ? entry : vertex),
        nextSlot: vertices.length,
      };
    }
    return { vertices: [...vertices, entry], nextSlot: vertices.length + 1 };
  }
  const above = clamped > 0 ? vertices[clamped - 1] : undefined;
  if (above && above.lon.trim() === '' && above.lat.trim() === '') {
    return {
      vertices: vertices.map((vertex, index) => index === clamped - 1 ? entry : vertex),
      nextSlot: clamped,
    };
  }
  const next = [...vertices];
  next.splice(clamped, 0, entry);
  return { vertices: next, nextSlot: clamped + 1 };
}

/** Updates the valid vertex at `validIndex` (matching `polygonPreview.points[validIndex]`) to `point`. */
export function moveValidPolygonPoint(
  vertices: readonly CornerInput[],
  validIndex: number,
  point: LonLat,
  precision = 5,
): CornerInput[] {
  const [lon, lat] = clampLonLat(point);
  let seen = 0;
  return vertices.map(vertex => {
    const pLon = parseCoordinate(vertex.lon), pLat = parseCoordinate(vertex.lat);
    if (pLon !== undefined && pLat !== undefined && isValidLon(pLon) && isValidLat(pLat)) {
      if (seen++ === validIndex) {
        return { lon: formatCoordinate(lon, precision), lat: formatCoordinate(lat, precision) };
      }
    }
    return vertex;
  });
}

/**
 * Populates the first empty vertex row with a clicked WGS84 coordinate, or appends a new row when
 * every existing row already has input.
 */
export function appendPolygonPoint(vertices: readonly CornerInput[], point: LonLat, precision = 5): CornerInput[] {
  const [lon, lat] = clampLonLat(point);
  const entry: CornerInput = { lon: formatCoordinate(lon, precision), lat: formatCoordinate(lat, precision) };
  const emptyIndex = vertices.findIndex(vertex => vertex.lon.trim() === '' && vertex.lat.trim() === '');
  if (emptyIndex >= 0) return vertices.map((vertex, index) => index === emptyIndex ? entry : vertex);
  return [...vertices, entry];
}

function parseRingInputs(vertices: readonly CornerInput[], highlightedIndex?: number): {
  points: [number, number][];
  ring?: [number, number][];
  highlightedPoint?: [number, number];
  hasPartial: boolean;
  hasInvalid: boolean;
} {
  const points: [number, number][] = [];
  let highlightedPoint: [number, number] | undefined;
  let hasPartial = false;
  let hasInvalid = false;
  vertices.forEach((vertex, index) => {
    const lonFilled = vertex.lon.trim() !== '';
    const latFilled = vertex.lat.trim() !== '';
    if (lonFilled !== latFilled) hasPartial = true;
    const lon = lonFilled ? parseCoordinate(vertex.lon) : undefined;
    const lat = latFilled ? parseCoordinate(vertex.lat) : undefined;
    if (lonFilled && (lon === undefined || !isValidLon(lon))) hasInvalid = true;
    if (latFilled && (lat === undefined || !isValidLat(lat))) hasInvalid = true;
    if (lon !== undefined && lat !== undefined && isValidLon(lon) && isValidLat(lat)) {
      const point: [number, number] = [lon, lat];
      points.push(point);
      if (index === highlightedIndex) highlightedPoint = point;
    }
  });
  const ring = !hasPartial && !hasInvalid && points.length >= 3 && polygonArea2(points) > 0 ? points : undefined;
  return { points, ring, highlightedPoint, hasPartial, hasInvalid };
}

/** Builds a live WGS84 map preview for a multipolygon draft (all parts/holes, active ring points/edges, hover rubber-band, and highlighted corner/edge). */
export function multipolygonPreview(
  parts: readonly PolygonPartDraft[],
  target: ActivePolygonTarget,
  highlightedIndex?: number,
  hoverPoint?: LonLat,
  insertIndex?: number,
  highlightedEdgeIndex?: number,
): CustomPolygonPreview {
  const completedPolygons: PolygonRings[] = [];
  const holeOutlines: (readonly LonLat[])[] = [];
  let activePoints: [number, number][] = [];
  let activeVerticesRaw: readonly CornerInput[] = [];
  let activeRingComplete = false;
  let highlightedPoint: [number, number] | undefined;

  parts.forEach((part, partIndex) => {
    const isOuterActive = partIndex === target.partIndex && target.holeIndex === undefined;
    const outerParsed = parseRingInputs(part.outer, isOuterActive ? highlightedIndex : undefined);
    if (isOuterActive) {
      activePoints = outerParsed.points;
      activeVerticesRaw = part.outer;
      activeRingComplete = !!outerParsed.ring;
      highlightedPoint = outerParsed.highlightedPoint;
    }
    const validHoles: [number, number][][] = [];
    part.holes.forEach((hole, holeIndex) => {
      const isHoleActive = partIndex === target.partIndex && target.holeIndex === holeIndex;
      const holeParsed = parseRingInputs(hole, isHoleActive ? highlightedIndex : undefined);
      if (isHoleActive) {
        activePoints = holeParsed.points;
        activeVerticesRaw = hole;
        activeRingComplete = !!holeParsed.ring;
        highlightedPoint = holeParsed.highlightedPoint;
      }
      if (holeParsed.ring) {
        validHoles.push(holeParsed.ring);
        holeOutlines.push(holeParsed.ring);
      }
    });
    if (outerParsed.ring) completedPolygons.push([outerParsed.ring, ...validHoles]);
  });

  // Consolidate completed polygons with the OpenLayers non-zero rule so holes extending outside their
  // parent part never show as filled area in the live preview.
  const previewPolygons = completedPolygons.length
    ? (holeOutlines.length || completedPolygons.length > 1
      ? toRfcOgcPolygons(completedPolygons, 'nonzero').polygons
      : completedPolygons)
    : [];
  const activeIsHole = target.holeIndex !== undefined;
  const polyline = !activeRingComplete && activePoints.length >= 2 ? activePoints : undefined;
  let hoverRing: LonLat[] | undefined;
  if (hoverPoint && activePoints.length >= 1) {
    if (insertIndex !== undefined) {
      // Map raw row index to the count of valid vertices before it.
      let validBefore = 0;
      for (let i = 0; i < Math.min(insertIndex, activeVerticesRaw.length); i++) {
        const v = activeVerticesRaw[i]!;
        const lon = parseCoordinate(v.lon), lat = parseCoordinate(v.lat);
        if (lon !== undefined && lat !== undefined && isValidLon(lon) && isValidLat(lat)) validBefore++;
      }
      hoverRing = [...activePoints];
      hoverRing.splice(validBefore, 0, hoverPoint);
    } else {
      hoverRing = [...activePoints, hoverPoint];
    }
  }
  return {
    mode: 'polygon',
    points: activePoints,
    ...(activeIsHole ? { activeIsHole: true } : {}),
    ...(polyline ? { polyline } : {}),
    ...(previewPolygons.length ? { polygons: previewPolygons } : {}),
    ...(holeOutlines.length ? { holeOutlines } : {}),
    ...(hoverRing ? { hoverRing, hoverIsHole: activeIsHole } : {}),
    ...(highlightedPoint ? { highlightedPoint } : {}),
    ...(highlightedEdgeIndex !== undefined ? { highlightedEdgeIndex } : {}),
  };
}

/** Validates all parts and holes of a multipolygon draft, returning raw polygons or `undefined` if any part/hole is incomplete or invalid. */
export function multipolygonCoordinates(parts: readonly PolygonPartDraft[]): PolygonRings[] | undefined {
  if (!parts.length) return undefined;
  const result: PolygonRings[] = [];
  for (const part of parts) {
    const outer = parseRingInputs(part.outer);
    if (!outer.ring) return undefined;
    const rings: (readonly LonLat[])[] = [outer.ring];
    for (const hole of part.holes) {
      const parsedHole = parseRingInputs(hole);
      if (!parsedHole.ring) return undefined;
      rings.push(parsedHole.ring);
    }
    result.push(rings);
  }
  return result;
}

/** Normalizes validated multipolygon parts using `rule` (`'nonzero'` by default). */
export function finalizeCustomPolygons(parts: readonly PolygonPartDraft[], rule: WindingRule = 'nonzero'): PolygonRings[] | undefined {
  const raw = multipolygonCoordinates(parts);
  if (!raw) return undefined;
  const { polygons } = toRfcOgcPolygons(raw, rule);
  return polygons.length ? polygons : undefined;
}

/** Builds a live WGS84 map preview for a single polygon ring. */
export function polygonPreview(vertices: readonly CornerInput[], highlightedIndex?: number, hoverPoint?: LonLat): CustomPolygonPreview {
  return multipolygonPreview([{ outer: [...vertices], holes: [] }], { partIndex: 0 }, highlightedIndex, hoverPoint);
}

/** Returns the validated WGS84 vertex ring for a single polygon, or `undefined` if incomplete or degenerate. */
export function polygonCoordinates(vertices: readonly CornerInput[]): readonly LonLat[] | undefined {
  return multipolygonCoordinates([{ outer: [...vertices], holes: [] }])?.[0]?.[0];
}

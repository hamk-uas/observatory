import { isRecord as record } from '@observatory/data/utils';
import { customGeometryToFeature, geoJsonDisplayName, isOgcSimplePolygons, parseCustomGeometryDefinition, parseGeoJsonPolygons, parseGeoJsonUrlDefinition, parseRectDefinition, rectToRing, toRfcOgcPolygons, type PolygonRings, type WindingRule } from './custom-polygon';
/** A GeoJSON Feature with a WGS84 (CRS84) geometry. */
export interface GeometryFeature { type: 'Feature'; geometry: Record<string, unknown>; properties?: Record<string, unknown> | null }
export interface LoadedGeometry { title: string; features: GeometryFeature[]; convertedEvenOdd?: boolean }
/** A host-provided loader returning GeoJSON in WGS84. A selector loads one named subset at a time. */
export interface BuiltinGeometrySelector { label: string; options: readonly { value: string; title: string }[] }
export interface BuiltinGeometry { title?: string; load: (selection?: string) => unknown; selector?: BuiltinGeometrySelector; metadata?: Readonly<Record<string, unknown>>; href?: string }
export type GeometryDefinition =
  | { type: 'builtin'; name: string; selection?: string }
  | { type: 'rect'; bounds: readonly [number, number, number, number] }
  | { type: 'polygon'; polygons: readonly PolygonRings[] }
  | { type: 'geojson'; href: string };

const namePattern = /^[A-Za-z0-9_-]+$/;
let libraries = 0;

/** A builtin layer offered for adding. Only geometries exist so far; rasters may follow. */
export interface BuiltinLayerOption { name: string; title: string; kind: 'geometry'; definition: string; selector?: BuiltinGeometrySelector }

/** Parses `builtin(...)`, `rect(...)`, inline `polygon(...)`/`multipolygon(...)`, or `geojson(<url>)`. */
export function parseGeometryDefinition(definition: string): GeometryDefinition | undefined {
  const match = /^builtin\(([A-Za-z0-9_-]+)(?:,([A-Za-z0-9_-]+))?\)$/.exec(definition);
  if (match) return { type: 'builtin', name: match[1]!, ...(match[2] ? { selection: match[2] } : {}) };
  const bounds = parseRectDefinition(definition);
  if (bounds) return { type: 'rect', bounds };
  const polygons = parseCustomGeometryDefinition(definition);
  if (polygons) return { type: 'polygon', polygons };
  const href = parseGeoJsonUrlDefinition(definition);
  return href ? { type: 'geojson', href } : undefined;
}

/**
 * Named geometries of one viewer context, referenced in layers as `builtin(<name>)` (see `createViewerContext`). The
 * names cannot change after creation; loaded features are cached per selection, and a failed load is retried.
 */
export interface GeometryLibrary {
  /** Identifies the geometry behind a definition in derived-result cache keys; 0 for unknown geometries. */
  revision(definition: string): number;
  /** The geometries offered for adding as layers. */
  list(): BuiltinLayerOption[];
  title(definition: string): string;
  source(definition: string): Pick<BuiltinGeometry, 'metadata' | 'href'> | undefined;
  /** Loads WGS84 features, cached separately per selection. */
  load(definition: string): Promise<LoadedGeometry>;
}

// Typed by the GeometryLibrary interface: instances stay assignable across copies of this package and through Vue's reactive types.
export const GeometryLibrary: new (geometries?: Readonly<Record<string, BuiltinGeometry>>) => GeometryLibrary = class implements GeometryLibrary {
  readonly #builtins: ReadonlyMap<string, BuiltinGeometry>;
  readonly #loaded = new Map<string, Promise<{ features: GeometryFeature[]; convertedEvenOdd?: boolean }>>();
  // Unique per library, so derived results cached across computations never mix geometries of two libraries.
  readonly #revision = ++libraries;

  constructor(geometries: Readonly<Record<string, BuiltinGeometry>> = {}) {
    for (const [name, geometry] of Object.entries(geometries)) {
      if (!namePattern.test(name)) throw new Error(`Invalid built-in geometry name: ${name}`);
      if (geometry.selector) {
        const values = geometry.selector.options.map(option => option.value);
        if (!geometry.selector.label.trim() || !values.length || new Set(values).size !== values.length
          || geometry.selector.options.some(option => !namePattern.test(option.value) || !option.title.trim())) throw new Error(`Invalid built-in geometry selector: ${name}`);
      }
    }
    this.#builtins = new Map(Object.entries(geometries));
  }

  /** Identifies the geometry behind a definition in derived-result cache keys; 0 for unknown geometries. */
  revision(definition: string): number {
    const parsed = parseGeometryDefinition(definition);
    if (!parsed) return 0;
    if (parsed.type === 'rect' || parsed.type === 'polygon' || parsed.type === 'geojson') return 1;
    return this.#builtins.has(parsed.name) ? this.#revision : 0;
  }

  /** The geometries offered for adding as layers. */
  list(): BuiltinLayerOption[] {
    return [...this.#builtins].map(([name, builtin]) => ({ name, title: builtin.title || name, kind: 'geometry', definition: `builtin(${name})`,
      ...(builtin.selector ? { selector: { label: builtin.selector.label, options: builtin.selector.options.map(option => ({ ...option })) } } : {}) }));
  }

  title(definition: string): string {
    const parsed = parseGeometryDefinition(definition);
    if (!parsed) return definition;
    if (parsed.type === 'rect') return 'Custom rectangle';
    if (parsed.type === 'polygon') return 'Custom polygon';
    if (parsed.type === 'geojson') return geoJsonDisplayName(parsed.href) ?? 'GeoJSON';
    const builtin = this.#builtins.get(parsed.name);
    return (parsed.selection ? builtin?.selector?.options.find(option => option.value === parsed.selection)?.title
      : builtin?.title) || (parsed.selection ? `${builtin?.title || parsed.name} (${parsed.selection})` : parsed.name) || definition;
  }

  source(definition: string): Pick<BuiltinGeometry, 'metadata' | 'href'> | undefined {
    const parsed = parseGeometryDefinition(definition);
    if (parsed?.type === 'geojson') return { href: parsed.href };
    return parsed?.type === 'builtin' ? this.#builtins.get(parsed.name) : undefined;
  }

  /** Loads WGS84 features, cached separately per selection. User-drawn polygons are consolidated to RFC+OGC (non-zero) on demand; remote GeoJSONs use GDAL even-odd. */
  async load(definition: string): Promise<LoadedGeometry> {
    const parsed = parseGeometryDefinition(definition);
    if (!parsed) throw new Error(`Invalid geometry definition: ${definition}`);
    if (parsed.type === 'rect') {
      return { title: this.title(definition), features: [customGeometryToFeature([[rectToRing(parsed.bounds)]])] };
    }
    if (parsed.type === 'polygon') {
      let pending = this.#loaded.get(definition);
      if (!pending) {
        pending = Promise.resolve().then(() => {
          const { polygons } = toRfcOgcPolygons(parsed.polygons, 'nonzero');
          return { features: [customGeometryToFeature(polygons)] };
        });
        this.#loaded.set(definition, pending);
      }
      const loaded = await pending;
      return { title: this.title(definition), features: loaded.features };
    }
    if (parsed.type === 'geojson') {
      let pending = this.#loaded.get(definition);
      if (!pending) {
        pending = fetch(parsed.href).then(async response => {
          if (!response.ok) throw new Error(`Failed to fetch GeoJSON (${response.status} ${response.statusText})`);
          const data: unknown = await response.json();
          const raw = parseGeoJsonPolygons(data);
          if (!raw.length) throw new Error('GeoJSON contains no valid WGS84 Polygon or MultiPolygon geometries.');
          const { polygons, selfIntersecting } = toRfcOgcPolygons(raw, 'evenodd');
          return { features: [customGeometryToFeature(polygons)], ...(selfIntersecting ? { convertedEvenOdd: true } : {}) };
        });
        const entry = pending;
        entry.catch(() => { if (this.#loaded.get(definition) === entry) this.#loaded.delete(definition); });
        this.#loaded.set(definition, pending);
      }
      const loaded = await pending;
      return { title: this.title(definition), features: loaded.features, ...(loaded.convertedEvenOdd ? { convertedEvenOdd: true } : {}) };
    }
    const builtin = this.#builtins.get(parsed.name);
    if (!builtin) throw new Error(`Unknown built-in geometry: ${parsed.name}`);
    if (builtin.selector ? !builtin.selector.options.some(option => option.value === parsed.selection) : parsed.selection !== undefined) {
      throw new Error(`Invalid selection for built-in geometry ${parsed.name}: ${parsed.selection ?? '(missing)'}`);
    }
    let pending = this.#loaded.get(definition);
    if (!pending) {
      pending = Promise.resolve().then(() => builtin.load(parsed.selection)).then(value => {
        const features = toFeatures(value);
        if (!features.length) throw new Error(`Built-in geometry ${parsed.name} has no GeoJSON geometries.`);
        return { features };
      });
      const entry = pending;
      entry.catch(() => { if (this.#loaded.get(definition) === entry) this.#loaded.delete(definition); });
      this.#loaded.set(definition, pending);
    }
    return { title: this.title(definition), features: (await pending).features };
  }
};


function toFeatures(value: unknown): GeometryFeature[] {
  if (!record(value)) return [];
  if (value.type === 'FeatureCollection' && Array.isArray(value.features)) return value.features.flatMap(toFeatures);
  if (value.type === 'Feature') return record(value.geometry) ? [value as unknown as GeometryFeature] : [];
  return typeof value.type === 'string' ? [{ type: 'Feature', geometry: value, properties: null }] : [];
}

function polygonsBbox(polygons: readonly PolygonRings[]): [number, number, number, number] {
  let minLon = Infinity, minLat = Infinity, maxLon = -Infinity, maxLat = -Infinity;
  for (const rings of polygons) {
    for (const ring of rings) {
      for (const [lon, lat] of ring) {
        if (lon < minLon) minLon = lon;
        if (lat < minLat) minLat = lat;
        if (lon > maxLon) maxLon = lon;
        if (lat > maxLat) maxLat = lat;
      }
    }
  }
  return [minLon, minLat, maxLon, maxLat];
}

export function geometryDownloadFilename(title: string): string {
  const slug = title
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'geometry';
  return `${slug}.geojson`;
}

/**
 * Formats a loaded geometry layer as an RFC 7946 + OGC Simple Features compliant WGS84 GeoJSON object
 * (counterclockwise exterior rings, clockwise interior holes, closed rings, `bbox`, and no `crs` member).
 * Non-conformant polygons are canonicalized using `windingRule` (`'nonzero'` for user-drawn polygons,
 * `'evenodd'` for external/built-in geometries).
 */
export function exportGeometryGeoJSON(
  loaded: LoadedGeometry,
  options: { name?: string; windingRule?: WindingRule } = {},
): Record<string, unknown> {
  const title = options.name ?? loaded.title;
  const rule: WindingRule = options.windingRule ?? 'evenodd';
  const entries = loaded.features
    .map(feature => ({ feature, polygons: parseGeoJsonPolygons(feature) }))
    .filter(entry => entry.polygons.length > 0)
    .map(entry => ({
      feature: entry.feature,
      polygons: toRfcOgcPolygons(entry.polygons, rule).polygons,
    }))
    .filter(entry => entry.polygons.length > 0);
  if (!entries.length) throw new Error('No geometry available to download.');

  if (entries.length === 1) {
    const { feature, polygons } = entries[0]!;
    return {
      type: 'Feature',
      bbox: polygonsBbox(polygons),
      properties: { ...(feature.properties ?? {}), name: title },
      geometry: customGeometryToFeature(polygons).geometry,
    };
  }

  const allPolygons = entries.flatMap(entry => entry.polygons);
  if (isOgcSimplePolygons(allPolygons)) {
    return {
      type: 'FeatureCollection',
      bbox: polygonsBbox(allPolygons),
      features: entries.map(({ feature, polygons }) => ({
        type: 'Feature',
        bbox: polygonsBbox(polygons),
        properties: feature.properties ? { ...feature.properties } : { name: title },
        geometry: customGeometryToFeature(polygons).geometry,
      })),
    };
  }

  // Dissolve overlapping or nested polygons across multi-feature inputs into a single OGC Simple Feature.
  const dissolved = toRfcOgcPolygons(allPolygons, rule).polygons;
  if (!dissolved.length) throw new Error('No geometry available to download.');
  return {
    type: 'Feature',
    bbox: polygonsBbox(dissolved),
    properties: { name: title },
    geometry: customGeometryToFeature(dissolved).geometry,
  };
}

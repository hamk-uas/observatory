import { isRecord as record } from '@observatory/data/utils';
import { customGeometryToFeature, geoJsonDisplayName, parseCustomGeometryDefinition, parseGeoJsonPolygons, parseGeoJsonUrlDefinition, type PolygonRings } from './custom-polygon';
/** A GeoJSON Feature with a WGS84 (CRS84) geometry. */
export interface GeometryFeature { type: 'Feature'; geometry: Record<string, unknown>; properties?: Record<string, unknown> | null }
export interface LoadedGeometry { title: string; features: GeometryFeature[] }
/** A host-provided loader returning GeoJSON in WGS84. A selector loads one named subset at a time. */
export interface BuiltinGeometrySelector { label: string; options: readonly { value: string; title: string }[] }
export interface BuiltinGeometry { title?: string; load: (selection?: string) => unknown; selector?: BuiltinGeometrySelector; metadata?: Readonly<Record<string, unknown>>; href?: string }
export type GeometryDefinition =
  | { type: 'builtin'; name: string; selection?: string }
  | { type: 'polygon'; polygons: readonly PolygonRings[] }
  | { type: 'geojson'; href: string };

const namePattern = /^[A-Za-z0-9_-]+$/;
let libraries = 0;

/** A builtin layer offered for adding. Only geometries exist so far; rasters may follow. */
export interface BuiltinLayerOption { name: string; title: string; kind: 'geometry'; definition: string; selector?: BuiltinGeometrySelector }

/** Parses `builtin(name)`, `builtin(name,selection)`, inline `polygon(...)`/`multipolygon(...)`, or `geojson(<url>)`. */
export function parseGeometryDefinition(definition: string): GeometryDefinition | undefined {
  const match = /^builtin\(([A-Za-z0-9_-]+)(?:,([A-Za-z0-9_-]+))?\)$/.exec(definition);
  if (match) return { type: 'builtin', name: match[1]!, ...(match[2] ? { selection: match[2] } : {}) };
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
  readonly #loaded = new Map<string, Promise<GeometryFeature[]>>();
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
    if (parsed.type === 'polygon' || parsed.type === 'geojson') return 1;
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

  /** Loads WGS84 features, cached separately per selection. */
  async load(definition: string): Promise<LoadedGeometry> {
    const parsed = parseGeometryDefinition(definition);
    if (!parsed) throw new Error(`Invalid geometry definition: ${definition}`);
    if (parsed.type === 'polygon') {
      return { title: this.title(definition), features: [customGeometryToFeature(parsed.polygons)] };
    }
    if (parsed.type === 'geojson') {
      let pending = this.#loaded.get(definition);
      if (!pending) {
        pending = fetch(parsed.href).then(async response => {
          if (!response.ok) throw new Error(`Failed to fetch GeoJSON (${response.status} ${response.statusText})`);
          const data: unknown = await response.json();
          const polygons = parseGeoJsonPolygons(data);
          if (!polygons.length) throw new Error('GeoJSON contains no valid WGS84 Polygon or MultiPolygon geometries.');
          return [customGeometryToFeature(polygons)];
        });
        const entry = pending;
        entry.catch(() => { if (this.#loaded.get(definition) === entry) this.#loaded.delete(definition); });
        this.#loaded.set(definition, pending);
      }
      return { title: this.title(definition), features: await pending };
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
        return features;
      });
      const entry = pending;
      entry.catch(() => { if (this.#loaded.get(definition) === entry) this.#loaded.delete(definition); });
      this.#loaded.set(definition, pending);
    }
    return { title: this.title(definition), features: await pending };
  }
};


function toFeatures(value: unknown): GeometryFeature[] {
  if (!record(value)) return [];
  if (value.type === 'FeatureCollection' && Array.isArray(value.features)) return value.features.flatMap(toFeatures);
  if (value.type === 'Feature') return record(value.geometry) ? [value as unknown as GeometryFeature] : [];
  return typeof value.type === 'string' ? [{ type: 'Feature', geometry: value, properties: null }] : [];
}

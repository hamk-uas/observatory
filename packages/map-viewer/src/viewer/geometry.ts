/** A GeoJSON Feature with a WGS84 (CRS84) geometry. */
export interface GeometryFeature { type: 'Feature'; geometry: Record<string, unknown>; properties?: Record<string, unknown> | null }
export interface LoadedGeometry { title: string; features: GeometryFeature[] }
/** A host-registered geometry: GeoJSON FeatureCollection, Feature or Geometry in WGS84 longitude/latitude. */
export interface BuiltinGeometry { title?: string; load: () => unknown; metadata?: Readonly<Record<string, unknown>>; href?: string }
export type GeometryDefinition = { type: 'builtin'; name: string };

const builtins = new Map<string, BuiltinGeometry>();
const loaded = new Map<string, Promise<GeometryFeature[]>>();
const namePattern = /^[A-Za-z0-9_-]+$/;

/** Registers a named geometry, referenced in layers as `builtin(<name>)`. Re-registering replaces it. */
export function registerBuiltinGeometry(name: string, geometry: BuiltinGeometry): void {
  if (!namePattern.test(name)) throw new Error(`Invalid builtin geometry name: ${name}`);
  builtins.set(name, geometry);
  loaded.delete(name);
}

/** A registered builtin layer offered for adding. Only geometries exist so far; rasters may follow. */
export interface BuiltinLayerOption { name: string; title: string; kind: 'geometry'; definition: string }

export function listBuiltinLayers(): BuiltinLayerOption[] {
  return [...builtins].map(([name, builtin]) => ({ name, title: builtin.title || name, kind: 'geometry', definition: `builtin(${name})` }));
}

/** Parses a geometry layer definition such as `builtin(finland_administrative)`; returns undefined for other values. */
export function parseGeometryDefinition(definition: string): GeometryDefinition | undefined {
  const match = /^builtin\(([^()]*)\)$/.exec(definition);
  return match && namePattern.test(match[1]!) ? { type: 'builtin', name: match[1]! } : undefined;
}

export function geometryTitle(definition: string): string {
  const parsed = parseGeometryDefinition(definition);
  return (parsed && builtins.get(parsed.name)?.title) || parsed?.name || definition;
}

export function geometrySource(definition: string): Pick<BuiltinGeometry, 'metadata' | 'href'> | undefined {
  const parsed = parseGeometryDefinition(definition);
  return parsed ? builtins.get(parsed.name) : undefined;
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toFeatures(value: unknown): GeometryFeature[] {
  if (!record(value)) return [];
  if (value.type === 'FeatureCollection' && Array.isArray(value.features)) return value.features.flatMap(toFeatures);
  if (value.type === 'Feature') return record(value.geometry) ? [value as unknown as GeometryFeature] : [];
  return typeof value.type === 'string' ? [{ type: 'Feature', geometry: value, properties: null }] : [];
}

/** Loads a geometry layer's GeoJSON features. Builtin loads are shared until the name is re-registered. */
export async function loadGeometry(definition: string): Promise<LoadedGeometry> {
  const parsed = parseGeometryDefinition(definition);
  if (!parsed) throw new Error(`Invalid geometry definition: ${definition}`);
  const builtin = builtins.get(parsed.name);
  if (!builtin) throw new Error(`Unknown builtin geometry: ${parsed.name}`);
  let pending = loaded.get(parsed.name);
  if (!pending) {
    pending = Promise.resolve().then(builtin.load).then(value => {
      const features = toFeatures(value);
      if (!features.length) throw new Error(`Builtin geometry ${parsed.name} has no GeoJSON geometries.`);
      return features;
    });
    const entry = pending;
    entry.catch(() => { if (loaded.get(parsed.name) === entry) loaded.delete(parsed.name); });
    loaded.set(parsed.name, pending);
  }
  return { title: geometryTitle(definition), features: await pending };
}

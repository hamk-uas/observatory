/** A GeoJSON Feature with a WGS84 (CRS84) geometry. */
export interface GeometryFeature { type: 'Feature'; geometry: Record<string, unknown>; properties?: Record<string, unknown> | null }
export interface LoadedGeometry { title: string; features: GeometryFeature[] }
/** A host-registered loader returning GeoJSON in WGS84. A selector loads one named subset at a time. */
export interface BuiltinGeometrySelector { label: string; options: readonly { value: string; title: string }[] }
export interface BuiltinGeometry { title?: string; load: (selection?: string) => unknown; selector?: BuiltinGeometrySelector; metadata?: Readonly<Record<string, unknown>>; href?: string }
export type GeometryDefinition = { type: 'builtin'; name: string; selection?: string };

const builtins = new Map<string, BuiltinGeometry>();
const revisions = new Map<string, number>();
const loaded = new Map<string, Promise<GeometryFeature[]>>();
const namePattern = /^[A-Za-z0-9_-]+$/;

/** Registers a named geometry, referenced in layers as `builtin(<name>)`. Re-registering replaces it. */
export function registerBuiltinGeometry(name: string, geometry: BuiltinGeometry): void {
  if (!namePattern.test(name)) throw new Error(`Invalid built-in geometry name: ${name}`);
  if (geometry.selector) {
    const values = geometry.selector.options.map(option => option.value);
    if (!geometry.selector.label.trim() || !values.length || new Set(values).size !== values.length
      || geometry.selector.options.some(option => !namePattern.test(option.value) || !option.title.trim())) throw new Error(`Invalid built-in geometry selector: ${name}`);
  }
  builtins.set(name, geometry);
  revisions.set(name, (revisions.get(name) ?? 0) + 1);
  for (const key of loaded.keys()) if (parseGeometryDefinition(key)?.name === name) loaded.delete(key);
}

/** Changes whenever the builtin behind a definition is (re-)registered; part of derived-result cache keys. */
export function geometryRevision(definition: string): number {
  const parsed = parseGeometryDefinition(definition);
  return parsed ? revisions.get(parsed.name) ?? 0 : 0;
}

/** A registered builtin layer offered for adding. Only geometries exist so far; rasters may follow. */
export interface BuiltinLayerOption { name: string; title: string; kind: 'geometry'; definition: string; selector?: BuiltinGeometrySelector }

export function listBuiltinLayers(): BuiltinLayerOption[] {
  return [...builtins].map(([name, builtin]) => ({ name, title: builtin.title || name, kind: 'geometry', definition: `builtin(${name})`,
    ...(builtin.selector ? { selector: { label: builtin.selector.label, options: builtin.selector.options.map(option => ({ ...option })) } } : {}) }));
}

/** Parses `builtin(name)` or `builtin(name,selection)`; both identifiers use letters, digits, hyphens or underscores. */
export function parseGeometryDefinition(definition: string): GeometryDefinition | undefined {
  const match = /^builtin\(([A-Za-z0-9_-]+)(?:,([A-Za-z0-9_-]+))?\)$/.exec(definition);
  return match ? { type: 'builtin', name: match[1]!, ...(match[2] ? { selection: match[2] } : {}) } : undefined;
}

export function geometryTitle(definition: string): string {
  const parsed = parseGeometryDefinition(definition);
  const builtin = parsed && builtins.get(parsed.name);
  return (parsed?.selection ? builtin?.selector?.options.find(option => option.value === parsed.selection)?.title
    : builtin?.title) || (parsed?.selection ? `${builtin?.title || parsed.name} (${parsed.selection})` : parsed?.name) || definition;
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

/** Loads WGS84 features, cached separately per selection until the builtin is re-registered. */
export async function loadGeometry(definition: string): Promise<LoadedGeometry> {
  const parsed = parseGeometryDefinition(definition);
  if (!parsed) throw new Error(`Invalid geometry definition: ${definition}`);
  const builtin = builtins.get(parsed.name);
  if (!builtin) throw new Error(`Unknown built-in geometry: ${parsed.name}`);
  if (builtin.selector ? !builtin.selector.options.some(option => option.value === parsed.selection) : parsed.selection !== undefined) {
    throw new Error(`Invalid selection for built-in geometry ${parsed.name}: ${parsed.selection ?? '(missing)'}`);
  }
  let pending = loaded.get(definition);
  if (!pending) {
    pending = Promise.resolve().then(() => builtin.load(parsed.selection)).then(value => {
      const features = toFeatures(value);
      if (!features.length) throw new Error(`Built-in geometry ${parsed.name} has no GeoJSON geometries.`);
      return features;
    });
    const entry = pending;
    entry.catch(() => { if (loaded.get(definition) === entry) loaded.delete(definition); });
    loaded.set(definition, pending);
  }
  return { title: geometryTitle(definition), features: await pending };
}

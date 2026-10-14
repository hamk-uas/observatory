/**
 * Catalog registrations: several STAC catalogs browsed together under short keys, as in the Observatory STAC Browser.
 * A registration maps a key (the first ID of catalog paths below it) to a root document URL or, for a built-in catalog
 * constructed without published STAC, `builtin(<name>)`. Built-in catalogs that are published STAC are registered by
 * their root URL. Registrations round-trip through URL query parameters `stac.<key>=<source>`, so shared links
 * carry the catalogs they need. {@link createCatalogRoot} joins them under one virtual root and
 * {@link createCatalogPathResolver} resolves catalog paths (`<key>.<collection id>.<item id>`) against it.
 *
 * @module
 */
import { buildDataFrom, DataCatalog, DataCatalogLike, DataChildNode, DataCollection, type DataComponent } from './data.js';
import { createTesseraCatalog } from './tessera.js';

/** A catalog under a key; `source` is an absolute HTTP(S) URL of a root STAC document or, for a built-in catalog not published as STAC, `builtin(<name>)`. */
export interface CatalogRegistration {
    key: string;
    source: string;
}

/** A catalog offered by name: a published root document (`href`) or one constructed by `load`. */
export interface BuiltinCatalog {
    /** Name used in `builtin(<name>)` and as the default registration key. */
    name: string;
    title: string;
    description?: string;
    /** Root STAC document of a published catalog. */
    href?: string;
    /** Builds a catalog that is not published as STAC. */
    load?: () => Promise<DataComponent>;
}

/** Built-in catalogs available by default; apps can add more with {@link registerBuiltinCatalog}. */
export const defaultBuiltinCatalogs: readonly BuiltinCatalog[] = [
    { name: 'earthgenome', title: 'Earth Genome', href: 'https://stac.earthgenome.org/', description: 'Earth Genome Sentinel-2 mosaics and embeddings.' },
    { name: 'eopf', title: 'EOPF Sentinel Zarr Samples', href: 'https://stac.core.eopf.eodc.eu/', description: 'ESA Earth Observation Processing Framework sample products of the Sentinel missions in Zarr.' },
    { name: 'tessera', title: 'TESSERA embeddings', load: createTesseraCatalog, description: 'TESSERA foundation-model embeddings on Source Cooperative, constructed as STAC from the public Zarr stores.' },
    { name: 'hiket', title: 'HIKET', href: 'https://lake.fmi.fi/hiket-stac/catalog.json', description: 'Finnish greenhouse gas, carbon and ecosystem data of the HIKET project.' },
];

const builtins = new Map<string, BuiltinCatalog>(defaultBuiltinCatalogs.map(catalog => [catalog.name, catalog]));

/** Adds or replaces a built-in catalog. Returns a function restoring the previous state. */
export function registerBuiltinCatalog(catalog: BuiltinCatalog): () => void {
    if (!catalogKeyPattern.test(catalog.name)) throw new Error(`Invalid built-in catalog name: ${catalog.name}`);
    if (!catalog.href === !catalog.load) throw new Error(`Built-in catalog ${catalog.name} needs exactly one of href and load`);
    const previous = builtins.get(catalog.name);
    builtins.set(catalog.name, catalog);
    return () => {
        if (builtins.get(catalog.name) !== catalog) return;
        if (previous) builtins.set(catalog.name, previous);
        else builtins.delete(catalog.name);
    };
}

/** The built-in catalogs in registration order. */
export function builtinCatalogs(): BuiltinCatalog[] {
    return [...builtins.values()];
}

/** Keys of registrations: a lowercase letter, then up to 31 lowercase letters, digits or hyphens. */
export const catalogKeyPattern = /^[a-z][a-z0-9-]{0,31}$/;
/** Query parameter prefix of registrations: `stac.<key>=<source>`. */
export const catalogParameterPrefix = 'stac.';

const builtinPattern = /^builtin\(([a-z][a-z0-9-]{0,31})\)$/;

function normalizedHref(href: string): string | undefined {
    try {
        const url = new URL(href);
        return ['http:', 'https:'].includes(url.protocol) ? url.href : undefined;
    } catch {
        return undefined;
    }
}

/**
 * The registration source of a built-in catalog: the URL of its root document when it is published STAC, so links
 * name the catalog itself, else `builtin(<name>)` for a catalog constructed by `load`.
 */
export function builtinCatalogSource(catalog: BuiltinCatalog): string {
    return (catalog.href && normalizedHref(catalog.href)) ?? `builtin(${catalog.name})`;
}

/** The built-in catalog a source names: by `builtin(<name>)`, or by the URL of a built-in catalog's root document. */
export function builtinCatalogFor(source: string): BuiltinCatalog | undefined {
    const name = builtinPattern.exec(source)?.[1];
    if (name) return builtins.get(name);
    const href = normalizedHref(source);
    return href ? [...builtins.values()].find(catalog => catalog.href && normalizedHref(catalog.href) === href) : undefined;
}

/** The built-in catalog named by a `builtin(<name>)` source, an absolute HTTP(S) URL, or `undefined` for anything else. */
export function parseCatalogSource(source: string): { builtin: BuiltinCatalog } | { href: string } | undefined {
    const name = builtinPattern.exec(source)?.[1];
    if (name) {
        const builtin = builtins.get(name);
        return builtin ? { builtin } : undefined;
    }
    const href = normalizedHref(source);
    return href ? { href } : undefined;
}

/**
 * The source a registration is stored and shared as: `builtin(<name>)` of a published built-in catalog becomes the URL
 * of its root document (older links keep working); other sources are returned unchanged. `undefined` for unknown sources.
 */
export function canonicalCatalogSource(source: string): string | undefined {
    const parsed = parseCatalogSource(source);
    if (!parsed) return undefined;
    return 'builtin' in parsed ? builtinCatalogSource(parsed.builtin) : source;
}

/** Display title of a source: the built-in catalog's title (also for its root URL) or the URL's host and path. */
export function catalogSourceTitle(source: string): string {
    const parsed = parseCatalogSource(source);
    if (!parsed) return source;
    if ('builtin' in parsed) return parsed.builtin.title;
    const builtin = builtinCatalogFor(parsed.href);
    if (builtin) return builtin.title;
    const url = new URL(parsed.href);
    return `${url.host}${url.pathname.replace(/\/(?:catalog\.json)?$/, '')}`;
}

/**
 * Registrations in query parameters `stac.<key>=<source>` (in parameter order), with sources in their
 * {@link canonicalCatalogSource} form. Invalid keys and unknown sources are skipped and reported through `invalid`, so
 * a stale shared link still opens its valid part.
 */
export function readCatalogRegistrations(query: URLSearchParams | Readonly<Record<string, unknown>>, invalid?: (parameter: string, value: unknown) => void): CatalogRegistration[] {
    const entries = query instanceof URLSearchParams ? [...query.entries()] : Object.entries(query);
    const registrations: CatalogRegistration[] = [];
    for (const [parameter, raw] of entries) {
        if (!parameter.startsWith(catalogParameterPrefix)) continue;
        const key = parameter.slice(catalogParameterPrefix.length);
        const value = Array.isArray(raw) ? raw[0] : raw;
        const source = typeof value === 'string' ? canonicalCatalogSource(value) : undefined;
        if (!catalogKeyPattern.test(key) || !source || registrations.some(entry => entry.key === key)) {
            invalid?.(parameter, raw);
            continue;
        }
        registrations.push({ key, source });
    }
    return registrations;
}

/** Query parameters `stac.<key>=<source>` of registrations, with sources in their {@link canonicalCatalogSource} form. */
export function writeCatalogRegistrations(registrations: readonly CatalogRegistration[]): Record<string, string> {
    return Object.fromEntries(registrations.map(({ key, source }) => {
        const canonical = canonicalCatalogSource(source);
        if (!catalogKeyPattern.test(key) || !canonical) throw new Error(`Invalid catalog registration ${key}=${source}`);
        return [`${catalogParameterPrefix}${key}`, canonical];
    }));
}

/**
 * An unused key for a source: a built-in catalog's name (also for its root URL), or a word of the URL's host
 * (`stac.example.org` → `example`).
 */
export function suggestCatalogKey(source: string, used: Iterable<string> = []): string {
    const taken = new Set(used);
    const parsed = parseCatalogSource(source);
    const builtin = parsed && ('builtin' in parsed ? parsed.builtin : builtinCatalogFor(parsed.href));
    let base = 'catalog';
    if (builtin) base = builtin.name;
    else if (parsed && 'href' in parsed) {
        const words = new URL(parsed.href).hostname.split('.').filter(word => !['www', 'stac', 'api', 'data', 'catalog'].includes(word));
        const word = (words.length > 1 ? words.slice(0, -1) : words).sort((left, right) => right.length - left.length)[0]?.toLowerCase().replace(/[^a-z0-9-]/g, '');
        if (word && /^[a-z]/.test(word)) base = word.slice(0, 28);
    }
    if (!taken.has(base)) return base;
    for (let index = 2; ; index++) if (!taken.has(`${base}${index}`)) return `${base}${index}`;
}

/** Loads the root of a registration source. */
export async function loadCatalogSource(source: string): Promise<DataComponent> {
    const parsed = parseCatalogSource(source);
    if (!parsed) throw new Error(`Unknown catalog source: ${source}`);
    if ('href' in parsed) return buildDataFrom(parsed.href);
    return parsed.builtin.load ? parsed.builtin.load() : buildDataFrom(parsed.builtin.href!);
}

/**
 * A virtual catalog whose children are the registered catalogs, each loading lazily and addressed in catalog paths by
 * its key ({@link DataChildNode.pathId}).
 */
export function createCatalogRoot(registrations: readonly CatalogRegistration[], options: { id?: string; title?: string; description?: string } = {}): DataCatalog {
    return DataCatalog.local({
        id: options.id ?? 'catalogs',
        title: options.title ?? 'Catalogs',
        ...(options.description ? { description: options.description } : {}),
        childNodes: registrations.map(({ key, source }) => {
            const parsed = parseCatalogSource(source);
            const href = parsed && 'href' in parsed ? parsed.href : parsed?.builtin.href ?? `urn:observatory:builtin:${parsed?.builtin.name ?? key}`;
            return DataChildNode.create(href, { title: catalogSourceTitle(source), pathId: key, load: () => loadCatalogSource(source) });
        }),
    });
}

/**
 * True when a STAC document URL names `id` by file (`id.json`) or directory (`id/collection.json`). It only guesses
 * which link to try first; callers must still confirm the loaded document's ID.
 */
export function hrefNamesId(href: string, id: string): boolean {
    // Constructed documents (built-in catalogs) end their URN with their ID.
    if (href.startsWith('urn:')) {
        try { return decodeURIComponent(href.split(':').at(-1)!) === id; } catch { return false; }
    }
    let segments: string[];
    try { segments = new URL(href).pathname.split('/').filter(Boolean).map(segment => decodeURIComponent(segment)); } catch { return false; }
    const last = segments.at(-1)?.replace(/\.json$/i, '');
    return (last === 'catalog' || last === 'collection' ? segments.at(-2) : last) === id;
}

/** Options of {@link createCatalogPathResolver}. */
export interface CatalogPathResolverOptions {
    /** Called for every collection passed on the way, for example to remember its metadata for later lookups. */
    onCollection?: (collection: DataCollection) => void;
}

/**
 * Resolves catalog paths (component IDs from the root down; registered catalogs by their key) to loaded components,
 * caching the root, each resolved path and each catalog's children. A path step tries the child whose URL names the
 * ID first, then loads siblings, then asks a STAC API collection's `items` endpoint. Ambiguous IDs are rejected.
 */
export function createCatalogPathResolver(loadRoot: () => Promise<DataComponent>, options: CatalogPathResolverOptions = {}) {
    const paths = new Map<string, Promise<DataComponent>>();
    const children = new WeakMap<DataCatalogLike, Promise<DataComponent[]>>();
    let root: Promise<DataComponent> | undefined;
    function loadChildren(parent: DataCatalogLike): Promise<DataComponent[]> {
        let pending = children.get(parent);
        if (!pending) {
            pending = (async () => {
                const links = [...parent.childNodes.filter(link => link.pathId === undefined), ...parent.itemNodes];
                const loaded: DataComponent[] = [];
                for (let offset = 0; offset < links.length; offset += 6) loaded.push(...await Promise.all(links.slice(offset, offset + 6).map(child => child.get())));
                return loaded;
            })().catch(error => { children.delete(parent); throw error; });
            children.set(parent, pending);
        }
        return pending;
    }
    return function resolve(path: readonly string[]): Promise<DataComponent> {
        const cacheKey = JSON.stringify(path);
        let pending = paths.get(cacheKey);
        if (!pending) {
            pending = (async () => {
                root ??= loadRoot().catch(error => { root = undefined; throw error; });
                let current = await root;
                for (let offset = 0; offset < path.length; offset++) {
                    if (!(current instanceof DataCatalogLike)) throw new Error(`Not a catalog: ${path.slice(0, offset).join('.')}`);
                    if (current instanceof DataCollection) options.onCollection?.(current);
                    const id = path[offset]!;
                    const keyed = current.childNodes.find(link => link.pathId === id);
                    if (keyed) { current = await keyed.get(); continue; }
                    const hinted = [...current.childNodes.filter(link => link.pathId === undefined), ...current.itemNodes].find(link => hrefNamesId(link.href, id));
                    const hintedComponent = await hinted?.get().catch(() => undefined);
                    const matches = hintedComponent?.id === id ? [hintedComponent] : (await loadChildren(current)).filter(child => child.id === id);
                    if (!matches.length && current instanceof DataCollection) {
                        const apiItem = await current.findApiItem(id);
                        if (apiItem) matches.push(await apiItem.get());
                    }
                    if (matches.length !== 1) throw new Error(`${matches.length ? 'Ambiguous' : 'Unknown'} catalog ID: ${path.slice(0, offset + 1).join('.')}`);
                    current = matches[0]!;
                }
                return current;
            })().catch(error => { paths.delete(cacheKey); throw error; });
            paths.set(cacheKey, pending);
        }
        return pending;
    };
}

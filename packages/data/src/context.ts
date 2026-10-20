/**
 * Data contexts: everything an application configures about loading STAC and data, in one immutable object passed to
 * the loaders. Loaded components keep the context they were loaded with, so their lazily loaded children use it too.
 * Several contexts can coexist in one page without seeing each other's resolvers, repairs or fetched schemas.
 *
 * @module
 */
import type { DataComponent } from './data.js';
import type { HrefResolver } from './asset-href.js';
import { createSchemaRegistry, SCHEMA_HOST_ALLOWLIST, type SchemaHosts, type SchemaRegistry } from './schema-registry.js';
import type { STACDocumentMirror } from './stac-mirrors.js';
import type { STACDocumentRewriter } from './stac-rewrites.js';

/** A catalog offered by name: a published root document (`href`) or one constructed by `load`. */
export interface BuiltinCatalog {
    /** Name used in `builtin(<name>)` and as the default registration key. */
    name: string;
    title: string;
    description?: string;
    /** Root STAC document of a published catalog. */
    href?: string;
    /** Builds a catalog that is not published as STAC, loading with the context it is offered in. */
    load?: (context: DataContext) => Promise<DataComponent>;
}

/** Keys of registrations: a lowercase letter, then up to 31 lowercase letters, digits or hyphens. */
export const catalogKeyPattern = /^[a-z][a-z0-9-]{0,31}$/;

/** Built-in catalogs of {@link defaultDataContext}; an app lists its own (often these and more) in {@link createDataContext}. */
export const defaultBuiltinCatalogs: readonly BuiltinCatalog[] = Object.freeze([
    { name: 'earthgenome', title: 'Earth Genome', href: 'https://stac.earthgenome.org/', description: 'Earth Genome Sentinel-2 mosaics and embeddings.' },
    { name: 'eopf', title: 'EOPF Sentinel Zarr Samples', href: 'https://stac.core.eopf.eodc.eu/', description: 'ESA Earth Observation Processing Framework sample products of the Sentinel missions in Zarr.' },
    { name: 'tessera', title: 'TESSERA embeddings', load: async context => (await import('./tessera.js')).createTesseraCatalog(context), description: 'TESSERA foundation-model embeddings on Source Cooperative, constructed as STAC from the public Zarr stores.' },
    { name: 'hiket', title: 'HIKET', href: 'https://lake.fmi.fi/hiket-stac/catalog.json', description: 'Finnish greenhouse gas, carbon and ecosystem data of the HIKET project.' },
]);

/** What {@link createDataContext} configures; every list is used in its order. */
export interface DataContextOptions {
    /** Map asset hrefs to the URLs to request, before the built-in rules (`s3://`, Zenodo); the first result wins. */
    hrefResolvers?: readonly HrefResolver[];
    /** Serve STAC documents from other URLs (for example local copies); the first result wins. */
    mirrors?: readonly STACDocumentMirror[];
    /** Session-only repairs of loaded STAC documents, run in order before validation. */
    rewriters?: readonly STACDocumentRewriter[];
    /** Origins schemas of declared, unvendored extensions may be fetched from; `'any'` for tools inspecting arbitrary catalogs. */
    schemaHosts?: SchemaHosts;
    /** Catalogs offered by name (`builtin(<name>)`); defaults to {@link defaultBuiltinCatalogs}. */
    catalogs?: readonly BuiltinCatalog[];
}

/** An immutable loading configuration; see {@link createDataContext}. */
export interface DataContext {
    readonly hrefResolvers: readonly HrefResolver[];
    readonly mirrors: readonly STACDocumentMirror[];
    readonly rewriters: readonly STACDocumentRewriter[];
    readonly catalogs: readonly BuiltinCatalog[];
    /** Vendored schemas and those fetched for this context's documents. */
    readonly schemas: SchemaRegistry;
}

/**
 * A data context for loaders such as `buildDataFrom(href, { context })`. Its lists are copied and frozen, so the
 * context cannot change after creation; create another context for other configuration.
 */
export function createDataContext(options: DataContextOptions = {}): DataContext {
    const catalogs = [...options.catalogs ?? defaultBuiltinCatalogs];
    const names = new Set<string>();
    for (const catalog of catalogs) {
        if (!catalogKeyPattern.test(catalog.name)) throw new Error(`Invalid built-in catalog name: ${catalog.name}`);
        if (!catalog.href === !catalog.load) throw new Error(`Built-in catalog ${catalog.name} needs exactly one of href and load`);
        if (names.has(catalog.name)) throw new Error(`Duplicate built-in catalog name: ${catalog.name}`);
        names.add(catalog.name);
    }
    return Object.freeze({
        hrefResolvers: Object.freeze([...options.hrefResolvers ?? []]),
        mirrors: Object.freeze([...options.mirrors ?? []]),
        rewriters: Object.freeze([...options.rewriters ?? []]),
        catalogs: Object.freeze(catalogs.map(catalog => Object.freeze({ ...catalog }))),
        schemas: createSchemaRegistry(options.schemaHosts ?? SCHEMA_HOST_ALLOWLIST),
    });
}

/** The context of loaders called without one: built-in rules, default schema hosts and {@link defaultBuiltinCatalogs}. */
export const defaultDataContext: DataContext = createDataContext();

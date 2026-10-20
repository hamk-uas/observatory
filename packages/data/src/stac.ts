import type { STACLink, STACComponentType } from './types.js';

import { validateLoadedSTACDocument, type STACValidationWarning } from './validation.js';
import { isRecord, isSTACAsset, isSTACLink } from './document-fields.js';
import { fetchSTACDocument } from './stac-mirrors.js';
import { rewriteSTACDocument, type STACMetadataRewrite } from './stac-rewrites.js';
import { defaultDataContext, type DataContext } from './context.js';

/** Options of the STAC and data loaders. */
export interface LoadOptions {
    /** Resolvers, mirrors, repairs and schemas to load with; {@link defaultDataContext} by default. */
    context?: DataContext;
}

/** @internal */
// Raw constructor input shared by all STAC classes: validated enough to load,
// but still treated as untrusted JSON until each subclass normalizes its fields.
type STACComponentInput = Record<string, unknown> & {
    id?: string;
    stac_version?: string;
    sourceHref?: string;
    validationWarnings?: readonly STACValidationWarning[];
    metadataRewrites?: readonly STACMetadataRewrite[];
};

/** @internal */
// Catalogs and collections both accept a raw `links` field, which is filtered to
// valid STACLink objects by STACCatalogLike.
type STACCatalogLikeInput = STACComponentInput & {
    links?: unknown;
};

/** @internal */
type STACProperties = Record<string, unknown>;

/** @internal */
// Collections and features both expose free-form `properties`, so subclasses
// normalize them from unknown JSON to plain readonly records.
type STACCollectionInput = STACCatalogLikeInput & {
    properties?: unknown;
};

/** @internal */
// Features additionally carry `assets`, which are filtered to valid asset objects.
type STACFeatureInput = STACComponentInput & {
    properties?: unknown;
    assets?: unknown;
};

/** @internal */
// This union models the only states that can leave the loader after runtime
// validation has accepted the document's `type` field.
type STACLoadedData =
    | (STACCatalogLikeInput & { type: 'Catalog' })
    | (STACCollectionInput & { type: 'Collection' })
    | (STACFeatureInput & { type: 'Feature' });

function toProperties(properties: unknown): Readonly<STACProperties> {
    // Copy into a plain object so callers never inherit an arbitrary prototype
    // from parsed JSON or other host objects.
    return isRecord(properties) ? { ...properties } : {};
}

async function loadSTACData(href: string, context: DataContext): Promise<STACLoadedData> {
    const requestedHref = new URL(href).toString();
    const { response, href: sourceHref, mirroredFrom } = await fetchSTACDocument(requestedHref, context);

    if (!response.ok) {
        const served = mirroredFrom ? ` (mirrored at ${mirroredFrom})` : '';
        throw new Error(`Failed to load STAC component from ${sourceHref}${served}: ${response.status} ${response.statusText}`);
    }

    return parseSTACData(await response.json() as unknown, sourceHref, context);
}

async function parseSTACData(rawData: unknown, sourceHref: string, context: DataContext): Promise<STACLoadedData> {
    const rewritten = rewriteSTACDocument(rawData, sourceHref, context);
    rawData = rewritten.data;
    const validationWarnings = [...rewritten.warnings, ...await validateLoadedSTACDocument(rawData, sourceHref, context.schemas)];
    const metadataRewrites = rewritten.rewrites;

    if (!isRecord(rawData)) {
        throw new Error(`STAC component from ${sourceHref} is not a JSON object`);
    }

    switch (rawData.type) {
        // Validation has already checked the discriminator and required fields.
        // This switch exists to narrow the raw payload into an honest TS union
        // before the class layer performs field-specific normalization.
        case 'Catalog':
            return { ...rawData, type: 'Catalog', sourceHref, validationWarnings, metadataRewrites };
        case 'Collection':
            return { ...rawData, type: 'Collection', sourceHref, validationWarnings, metadataRewrites };
        case 'Feature':
            return { ...rawData, type: 'Feature', sourceHref, validationWarnings, metadataRewrites };
        default:
            throw new Error(`STAC component from ${sourceHref} has an unsupported or missing "type"`);
    }
}

/** A raw STAC asset object from a Feature's `assets` dictionary. */
export interface STACAsset {
    /** URL to the asset object, as written in the payload (may be relative). */
    readonly href: string;
    /** Optional human-readable title for the asset. */
    readonly title?: string;
    /** Semantic roles describing what the asset is for (e.g. `"data"`, `"thumbnail"`). */
    readonly roles?: readonly string[];
    /** Any additional asset-level STAC fields (e.g. `bands`, `datetime`, `proj:*`). */
    readonly [field: string]: unknown;
}

/**
 * Abstract base class shared by all STAC component types.
 *
 * Concrete subclasses are {@link STACCatalog}, {@link STACCollection}, and
 * {@link STACFeature}. Use the {@link buildSTACFrom} factory to construct the
 * correct subclass from a remote URL.
 */
export abstract class STACComponent {
    readonly [field: string]: unknown;
    /** Discriminator matching the STAC spec `type` field. */
    abstract readonly type: STACComponentType;
    /** STAC specification version string (e.g. `"1.0.0"`). */
    readonly stac_version: string;
    /** Unique identifier of this component within its catalog. */
    readonly id: string;
    /** Absolute URL this component was loaded from (library metadata, not a STAC spec field). */
    readonly sourceHref: string;
    /** Non-fatal schema mismatches discovered while loading this component. */
    readonly validationWarnings: readonly STACValidationWarning[];
    /** Session-only metadata repairs, including visible before/after diffs. */
    readonly metadataRewrites: readonly STACMetadataRewrite[];
    /** The data context this component was loaded with; links from it load with the same context. */
    declare readonly context: DataContext;
    readonly raw: Readonly<Record<string, unknown>>;

    /** `context` is the data context the document was loaded with; {@link defaultDataContext} for documents built in memory. */
    constructor(data: STACComponentInput, context: DataContext = defaultDataContext) {
        const { sourceHref: _sourceHref, validationWarnings: _warnings, metadataRewrites: _rewrites, ...rawFields } = data;
        // Mirror the payload's own fields onto the instance so downstream code can
        // read spec fields directly (`component.description`, `component.license`,
        // etc.) while `raw` retains a frozen snapshot of the validated runtime payload.
        for (const [key, value] of Object.entries(rawFields)) {
            Object.defineProperty(this, key, { configurable: true, enumerable: true, writable: true, value });
        }
        this.raw = Object.freeze({ ...rawFields });
        this.stac_version = data.stac_version ?? '1.0.0';
        this.id = data.id ?? '';
        this.sourceHref = data.sourceHref ?? '';
        this.validationWarnings = data.validationWarnings?.slice() ?? [];
        this.metadataRewrites = data.metadataRewrites?.slice() ?? [];
        // Not enumerable: the context is how the document was loaded, not one of its fields.
        Object.defineProperty(this, 'context', { configurable: true, enumerable: false, writable: false, value: context });
    }
}

/**
 * Abstract base for STAC components that carry a `links` array —
 * i.e. {@link STACCatalog} and {@link STACCollection}.
 */
export abstract class STACCatalogLike extends STACComponent {
    readonly links: readonly STACLink[];

    constructor(data: STACCatalogLikeInput, context?: DataContext) {
        super(data, context);
        // Keep navigation resilient by dropping malformed link entries instead of
        // forcing every consumer to re-check the array shape.
        this.links = Array.isArray(data.links) ? data.links.filter(isSTACLink) : [];
    }
}

/** A top-level STAC Catalog that groups collections or other catalogs. */
export class STACCatalog extends STACCatalogLike {
    readonly type = 'Catalog';
}

/** A pure STAC Collection, typically grouping related features under shared metadata. */
export class STACCollection extends STACCatalogLike {
    readonly properties: Readonly<Record<string, unknown>>;
    readonly type = 'Collection';

    constructor(data: STACCollectionInput, context?: DataContext) {
        super(data, context);
        this.properties = toProperties(data.properties);
    }
}

/** A pure STAC Feature representing a single spatio-temporal asset (GeoJSON item). */
export class STACFeature extends STACComponent {
    readonly assets: Readonly<Record<string, STACAsset>>;
    readonly properties: Readonly<Record<string, unknown>>;
    readonly type = 'Feature';

    constructor(data: STACFeatureInput, context?: DataContext) {
        super(data, context);
        this.properties = toProperties(data.properties);
        // Assets stay addressable by their original keys, but only entries with a
        // valid STAC asset shape are exposed on the typed surface.
        this.assets = isRecord(data.assets)
            ? Object.fromEntries(Object.entries(data.assets).filter((entry): entry is [string, STACAsset] => isSTACAsset(entry[1])))
            : {};
    }
}

/**
 * Fetches a STAC document from `href` and returns the matching subclass.
 *
 * @param href - Absolute URL of a STAC Catalog, Collection, or Feature document.
 * @returns The appropriate {@link STACCatalog}, {@link STACCollection}, or
 *   {@link STACFeature} instance.
 * @throws If the network request fails, the document lacks a required `id`,
 *   or the `type` field is not a recognised STAC component type.
 */
export async function buildSTACFrom(href: string, options: LoadOptions = {}): Promise<STACCatalog | STACCollection | STACFeature> {
    const context = options.context ?? defaultDataContext;
    return toSTACComponent(await loadSTACData(href, context), context);
}

/**
 * Builds the matching subclass from an already-fetched STAC document, such as one
 * entry of a STAC API ItemCollection. `sourceHref` is the document's own URL.
 */
export async function buildSTACFromJSON(rawData: unknown, sourceHref: string, options: LoadOptions = {}): Promise<STACCatalog | STACCollection | STACFeature> {
    const context = options.context ?? defaultDataContext;
    return toSTACComponent(await parseSTACData(rawData, sourceHref, context), context);
}

function toSTACComponent(data: STACLoadedData, context: DataContext): STACCatalog | STACCollection | STACFeature {
    switch (data.type) {
        case 'Catalog':
            return new STACCatalog(data, context);
        case 'Collection':
            return new STACCollection(data, context);
        case 'Feature':
            return new STACFeature(data, context);
    }
}
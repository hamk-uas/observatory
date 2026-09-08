import type { STACLink, STACComponentType } from './types.js';

import { validateLoadedSTACDocument, type STACValidationWarning } from './validation.js';
import { isRecord, isSTACAsset, isSTACLink } from './document-fields.js';

/** @internal */
type STACComponentData = {
    id?: string;
    stac_version?: string;
    type?: STACComponentType;
    sourceHref?: string;
    validationWarnings?: readonly STACValidationWarning[];
};

/** @internal */
type STACCatalogLikeData = STACComponentData & {
    links?: STACLink[];
};

/** @internal */
type STACPropertiesData = Record<string, unknown>;

/** @internal */
type STACCollectionData = STACCatalogLikeData & {
    properties?: STACPropertiesData;
};

/** @internal */
type STACFeatureData = STACComponentData & {
    properties?: STACPropertiesData;
    assets?: Record<string, STACAsset>;
};

function toProperties(properties: STACPropertiesData | undefined): Readonly<Record<string, unknown>> {
    return isRecord(properties) ? { ...properties } : {};
}

async function loadSTACData(href: string): Promise<STACCollectionData & STACFeatureData> {
    const requestedHref = new URL(href).toString();
    const response = await fetch(requestedHref);
    const sourceHref = response.url || requestedHref;

    if (!response.ok) {
        throw new Error(`Failed to load STAC component from ${sourceHref}: ${response.status} ${response.statusText}`);
    }

    const rawData = await response.json() as unknown;
    const validationWarnings = validateLoadedSTACDocument(rawData, sourceHref);

    const data: STACCollectionData & STACFeatureData = {
        ...(rawData as STACCollectionData & STACFeatureData),
        sourceHref,
        validationWarnings,
    };

    return data;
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
    readonly raw: Readonly<Record<string, unknown>>;

    constructor(data: STACComponentData) {
        const { sourceHref: _sourceHref, validationWarnings: _warnings, ...rawFields } = data as STACComponentData & Record<string, unknown>;
        for (const [key, value] of Object.entries(rawFields)) {
            Object.defineProperty(this, key, { configurable: true, enumerable: true, writable: true, value });
        }
        this.raw = Object.freeze({ ...rawFields });
        this.stac_version = data.stac_version ?? '1.0.0';
        this.id = data.id ?? '';
        this.sourceHref = data.sourceHref ?? '';
        this.validationWarnings = data.validationWarnings?.slice() ?? [];
    }
}

/**
 * Abstract base for STAC components that carry a `links` array —
 * i.e. {@link STACCatalog} and {@link STACCollection}.
 */
export abstract class STACCatalogLike extends STACComponent {
    readonly links: readonly STACLink[];

    constructor(data: STACCatalogLikeData) {
        super(data);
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

    constructor(data: STACCollectionData) {
        super(data);
        this.properties = toProperties(data.properties);
    }
}

/** A pure STAC Feature representing a single spatio-temporal asset (GeoJSON item). */
export class STACFeature extends STACComponent {
    readonly assets: Readonly<Record<string, STACAsset>>;
    readonly properties: Readonly<Record<string, unknown>>;
    readonly type = 'Feature';

    constructor(data: STACFeatureData) {
        super(data);
        this.properties = toProperties(data.properties);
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
export async function buildSTACFrom(href: string): Promise<STACComponent> {
    const data = await loadSTACData(href);

    switch (data.type) {
        case "Catalog":
            return new STACCatalog(data);
        case "Collection":
            return new STACCollection(data);
        case "Feature":
            return new STACFeature(data);
        default:
            throw new Error(`Unsupported STAC type: ${data.type}`);
    }
}
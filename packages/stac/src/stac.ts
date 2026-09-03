import type { STACLink, STACChildComponentRef, STACComponentType, STACItemComponentRef } from './types.js';

/** @internal */
type STACComponentData = {
    id?: string;
    stac_version?: string;
    type?: STACComponentType;
    sourceHref?: string;
};

/** @internal */
type STACCatalogLikeData = STACComponentData & {
    links?: STACLink[];
};

/** @internal */
type STACPropertiesData = Record<string, unknown>;

/** @internal */
type STACProperties = Readonly<Record<string, unknown>>;

/** @internal */
type STACCollectionData = STACCatalogLikeData & {
    properties?: STACPropertiesData;
};

/** @internal */
type STACAssetData = {
    href?: string;
    title?: string;
    roles?: string[];
    [key: string]: unknown;
};

/** @internal */
type STACFeatureData = STACComponentData & {
    properties?: STACPropertiesData;
    assets?: Record<string, STACAssetData>;
};

function inheritProperties(
    ownProperties: STACPropertiesData | undefined,
    parentProperties?: STACProperties,
): STACProperties {
    if (!ownProperties && !parentProperties) {
        return {};
    }

    const properties = parentProperties ? Object.create(parentProperties) : {};
    return Object.assign(properties, ownProperties ?? {});
}

function isDataAsset(asset: STACAssetData): asset is STACAssetData & { href: string; roles: string[] } {
    return typeof asset.href === 'string' && asset.roles?.includes('data') === true;
}

async function loadSTACData(href: string): Promise<STACCollectionData & STACFeatureData> {
    const sourceHref = new URL(href).toString();
    const response = await fetch(sourceHref);

    if (!response.ok) {
        throw new Error(`Failed to load STAC component from ${sourceHref}: ${response.status} ${response.statusText}`);
    }

    const data: STACCollectionData & STACFeatureData = {
        ...(await response.json() as STACCollectionData & STACFeatureData),
        sourceHref,
    };

    if (typeof data.id !== 'string' || data.id.length === 0) {
        throw new Error(`STAC component from ${sourceHref} is missing a required "id"`);
    }

    return data;
}

function toChildNodes(links: readonly STACLink[] | undefined, baseHref: string): STACChildNode[] {
    return links
        ?.filter((link): link is STACChildComponentRef => link.rel === 'child')
        .map(link => new STACChildNode(link, new URL(link.href, baseHref).toString())) ?? [];
}

function toItemNodes(
    links: readonly STACLink[] | undefined,
    baseHref: string,
    parentProperties: STACProperties,
): STACItemNode[] {
    return links
        ?.filter((link): link is STACItemComponentRef => link.rel === 'item')
        .map(link => new STACItemNode(link, new URL(link.href, baseHref).toString(), parentProperties)) ?? [];
}

function toDataAssets(
    assets: Record<string, STACAssetData> | undefined,
    baseHref: string,
    parentProperties: STACProperties,
): STACAsset[] {
    return Object.entries(assets ?? {}).flatMap(([key, asset]) => {
        if (!isDataAsset(asset)) {
            return [];
        }

        return [new STACAsset(key, asset, parentProperties, new URL(asset.href, baseHref).toString())];
    });
}

/** A STAC asset entry collected from a Feature's `assets` dictionary. */
export class STACAsset {
    readonly key: string;
    readonly href: string;
    readonly title?: string;
    readonly roles: readonly string[];
    readonly properties: Readonly<Record<string, unknown>>;

    constructor(
        key: string,
        data: STACAssetData & { href: string },
        parentProperties: STACProperties = {},
        resolvedHref: string = data.href,
    ) {
        this.key = key;
        this.href = resolvedHref;
        this.title = data.title;
        this.roles = data.roles?.slice() ?? [];
        this.properties = inheritProperties(data, parentProperties);
    }
}

/**
 * Lazy navigation node for a single STAC child link.
 *
 * The underlying component is not fetched until {@link STACChildNode.get} is
 * called for the first time. Concurrent callers share a single in-flight
 * request; a failed request is cleared so it can be retried.
 */
export class STACChildNode {
    #component?: Promise<STACComponent>;
    #loaded = false;

    constructor(
        private readonly ref: STACChildComponentRef,
        private readonly resolvedHref: string = ref.href,
    ) {}

    /** Resolved absolute URL of the child resource. */
    get href() { return this.resolvedHref; }
    /** Optional human-readable title from the parent link entry. */
    get title() { return this.ref.title; }
    /** `true` once a successful {@link get} call has completed. */
    get loaded() { return this.#loaded; }

    /** Fetches and returns the child component, caching the result for subsequent calls. */
    async get(): Promise<STACComponent> {
        // Cache the in-flight promise so concurrent callers share a single fetch.
        this.#component ??= buildSTACFrom(this.resolvedHref);
        try {
            const component = await this.#component;
            this.#loaded = true;
            return component;
        } catch (error) {
            this.#component = undefined;
            throw error;
        }
    }
}

/**
 * Lazy navigation node for a single STAC item link.
 *
 * The underlying feature is not fetched until {@link STACItemNode.get} is
 * called for the first time. Concurrent callers share a single in-flight
 * request; a failed request is cleared so it can be retried.
 */
export class STACItemNode {
    #component?: Promise<STACFeature>;
    #loaded = false;

    constructor(
        private readonly ref: STACItemComponentRef,
        private readonly resolvedHref: string = ref.href,
        private readonly parentProperties: STACProperties = {},
    ) {}

    /** Resolved absolute URL of the item resource. */
    get href() { return this.resolvedHref; }
    /** Optional human-readable title from the collection link entry. */
    get title() { return this.ref.title; }
    /** `true` once a successful {@link get} call has completed. */
    get loaded() { return this.#loaded; }

    /** Fetches and returns the linked feature, caching the result for subsequent calls. */
    async get(): Promise<STACFeature> {
        // Cache the in-flight promise so concurrent callers share a single fetch.
        this.#component ??= this.#loadFeature();
        try {
            const component = await this.#component;
            this.#loaded = true;
            return component;
        } catch (error) {
            this.#component = undefined;
            throw error;
        }
    }

    async #loadFeature(): Promise<STACFeature> {
        const data = await loadSTACData(this.resolvedHref);
        if (data.type !== 'Feature') {
            throw new Error(`STAC item link ${this.resolvedHref} did not resolve to a Feature`);
        }
        return new STACFeature(data, this.parentProperties);
    }
}

/**
 * Abstract base class shared by all STAC component types.
 *
 * Concrete subclasses are {@link STACCatalog}, {@link STACCollection}, and
 * {@link STACFeature}. Use the {@link buildSTACFrom} factory to construct the
 * correct subclass from a remote URL.
 */
export abstract class STACComponent {
    /** Discriminator matching the STAC spec `type` field. */
    abstract readonly type: STACComponentType;
    /** STAC specification version string (e.g. `"1.0.0"`). */
    readonly stac_version: string;
    /** Unique identifier of this component within its catalog. */
    readonly id: string;
    /** Absolute URL this component was loaded from (library metadata, not a spec field). */
    readonly href: string;

    constructor(data: STACComponentData) {
        this.stac_version = data.stac_version ?? '1.0.0';
        this.id = data.id ?? '';
        this.href = data.sourceHref ?? '';
    }
}

/**
 * Abstract base for STAC components that carry a `links` array with child
 * references — i.e. {@link STACCatalog} and {@link STACCollection}.
 *
 * Provides {@link STACCatalogLike.links} for direct spec-field access and
 * {@link STACCatalogLike.childNodes} as a pre-filtered, lazily-loadable view
 * of child entries.
 */
export abstract class STACCatalogLike extends STACComponent {
    readonly #links: readonly STACLink[];
    readonly #childNodes: readonly STACChildNode[];

    constructor(data: STACCatalogLikeData) {
        super(data);
        this.#links = data.links?.slice() ?? [];
        this.#childNodes = toChildNodes(this.#links, this.href);
    }

    /** All links from the raw STAC payload, in their original order. */
    get links(): readonly STACLink[] {
        return this.#links;
    }

    /** Links whose `rel` is `"child"`, wrapped in lazy {@link STACChildNode} instances. */
    get childNodes(): readonly STACChildNode[] {
        return this.#childNodes;
    }
}

/** A top-level STAC Catalog that groups collections or other catalogs. */
export class STACCatalog extends STACCatalogLike {
    readonly type = 'Catalog';
}

/** A STAC Collection, typically grouping related features under shared metadata. */
export class STACCollection extends STACCatalogLike {
    readonly #itemNodes: readonly STACItemNode[];
    readonly #properties: Readonly<Record<string, unknown>>;
    readonly type = 'Collection';

    constructor(data: STACCollectionData) {
        super(data);
        this.#properties = inheritProperties(data.properties);
        this.#itemNodes = toItemNodes(this.links, this.href, this.#properties);
    }

    /** Collection metadata inherited by items unless they override individual fields. */
    get properties(): Readonly<Record<string, unknown>> {
        return this.#properties;
    }

    /** Links whose `rel` is `"item"`, wrapped in lazy {@link STACItemNode} instances. */
    get itemNodes(): readonly STACItemNode[] {
        return this.#itemNodes;
    }
}

/** A STAC Feature representing a single spatio-temporal asset (GeoJSON item). */
export class STACFeature extends STACComponent {
    readonly #dataAssets: readonly STACAsset[];
    readonly #properties: Readonly<Record<string, unknown>>;
    readonly type = 'Feature';

    constructor(data: STACFeatureData, parentProperties: STACProperties = {}) {
        super(data);
        this.#properties = inheritProperties(data.properties, parentProperties);
        this.#dataAssets = toDataAssets(data.assets, this.href, this.#properties);
    }

    /** Item metadata inherited from the parent collection unless overridden by the item. */
    get properties(): Readonly<Record<string, unknown>> {
        return this.#properties;
    }

    /** Assets whose `roles` include `"data"`, normalized for quick browsing. */
    get dataAssets(): readonly STACAsset[] {
        return this.#dataAssets;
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
import type { STACLink, STACChildComponentRef, STACComponentType } from './types.js';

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

function toChildNodes(links: readonly STACLink[] | undefined, baseHref: string): STACChildNode[] {
    return links
        ?.filter((link): link is STACChildComponentRef => link.rel === 'child')
        .map(link => new STACChildNode(link, new URL(link.href, baseHref).toString())) ?? [];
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
    readonly type = 'Collection';
}

/** A STAC Feature representing a single spatio-temporal asset (GeoJSON item). */
export class STACFeature extends STACComponent {
    readonly type = 'Feature';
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
    const sourceHref = new URL(href).toString();
    const response = await fetch(sourceHref);

    if (!response.ok) {
        throw new Error(`Failed to load STAC component from ${sourceHref}: ${response.status} ${response.statusText}`);
    }

    const data: STACCatalogLikeData = {
        ...(await response.json() as STACCatalogLikeData),
        sourceHref,
    };

    if (typeof data.id !== 'string' || data.id.length === 0) {
        throw new Error(`STAC component from ${sourceHref} is missing a required "id"`);
    }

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
import type { STACLink, STACChildComponentRef, STACComponentType } from './types.js';

type STACComponentData = {
    id?: string;
    stac_version?: string;
    type?: STACComponentType;
    sourceHref?: string;
};

type STACCatalogLikeData = STACComponentData & {
    links?: STACLink[];
};

function toChildNodes(links: STACLink[] | undefined, baseHref: string): STACChildNode[] {
    return links
        ?.filter((link): link is STACChildComponentRef => link.rel === 'child')
        .map(link => new STACChildNode(link, new URL(link.href, baseHref).toString())) ?? [];
}

// A child entry in a catalog: starts as a link, loads its STACComponent on first get().
export class STACChildNode {
    #component?: Promise<STACComponent>;
    #loaded = false;

    constructor(
        private readonly ref: STACChildComponentRef,
        private readonly resolvedHref: string = ref.href,
    ) {}

    get href() { return this.resolvedHref; }
    get title() { return this.ref.title; }
    get loaded() { return this.#loaded; }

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

// 1. Abstract Base Class for shared properties and methods
export abstract class STACComponent {
    abstract readonly type: STACComponentType;
    readonly stac_version: string;
    readonly id: string;
    readonly href: string;

    constructor(data: STACComponentData) {
        this.stac_version = data.stac_version ?? '1.0.0';
        this.id = data.id ?? '';
        this.href = data.sourceHref ?? '';
    }
}

// Shared base for catalog-like components (Catalog and Collection) that hold child links.
export abstract class STACCatalogLike extends STACComponent {
    readonly #children: readonly STACChildNode[];

    constructor(data: STACCatalogLikeData) {
        super(data);
        this.#children = toChildNodes(data.links, this.href);
    }

    get children(): readonly STACChildNode[] {
        return this.#children;
    }
}

// 2. Specific Subclasses with their own unique methods
export class STACCatalog extends STACCatalogLike {
    readonly type = 'Catalog';
}

export class STACCollection extends STACCatalogLike {
    readonly type = 'Collection';

    getExtent() {
        return {}; // Collection-specific spatial/temporal extent logic
    }
}

export class STACFeature extends STACComponent {
    readonly type = 'Feature';

    getGeometry() {
        return {}; // Feature-specific GeoJSON geometry logic
    }
}

// 3. Factory Function that returns the correct subclass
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
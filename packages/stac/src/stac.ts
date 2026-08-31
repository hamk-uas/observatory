import type { STACLink, STACChildComponentRef, STACComponentType } from './types.js';

type STACComponentData = {
    id?: string;
    stac_version?: string;
    type?: STACComponentType;
    sourceHref?: string;
};

type STACCatalogData = STACComponentData & {
    links?: STACLink[];
};

// A child entry in a catalog: starts as a link, loads its STACComponent on first get().
export class STACChildNode {
    #component?: STACComponent;

    constructor(
        private readonly ref: STACChildComponentRef,
        private readonly resolvedHref: string = ref.href,
    ) {}

    get href() { return this.resolvedHref; }
    get title() { return this.ref.title; }
    get loaded() { return this.#component !== undefined; }

    async get(): Promise<STACComponent> {
        return this.#component ??= await buildSTACFrom(this.resolvedHref);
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

// 2. Specific Subclasses with their own unique methods
export class STACCatalog extends STACComponent {
    readonly type = 'Catalog';
    readonly children: STACChildNode[] = [];

    constructor(data: STACCatalogData) {
        super(data);
        this.children = data.links
            ?.filter((link): link is STACChildComponentRef => link.rel === 'child')
            .map(link => new STACChildNode(link, new URL(link.href, this.href).toString())) ?? [];
    }

    getChildren() {
        return this.children;
    }
}

export class STACCollection extends STACComponent {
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

    const data = {
        ...(await response.json() as STACComponentData),
        sourceHref,
    };

    switch (data.type as STACComponentType) {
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
import type { STACComponentRef, STACComponentType } from './types.js';

type STACComponentData = {
    id?: string;
    stac_version?: string;
    type?: STACComponentType;
};

// 1. Abstract Base Class for shared properties and methods
export abstract class STACComponent {
    abstract readonly type: STACComponentType;
    readonly stac_version: string;
    readonly id: string;

    constructor(data: STACComponentData) {
        this.stac_version = data.stac_version ?? '1.0.0';
        this.id = data.id ?? '';
    }
}

// 2. Specific Subclasses with their own unique methods
export class STACCatalog extends STACComponent {
    readonly type = 'Catalog';
    readonly children: STACComponent[] = [];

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
export async function buildSTACFrom(ref: STACComponentRef): Promise<STACComponent> {
    const response = await fetch(ref.href);

    if (!response.ok) {
        throw new Error(`Failed to load STAC component from ${ref.href}: ${response.status} ${response.statusText}`);
    }

    const data = await response.json() as STACComponentData;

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
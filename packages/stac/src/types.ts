/** The three top-level entity types defined by the STAC specification. */
export type STACComponentType = "Collection" | "Catalog" | "Feature";

/** A generic STAC link object as defined by the STAC spec `links` array. */
export interface STACLink {
    /** Absolute or relative URL of the linked resource. */
    href: string;
    /** Human-readable label for the link. */
    title?: string;
    /** Relationship of the linked resource to this component (e.g. `"child"`, `"self"`). */
    rel?: string;
}

/** A STAC link whose `rel` field is exactly `"child"`, pointing to a nested catalog or collection. */
export interface STACChildComponentRef extends STACLink {
    rel: "child";
}

/** A STAC link whose `rel` field is exactly `"item"`, pointing to a feature within a collection. */
export interface STACItemComponentRef extends STACLink {
    rel: "item";
}
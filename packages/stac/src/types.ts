export type STACComponentType = "Collection" | "Catalog" | "Feature";

export interface STACLink {
    href: string;
    title?: string;
    rel?: string;
}

export interface STACChildComponentRef extends STACLink {
    rel: "child";
}
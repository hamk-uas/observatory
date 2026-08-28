export type STACComponentType = "Collection" | "Catalog" | "Feature";

export interface STACComponentRef {
    href: string;
    title?: string;
}
import type { InjectionKey } from 'vue';

/**
 * Opens a STAC catalog node by catalog path in the host's catalog view. Hosts that pair the viewer with a catalog tab
 * (switching to it rather than opening another tab) provide it under `catalogNavigationKey`; `CatalogNodeLink` uses it.
 */
export type CatalogNavigation = (path: readonly string[]) => void;
export const catalogNavigationKey: InjectionKey<CatalogNavigation> = Symbol('catalog-navigation');
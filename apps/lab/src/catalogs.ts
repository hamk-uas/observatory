import { registerBuiltinCatalog, registerSTACMirror } from '@observatory/data';

/** Where the lab is deployed; the static STAC documents under `public/stac/` use absolute hrefs below it. */
export const siteOrigin = 'https://hamk-uas.github.io/observatory/';

/** Root document of the static best-practices catalog, published from `public/stac/best-practices/`. */
export const bestPracticesHref = `${siteOrigin}stac/best-practices/catalog.json`;

/**
 * Serves the static STAC documents published below `siteOrigin` from the lab that is actually running, given its
 * root URL (a development server, `vite preview` or another deployment), so local edits show before they are deployed.
 * The documents keep their published hrefs. Returns an unregister function, or `undefined` on the published site.
 */
export function registerLocalSiteMirror(localRoot: string): (() => void) | undefined {
  const root = localRoot.endsWith('/') ? localRoot : `${localRoot}/`;
  if (root === siteOrigin) return undefined;
  const published = `${siteOrigin}stac/`;
  return registerSTACMirror(href => href.startsWith(published) ? `${root}${href.slice(siteOrigin.length)}` : undefined);
}

/** Registers the lab's built-in quick-pick catalogs. */
export function registerLabCatalogs() {
  registerBuiltinCatalog({
    name: 'best-practices',
    title: 'Observatory best-practices',
    href: bestPracticesHref,
    description: 'Public datasets described as the Observatory STAC conventions recommend, including what their data stores lack.',
  });
}

import { createSiteRoutes, isLocale, locales, resolveLocale, type Locale } from '@observatory/explorer/site';

export { isLocale, locales, resolveLocale, type Locale };

/** Router paths of the lab. API docs are static TypeDoc pages under `api/`, outside the router. */
export const routePaths = { home: '/', bestPractices: '/best-practices/', catalog: '/catalog/', viewer: '/viewer/' } as const;

export const { resolveRouterBase, deploymentBase, publicAssetHref, localizedHref, staticRouteDirs } = createSiteRoutes(routePaths);
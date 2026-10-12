/** Languages of the Observatory sites; the first is the default, served without a locale path segment. */
export const locales = ['en', 'fi', 'sv'] as const;
export type Locale = (typeof locales)[number];

/** Order in the chart's dropdown, after native resolution. An empty list disables aggregation. */
export const chartAggregationLevels = [
  { step: 'P1Y', label: { en: 'Yearly', fi: 'Vuosittain', sv: 'Årsvis' } },
  { step: 'P1M', label: { en: 'Monthly', fi: 'Kuukausittain', sv: 'Månadsvis' } },
  { step: 'P1D', label: { en: 'Daily', fi: 'Päivittäin', sv: 'Dagligen' } },
  { step: 'PT6H', label: { en: '6-hourly', fi: '6 tunnin välein', sv: 'Var 6:e timme' } },
  { step: 'PT3H', label: { en: '3-hourly', fi: '3 tunnin välein', sv: 'Var 3:e timme' } },
  { step: 'PT1H', label: { en: 'Hourly', fi: 'Tunneittain', sv: 'Timvis' } },
];

export function isLocale(value: string | undefined): value is Locale {
  return value !== undefined && locales.includes(value as Locale);
}

export function resolveLocale(pathname: string): Locale {
  return pathname.split('/').find(isLocale) ?? 'en';
}

/**
 * Route helpers for a static, multilingual Observatory site served from any base path (GitHub Pages project sites
 * included): `/<base>/<locale>/<route>/`. `routePaths` are the app's router paths (`/`, `/catalog/`, `/data/:id/`, …);
 * their first segments mark where the base path ends when no locale segment is present.
 */
export function createSiteRoutes<const Paths extends Record<string, string>>(routePaths: Paths) {
  const routeRoots = [...new Set(Object.values(routePaths).map(path => path.split('/')[1]).filter(Boolean))];

  function resolveRouterBase(pathname: string): string {
    const segments = pathname.split('/').filter(segment => segment !== '' && segment !== 'index.html');
    const localeIndex = segments.findIndex(isLocale);
    const routeIndex = segments.findIndex(segment => routeRoots.includes(segment));
    const end = localeIndex >= 0 ? localeIndex + 1 : routeIndex >= 0 ? routeIndex : segments.length;
    const base = segments.slice(0, end).join('/');
    return base ? `/${base}/` : '/';
  }

  function deploymentBase(pathname: string): string {
    const segments = resolveRouterBase(pathname).split('/').filter(Boolean);
    if (isLocale(segments.at(-1))) segments.pop();
    return segments.length ? `/${segments.join('/')}/` : '/';
  }

  function publicAssetHref(path: string, pathname: string): string {
    return `${deploymentBase(pathname)}${path.replace(/^\/+/, '')}`;
  }

  function localizedHref(target: Locale, routePath: string, pathname: string): string {
    const suffix = routePath.replace(/\/+$/, '');
    return `${deploymentBase(pathname)}${target}${suffix ? `${suffix}/` : '/'}`;
  }

  /** Directories that get a copy of index.html: every static route, plus `extra` (for example parameterised routes). */
  function staticRouteDirs(extra: readonly string[] = []): string[] {
    return [
      ...Object.values(routePaths).filter(path => path !== '/' && !path.includes(':')).map(path => path.replace(/^\/|\/$/g, '')),
      ...extra,
    ];
  }

  return { routePaths, routeRoots, resolveRouterBase, deploymentBase, publicAssetHref, localizedHref, staticRouteDirs };
}

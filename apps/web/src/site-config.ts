export const locales = ['en', 'fi', 'sv'] as const;
export type Locale = (typeof locales)[number];

export const routePaths = {
  home: '/', catalog: '/catalog/', data: '/data/', 'data-viewer': '/data/:thematicId/', viewer: '/viewer/',
} as const;
export const routeRoots = [...new Set(Object.values(routePaths).map(path => path.split('/')[1]).filter(Boolean))];

export function isLocale(value: string | undefined): value is Locale {
  return value !== undefined && locales.includes(value as Locale);
}

export function resolveLocale(pathname: string): Locale {
  return pathname.split('/').find(isLocale) ?? 'en';
}

export function resolveRouterBase(pathname: string): string {
  const segments = pathname.split('/').filter(segment => segment !== '' && segment !== 'index.html');
  const localeIndex = segments.findIndex(isLocale);
  const routeIndex = segments.findIndex(segment => routeRoots.includes(segment));
  const end = localeIndex >= 0 ? localeIndex + 1 : routeIndex >= 0 ? routeIndex : segments.length;
  const base = segments.slice(0, end).join('/');
  return base ? `/${base}/` : '/';
}

export function deploymentBase(pathname: string): string {
  const segments = resolveRouterBase(pathname).split('/').filter(Boolean);
  if (isLocale(segments.at(-1))) segments.pop();
  return segments.length ? `/${segments.join('/')}/` : '/';
}

export function publicAssetHref(path: string, pathname: string): string {
  return `${deploymentBase(pathname)}${path.replace(/^\/+/, '')}`;
}

export function localizedHref(target: Locale, routePath: string, pathname: string): string {
  const suffix = routePath.replace(/\/+$/, '');
  return `${deploymentBase(pathname)}${target}${suffix ? `${suffix}/` : '/'}`;
}

export function staticRouteDirs(thematicIds: readonly string[]): string[] {
  return [
    ...Object.values(routePaths).filter(path => path !== '/' && !path.includes(':')).map(path => path.replace(/^\/|\/$/g, '')),
    ...thematicIds.map(id => routePaths['data-viewer'].replace(':thematicId', id).replace(/^\/|\/$/g, '')),
  ];
}
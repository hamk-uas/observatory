export const locales = ['en', 'fi', 'sv'] as const;

export type Locale = (typeof locales)[number];

export function isLocale(value: string | undefined): value is Locale {
  return value !== undefined && locales.includes(value as Locale);
}

export function resolveLocale(pathname: string): Locale {
  const segments = pathname.split('/').filter(Boolean);
  const localeSegment = segments.find(isLocale);

  return localeSegment ?? 'en';
}

// Top-level route segments, used to split a deployment base path from the route.
export const routeRoots = ['data'];

// App base for history routing: everything up to and including the locale
// segment, or up to the first route segment when no locale is in the path.
export function resolveRouterBase(pathname: string): string {
  const segments = pathname
    .split('/')
    .filter((segment) => segment !== '' && segment !== 'index.html');
  const localeIndex = segments.findIndex(isLocale);
  const routeIndex = segments.findIndex((segment) => routeRoots.includes(segment));
  const end =
    localeIndex >= 0 ? localeIndex + 1 : routeIndex >= 0 ? routeIndex : segments.length;
  const base = segments.slice(0, end).join('/');

  return base ? `/${base}/` : '/';
}

export function buildLocaleHref(target: Locale, routePath: string): string {
  const baseSegments = resolveRouterBase(window.location.pathname)
    .split('/')
    .filter(Boolean);
  const prefixSegments = isLocale(baseSegments.at(-1))
    ? baseSegments.slice(0, -1)
    : baseSegments;
  const prefix = prefixSegments.length ? `/${prefixSegments.join('/')}/` : '/';
  const routeSuffix = routePath.replace(/\/+$/, '');

  // Trailing slash targets the statically emitted directory pages directly.
  return `${prefix}${target}${routeSuffix ? `${routeSuffix}/` : '/'}`;
}

export const locale = resolveLocale(window.location.pathname);

export interface UiMessages {
  banner: string;
  caseLabel: string;
  datasetsLabel: string;
  dataViewerPlaceholder: string;
  languageName: string;
  nav: {
    data: string;
    project: string;
  };
  nextDataset: string;
  notFound: string;
  partners: string;
  placeholderBody: string;
  previousDataset: string;
  siteName: string;
  partnerList: string[];
}

const uiMessages: Record<Locale, UiMessages> = {
  en: {
    banner: 'Knowledge hub on carbon sinks',
    caseLabel: 'CASE',
    datasetsLabel: 'Datasets',
    dataViewerPlaceholder:
      'The interactive data viewer for this dataset is under construction.',
    languageName: 'English',
    nav: {
      data: 'Data & Visualisation',
      project: 'HIKET project ↗',
    },
    nextDataset: 'Next dataset',
    notFound: 'The requested dataset was not found.',
    partners: 'Partners',
    placeholderBody: 'Content for this page is under construction.',
    previousDataset: 'Previous dataset',
    siteName: 'HIKET',
    partnerList: [
      'HIKET',
      'University of Helsinki',
      'Luke',
      'Finnish Meteorological Institute',
      'Website: HAMK'
    ],
  },
  fi: {
    banner: 'Hiilinielujen tietopankki',
    caseLabel: 'CASE',
    datasetsLabel: 'Aineistot',
    dataViewerPlaceholder:
      'Tämän aineiston interaktiivinen katselin on rakenteilla.',
    languageName: 'Suomi',
    nav: {
      data: 'Data ja visualisointi',
      project: 'HIKET-hanke ↗',
    },
    nextDataset: 'Seuraava aineisto',
    notFound: 'Pyydettyä aineistoa ei löytynyt.',
    partners: 'Yhteistyökumppanit',
    placeholderBody: 'Tämän sivun sisältö on rakenteilla.',
    previousDataset: 'Edellinen aineisto',
    siteName: 'HIKET',
    partnerList: [
      'HIKET',
      'Helsingin yliopisto',
      'Luke',
      'Ilmatieteen laitos',
      'Sivuston toteutus: HAMK'
    ],
  },
  sv: {
    banner: 'Kunskapsnav för kolsänkor',
    caseLabel: 'CASE',
    datasetsLabel: 'Dataset',
    dataViewerPlaceholder:
      'Den interaktiva datavisaren för detta dataset är under uppbyggnad.',
    languageName: 'Svenska',
    nav: {
      data: 'Data och visualisering',
      project: 'HIKET-projektet ↗',
    },
    nextDataset: 'Nästa dataset',
    notFound: 'Det begärda datasetet hittades inte.',
    partners: 'Partner',
    placeholderBody: 'Innehållet på denna sida är under uppbyggnad.',
    previousDataset: 'Föregående dataset',
    siteName: 'HIKET',
    partnerList: [
      'HIKET',
      'Helsingfors universitet',
      'Luke',
      'Meteorologiska institutet',
      'Webbplats: HAMK'
    ],
  },
};

export const messages = uiMessages[locale];

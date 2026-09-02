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
  catalogCta: string;
  caseLabel: string;
  datasetsLabel: string;
  dataViewerPlaceholder: string;
  intro: {
    body: string;
  };
  languageName: string;
  linkedin: {
    cta: string;
    description: string;
    heading: string;
    note: string;
  };
  nav: {
    catalog: string;
    data: string;
    news: string;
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
    catalogCta: 'Full HIKET catalog ↗',
    caseLabel: 'CASE',
    datasetsLabel: 'Datasets',
    dataViewerPlaceholder:
      'The interactive data viewer for this dataset is under construction.',
    intro: {
      body: 'HIKET (Holistic infrastructure for knowledge on land-use sector carbon sinks and emissions tracking) is a joint project of the University of Helsinki, the Finnish Meteorological Institute and the Natural Resources Institute Finland (Luke). It brings together measurements, models and open data to improve understanding of carbon flows and stocks in the land-use sector, reduce the uncertainties in carbon balance estimates, and build a more robust knowledge base for climate policy and decision-making.',
    },
    languageName: 'English',
    linkedin: {
      cta: 'Follow HIKET on LinkedIn ↗',
      description: 'Follow HIKET news and updates on LinkedIn.',
      heading: 'LinkedIn',
      note: 'Project updates, events and research highlights are posted on the HIKET LinkedIn page.',
    },
    nav: {
      catalog: 'Full HIKET catalog ↗',
      data: 'Data',
      news: 'News',
      project: 'Project ↗',
    },
    nextDataset: 'Next dataset',
    notFound: 'The requested dataset was not found.',
    partners: 'Partners',
    placeholderBody: 'Content for this page is under construction.',
    previousDataset: 'Previous dataset',
    siteName: 'HIKET',
    partnerList: [
      'University of Helsinki',
      'Luke',
      'Finnish Meteorological Institute',
      'Website: HAMK'
    ],
  },
  fi: {
    banner: 'Hiilinielujen tietopankki',
    catalogCta: 'Koko HIKET-katalogi ↗',
    caseLabel: 'CASE',
    datasetsLabel: 'Aineistot',
    dataViewerPlaceholder:
      'Tämän aineiston interaktiivinen katselin on rakenteilla.',
    intro: {
      body: 'HIKET on Helsingin yliopiston, Ilmatieteen laitoksen ja Luonnonvarakeskuksen (Luke) yhteinen hiilinielujen havainnointijärjestelmän kehittämishanke. Se kokoaa yhteen mittaukset, mallit ja avoimen datan vähentääkseen maankäyttösektorin kasvihuonekaasutaseiden epävarmuutta ja vahvistaakseen tietopohjaa ilmastopolitiikan ja päätöksenteon tueksi.',
    },
    languageName: 'Suomi',
    linkedin: {
      cta: 'Seuraa HIKETiä LinkedInissä ↗',
      description: 'Seuraa HIKETin uutisia ja päivityksiä LinkedInissä.',
      heading: 'LinkedIn',
      note: 'Hankkeen kuulumiset, tapahtumat ja tutkimusnostot julkaistaan HIKETin LinkedIn-sivulla.',
    },
    nav: {
      catalog: 'Koko HIKET-katalogi ↗',
      data: 'Data',
      news: 'Uutiset',
      project: 'Hanke ↗',
    },
    nextDataset: 'Seuraava aineisto',
    notFound: 'Pyydettyä aineistoa ei löytynyt.',
    partners: 'Yhteistyökumppanit',
    placeholderBody: 'Tämän sivun sisältö on rakenteilla.',
    previousDataset: 'Edellinen aineisto',
    siteName: 'HIKET',
    partnerList: [
      'Helsingin yliopisto',
      'Luke',
      'Ilmatieteen laitos',
      'Sivuston toteutus: HAMK'
    ],
  },
  sv: {
    banner: 'Kunskapsnav för kolsänkor',
    catalogCta: 'Hela HIKET-katalogen ↗',
    caseLabel: 'CASE',
    datasetsLabel: 'Dataset',
    dataViewerPlaceholder:
      'Den interaktiva datavisaren för detta dataset är under uppbyggnad.',
    intro: {
      body: 'HIKET är ett gemensamt projekt mellan Helsingfors universitet, Meteorologiska institutet och Naturresursinstitutet (Luke) för att utveckla ett observationssystem för kolsänkor. Det förenar mätningar, modeller och öppna data för att minska osäkerheten i markanvändningssektorns växthusgasbalanser och stärka kunskapsbasen för klimatpolitik och beslutsfattande.',
    },
    languageName: 'Svenska',
    linkedin: {
      cta: 'Följ HIKET på LinkedIn ↗',
      description: 'Följ HIKETs nyheter och uppdateringar på LinkedIn.',
      heading: 'LinkedIn',
      note: 'Projektets nyheter, evenemang och forskningshöjdpunkter publiceras på HIKETs LinkedIn-sida.',
    },
    nav: {
      catalog: 'Hela HIKET-katalogen ↗',
      data: 'Data',
      news: 'Nyheter',
      project: 'Projekt ↗',
    },
    nextDataset: 'Nästa dataset',
    notFound: 'Det begärda datasetet hittades inte.',
    partners: 'Partner',
    placeholderBody: 'Innehållet på denna sida är under uppbyggnad.',
    previousDataset: 'Föregående dataset',
    siteName: 'HIKET',
    partnerList: [
      'Helsingfors universitet',
      'Luke',
      'Meteorologiska institutet',
      'Webbplats: HAMK'
    ],
  },
};

export const messages = uiMessages[locale];

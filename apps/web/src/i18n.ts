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

export function buildLocaleHref(pathname: string, target: Locale): string {
  const segments = pathname.split('/').filter(Boolean);
  const lastSegment = segments.at(-1);

  if (isLocale(lastSegment)) {
    return target === lastSegment ? './' : `../${target}/`;
  }

  return `./${target}/`;
}

export const locale = resolveLocale(window.location.pathname);

export interface UiMessages {
  backToHome: string;
  banner: string;
  caseLabel: string;
  dataViewerPlaceholder: string;
  languageName: string;
  nav: {
    data: string;
    modelling: string;
    news: string;
    project: string;
    research: string;
  };
  notFound: string;
  partners: string;
  siteName: string;
}

const uiMessages: Record<Locale, UiMessages> = {
  en: {
    backToHome: 'Back to front page',
    banner: 'Knowledge hub on carbon sinks',
    caseLabel: 'CASE',
    dataViewerPlaceholder:
      'The interactive data viewer for this dataset is under construction.',
    languageName: 'English',
    nav: {
      data: 'Data & Visualisation',
      modelling: 'Modelling & scenarios',
      news: 'News and Media',
      project: 'HIKET project',
      research: 'Research',
    },
    notFound: 'The requested dataset was not found.',
    partners: 'Partners',
    siteName: 'HIKET',
  },
  fi: {
    backToHome: 'Takaisin etusivulle',
    banner: 'Hiilinielujen tietopankki',
    caseLabel: 'CASE',
    dataViewerPlaceholder:
      'Tämän aineiston interaktiivinen katselin on rakenteilla.',
    languageName: 'Suomi',
    nav: {
      data: 'Data ja visualisointi',
      modelling: 'Mallinnus ja skenaariot',
      news: 'Uutiset ja media',
      project: 'HIKET-hanke',
      research: 'Tutkimus',
    },
    notFound: 'Pyydettyä aineistoa ei löytynyt.',
    partners: 'Yhteistyökumppanit',
    siteName: 'HIKET',
  },
  sv: {
    backToHome: 'Tillbaka till startsidan',
    banner: 'Kunskapsnav för kolsänkor',
    caseLabel: 'CASE',
    dataViewerPlaceholder:
      'Den interaktiva datavisaren för detta dataset är under uppbyggnad.',
    languageName: 'Svenska',
    nav: {
      data: 'Data och visualisering',
      modelling: 'Modellering och scenarier',
      news: 'Nyheter och media',
      project: 'HIKET-projektet',
      research: 'Forskning',
    },
    notFound: 'Det begärda datasetet hittades inte.',
    partners: 'Partner',
    siteName: 'HIKET',
  },
};

export const messages = uiMessages[locale];

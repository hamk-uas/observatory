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
export const routeRoots = ['catalog', 'data'];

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
  browser: {
    assets: string;
    breadcrumbs: string;
    children: string;
    clearSearch: string;
    collapse: string;
    description: string;
    details: string;
    download: string;
    empty: string;
    expand: string;
    filter: string;
    links: string;
    loading: string;
    loadingNode: string;
    metadata: string;
    noDescription: string;
    noMetadata: string;
    noProperties: string;
    noResults: string;
    openTreeNode: string;
    openJson: string;
    properties: string;
    retry: string;
    root: string;
    schemaWarning: string;
    schemaWarnings: string;
    schemaWarningRaw: string;
    showLess: string;
    showMore: string;
    source: string;
    title: string;
    tree: string;
  };
  catalogCta: string;
  catalogDescription: string;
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
    browser: {
      assets: 'Assets',
      breadcrumbs: 'Catalog path',
      children: 'Contents',
      clearSearch: 'Clear search',
      collapse: 'Collapse',
      description: 'Browse the HIKET STAC catalog as linked metadata. Field titles and descriptions come from the vendored STAC schemas, and raw JSON and asset files remain directly downloadable.',
      details: 'Details',
      download: 'Download',
      empty: 'Select a node from the catalog tree to inspect its raw STAC fields.',
      expand: 'Expand',
      filter: 'Search this catalog',
      links: 'Links',
      loading: 'Loading HIKET catalog...',
      loadingNode: 'Loading node...',
      metadata: 'Metadata',
      noDescription: 'This STAC object does not define a description.',
      noMetadata: 'No additional top-level metadata was found on this object.',
      noProperties: 'No properties were found on this object.',
      noResults: 'No matching entries.',
      openTreeNode: 'Open STAC node',
      openJson: 'Open JSON',
      properties: 'Properties',
      retry: 'Try again',
      root: 'Catalog root',
      schemaWarning: 'Schema warning',
      schemaWarnings: 'Schema warnings',
      schemaWarningRaw: 'Values with warnings are shown exactly as loaded, without schema help for that field.',
      showLess: 'Show less',
      showMore: 'Read more',
      source: 'Source URL',
      title: 'HIKET STAC Browser',
      tree: 'Catalog tree',
    },
    catalogCta: 'Browse the full STAC catalog',
    catalogDescription: 'HIKET STAC is the project\'s standards-based SpatioTemporal Asset Catalog publication layer. It organizes HIKET metadata as linked STAC Catalogs, Collections, Items, and assets so datasets from the University of Helsinki, the Finnish Meteorological Institute, and Luke can be published and traversed through one interoperable structure.',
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
      catalog: 'Browse STAC catalog',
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
    browser: {
      assets: 'Resurssit',
      breadcrumbs: 'Katalogipolku',
      children: 'Sisältö',
      clearSearch: 'Tyhjennä haku',
      collapse: 'Tiivistä',
      description: 'Selaa HIKETin STAC-katalogia linkitettynä metatietona. Kenttien otsikot ja kuvaukset tulevat mukana toimitetuista STAC-skeemoista, ja raakajsonit sekä tiedostot voi ladata suoraan.',
      details: 'Tiedot',
      download: 'Lataa',
      empty: 'Valitse katalogipuusta solmu nähdäksesi sen raakamuotoiset STAC-kentät.',
      expand: 'Laajenna',
      filter: 'Hae tästä katalogista',
      links: 'Linkit',
      loading: 'Ladataan HIKET-katalogia...',
      loadingNode: 'Ladataan solmua...',
      metadata: 'Metatiedot',
      noDescription: 'Tällä STAC-objektilla ei ole kuvausta.',
      noMetadata: 'Tälle objektille ei löytynyt muita ylätason metatietoja.',
      noProperties: 'Tälle objektille ei löytynyt properties-kenttiä.',
      noResults: 'Ei hakua vastaavia kohteita.',
      openTreeNode: 'Avaa STAC-solmu',
      openJson: 'Avaa JSON',
      properties: 'Properties',
      retry: 'Yritä uudelleen',
      root: 'Katalogin juuri',
      schemaWarning: 'Skeemavaroitus',
      schemaWarnings: 'Skeemavaroitukset',
      schemaWarningRaw: 'Varoituksen sisältävät arvot näytetään sellaisina kuin ne ladattiin ilman kyseisen kentän skeemaohjeita.',
      showLess: 'Näytä vähemmän',
      showMore: 'Lue lisää',
      source: 'Lähdeosoite',
      title: 'HIKET STAC -selain',
      tree: 'Katalogipuu',
    },
    catalogCta: 'Selaa koko STAC-katalogia',
    catalogDescription: 'HIKET STAC on hankkeen standardipohjainen SpatioTemporal Asset Catalog -julkaisukerros. Se jäsentää HIKETin metatiedot linkittyviksi STAC-katalogeiksi, kokoelmiksi, kohteiksi ja resursseiksi, jotta Helsingin yliopiston, Ilmatieteen laitoksen ja Luken aineistot voidaan julkaista ja selata yhtenä yhteentoimivana rakenteena.',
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
      catalog: 'Selaa STAC-katalogia',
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
    browser: {
      assets: 'Resurser',
      breadcrumbs: 'Katalogsökväg',
      children: 'Innehåll',
      clearSearch: 'Rensa sökning',
      collapse: 'Fäll ihop',
      description: 'Bläddra i HIKETs STAC-katalog som länkad metadata. Fälttitlar och beskrivningar kommer från de medföljande STAC-schemana, och rå-JSON samt filer kan laddas ner direkt.',
      details: 'Detaljer',
      download: 'Ladda ner',
      empty: 'Välj en nod i katalogträdet för att granska dess råa STAC-fält.',
      expand: 'Expandera',
      filter: 'Sök i denna katalog',
      links: 'Länkar',
      loading: 'Laddar HIKET-katalogen...',
      loadingNode: 'Laddar nod...',
      metadata: 'Metadata',
      noDescription: 'Det här STAC-objektet har ingen beskrivning.',
      noMetadata: 'Ingen ytterligare metadata på toppnivå hittades för det här objektet.',
      noProperties: 'Inga properties hittades för det här objektet.',
      noResults: 'Inga matchande poster.',
      openTreeNode: 'Öppna STAC-nod',
      openJson: 'Öppna JSON',
      properties: 'Properties',
      retry: 'Försök igen',
      root: 'Katalogrot',
      schemaWarning: 'Schemavarning',
      schemaWarnings: 'Schemavarningar',
      schemaWarningRaw: 'Värden med varningar visas exakt som de lästes in, utan schemahjälp för det fältet.',
      showLess: 'Visa mindre',
      showMore: 'Läs mer',
      source: 'Käll-URL',
      title: 'HIKET STAC-bläddrare',
      tree: 'Katalogträd',
    },
    catalogCta: 'Bläddra i hela STAC-katalogen',
    catalogDescription: 'HIKET STAC är projektets standardbaserade publiceringslager för SpatioTemporal Asset Catalog. Det organiserar HIKETs metadata som länkade STAC-kataloger, samlingar, objekt och resurser så att dataset från Helsingfors universitet, Meteorologiska institutet och Luke kan publiceras och följas i en gemensam interoperabel struktur.',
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
      catalog: 'Bläddra i STAC-katalogen',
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

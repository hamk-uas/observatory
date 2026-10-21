import { resolveLocale, type Locale } from './site';
export { isLocale, locales, resolveLocale, type Locale } from './site';

/** The page's language, from its locale path segment (`/fi/?`, `/sv/?`; English otherwise). */
export const locale = resolveLocale(window.location.pathname);
// en-CA keeps English wording but formats numeric dates as YYYY-MM-DD.
export const formatLocale = locale === 'en' ? 'en-CA' : locale;

/** Texts of the STAC Browser and Data viewer pages. Apps override catalog-specific ones with `createExplorer({ messages })`. */
export interface ExplorerMessages {
  browser: {
    rewriteAddition: string;
    assets: string;
    ambiguousNodeId: string;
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
    localResults: string;
    metadata: string;
    noDescription: string;
    noChildren: string;
    loadMoreItems: string;
    itemsOf: string;
    noMetadata: string;
    noProperties: string;
    noRecursiveResults: string;
    noResults: string;
    nonStandard: string;
    nonStandardField: string;
    nonStandardFields: string;
    hint: string;
    hints: string;
    hintsCopy: string;
    recommendations: string;
    scan: string;
    scanByRule: string;
    scanClean: string;
    scanDescription: string;
    scanDocuments: string;
    scanLoadErrors: string;
    scanProgress: string;
    scanStart: string;
    scanStartRoot: string;
    scanStop: string;
    scanSummary: string;
    scanDocumentCount: string;
    scanOccurrences: string;
    scanWarnings: string;
    openTreeNode: string;
    openJson: string;
    /** Opens the copy of a mirrored STAC document served by the running site (development server). */
    openMirroredJson: string;
    openMirroredJsonTitle: string;
    properties: string;
    recursiveResults: string;
    recursiveSearch: string;
    retry: string;
    root: string;
    schemaWarning: string;
    schemaWarnings: string;
    schemaWarningRaw: string;
    searching: string;
    showFieldNames: string;
    showAll: string;
    showFewer: string;
    showLess: string;
    showMore: string;
    source: string;
    title: string;
    tree: string;
    registeredTitle: string;
  };
  /** Catalog registration in the STAC Browser. */
  registry: {
    heading: string;
    intro: string;
    url: string;
    add: string;
    builtin: string;
    registered: string;
    remove: string;
    none: string;
    invalidUrl: string;
    added: string;
  };
  resizeMap: string;
  overlay: {
    move: string;
    keyboard: string;
    attribution: string;
    regions: Record<'top' | 'left' | 'charts' | 'charts-right' | 'right' | 'bottom' | 'below', string>;
    alignments: Record<'start' | 'center' | 'end', string>;
  };
  timelineLabel: string;
  /** Connection between the STAC Browser and Data viewer tabs. */
  workspace: { unavailable: string; viewerClosed: string; connectionClosed: string };
}

export const explorerMessages: Record<Locale, ExplorerMessages> = {
  en: {
    browser: {
      rewriteAddition: 'Added by rewrite',
      assets: 'Assets',
      ambiguousNodeId: 'The catalog path is ambiguous because multiple entries have the ID "{id}".',
      breadcrumbs: 'Catalog path',
      children: 'Contents',
      clearSearch: 'Clear search',
      collapse: 'Collapse',
      description: 'Explore datasets in the STAC catalog, inspect their metadata, and find data to view or download. The catalog uses the SpatioTemporal Asset Catalog (STAC) standard, with source metadata and data files available for download.',
      details: 'Details',
      download: 'Download',
      empty: 'Select a node from the catalog tree to inspect its raw STAC fields.',
      expand: 'Expand',
      filter: 'Search',
      links: 'Links',
      loading: 'Loading catalog...',
      loadingNode: 'Loading node...',
      localResults: 'Current level matches',
      metadata: 'Metadata',
      noDescription: 'This STAC object does not define a description.',
      noChildren: 'This STAC object has no child catalogs or items.',
      loadMoreItems: 'Load more items',
      itemsOf: 'of',
      noMetadata: 'No additional top-level metadata was found on this object.',
      noProperties: 'No properties were found on this object.',
      noRecursiveResults: 'No recursive matches were found from the current component.',
      noResults: 'No matching entries.',
      nonStandard: 'Non-standard',
      nonStandardField: 'Neither STAC core nor an extension declared in stac_extensions defines this field. It is shown with its raw key.',
      nonStandardFields: 'Non-standard fields',
      hint: 'Hint',
      hints: 'Hints',
      hintsCopy: 'Interoperability checks and suggestions; these do not establish document validity.',
      recommendations: 'Recommendations',
      scan: 'Scan',
      scanByRule: 'Findings by rule',
      scanClean: 'No warnings or hints were found.',
      scanDescription: 'Scope: linked child/item documents. External API contents (including STAC API items) and asset files excluded. Session-cached documents included.',
      scanDocuments: 'Documents with findings',
      scanLoadErrors: 'Documents that failed to load',
      scanProgress: 'Scanning… {count} documents visited',
      scanStart: 'Scan from here',
      scanStartRoot: 'Scan whole catalog',
      scanStop: 'Stop',
      scanSummary: '{documents} documents scanned, {flagged} with findings',
      scanDocumentCount: 'Documents',
      scanOccurrences: 'Occurrences',
      scanWarnings: 'Warnings',
      openTreeNode: 'Open STAC node',
      openJson: 'Open JSON',
    openMirroredJson: 'Open local JSON',
    openMirroredJsonTitle: 'Open the copy of this document served by this site, which this browser reads instead of the published URL',
      properties: 'Properties',
      recursiveResults: 'Recursive matches',
      recursiveSearch: 'Recursive',
      retry: 'Try again',
      root: 'Catalog root',
      schemaWarning: 'Schema warning',
      schemaWarnings: 'Schema warnings',
      schemaWarningRaw: 'Values with warnings are shown exactly as loaded, without schema help for that field.',
      searching: 'Searching the full catalog...',
      showFieldNames: 'Show field names',
      showAll: 'Show all {total}',
      showFewer: 'Show first {shown}',
      showLess: 'Show less',
      showMore: 'Read more',
      source: 'Source URL',
      title: 'STAC Browser',
      tree: 'Catalog tree',
      registeredTitle: 'Registered catalogs',
    },
    registry: {
      heading: 'Register STAC catalogs',
      intro: 'Add a STAC catalog or STAC API by the URL of its root document, or pick a sample catalog. Registrations are kept in the page address, so a shared link shares them.',
      url: 'Catalog or STAC API URL',
      add: 'Register',
      builtin: 'Sample catalogs',
      registered: 'Registered',
      remove: 'Remove {title}',
      none: 'No catalogs are registered yet.',
      invalidUrl: 'Enter an absolute http(s) URL of a STAC catalog or STAC API.',
      added: 'Already registered as {title}.',
    },
    resizeMap: 'Resize the map',
    overlay: {
      move: 'Move',
      keyboard: 'Enter or Space starts and confirms a move. Up and Down choose a region; Left and Right choose alignment. Home and End choose start and end. Escape cancels.',
      attribution: 'Attribution',
      regions: { top: 'Top', left: 'Left', charts: 'Left charts', 'charts-right': 'Right charts', right: 'Right', bottom: 'Bottom', below: 'Below map' },
      alignments: { start: 'Start', center: 'Center', end: 'End' },
    },
    timelineLabel: 'Time',
    workspace: { unavailable: 'The Data viewer connection is unavailable.', viewerClosed: 'The Data viewer was closed. Try adding the data again.', connectionClosed: 'The browser connection was closed.' },
  },
  fi: {
    browser: {
      rewriteAddition: 'Metatietolisäys',
      assets: 'Resurssit',
      ambiguousNodeId: 'Katalogipolku on epäselvä, koska useilla kohteilla on tunniste "{id}".',
      breadcrumbs: 'Katalogipolku',
      children: 'Sisältö',
      clearSearch: 'Tyhjennä haku',
      collapse: 'Tiivistä',
      description: 'Tutustu STAC-katalogin aineistoihin ja niiden metatietoihin sekä etsi dataa tarkasteltavaksi tai ladattavaksi. Katalogi käyttää SpatioTemporal Asset Catalog (STAC) -standardia. Alkuperäiset metatiedot ja datatiedostot ovat ladattavissa.',
      details: 'Tiedot',
      download: 'Lataa',
      empty: 'Valitse katalogipuusta solmu nähdäksesi sen raakamuotoiset STAC-kentät.',
      expand: 'Laajenna',
      filter: 'Hae tästä katalogitasosta',
      links: 'Linkit',
      loading: 'Ladataan katalogia...',
      loadingNode: 'Ladataan solmua...',
      localResults: 'Osumat nykyiseltä tasolta',
      metadata: 'Metatiedot',
      noDescription: 'Tällä STAC-objektilla ei ole kuvausta.',
      noChildren: 'Tällä STAC-objektilla ei ole alikatalogeja tai kohteita.',
      loadMoreItems: 'Lataa lisää kohteita',
      itemsOf: '/',
      noMetadata: 'Tälle objektille ei löytynyt muita ylätason metatietoja.',
      noProperties: 'Tälle objektille ei löytynyt properties-kenttiä.',
      noRecursiveResults: 'Nykyisestä komponentista ei löytynyt rekursiivisia osumia.',
      noResults: 'Ei hakua vastaavia kohteita.',
      nonStandard: 'Ei-standardi',
      nonStandardField: 'Tätä kenttää ei määrittele STAC-ydin eikä mikään stac_extensions-kentässä ilmoitettu laajennus. Se näytetään raakana avaimena.',
      nonStandardFields: 'Ei-standardit kentät',
      hint: 'Vihje',
      hints: 'Vihjeet',
      hintsCopy: 'Yhteentoimivuuden tarkistuksia ja ehdotuksia; nämä eivät takaa dokumentin kelvollisuutta.',
      recommendations: 'Suositukset',
      scan: 'Tarkistus',
      scanByRule: 'Havainnot säännön mukaan',
      scanClean: 'Varoituksia tai vihjeitä ei löytynyt.',
      scanDescription: 'Rajaus: child/item-linkitetyt dokumentit. Ei ulkoisten rajapintojen sisältöjä (myös STAC API -kohteet) tai datatiedostoja. Mukana istunnon välimuistissa olevat dokumentit.',
      scanDocuments: 'Dokumentit, joissa on havaintoja',
      scanLoadErrors: 'Dokumentit, joiden lataus epäonnistui',
      scanProgress: 'Tarkistetaan… {count} dokumenttia käsitelty',
      scanStart: 'Tarkista tästä alkaen',
      scanStartRoot: 'Tarkista koko katalogi',
      scanStop: 'Pysäytä',
      scanSummary: '{documents} dokumenttia tarkistettu, {flagged} sisältää havaintoja',
      scanDocumentCount: 'Dokumentit',
      scanOccurrences: 'Esiintymät',
      scanWarnings: 'Varoitukset',
      openTreeNode: 'Avaa STAC-solmu',
      openJson: 'Avaa JSON',
    openMirroredJson: 'Avaa paikallinen JSON',
    openMirroredJsonTitle: 'Avaa tämän sivuston tarjoama kopio dokumentista, jota selain lukee julkaistun osoitteen sijaan',
      properties: 'Properties',
      recursiveResults: 'Rekursiiviset osumat',
      recursiveSearch: 'Rekursiivinen',
      retry: 'Yritä uudelleen',
      root: 'Katalogin juuri',
      schemaWarning: 'Skeemavaroitus',
      schemaWarnings: 'Skeemavaroitukset',
      schemaWarningRaw: 'Varoituksen sisältävät arvot näytetään sellaisina kuin ne ladattiin ilman kyseisen kentän skeemaohjeita.',
      searching: 'Haetaan koko katalogista...',
      showFieldNames: 'Näytä kenttien nimet',
      showAll: 'Näytä kaikki {total}',
      showFewer: 'Näytä {shown} ensimmäistä',
      showLess: 'Näytä vähemmän',
      showMore: 'Lue lisää',
      source: 'Lähdeosoite',
      title: 'STAC-selain',
      tree: 'Katalogipuu',
      registeredTitle: 'Rekisteröidyt katalogit',
    },
    registry: {
      heading: 'Rekisteröi STAC-katalogeja',
      intro: 'Lisää STAC-katalogi tai STAC-rajapinta sen juuridokumentin osoitteella tai valitse esimerkkikatalogi. Rekisteröinnit tallentuvat sivun osoitteeseen, joten jaettu linkki jakaa ne.',
      url: 'Katalogin tai STAC-rajapinnan osoite',
      add: 'Rekisteröi',
      builtin: 'Esimerkkikatalogit',
      registered: 'Rekisteröity',
      remove: 'Poista {title}',
      none: 'Katalogeja ei ole vielä rekisteröity.',
      invalidUrl: 'Anna STAC-katalogin tai STAC-rajapinnan täydellinen http(s)-osoite.',
      added: 'Rekisteröity jo nimellä {title}.',
    },
    resizeMap: 'Muuta kartan korkeutta',
    overlay: {
      move: 'Siirrä',
      keyboard: 'Enter tai välilyönti aloittaa ja vahvistaa siirron. Ylös ja alas valitsevat alueen, vasen ja oikea tasauksen. Home ja End valitsevat alun ja lopun. Escape peruuttaa.',
      attribution: 'Lähdetiedot',
      regions: { top: 'Yläreuna', left: 'Vasen', charts: 'Vasemmat kaaviot', 'charts-right': 'Oikeat kaaviot', right: 'Oikea', bottom: 'Alareuna', below: 'Kartan alla' },
      alignments: { start: 'Alku', center: 'Keskikohta', end: 'Loppu' },
    },
    timelineLabel: 'Aika',
    workspace: { unavailable: 'Yhteyttä datanäkymään ei ole.', viewerClosed: 'Datanäkymä suljettiin. Yritä lisätä data uudelleen.', connectionClosed: 'Selaimen välilehtien välinen yhteys katkesi.' },
  },
  sv: {
    browser: {
      rewriteAddition: 'Metadatatillägg',
      assets: 'Resurser',
      ambiguousNodeId: 'Katalogsökvägen är tvetydig eftersom flera poster har ID:t "{id}".',
      breadcrumbs: 'Katalogsökväg',
      children: 'Innehåll',
      clearSearch: 'Rensa sökning',
      collapse: 'Fäll ihop',
      description: 'Utforska dataset i STAC-katalogen, granska deras metadata och hitta data att visa eller ladda ner. Katalogen använder standarden SpatioTemporal Asset Catalog (STAC), och ursprungliga metadata och datafiler kan laddas ner.',
      details: 'Detaljer',
      download: 'Ladda ner',
      empty: 'Välj en nod i katalogträdet för att granska dess råa STAC-fält.',
      expand: 'Expandera',
      filter: 'Sök på denna katalognivå',
      links: 'Länkar',
      loading: 'Laddar katalogen...',
      loadingNode: 'Laddar nod...',
      localResults: 'Träffar på aktuell nivå',
      metadata: 'Metadata',
      noDescription: 'Det här STAC-objektet har ingen beskrivning.',
      noChildren: 'Det här STAC-objektet har inga underkataloger eller objekt.',
      loadMoreItems: 'Ladda fler objekt',
      itemsOf: 'av',
      noMetadata: 'Ingen ytterligare metadata på toppnivå hittades för det här objektet.',
      noProperties: 'Inga properties hittades för det här objektet.',
      noRecursiveResults: 'Inga rekursiva träffar hittades från den aktuella komponenten.',
      noResults: 'Inga matchande poster.',
      nonStandard: 'Icke-standard',
      nonStandardField: 'Varken STAC-kärnan eller något tillägg som deklarerats i stac_extensions definierar det här fältet. Det visas med sin råa nyckel.',
      nonStandardFields: 'Icke-standardfält',
      hint: 'Tips',
      hints: 'Tips',
      hintsCopy: 'Kontroller och förslag för interoperabilitet; dessa garanterar inte dokumentets giltighet.',
      recommendations: 'Rekommendationer',
      scan: 'Granskning',
      scanByRule: 'Fynd per regel',
      scanClean: 'Inga varningar eller tips hittades.',
      scanDescription: 'Omfattning: child/item-länkade dokument. Externa API-innehåll (även STAC API-objekt) och datafiler ingår inte. Sessionslagrade dokument ingår.',
      scanDocuments: 'Dokument med fynd',
      scanLoadErrors: 'Dokument som inte kunde läsas in',
      scanProgress: 'Granskar… {count} dokument behandlade',
      scanStart: 'Granska härifrån',
      scanStartRoot: 'Granska hela katalogen',
      scanStop: 'Stoppa',
      scanSummary: '{documents} dokument granskade, {flagged} med fynd',
      scanDocumentCount: 'Dokument',
      scanOccurrences: 'Förekomster',
      scanWarnings: 'Varningar',
      openTreeNode: 'Öppna STAC-nod',
      openJson: 'Öppna JSON',
    openMirroredJson: 'Öppna lokal JSON',
    openMirroredJsonTitle: 'Öppna kopian av dokumentet som den här webbplatsen tillhandahåller och som webbläsaren läser i stället för den publicerade adressen',
      properties: 'Properties',
      recursiveResults: 'Rekursiva träffar',
      recursiveSearch: 'Rekursiv',
      retry: 'Försök igen',
      root: 'Katalogrot',
      schemaWarning: 'Schemavarning',
      schemaWarnings: 'Schemavarningar',
      schemaWarningRaw: 'Värden med varningar visas exakt som de lästes in, utan schemahjälp för det fältet.',
      searching: 'Söker i hela katalogen...',
      showFieldNames: 'Visa fältnamn',
      showAll: 'Visa alla {total}',
      showFewer: 'Visa de första {shown}',
      showLess: 'Visa mindre',
      showMore: 'Läs mer',
      source: 'Käll-URL',
      title: 'STAC-bläddrare',
      tree: 'Katalogträd',
      registeredTitle: 'Registrerade kataloger',
    },
    registry: {
      heading: 'Registrera STAC-kataloger',
      intro: 'Lägg till en STAC-katalog eller ett STAC-API med adressen till dess rotdokument, eller välj en exempelkatalog. Registreringarna sparas i sidans adress, så en delad länk delar dem.',
      url: 'Adress till katalog eller STAC-API',
      add: 'Registrera',
      builtin: 'Exempelkataloger',
      registered: 'Registrerad',
      remove: 'Ta bort {title}',
      none: 'Inga kataloger har registrerats ännu.',
      invalidUrl: 'Ange en fullständig http(s)-adress till en STAC-katalog eller ett STAC-API.',
      added: 'Redan registrerad som {title}.',
    },
    resizeMap: 'Ändra kartans höjd',
    overlay: {
      move: 'Flytta',
      keyboard: 'Enter eller mellanslag startar och bekräftar flytten. Upp och ned väljer område, vänster och höger väljer justering. Home och End väljer början och slutet. Escape avbryter.',
      attribution: 'Källuppgifter',
      regions: { top: 'Överkant', left: 'Vänster', charts: 'Vänster diagram', 'charts-right': 'Höger diagram', right: 'Höger', bottom: 'Underkant', below: 'Under kartan' },
      alignments: { start: 'Början', center: 'Mitten', end: 'Slutet' },
    },
    timelineLabel: 'Tid',
    workspace: { unavailable: 'Anslutningen till datavyn är inte tillgänglig.', viewerClosed: 'Datavyn stängdes. Försök lägga till data igen.', connectionClosed: 'Anslutningen mellan webbläsarflikarna bröts.' },
  },
};

type DeepPartial<T> = { [K in keyof T]?: T[K] extends string ? T[K] : DeepPartial<T[K]> };
export type ExplorerMessageOverrides = Partial<Record<Locale, DeepPartial<ExplorerMessages>>>;

function merge(target: Record<string, unknown>, source: Record<string, unknown>) {
  for (const [key, value] of Object.entries(source)) {
    if (value && typeof value === 'object' && !Array.isArray(value)) merge(target[key] as Record<string, unknown>, value as Record<string, unknown>);
    else if (value !== undefined) target[key] = value;
  }
}

/** Messages of the current locale with an app's overrides merged in; a new object each call (see `createExplorer`). */
export function createExplorerMessages(overrides: ExplorerMessageOverrides = {}): ExplorerMessages {
  const messages = structuredClone(explorerMessages[locale]);
  const own = overrides[locale];
  if (own) merge(messages as unknown as Record<string, unknown>, own as Record<string, unknown>);
  return messages;
}

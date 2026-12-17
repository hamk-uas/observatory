import { resolveLocale, type Locale } from './site';
export { isLocale, locales, resolveLocale, type Locale } from './site';

/** The page's language, from its locale path segment (`/fi/…`, `/sv/…`; English otherwise). */
export const locale = resolveLocale(typeof window === 'undefined' ? '/' : window.location.pathname);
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
  /** Metadata embedded in an asset's data (a Zarr store, netCDF or TIFF file), shown apart from the asset's STAC fields. */
  embedded: {
    assetFields: string;
    heading: Record<'zarr' | 'netcdf' | 'tiff', string>;
    intro: string;
    read: string;
    reading: string;
    failed: string;
    format: string;
    readFrom: string;
    conventions: string;
    noConventions: string;
    declaration: Record<'zarr_conventions' | 'Conventions' | 'detected', string>;
    unknownConvention: string;
    schemaUnavailable: string;
    specification: string;
    schema: string;
    documentation: string;
    nodes: string;
    root: string;
    nodeTypes: Record<'group' | 'array' | 'variable' | 'file' | 'image', string>;
    sourceFormat: string;
    sourceConvention: string;
    undocumented: string;
    undocumentedField: string;
    candidates: string;
    warnings: string;
    stac: Record<'same' | 'different' | 'related' | 'missing', string>;
    stacValue: string;
    notes: Record<'consolidated' | 'store-root' | 'not-consolidated' | 'deferred-values' | 'truncated', string>;
  };
  resizeMap: string;
  overlay: {
    move: string;
    keyboard: string;
    resetLayout: string;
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
    embedded: {
      assetFields: 'STAC asset fields',
      heading: { zarr: 'Embedded metadata of the Zarr store', netcdf: 'Embedded metadata of the netCDF file', tiff: 'Embedded metadata of the TIFF file' },
      intro: 'Metadata stored in the data itself rather than in this STAC document. It is read on request, without the data values.',
      read: 'Read embedded metadata',
      reading: 'Reading embedded metadata…',
      failed: 'Could not read the embedded metadata.',
      format: 'Format',
      readFrom: 'Read from',
      conventions: 'Conventions',
      noConventions: 'No conventions are declared or recognised.',
      declaration: { zarr_conventions: 'declared in zarr_conventions', Conventions: 'declared in the Conventions attribute', detected: 'recognised from its keys, not declared' },
      unknownConvention: 'Not known to this browser, so its fields are not documented.',
      schemaUnavailable: 'Its schema could not be loaded, so the data were not checked against it.',
      specification: 'Specification',
      schema: 'JSON Schema',
      documentation: 'Field descriptions come from the format and convention schemas of STAC Schema Explorer. Schemas of formats and conventions that publish no JSON Schema of their own are unofficial.',
      nodes: 'Contents ({count})',
      root: 'Root',
      nodeTypes: { group: 'Group', array: 'Array', variable: 'Variable', file: 'File', image: 'Image' },
      sourceFormat: 'Format: {title}',
      sourceConvention: 'Convention: {title}',
      undocumented: 'Undocumented',
      undocumentedField: 'Neither the format nor a convention that applies documents this field. It is shown with its raw key.',
      candidates: 'Documented by {conventions}, which the data do not declare.',
      warnings: 'Validation warnings: {count}',
      stac: { same: 'Same in STAC: {field}', different: 'Differs from STAC: {field}', related: 'Related STAC field: {field}', missing: 'Not in STAC: {field}' },
      stacValue: 'STAC value',
      notes: {
        consolidated: 'The {count} nodes below come from consolidated metadata.',
        'store-root': 'This asset is {path} inside a Zarr store; its nodes come from the consolidated metadata of the store.',
        'not-consolidated': 'The store has no consolidated metadata, so only this node is listed.',
        'deferred-values': 'Long tag arrays are summarised by their number of values: {tags}.',
        truncated: 'Only the first {count} of {total} images were read.',
      },
    },
    resizeMap: 'Resize the map',
    overlay: {
      move: 'Move',
      keyboard: 'Enter or Space starts and confirms a move. Up and Down choose a region; Left and Right choose alignment. Home and End choose start and end. Escape cancels.',
      resetLayout: 'Reset layout',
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
    embedded: {
      assetFields: 'STAC-resurssin kentät',
      heading: { zarr: 'Zarr-säilön upotettu metatieto', netcdf: 'NetCDF-tiedoston upotettu metatieto', tiff: 'TIFF-tiedoston upotettu metatieto' },
      intro: 'Metatieto, joka on tallennettu itse aineistoon eikä tähän STAC-dokumenttiin. Se luetaan pyydettäessä ilman data-arvoja.',
      read: 'Lue upotettu metatieto',
      reading: 'Luetaan upotettua metatietoa…',
      failed: 'Upotetun metatiedon lukeminen epäonnistui.',
      format: 'Formaatti',
      readFrom: 'Luettu osoitteesta',
      conventions: 'Konventiot',
      noConventions: 'Konventioita ei ole ilmoitettu eikä tunnistettu.',
      declaration: { zarr_conventions: 'ilmoitettu zarr_conventions-kentässä', Conventions: 'ilmoitettu Conventions-attribuutissa', detected: 'tunnistettu avaimista, ei ilmoitettu' },
      unknownConvention: 'Tämä selain ei tunne konventiota, joten sen kenttiä ei ole kuvattu.',
      schemaUnavailable: 'Sen skeemaa ei voitu ladata, joten aineistoa ei tarkistettu sitä vasten.',
      specification: 'Määrittely',
      schema: 'JSON-skeema',
      documentation: 'Kenttien kuvaukset ovat peräisin STAC Schema Explorerin formaatti- ja konventioskeemoista. Niiden formaattien ja konventioiden skeemat, jotka eivät julkaise omaa JSON-skeemaa, ovat epävirallisia.',
      nodes: 'Sisältö ({count})',
      root: 'Juuri',
      nodeTypes: { group: 'Ryhmä', array: 'Taulukko', variable: 'Muuttuja', file: 'Tiedosto', image: 'Kuva' },
      sourceFormat: 'Formaatti: {title}',
      sourceConvention: 'Konventio: {title}',
      undocumented: 'Kuvaamaton',
      undocumentedField: 'Formaatti tai sovellettava konventio ei kuvaa tätä kenttää. Se näytetään raakana avaimena.',
      candidates: 'Kuvattu konventiossa {conventions}, jota aineisto ei ilmoita.',
      warnings: 'Validointivaroitukset: {count}',
      stac: { same: 'Sama STACissa: {field}', different: 'Eroaa STACista: {field}', related: 'Vastaava STAC-kenttä: {field}', missing: 'Ei STACissa: {field}' },
      stacValue: 'STAC-arvo',
      notes: {
        consolidated: 'Alla olevat {count} solmua ovat peräisin konsolidoidusta metatiedosta.',
        'store-root': 'Tämä resurssi on Zarr-säilön kohta {path}; sen solmut ovat peräisin säilön konsolidoidusta metatiedosta.',
        'not-consolidated': 'Säilöllä ei ole konsolidoitua metatietoa, joten vain tämä solmu näytetään.',
        'deferred-values': 'Pitkät tagitaulukot on tiivistetty arvojen lukumääräksi: {tags}.',
        truncated: 'Vain ensimmäiset {count} kuvaa {total} kuvasta luettiin.',
      },
    },
    resizeMap: 'Muuta kartan korkeutta',
    overlay: {
      move: 'Siirrä',
      keyboard: 'Enter tai välilyönti aloittaa ja vahvistaa siirron. Ylös ja alas valitsevat alueen, vasen ja oikea tasauksen. Home ja End valitsevat alun ja lopun. Escape peruuttaa.',
      resetLayout: 'Palauta asettelu',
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
    embedded: {
      assetFields: 'STAC-resursens fält',
      heading: { zarr: 'Inbäddade metadata i Zarr-lagret', netcdf: 'Inbäddade metadata i netCDF-filen', tiff: 'Inbäddade metadata i TIFF-filen' },
      intro: 'Metadata som lagras i själva datat och inte i detta STAC-dokument. De läses på begäran, utan datavärdena.',
      read: 'Läs inbäddade metadata',
      reading: 'Läser inbäddade metadata…',
      failed: 'Det gick inte att läsa de inbäddade metadata.',
      format: 'Filformat',
      readFrom: 'Läst från',
      conventions: 'Konventioner',
      noConventions: 'Inga konventioner är deklarerade eller igenkända.',
      declaration: { zarr_conventions: 'deklarerad i zarr_conventions', Conventions: 'deklarerad i attributet Conventions', detected: 'igenkänd från nycklarna, inte deklarerad' },
      unknownConvention: 'Okänd för den här webbläsaren, så dess fält är inte beskrivna.',
      schemaUnavailable: 'Dess schema kunde inte laddas, så datat kontrollerades inte mot det.',
      specification: 'Specifikation',
      schema: 'JSON-schema',
      documentation: 'Fältbeskrivningarna kommer från format- och konventionsscheman i STAC Schema Explorer. Scheman för format och konventioner som inte publicerar ett eget JSON-schema är inofficiella.',
      nodes: 'Innehåll ({count})',
      root: 'Rot',
      nodeTypes: { group: 'Grupp', array: 'Matris', variable: 'Variabel', file: 'Fil', image: 'Bild' },
      sourceFormat: 'Filformat: {title}',
      sourceConvention: 'Konvention: {title}',
      undocumented: 'Odokumenterat',
      undocumentedField: 'Varken formatet eller en tillämplig konvention beskriver detta fält. Det visas med sin råa nyckel.',
      candidates: 'Beskrivs av {conventions}, som datat inte deklarerar.',
      warnings: 'Valideringsvarningar: {count}',
      stac: { same: 'Samma i STAC: {field}', different: 'Skiljer sig från STAC: {field}', related: 'Motsvarande STAC-fält: {field}', missing: 'Saknas i STAC: {field}' },
      stacValue: 'STAC-värde',
      notes: {
        consolidated: 'De {count} noderna nedan kommer från konsoliderade metadata.',
        'store-root': 'Denna resurs är {path} i ett Zarr-lager; dess noder kommer från lagrets konsoliderade metadata.',
        'not-consolidated': 'Lagret har inga konsoliderade metadata, så endast denna nod visas.',
        'deferred-values': 'Långa taggmatriser sammanfattas med antalet värden: {tags}.',
        truncated: 'Endast de första {count} av {total} bilderna lästes.',
      },
    },
    resizeMap: 'Ändra kartans höjd',
    overlay: {
      move: 'Flytta',
      keyboard: 'Enter eller mellanslag startar och bekräftar flytten. Upp och ned väljer område, vänster och höger väljer justering. Home och End väljer början och slutet. Escape avbryter.',
      resetLayout: 'Återställ layout',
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

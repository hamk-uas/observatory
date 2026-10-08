import { localizedHref, resolveLocale, type Locale } from './site-config';
export { locales, isLocale, resolveLocale, resolveRouterBase, type Locale } from './site-config';

export function buildLocaleHref(target: Locale, routePath: string): string {
  return localizedHref(target, routePath, window.location.pathname);
}

export const locale = resolveLocale(window.location.pathname);
// en-CA keeps English wording but formats numeric dates as YYYY-MM-DD.
export const formatLocale = locale === 'en' ? 'en-CA' : locale;

export interface UiMessages {
  banner: string;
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
    properties: string;
    recursiveResults: string;
    recursiveSearch: string;
    retry: string;
    root: string;
    schemaWarning: string;
    schemaWarnings: string;
    schemaWarningRaw: string;
    searching: string;
    showAll: string;
    showFewer: string;
    showLess: string;
    showMore: string;
    source: string;
    title: string;
    tree: string;
  };
  catalogCta: string;
  catalogDescription: string;
  caseLabel: string;
  thematicsLabel: string;
  dataViewerPlaceholder: string;
  viewerExamples: { label: string; inar: string; tropomi: string; treeCarbon: string; jsbachAland: string };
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
    viewer: string;
  };
  nextThematic: string;
  closeThematic: string;
  notFound: string;
  partners: string;
  placeholderBody: string;
  previousThematic: string;
  resizeMap: string;
  overlay: {
    move: string;
    keyboard: string;
    attribution: string;
    regions: Record<'top' | 'left' | 'charts' | 'charts-right' | 'right' | 'bottom' | 'below', string>;
    alignments: Record<'start' | 'center' | 'end', string>;
  };
  siteName: string;
  demoNotice: string;
  yearSelectorLabel: string;
  timelineLabel: string;
  previousYear: string;
  nextYear: string;
  methodLabel: string;
  region: { label: string };
  methods: Record<'inverse-modeling' | 'ai' | 'upscaling' | 'jsbach-himmeli-co2' | 'rf-mip-oco2' | 'cif-flexpart-co2' | 'prebas-nbe', string>;
  prebas: { climate: string; harvest: string; description: string; harvests: Record<'BaseHarv' | 'LowHarv' | 'MaxHarv' | 'NoHarv', string> };
  partnerNames: Record<'helsinki' | 'luke' | 'fmi' | 'hamk', string>;
  chart: { title: string; description: string; rfMipTitle: string; rfMipDescription: string; loading: string; error: string; missing: string; computedNotice: string };
  grid: {
    legendVariable: string;
  };
}

const uiMessages: Record<Locale, UiMessages> = {
  en: {
    banner: 'Knowledge hub on carbon sinks',
    browser: {
      rewriteAddition: 'Added by rewrite',
      assets: 'Assets',
      ambiguousNodeId: 'The catalog path is ambiguous because multiple entries have the ID "{id}".',
      breadcrumbs: 'Catalog path',
      children: 'Contents',
      clearSearch: 'Clear search',
      collapse: 'Collapse',
      description: 'Explore datasets in the HIKET data catalog, inspect their metadata, and find data to view or download. The catalog uses the SpatioTemporal Asset Catalog (STAC) standard, with source metadata and data files available for download.',
      details: 'Details',
      download: 'Download',
      empty: 'Select a node from the catalog tree to inspect its raw STAC fields.',
      expand: 'Expand',
      filter: 'Search',
      links: 'Links',
      loading: 'Loading HIKET catalog...',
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
      properties: 'Properties',
      recursiveResults: 'Recursive matches',
      recursiveSearch: 'Recursive',
      retry: 'Try again',
      root: 'Catalog root',
      schemaWarning: 'Schema warning',
      schemaWarnings: 'Schema warnings',
      schemaWarningRaw: 'Values with warnings are shown exactly as loaded, without schema help for that field.',
      searching: 'Searching the full catalog...',
      showAll: 'Show all {total}',
      showFewer: 'Show first {shown}',
      showLess: 'Show less',
      showMore: 'Read more',
      source: 'Source URL',
      title: 'HIKET data catalog',
      tree: 'Catalog tree',
    },
    catalogCta: 'Browse the HIKET data catalog',
    catalogDescription: 'The HIKET data catalog brings together datasets from the University of Helsinki, the Finnish Meteorological Institute, and Luke. Explore the available data, inspect metadata, and select variables to view or download. The catalog uses the SpatioTemporal Asset Catalog (STAC) standard to describe and link datasets and their files.',
    caseLabel: 'CASE',
    thematicsLabel: 'Thematic views',
    dataViewerPlaceholder:
      'The interactive data viewer for this thematic view is under construction.',
    viewerExamples: { label: 'View sample data:', inar: 'INAR CO2 flux', tropomi: 'TROPOMI L3 NO2', treeCarbon: 'Tree carbon stock', jsbachAland: 'JSBACH-HIMMELI CO2 Åland' },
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
      catalog: 'HIKET data catalog',
      data: 'Data',
      news: 'News',
      project: 'Project ↗',
      viewer: 'HIKET data viewer',
    },
    nextThematic: 'Next thematic view',
    closeThematic: 'Close thematic description',
    notFound: 'The requested thematic view was not found.',
    partners: 'Partners',
    placeholderBody: 'Content for this page is under construction.',
    previousThematic: 'Previous thematic view',
    resizeMap: 'Resize the map',
    overlay: {
      move: 'Move',
      keyboard: 'Enter or Space starts and confirms a move. Up and Down choose a region; Left and Right choose alignment. Home and End choose start and end. Escape cancels.',
      attribution: 'Attribution',
      regions: { top: 'Top', left: 'Left', charts: 'Left charts', 'charts-right': 'Right charts', right: 'Right', bottom: 'Bottom', below: 'Below map' },
      alignments: { start: 'Start', center: 'Center', end: 'End' },
    },
    siteName: 'HIKET',
    demoNotice: 'Stakeholder demo',
    yearSelectorLabel: 'Year selector',
    timelineLabel: 'Time',
    previousYear: 'Previous year',
    nextYear: 'Next year',
    methodLabel: 'Method',
    region: { label: 'Region' },
    methods: { 'inverse-modeling': 'Inverse modeling', ai: 'AI method', upscaling: 'Upscaling', 'jsbach-himmeli-co2': 'JSBACH-HIMMELI CO2', 'rf-mip-oco2': 'Random Forest OCO-2 MIP', 'cif-flexpart-co2': 'CIF-FLEXPART total posterior CO2', 'prebas-nbe': 'PREBAS NBE' },
    prebas: { climate: 'Climate scenario', harvest: 'Harvest scenario',
      description: 'Mean annual forest net biome emissions, in Mt CO₂-equivalent/year. Published kg CO₂eq/ha values are multiplied by the published forest areas, not administrative polygon areas. Negative values indicate a sink. Finland uses the published Whole Country series; Åland and undrained peatlands are excluded. These scenario projections are not observations or a complete national greenhouse-gas inventory.',
      harvests: { BaseHarv: 'BaseHarv · 2015–2021 average', LowHarv: 'LowHarv · 0.6 × baseline', MaxHarv: 'MaxHarv · 1.2 × baseline', NoHarv: 'NoHarv · no harvests after 2021' } },
    partnerNames: {
      helsinki: 'University of Helsinki',
      luke: 'Luke',
      fmi: 'Finnish Meteorological Institute',
      hamk: 'Website: HAMK',
    },
    chart: { title: 'Annual net CO₂ flux · {region} (calculated from JSBACH-HIMMELI CO2)', description: 'The yearly totals show the modelled balance between carbon dioxide (CO₂) released and taken up within the selected administrative area. Positive values mean a net release; negative values mean a net uptake, or carbon sink. Values are in million tonnes of CO₂ per year (Mt CO₂/a). Administrative boundaries include water. These placeholder data are for demonstration, not official national or regional estimates.', rfMipTitle: 'Annual net CO₂ flux · Finland (Random Forest estimate from OCO-2 MIP)', rfMipDescription: 'Annual national totals of the net CO₂ land flux over Finland, estimated with a random forest model fitted on OCO-2 Model Intercomparison Project (MIP) data. The estimate is a ready-made national time series: there is no map layer and no regional breakdown. Values are in million tonnes of CO₂ per year (Mt CO₂/a). These placeholder data are for demonstration, not official national estimates.', loading: 'Loading annual flux…', error: 'Annual flux could not be loaded.', missing: 'No data', computedNotice: 'Computed on the fly: these values are calculated in your browser from the source data. They are not official statistics or published data products.' },
    grid: {
      legendVariable: 'Net CO₂ flux',
    },
  },
  fi: {
    banner: 'Hiilinielujen tietopankki',
    browser: {
      rewriteAddition: 'Metatietolisäys',
      assets: 'Resurssit',
      ambiguousNodeId: 'Katalogipolku on epäselvä, koska useilla kohteilla on tunniste "{id}".',
      breadcrumbs: 'Katalogipolku',
      children: 'Sisältö',
      clearSearch: 'Tyhjennä haku',
      collapse: 'Tiivistä',
      description: 'Tutustu HIKET-datakatalogin aineistoihin ja niiden metatietoihin sekä etsi dataa tarkasteltavaksi tai ladattavaksi. Katalogi käyttää SpatioTemporal Asset Catalog (STAC) -standardia. Alkuperäiset metatiedot ja datatiedostot ovat ladattavissa.',
      details: 'Tiedot',
      download: 'Lataa',
      empty: 'Valitse katalogipuusta solmu nähdäksesi sen raakamuotoiset STAC-kentät.',
      expand: 'Laajenna',
      filter: 'Hae tästä katalogitasosta',
      links: 'Linkit',
      loading: 'Ladataan HIKET-katalogia...',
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
      properties: 'Properties',
      recursiveResults: 'Rekursiiviset osumat',
      recursiveSearch: 'Rekursiivinen',
      retry: 'Yritä uudelleen',
      root: 'Katalogin juuri',
      schemaWarning: 'Skeemavaroitus',
      schemaWarnings: 'Skeemavaroitukset',
      schemaWarningRaw: 'Varoituksen sisältävät arvot näytetään sellaisina kuin ne ladattiin ilman kyseisen kentän skeemaohjeita.',
      searching: 'Haetaan koko katalogista...',
      showAll: 'Näytä kaikki {total}',
      showFewer: 'Näytä {shown} ensimmäistä',
      showLess: 'Näytä vähemmän',
      showMore: 'Lue lisää',
      source: 'Lähdeosoite',
      title: 'HIKET-datakatalogi',
      tree: 'Katalogipuu',
    },
    catalogCta: 'Selaa HIKET-datakatalogia',
    catalogDescription: 'HIKET-datakatalogi kokoaa yhteen Helsingin yliopiston, Ilmatieteen laitoksen ja Luken aineistot. Tutustu saatavilla olevaan dataan ja metatietoihin sekä valitse muuttujia tarkasteltavaksi tai ladattavaksi. Katalogi käyttää SpatioTemporal Asset Catalog (STAC) -standardia aineistojen ja niiden tiedostojen kuvaamiseen ja linkittämiseen.',
    caseLabel: 'CASE',
    thematicsLabel: 'Teemanäkymät',
    dataViewerPlaceholder:
      'Tämän teeman interaktiivinen katselin on rakenteilla.',
    viewerExamples: { label: 'Katso esimerkkiaineistoja:', inar: 'INAR CO2-vuo', tropomi: 'TROPOMI L3 NO2', treeCarbon: 'Puuston hiilivarasto', jsbachAland: 'JSBACH-HIMMELI CO2 Ahvenanmaa' },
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
      catalog: 'HIKET-datakatalogi',
      data: 'Data',
      news: 'Uutiset',
      project: 'Hanke ↗',
      viewer: 'HIKET-datanäkymä',
    },
    nextThematic: 'Seuraava teemanäkymä',
    closeThematic: 'Sulje teeman kuvaus',
    notFound: 'Pyydettyä teemanäkymää ei löytynyt.',
    partners: 'Yhteistyökumppanit',
    placeholderBody: 'Tämän sivun sisältö on rakenteilla.',
    previousThematic: 'Edellinen teemanäkymä',
    resizeMap: 'Muuta kartan korkeutta',
    overlay: {
      move: 'Siirrä',
      keyboard: 'Enter tai välilyönti aloittaa ja vahvistaa siirron. Ylös ja alas valitsevat alueen, vasen ja oikea tasauksen. Home ja End valitsevat alun ja lopun. Escape peruuttaa.',
      attribution: 'Lähdetiedot',
      regions: { top: 'Yläreuna', left: 'Vasen', charts: 'Vasemmat kaaviot', 'charts-right': 'Oikeat kaaviot', right: 'Oikea', bottom: 'Alareuna', below: 'Kartan alla' },
      alignments: { start: 'Alku', center: 'Keskikohta', end: 'Loppu' },
    },
    siteName: 'HIKET',
    demoNotice: 'Sidosryhmädemo',
    yearSelectorLabel: 'Vuoden valinta',
    timelineLabel: 'Aika',
    previousYear: 'Edellinen vuosi',
    nextYear: 'Seuraava vuosi',
    methodLabel: 'Menetelmä',
    region: { label: 'Alue' },
    methods: { 'inverse-modeling': 'Inversiomallinnus', ai: 'AI-menetelmä', upscaling: 'Upscaling', 'jsbach-himmeli-co2': 'JSBACH-HIMMELI CO2', 'rf-mip-oco2': 'Random Forest OCO-2 MIP', 'cif-flexpart-co2': 'CIF-FLEXPART total posterior CO2', 'prebas-nbe': 'PREBAS NBE' },
    prebas: { climate: 'Ilmastoskenaario', harvest: 'Hakkuuskenaario',
      description: 'Metsien vuotuisen nettobiomipäästön keskiarvo, Mt CO₂-ekvivalenttia/vuosi. Julkaistut kg CO₂ekv/ha -arvot kerrotaan julkaistuilla metsäpinta-aloilla, ei hallinnollisten alueiden pinta-aloilla. Negatiivinen arvo tarkoittaa nielua. Suomi käyttää julkaistua Whole Country -sarjaa; Ahvenanmaa ja ojittamattomat suot eivät sisälly aineistoon. Skenaarioprojektiot eivät ole havaintoja tai koko maan kasvihuonekaasuinventaario.',
      harvests: { BaseHarv: 'BaseHarv · vuosien 2015–2021 keskiarvo', LowHarv: 'LowHarv · 0,6 × perustaso', MaxHarv: 'MaxHarv · 1,2 × perustaso', NoHarv: 'NoHarv · ei hakkuita vuoden 2021 jälkeen' } },
    partnerNames: {
      helsinki: 'Helsingin yliopisto',
      luke: 'Luke',
      fmi: 'Ilmatieteen laitos',
      hamk: 'Sivuston toteutus: HAMK',
    },
    chart: { title: 'Vuotuinen CO₂-nettovuo · {region} (laskettu JSBACH-HIMMELI CO2 -aineistosta)', description: 'Vuosisummat kuvaavat mallinnettua tasetta valitulla hallinnollisella alueella vapautuvan ja sitoutuvan hiilidioksidin (CO₂) välillä. Positiivinen arvo tarkoittaa nettopäästöä, negatiivinen arvo nettosidontaa eli hiilinielua. Yksikkö on miljoonaa tonnia CO₂:ta vuodessa (Mt CO₂/a). Hallinnolliset rajat sisältävät vesialueita. Nämä alustavat esimerkkitiedot havainnollistavat näkymää eivätkä ole virallisia kansallisia tai alueellisia arvioita.', rfMipTitle: 'Vuotuinen CO₂-nettovuo · Suomi (Random Forest -arvio OCO-2 MIP -aineistosta)', rfMipDescription: 'Suomen maa-alueiden nettohiilidioksidivuon (CO₂) vuotuiset kansalliset kokonaisarvot, jotka on arvioitu OCO-2 Model Intercomparison Project (MIP) -aineistoon sovitetulla satunnaismetsämallilla. Arvio on valmis kansallinen aikasarja: kartta-aineistoa tai maakuntajakoa ei ole. Yksikkö on miljoonaa tonnia CO₂:ta vuodessa (Mt CO₂/a). Nämä alustavat esimerkkitiedot havainnollistavat näkymää eivätkä ole virallisia kansallisia arvioita.', loading: 'Ladataan vuotuista vuota…', error: 'Vuotuista vuota ei voitu ladata.', missing: 'Ei tietoja', computedNotice: 'Laskettu lennossa: arvot lasketaan selaimessasi lähdeaineistosta. Ne eivät ole virallisia tilastoja eivätkä julkaistuja datatuotteita.' },
    grid: {
      legendVariable: 'CO₂-nettovuo',
    },
  },
  sv: {
    banner: 'Kunskapsnav för kolsänkor',
    browser: {
      rewriteAddition: 'Metadatatillägg',
      assets: 'Resurser',
      ambiguousNodeId: 'Katalogsökvägen är tvetydig eftersom flera poster har ID:t "{id}".',
      breadcrumbs: 'Katalogsökväg',
      children: 'Innehåll',
      clearSearch: 'Rensa sökning',
      collapse: 'Fäll ihop',
      description: 'Utforska dataset i HIKETs datakatalog, granska deras metadata och hitta data att visa eller ladda ner. Katalogen använder standarden SpatioTemporal Asset Catalog (STAC), och ursprungliga metadata och datafiler kan laddas ner.',
      details: 'Detaljer',
      download: 'Ladda ner',
      empty: 'Välj en nod i katalogträdet för att granska dess råa STAC-fält.',
      expand: 'Expandera',
      filter: 'Sök på denna katalognivå',
      links: 'Länkar',
      loading: 'Laddar HIKET-katalogen...',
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
      properties: 'Properties',
      recursiveResults: 'Rekursiva träffar',
      recursiveSearch: 'Rekursiv',
      retry: 'Försök igen',
      root: 'Katalogrot',
      schemaWarning: 'Schemavarning',
      schemaWarnings: 'Schemavarningar',
      schemaWarningRaw: 'Värden med varningar visas exakt som de lästes in, utan schemahjälp för det fältet.',
      searching: 'Söker i hela katalogen...',
      showAll: 'Visa alla {total}',
      showFewer: 'Visa de första {shown}',
      showLess: 'Visa mindre',
      showMore: 'Läs mer',
      source: 'Käll-URL',
      title: 'HIKETs datakatalog',
      tree: 'Katalogträd',
    },
    catalogCta: 'Bläddra i HIKETs datakatalog',
    catalogDescription: 'HIKETs datakatalog samlar dataset från Helsingfors universitet, Meteorologiska institutet och Luke. Utforska tillgängliga data, granska metadata och välj variabler att visa eller ladda ner. Katalogen använder standarden SpatioTemporal Asset Catalog (STAC) för att beskriva och länka dataset och deras filer.',
    caseLabel: 'CASE',
    thematicsLabel: 'Tematiska vyer',
    dataViewerPlaceholder:
      'Den interaktiva datavisaren för denna tematiska vy är under uppbyggnad.',
    viewerExamples: { label: 'Visa exempeldata:', inar: 'INAR CO2-flöde', tropomi: 'TROPOMI L3 NO2', treeCarbon: 'Trädbeståndets kolförråd', jsbachAland: 'JSBACH-HIMMELI CO2 Åland' },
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
      catalog: 'HIKETs datakatalog',
      data: 'Data',
      news: 'Nyheter',
      project: 'Projekt ↗',
      viewer: 'HIKET-datavy',
    },
    nextThematic: 'Nästa tematiska vy',
    closeThematic: 'Stäng temabeskrivningen',
    notFound: 'Den begärda tematiska vyn hittades inte.',
    partners: 'Partner',
    placeholderBody: 'Innehållet på denna sida är under uppbyggnad.',
    previousThematic: 'Föregående tematiska vy',
    resizeMap: 'Ändra kartans höjd',
    overlay: {
      move: 'Flytta',
      keyboard: 'Enter eller mellanslag startar och bekräftar flytten. Upp och ned väljer område, vänster och höger väljer justering. Home och End väljer början och slutet. Escape avbryter.',
      attribution: 'Källuppgifter',
      regions: { top: 'Överkant', left: 'Vänster', charts: 'Vänster diagram', 'charts-right': 'Höger diagram', right: 'Höger', bottom: 'Underkant', below: 'Under kartan' },
      alignments: { start: 'Början', center: 'Mitten', end: 'Slutet' },
    },
    siteName: 'HIKET',
    demoNotice: 'Demo för intressenter',
    yearSelectorLabel: 'Val av år',
    timelineLabel: 'Tid',
    previousYear: 'Föregående år',
    nextYear: 'Nästa år',
    methodLabel: 'Metod',
    region: { label: 'Område' },
    methods: { 'inverse-modeling': 'Inversmodellering', ai: 'AI-metod', upscaling: 'Uppskalning', 'jsbach-himmeli-co2': 'JSBACH-HIMMELI CO2', 'rf-mip-oco2': 'Random Forest OCO-2 MIP', 'cif-flexpart-co2': 'CIF-FLEXPART total posterior CO2', 'prebas-nbe': 'PREBAS NBE' },
    prebas: { climate: 'Klimatscenario', harvest: 'Avverkningsscenario',
      description: 'Medelvärde för årliga nettobiomutsläpp från skog, i Mt CO₂-ekvivalenter/år. Publicerade kg CO₂ekv/ha multipliceras med publicerade skogsarealer, inte administrativa polygonarealer. Negativa värden anger en sänka. Finland använder den publicerade Whole Country-serien; Åland och odikade torvmarker ingår inte. Scenarioprojektionerna är inte observationer eller en fullständig nationell växthusgasinventering.',
      harvests: { BaseHarv: 'BaseHarv · medelvärde 2015–2021', LowHarv: 'LowHarv · 0,6 × basnivån', MaxHarv: 'MaxHarv · 1,2 × basnivån', NoHarv: 'NoHarv · ingen avverkning efter 2021' } },
    partnerNames: {
      helsinki: 'Helsingfors universitet',
      luke: 'Luke',
      fmi: 'Meteorologiska institutet',
      hamk: 'Webbplats: HAMK',
    },
    chart: { title: 'Årligt nettoflöde av CO₂ · {region} (beräknat från JSBACH-HIMMELI CO2)', description: 'Årssummorna visar den modellerade balansen mellan koldioxid (CO₂) som släpps ut och tas upp inom det valda administrativa området. Positiva värden betyder nettoutsläpp; negativa värden betyder nettoupptag, eller en kolsänka. Enheten är miljoner ton CO₂ per år (Mt CO₂/a). Administrativa gränser omfattar vattenområden. Dessa exempeldata är avsedda för demonstration, inte som officiella nationella eller regionala uppskattningar.', rfMipTitle: 'Årligt nettoflöde av CO₂ · Finland (Random Forest-uppskattning från OCO-2 MIP)', rfMipDescription: 'Årliga nationella totalsummor av nettoflödet av koldioxid (CO₂) från Finlands landområden, uppskattade med en random forest-modell anpassad till data från OCO-2 Model Intercomparison Project (MIP). Uppskattningen är en färdig nationell tidsserie: det finns inget kartskikt och ingen regional uppdelning. Enheten är miljoner ton CO₂ per år (Mt CO₂/a). Dessa exempeldata är avsedda för demonstration, inte som officiella nationella uppskattningar.', loading: 'Laddar årligt flöde…', error: 'Årligt flöde kunde inte laddas.', missing: 'Inga data', computedNotice: 'Beräknat direkt: värdena beräknas i din webbläsare från källdata. De är inte officiell statistik eller publicerade dataprodukter.' },
    grid: {
      legendVariable: 'Netto-CO₂-flöde',
    },
  },
};

export const messages = uiMessages[locale];

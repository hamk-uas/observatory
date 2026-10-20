// Finnish and Swedish translations of the titles and descriptions of the vendored STAC core schemas, keyed by their
// English text. sync-schemas.mjs adds them to each schema node as `x-i18n`; schema-metadata.ts reads them.

export const titleMap = {
  'STAC Catalog Specification': { fi: 'STAC-katalogin määrittely', sv: 'STAC-katalogspecifikation' },
  'STAC Catalog': { fi: 'STAC-katalogi', sv: 'STAC-katalog' },
  'STAC Collection Specification': { fi: 'STAC-kokoelman määrittely', sv: 'STAC-samlingsspecifikation' },
  'STAC Collection': { fi: 'STAC-kokoelma', sv: 'STAC-samling' },
  'STAC Item': { fi: 'STAC-kohde', sv: 'STAC-objekt' },
  'STAC version': { fi: 'STAC-versio', sv: 'STAC-version' },
  'STAC extensions': { fi: 'STAC-laajennukset', sv: 'STAC-tillägg' },
  'Reference to a JSON Schema': { fi: 'Viittaus JSON-skeemaan', sv: 'Referens till ett JSON-schema' },
  'Type of STAC entity': { fi: 'STAC-entiteetin tyyppi', sv: 'STAC-entitetens typ' },
  'Type of GeoJSON Object': { fi: 'GeoJSON-objektin tyyppi', sv: 'GeoJSON-objektets typ' },
  'Identifier': { fi: 'Tunniste', sv: 'Identifierare' },
  'Provider ID': { fi: 'Tuottajan tunniste', sv: 'Leverantörens identifierare' },
  'Title': { fi: 'Otsikko', sv: 'Titel' },
  'Description': { fi: 'Kuvaus', sv: 'Beskrivning' },
  'Keywords': { fi: 'Avainsanat', sv: 'Nyckelord' },
  'Roles': { fi: 'Roolit', sv: 'Roller' },
  'License': { fi: 'Lisenssi', sv: 'Licens' },
  'Providers': { fi: 'Tuottajat', sv: 'Leverantörer' },
  'Links': { fi: 'Linkit', sv: 'Länkar' },
  'Item links': { fi: 'Kohteen linkit', sv: 'Objektets länkar' },
  'Extents': { fi: 'Ulottuvuudet', sv: 'Utsträckningar' },
  'Spatial extent object': { fi: 'Alueellisen ulottuvuuden objekti', sv: 'Spatialt utsträckningsobjekt' },
  'Spatial extents': { fi: 'Alueelliset ulottuvuudet', sv: 'Spatiala utsträckningar' },
  'Spatial extent': { fi: 'Alueellinen ulottuvuus', sv: 'Spatial utsträckning' },
  'Temporal extent object': { fi: 'Ajallisen ulottuvuuden objekti', sv: 'Temporalt utsträckningsobjekt' },
  'Temporal extents': { fi: 'Ajalliset ulottuvuudet', sv: 'Temporala utsträckningar' },
  'Temporal extent': { fi: 'Ajallinen ulottuvuus', sv: 'Temporal utsträckning' },
  'Date and Time Fields': { fi: 'Päivämäärä- ja aikakentät', sv: 'Datum- och tidsfält' },
  'Basic Descriptive Fields': { fi: 'Perustiedot', sv: 'Grundläggande beskrivande fält' },
  'Licensing Fields': { fi: 'Lisensointikentät', sv: 'Licensieringsfält' },
  'Provider Fields': { fi: 'Tuottajakentät', sv: 'Leverantörsfält' },
  'Instrument Fields': { fi: 'Instrumenttikentät', sv: 'Instrumentfält' },
  'STAC Common Metadata': { fi: 'STAC-yhteismetatiedot', sv: 'STAC gemensam metadata' },
  'Fields related to data values': { fi: 'Data-arvoihin liittyvät kentät', sv: 'Fält relaterade till datavärden' },
  'Bands Field': { fi: 'Kanavakenttä', sv: 'Bandfält' },
  'Bands': { fi: 'Kanavat', sv: 'Band' },
  'Platform': { fi: 'Alusta', sv: 'Plattform' },
  'Instruments': { fi: 'Instrumentit', sv: 'Instrument' },
  'Constellation': { fi: 'Konstellaatio', sv: 'Konstellation' },
  'Mission': { fi: 'Missio', sv: 'Uppdrag' },
  'Ground Sample Distance': { fi: 'Maastonäytteenottoväli', sv: 'Marksamplingsavstånd' },
  'Collection ID': { fi: 'Kokoelman tunniste', sv: 'Samlingens identifierare' },
  'Data type of the values': { fi: 'Arvojen tietotyyppi', sv: 'Värdenas datatyp' },
  'Link reference': { fi: 'Linkin viite', sv: 'Länkreferens' },
  'Link relation type': { fi: 'Linkin suhdetyyppi', sv: 'Länkrelationstyp' },
  'Link type': { fi: 'Linkin tyyppi', sv: 'Länktyp' },
  'Link title': { fi: 'Linkin otsikko', sv: 'Länktitel' },
  'Link method': { fi: 'Linkin HTTP-metodi', sv: 'Länkens HTTP-metod' },
  'Link headers': { fi: 'Linkin HTTP-otsakkeet', sv: 'Länkens HTTP-huvuden' },
  'Link body': { fi: 'Linkin pyynnön runko', sv: 'Länkens begärandeinnehåll' },
  'Asset reference': { fi: 'Resurssin viite', sv: 'Resursreferens' },
  'Asset title': { fi: 'Resurssin otsikko', sv: 'Resurstitel' },
  'Asset description': { fi: 'Resurssin kuvaus', sv: 'Resursbeskrivning' },
  'Asset type': { fi: 'Resurssin tyyppi', sv: 'Resurstyp' },
  'Asset roles': { fi: 'Resurssin roolit', sv: 'Resursroller' },
  'Asset links': { fi: 'Resurssilinkit', sv: 'Resurslänkar' },
  'Item Assets': { fi: 'Kohteiden resurssit', sv: 'Objektens resurser' },
  'Item Title': { fi: 'Kohteen otsikko', sv: 'Objekttitel' },
  'Item Description': { fi: 'Kohteen kuvaus', sv: 'Objektbeskrivning' },
  'Disallow href': { fi: 'href ei sallittu', sv: 'href ej tillåtet' },
  'Bounding Box': { fi: 'Rajaava suorakulmio', sv: 'Avgränsande rektangel' },
  'Geometry': { fi: 'Geometria', sv: 'Geometri' },
  'Properties': { fi: 'Ominaisuudet', sv: 'Egenskaper' },
  'Collection License Name': { fi: 'Kokoelman lisenssin nimi', sv: 'Samlingens licensnamn' },
  'Summaries': { fi: 'Yhteenvedot', sv: 'Sammanfattningar' },
  'JSON Schema': { fi: 'JSON-skeema', sv: 'JSON-schema' },
  'Range': { fi: 'Vaihteluväli', sv: 'Intervall' },
  'Set of values': { fi: 'Arvojoukko', sv: 'Värdemängd' },
  'Minimum value': { fi: 'Vähimmäisarvo', sv: 'Minimivärde' },
  'Maximum value': { fi: 'Enimmäisarvo', sv: 'Maximivärde' },
  'Date and Time': { fi: 'Päivämäärä ja aika', sv: 'Datum och tid' },
  'Start Date and Time': { fi: 'Alkupäivämäärä ja -aika', sv: 'Startdatum och starttid' },
  'End Date and Time': { fi: 'Loppupäivämäärä ja -aika', sv: 'Slutdatum och sluttid' },
  'Creation Time': { fi: 'Luontiaika', sv: 'Skapandetid' },
  'Last Update Time': { fi: 'Viimeisin päivitysaika', sv: 'Senaste uppdateringstid' },
  'Name': { fi: 'Nimi', sv: 'Namn' },
  'Organization name': { fi: 'Organisaation nimi', sv: 'Organisationens namn' },
  'Organization description': { fi: 'Organisaation kuvaus', sv: 'Organisationsbeskrivning' },
  'Organization roles': { fi: 'Organisaation roolit', sv: 'Organisationens roller' },
  'Organization homepage': { fi: 'Organisaation kotisivu', sv: 'Organisationens webbplats' },
  'Licensor': { fi: 'Lisenssinantaja', sv: 'Licensgivare' },
  'Producer': { fi: 'Alkuperäinen tuottaja', sv: 'Producent' },
  'Processor': { fi: 'Käsittelijä', sv: 'Bearbetare' },
  'Host': { fi: 'Ylläpitäjä', sv: 'Värd' },
  'Other': { fi: 'Muu', sv: 'Annan' },
  'No data value': { fi: 'Puuttuvan datan arvo', sv: 'Värde för saknade data' },
  'NaN (not a number)': { fi: 'NaN (ei luku)', sv: 'NaN (inte ett tal)' },
  'Positive infinity': { fi: 'Positiivinen ääretön', sv: 'Positiv oändlighet' },
  'Negative infinity': { fi: 'Negatiivinen ääretön', sv: 'Negativ oändlighet' },
  'Unit denomination of the data value': { fi: 'Data-arvon yksikkö', sv: 'Datavärdets enhet' },
  'Statistics': { fi: 'Tilastot', sv: 'Statistik' },
  'Minimum value of all the data values': { fi: 'Kaikkien data-arvojen vähimmäisarvo', sv: 'Minsta värdet av alla datavärden' },
  'Maximum value of all the data values': { fi: 'Kaikkien data-arvojen enimmäisarvo', sv: 'Största värdet av alla datavärden' },
  'Mean value of all the data values': { fi: 'Kaikkien data-arvojen keskiarvo', sv: 'Medelvärdet av alla datavärden' },
  'Standard deviation value of all the data values': { fi: 'Kaikkien data-arvojen keskihajonta', sv: 'Standardavvikelsen för alla datavärden' },
  'Total number of all data values': { fi: 'Kaikkien data-arvojen lukumäärä', sv: 'Totalt antal datavärden' },
  'Percentage of valid (not nodata) values': { fi: 'Kelvollisten (ei puuttuvien) arvojen osuus', sv: 'Andel giltiga (ej saknade) värden' },
};

export const descMap = {
  'This object represents Catalogs in a SpatioTemporal Asset Catalog.': { fi: 'Tämä objekti edustaa katalogeja SpatioTemporal Asset Catalog -rakenteessa.', sv: 'Detta objekt representerar kataloger i en SpatioTemporal Asset Catalog.' },
  'This object represents Collections in a SpatioTemporal Asset Catalog.': { fi: 'Tämä objekti edustaa kokoelmia SpatioTemporal Asset Catalog -rakenteessa.', sv: 'Detta objekt representerar samlingar i en SpatioTemporal Asset Catalog.' },
  'This object represents the metadata for an item in a SpatioTemporal Asset Catalog.': { fi: 'Tämä objekti sisältää SpatioTemporal Asset Catalog -kohteen metatiedot.', sv: 'Detta objekt innehåller metadata för ett objekt i en SpatioTemporal Asset Catalog.' },
  'A human-readable title describing the entity.': { fi: 'Ihmisluettava otsikko, joka kuvaa entiteettiä.', sv: 'En läsbar titel som beskriver entiteten.' },
  'Detailed multi-line description to fully explain the entity.': { fi: 'Yksityiskohtainen monirivinen kuvaus, joka selittää entiteetin kokonaisuudessaan.', sv: 'Detaljerad flerradig beskrivning som fullständigt förklarar entiteten.' },
  'List of keywords describing the entity.': { fi: 'Luettelo entiteettiä kuvaavista avainsanoista.', sv: 'Lista över nyckelord som beskriver entiteten.' },
  'This schema includes all common metadata fields.': { fi: 'Tämä skeema sisältää kaikki yhteiset metatietokentät.', sv: 'Detta schema innehåller alla gemensamma metadatafält.' },
  'Provider item ID': { fi: 'Tuottajan kohdetunniste', sv: 'Leverantörens objekt-ID' },
  'The ID of the STAC Collection this Item references to.': { fi: 'Sen STAC-kokoelman tunniste, johon tämä kohde viittaa.', sv: 'ID för den STAC-samling som detta objekt refererar till.' },
  // Version, identity and extensions.
  'The STAC version the Catalog implements.': { fi: 'STAC-versio, jota katalogi toteuttaa.', sv: 'Den STAC-version som katalogen implementerar.' },
  'The STAC version the Collection implements.': { fi: 'STAC-versio, jota kokoelma toteuttaa.', sv: 'Den STAC-version som samlingen implementerar.' },
  'The STAC version the Item implements.': { fi: 'STAC-versio, jota kohde toteuttaa.', sv: 'Den STAC-version som objektet implementerar.' },
  'A list of extension identifiers the Catalog implements.': { fi: 'Luettelo laajennusten tunnisteista, joita katalogi toteuttaa.', sv: 'En lista över identifierare för de tillägg som katalogen implementerar.' },
  'A list of extension identifiers the Collection implements.': { fi: 'Luettelo laajennusten tunnisteista, joita kokoelma toteuttaa.', sv: 'En lista över identifierare för de tillägg som samlingen implementerar.' },
  'A list of extensions the Item implements.': { fi: 'Luettelo laajennuksista, joita kohde toteuttaa.', sv: 'En lista över tillägg som objektet implementerar.' },
  'Identifier for the Catalog.': { fi: 'Katalogin tunniste.', sv: 'Katalogens identifierare.' },
  'Identifier for the Collection that is unique across all collections in the root catalog.': { fi: 'Kokoelman tunniste, joka on yksilöllinen kaikkien juurikatalogin kokoelmien joukossa.', sv: 'Samlingens identifierare, unik bland alla samlingar i rotkatalogen.' },
  'Identifier for the Collection that is unique across the provider.': { fi: 'Kokoelman tunniste, joka on yksilöllinen tuottajan kokoelmien joukossa.', sv: 'Samlingens identifierare, unik hos leverantören.' },
  'These are the fields specific to a STAC Collection.': { fi: 'Nämä ovat STAC-kokoelmalle ominaiset kentät.', sv: 'Detta är fälten som är specifika för en STAC-samling.' },
  'These are the fields specific to a STAC Collection. All other fields are inherited from STAC Catalog.': { fi: 'Nämä ovat STAC-kokoelmalle ominaiset kentät. Kaikki muut kentät periytyvät STAC-katalogista.', sv: 'Detta är fälten som är specifika för en STAC-samling. Alla andra fält ärvs från STAC-katalogen.' },
  // Titles, descriptions and keywords.
  'A short descriptive one-line title for the Catalog.': { fi: 'Lyhyt kuvaava yksirivinen otsikko katalogille.', sv: 'En kort beskrivande titel på en rad för katalogen.' },
  'A short descriptive one-line title for the Collection.': { fi: 'Lyhyt kuvaava yksirivinen otsikko kokoelmalle.', sv: 'En kort beskrivande titel på en rad för samlingen.' },
  'A human-readable title describing the Item.': { fi: 'Ihmisluettava otsikko, joka kuvaa kohdetta.', sv: 'En läsbar titel som beskriver objektet.' },
  'Detailed multi-line description to fully explain the Catalog. CommonMark 0.29 syntax MAY be used for rich text representation.': { fi: 'Yksityiskohtainen monirivinen kuvaus, joka selittää katalogin kokonaisuudessaan. Muotoiluun VOI käyttää CommonMark 0.29 -syntaksia.', sv: 'Detaljerad flerradig beskrivning som fullständigt förklarar katalogen. CommonMark 0.29-syntax FÅR användas för formaterad text.' },
  'Detailed multi-line description to fully explain the Collection. CommonMark 0.29 syntax MAY be used for rich text representation.': { fi: 'Yksityiskohtainen monirivinen kuvaus, joka selittää kokoelman kokonaisuudessaan. Muotoiluun VOI käyttää CommonMark 0.29 -syntaksia.', sv: 'Detaljerad flerradig beskrivning som fullständigt förklarar samlingen. CommonMark 0.29-syntax FÅR användas för formaterad text.' },
  'Detailed multi-line description to fully explain the Item.': { fi: 'Yksityiskohtainen monirivinen kuvaus, joka selittää kohteen kokonaisuudessaan.', sv: 'Detaljerad flerradig beskrivning som fullständigt förklarar objektet.' },
  'List of keywords describing the Collection.': { fi: 'Luettelo kokoelmaa kuvaavista avainsanoista.', sv: 'Lista över nyckelord som beskriver samlingen.' },
  'The semantic roles of the entity, e.g. for assets, links, providers, bands, etc.': { fi: 'Entiteetin semanttiset roolit, esim. resursseille, linkeille, tuottajille ja kanaville.', sv: 'Entitetens semantiska roller, t.ex. för resurser, länkar, leverantörer och band.' },
  // Licensing and providers.
  "Collection's license(s), either a SPDX License identifier, `various` if multiple licenses apply or `proprietary` for all other cases.": { fi: 'Kokoelman lisenssi(t): SPDX-lisenssitunniste, `various`, jos sovelletaan useita lisenssejä, tai muissa tapauksissa `proprietary`.', sv: 'Samlingens licens(er): en SPDX-licensidentifierare, `various` om flera licenser gäller eller `proprietary` i övriga fall.' },
  "Item's license(s), either a SPDX License identifier, `various` if multiple licenses apply or `proprietary` for all other cases. Should be defined at the Collection level if possible.": { fi: 'Kohteen lisenssi(t): SPDX-lisenssitunniste, `various`, jos sovelletaan useita lisenssejä, tai muissa tapauksissa `proprietary`. Määritellään mieluiten kokoelman tasolla.', sv: 'Objektets licens(er): en SPDX-licensidentifierare, `various` om flera licenser gäller eller `proprietary` i övriga fall. Bör om möjligt anges på samlingsnivå.' },
  'License(s) of the data as SPDX License identifier, SPDX License expression, or `other`.': { fi: 'Datan lisenssi(t) SPDX-lisenssitunnisteena, SPDX-lisenssilausekkeena tai `other`.', sv: 'Datans licens(er) som SPDX-licensidentifierare, SPDX-licensuttryck eller `other`.' },
  'A list of providers, which may include all organizations capturing or processing the data or the hosting provider. Providers should be listed in chronological order with the most recent provider being the last element of the list.': { fi: 'Luettelo tuottajista, joihin voivat kuulua kaikki dataa keränneet tai käsitelleet organisaatiot sekä ylläpitäjä. Tuottajat luetellaan aikajärjestyksessä niin, että viimeisin tuottaja on luettelon viimeinen.', sv: 'En lista över leverantörer, som kan omfatta alla organisationer som samlat in eller bearbetat data samt värden. Leverantörerna listas i kronologisk ordning med den senaste leverantören sist.' },
  'The name of the organization or the individual.': { fi: 'Organisaation tai henkilön nimi.', sv: 'Organisationens eller personens namn.' },
  'Multi-line description to add further provider information such as processing details for processors and producers, hosting details for hosts or basic contact information. CommonMark 0.29 syntax MAY be used for rich text representation.': { fi: 'Monirivinen kuvaus tuottajan lisätiedoista, kuten käsittelijöiden ja tuottajien käsittelytiedot, ylläpitäjän ylläpitotiedot tai perusyhteystiedot. Muotoiluun VOI käyttää CommonMark 0.29 -syntaksia.', sv: 'Flerradig beskrivning med ytterligare information om leverantören, till exempel bearbetningsdetaljer för bearbetare och producenter, värddetaljer för värdar eller grundläggande kontaktuppgifter. CommonMark 0.29-syntax FÅR användas för formaterad text.' },
  'Roles of the provider. Any of `licensor`, `producer`, `processor` or `host`.': { fi: 'Tuottajan roolit: mikä tahansa arvoista `licensor`, `producer`, `processor` tai `host`.', sv: 'Leverantörens roller: något av `licensor`, `producer`, `processor` eller `host`.' },
  'Homepage on which the provider describes the dataset and publishes contact information.': { fi: 'Kotisivu, jolla tuottaja kuvaa aineiston ja julkaisee yhteystietonsa.', sv: 'Webbplats där leverantören beskriver datamängden och publicerar kontaktuppgifter.' },
  // Extents, summaries, geometry and properties.
  'Spatial and temporal extents.': { fi: 'Alueelliset ja ajalliset ulottuvuudet.', sv: 'Spatiala och temporala utsträckningar.' },
  'Potential spatial extents covered by the Collection.': { fi: 'Kokoelman mahdolliset alueelliset ulottuvuudet.', sv: 'Samlingens möjliga spatiala utsträckningar.' },
  'Potential temporal extents covered by the Collection.': { fi: 'Kokoelman mahdolliset ajalliset ulottuvuudet.', sv: 'Samlingens möjliga temporala utsträckningar.' },
  'A map of property summaries, either a set of values, a range of values or a JSON Schema.': { fi: 'Ominaisuuksien yhteenvedot: arvojoukko, vaihteluväli tai JSON-skeema.', sv: 'Sammanfattningar av egenskaper: en värdemängd, ett värdeintervall eller ett JSON-schema.' },
  "For each field only the original data type of the property can occur (except for arrays), but we can't validate that in JSON Schema yet. See the sumamry description in the STAC specification for details.": { fi: 'Kullekin kentälle voi esiintyä vain ominaisuuden alkuperäinen tietotyyppi (taulukoita lukuun ottamatta), mutta tätä ei vielä voi tarkistaa JSON-skeemalla. Katso yksityiskohdat STAC-määrittelyn yhteenvetojen kuvauksesta.', sv: 'För varje fält kan endast egenskapens ursprungliga datatyp förekomma (utom för listor), men det kan ännu inte valideras med JSON Schema. Se beskrivningen av sammanfattningar i STAC-specifikationen för detaljer.' },
  'Minimum value.': { fi: 'Vähimmäisarvo.', sv: 'Minimivärde.' },
  'Maximum value.': { fi: 'Enimmäisarvo.', sv: 'Maximivärde.' },
  'Defines the full footprint of the asset represented by this item, formatted according to RFC 7946, section 3.1 if a geometry is provided or section 3.2 if no geometry is provided.': { fi: 'Määrittää kohteen kuvaaman resurssin koko jalanjäljen RFC 7946:n kohdan 3.1 mukaisesti tai, jos geometriaa ei ole, kohdan 3.2 mukaisesti.', sv: 'Definierar hela fotavtrycket för resursen som objektet representerar, enligt RFC 7946 avsnitt 3.1 om en geometri anges eller avsnitt 3.2 om ingen geometri anges.' },
  'Defines the full footprint of the asset represented by this item, formatted according to RFC 7946, section 3.1. The footprint should be the default GeoJSON geometry, though additional geometries can be included. Coordinates are specified in Longitude/Latitude or Longitude/Latitude/Elevation based on WGS 84.': { fi: 'Määrittää kohteen kuvaaman resurssin koko jalanjäljen RFC 7946:n kohdan 3.1 mukaisesti. Jalanjäljen tulee olla oletusarvoinen GeoJSON-geometria, mutta lisägeometrioita voi olla. Koordinaatit ovat pituus/leveys tai pituus/leveys/korkeus WGS 84 -järjestelmässä.', sv: 'Definierar hela fotavtrycket för resursen som objektet representerar, enligt RFC 7946 avsnitt 3.1. Fotavtrycket bör vara standardgeometrin i GeoJSON, men ytterligare geometrier kan ingå. Koordinaterna anges som longitud/latitud eller longitud/latitud/höjd i WGS 84.' },
  'REQUIRED if `geometry` is not `null`, prohibited if `geometry` is `null`. Bounding Box of the asset represented by this Item, formatted according to RFC 7946, section 5.': { fi: 'PAKOLLINEN, jos `geometry` ei ole `null`, ja kielletty, jos `geometry` on `null`. Kohteen kuvaaman resurssin rajaava suorakulmio RFC 7946:n kohdan 5 mukaisesti.', sv: 'OBLIGATORISK om `geometry` inte är `null` och förbjuden om `geometry` är `null`. Avgränsande rektangel för resursen som objektet representerar, enligt RFC 7946 avsnitt 5.' },
  'REQUIRED if `geometry` is not `null`. Bounding Box of the asset represented by this Item, formatted according to RFC 7946, section 5.': { fi: 'PAKOLLINEN, jos `geometry` ei ole `null`. Kohteen kuvaaman resurssin rajaava suorakulmio RFC 7946:n kohdan 5 mukaisesti.', sv: 'OBLIGATORISK om `geometry` inte är `null`. Avgränsande rektangel för resursen som objektet representerar, enligt RFC 7946 avsnitt 5.' },
  'A dictionary of additional metadata for the Item.': { fi: 'Kohteen lisämetatiedot nimettyinä kenttinä.', sv: 'En ordlista med ytterligare metadata för objektet.' },
  // Date and time.
  'The searchable date/time of the data, in UTC (Formatted in RFC 3339)': { fi: 'Datan haettava päivämäärä ja aika UTC-ajassa (RFC 3339 -muodossa)', sv: 'Datans sökbara datum och tid i UTC (enligt RFC 3339)' },
  'The searchable start date/time of the data, in UTC (Formatted in RFC 3339)': { fi: 'Datan haettava alkupäivämäärä ja -aika UTC-ajassa (RFC 3339 -muodossa)', sv: 'Datans sökbara startdatum och starttid i UTC (enligt RFC 3339)' },
  'The searchable end date/time of the data, in UTC (Formatted in RFC 3339)': { fi: 'Datan haettava loppupäivämäärä ja -aika UTC-ajassa (RFC 3339 -muodossa)', sv: 'Datans sökbara slutdatum och sluttid i UTC (enligt RFC 3339)' },
  'The searchable date/time of the assets, in UTC (Formatted in RFC 3339)': { fi: 'Resurssien haettava päivämäärä ja aika UTC-ajassa (RFC 3339 -muodossa)', sv: 'Resursernas sökbara datum och tid i UTC (enligt RFC 3339)' },
  'The searchable start date/time of the assets, in UTC (Formatted in RFC 3339)': { fi: 'Resurssien haettava alkupäivämäärä ja -aika UTC-ajassa (RFC 3339 -muodossa)', sv: 'Resursernas sökbara startdatum och starttid i UTC (enligt RFC 3339)' },
  'The searchable end date/time of the assets, in UTC (Formatted in RFC 3339)': { fi: 'Resurssien haettava loppupäivämäärä ja -aika UTC-ajassa (RFC 3339 -muodossa)', sv: 'Resursernas sökbara slutdatum och sluttid i UTC (enligt RFC 3339)' },
  'Creation date and time of the corresponding data, in UTC.': { fi: 'Vastaavan datan luontiaika UTC-ajassa.', sv: 'Tidpunkt då motsvarande data skapades, i UTC.' },
  'Date and time the corresponding data was updated last, in UTC.': { fi: 'Vastaavan datan viimeisin päivitysaika UTC-ajassa.', sv: 'Tidpunkt då motsvarande data senast uppdaterades, i UTC.' },
  'Creation date and time of the corresponding STAC entity or Asset, in UTC.': { fi: 'Vastaavan STAC-entiteetin tai resurssin luontiaika UTC-ajassa.', sv: 'Tidpunkt då motsvarande STAC-entitet eller resurs skapades, i UTC.' },
  'Date and time the corresponding STAC entity or Asset was updated last, in UTC.': { fi: 'Vastaavan STAC-entiteetin tai resurssin viimeisin päivitysaika UTC-ajassa.', sv: 'Tidpunkt då motsvarande STAC-entitet eller resurs senast uppdaterades, i UTC.' },
  // Instruments.
  'Unique name of the specific platform to which the instrument is attached.': { fi: 'Sen alustan yksilöllinen nimi, johon instrumentti on kiinnitetty.', sv: 'Unikt namn på den plattform som instrumentet är monterat på.' },
  'Name of instrument or sensor used (e.g., MODIS, ASTER, OLI, Canon F-1).': { fi: 'Käytetyn instrumentin tai sensorin nimi (esim. MODIS, ASTER, OLI, Canon F-1).', sv: 'Namn på använt instrument eller använd sensor (t.ex. MODIS, ASTER, OLI, Canon F-1).' },
  'Name of the constellation to which the platform belongs.': { fi: 'Sen konstellaation nimi, johon alusta kuuluu.', sv: 'Namnet på den konstellation som plattformen tillhör.' },
  'Name of the mission for which data is collected.': { fi: 'Sen mission nimi, jota varten data kerätään.', sv: 'Namnet på det uppdrag för vilket data samlas in.' },
  'Ground Sample Distance at the sensor, in meters (m), must be greater than 0.': { fi: 'Maastonäytteenottoväli sensorilla metreinä (m); oltava suurempi kuin 0.', sv: 'Marksamplingsavstånd vid sensorn i meter (m); måste vara större än 0.' },
  // Bands and data values.
  'An array of available bands where each object is a Band Object.': { fi: 'Luettelo käytettävissä olevista kanavista; kukin alkio on kanavaobjekti.', sv: 'En lista över tillgängliga band där varje element är ett bandobjekt.' },
  'The name of the band (e.g., "B01", "B8", "band2", "red"), which should be unique across all bands defined in the list of bands. This is typically the name the data provider uses for the band.': { fi: 'Kanavan nimi (esim. "B01", "B8", "band2", "red"), jonka tulisi olla yksilöllinen kanavaluettelossa. Yleensä datan tuottajan kanavalle käyttämä nimi.', sv: 'Bandets namn (t.ex. "B01", "B8", "band2", "red"), som bör vara unikt i listan över band. Vanligtvis det namn som dataleverantören använder för bandet.' },
  'The data type of the values.': { fi: 'Arvojen tietotyyppi.', sv: 'Värdenas datatyp.' },
  'Value used to identify no-data.': { fi: 'Arvo, jolla merkitään puuttuva data.', sv: 'Värde som anger saknade data.' },
  'Unit of measurement of the value.': { fi: 'Arvon mittayksikkö.', sv: 'Värdets måttenhet.' },
  'Statistics of all the values.': { fi: 'Kaikkien arvojen tilastot.', sv: 'Statistik över alla värden.' },
  'Minimum value of the values in the band. If not present, the minimum value of the given data type or negative infinity can be assumed.': { fi: 'Kanavan arvojen vähimmäisarvo. Jos sitä ei ole, voidaan olettaa tietotyypin pienin arvo tai negatiivinen ääretön.', sv: 'Det minsta värdet i bandet. Om det saknas kan datatypens minsta värde eller negativ oändlighet antas.' },
  'Maximum value of the values in the band. If not present, the maximum value of the given data type or positive infinity can be assumed.': { fi: 'Kanavan arvojen enimmäisarvo. Jos sitä ei ole, voidaan olettaa tietotyypin suurin arvo tai positiivinen ääretön.', sv: 'Det största värdet i bandet. Om det saknas kan datatypens största värde eller positiv oändlighet antas.' },
  'Mean value of all the values in the band.': { fi: 'Kanavan kaikkien arvojen keskiarvo.', sv: 'Medelvärdet av alla värden i bandet.' },
  'Standard deviation value of the values in the band.': { fi: 'Kanavan arvojen keskihajonta.', sv: 'Standardavvikelsen för värdena i bandet.' },
  'Total number of all data values (>= 0).': { fi: 'Kaikkien data-arvojen kokonaismäärä (>= 0).', sv: 'Totalt antal datavärden (>= 0).' },
  'Percentage of valid (not `nodata`) values (0-100).': { fi: 'Kelvollisten (ei `nodata`) arvojen prosenttiosuus (0–100).', sv: 'Andel giltiga (ej `nodata`) värden i procent (0–100).' },
  // Links and assets.
  'A list of references to other documents.': { fi: 'Luettelo viittauksista muihin dokumentteihin.', sv: 'En lista över referenser till andra dokument.' },
  'Links to item relations': { fi: 'Linkit kohteen suhteisiin', sv: 'Länkar till objektets relationer' },
  'Links to assets': { fi: 'Linkit resursseihin', sv: 'Länkar till resurser' },
  'The actual link in the format of an URL. Relative and absolute links are both allowed.': { fi: 'Varsinainen linkki URL-osoitteena. Sekä suhteelliset että absoluuttiset linkit ovat sallittuja.', sv: 'Själva länken i form av en URL. Både relativa och absoluta länkar är tillåtna.' },
  'The actual link in the format of an URL. Relative and absolute links are both allowed. Trailing slashes are significant.': { fi: 'Varsinainen linkki URL-osoitteena. Sekä suhteelliset että absoluuttiset linkit ovat sallittuja. Loppukauttaviivalla on merkitystä.', sv: 'Själva länken i form av en URL. Både relativa och absoluta länkar är tillåtna. Avslutande snedstreck är betydelsefulla.' },
  'Relationship between the current document and the linked document.': { fi: 'Nykyisen dokumentin ja linkitetyn dokumentin välinen suhde.', sv: 'Relationen mellan det aktuella dokumentet och det länkade dokumentet.' },
  'Media type of the referenced entity.': { fi: 'Viitatun entiteetin mediatyyppi.', sv: 'Den refererade entitetens medietyp.' },
  'Type of the GeoJSON Object. MUST be set to `Feature`.': { fi: 'GeoJSON-objektin tyyppi. Arvon ON OLTAVA `Feature`.', sv: 'GeoJSON-objektets typ. Värdet MÅSTE vara `Feature`.' },
  'The HTTP body to be sent to the target resource.': { fi: 'Kohderesurssiin lähetettävän HTTP-pyynnön runko.', sv: 'HTTP-innehållet som skickas till målresursen.' },
  'Set to `Catalog` if this Catalog only implements the Catalog spec.': { fi: 'Arvo on `Catalog`, jos katalogi toteuttaa vain katalogimäärityksen.', sv: 'Värdet är `Catalog` om katalogen bara implementerar katalogspecifikationen.' },
  'Must be set to `Collection` to be a valid Collection.': { fi: 'Arvon on oltava `Collection`, jotta kokoelma on kelvollinen.', sv: 'Värdet måste vara `Collection` för att samlingen ska vara giltig.' },
  'Item Asset Definitions must not have an `href`: they do not point to any data by themselves.': { fi: 'Kohteiden resurssien määrittelyissä ei saa olla `href`-kenttää: ne eivät itse osoita mihinkään dataan.', sv: 'Definitioner av objektens resurser får inte ha `href`: de pekar inte själva på några data.' },
  'A human readable title to be used in rendered displays of the link.': { fi: 'Ihmisluettava otsikko, jota käytetään linkkiä näytettäessä.', sv: 'En läsbar titel som används när länken visas.' },
  'The HTTP method that shall be used for the request to the target resource, in uppercase. `GET` by default.': { fi: 'Kohderesurssiin tehtävässä pyynnössä käytettävä HTTP-metodi isoin kirjaimin. Oletus on `GET`.', sv: 'HTTP-metoden som ska användas för begäran till målresursen, med versaler. Standard är `GET`.' },
  'The HTTP headers to be sent for the request to the target resource.': { fi: 'Kohderesurssiin tehtävän pyynnön mukana lähetettävät HTTP-otsakkeet.', sv: 'HTTP-huvuden som skickas med begäran till målresursen.' },
  'URI to the asset object. Relative and absolute URI are both allowed.': { fi: 'Resurssin URI. Sekä suhteelliset että absoluuttiset URI:t ovat sallittuja.', sv: 'URI till resursen. Både relativa och absoluta URI:er är tillåtna.' },
  'URI to the asset object. Relative and absolute URI are both allowed. Trailing slashes are significant.': { fi: 'Resurssin URI. Sekä suhteelliset että absoluuttiset URI:t ovat sallittuja. Loppukauttaviivalla on merkitystä.', sv: 'URI till resursen. Både relativa och absoluta URI:er är tillåtna. Avslutande snedstreck är betydelsefulla.' },
  'The displayed title for clients and users.': { fi: 'Asiakasohjelmille ja käyttäjille näytettävä otsikko.', sv: 'Titeln som visas för klienter och användare.' },
  'A description of the Asset providing additional details, such as how it was processed or created. CommonMark 0.29 syntax MAY be used for rich text representation.': { fi: 'Resurssin kuvaus, joka antaa lisätietoja esimerkiksi siitä, miten se on käsitelty tai luotu. Muotoiluun VOI käyttää CommonMark 0.29 -syntaksia.', sv: 'En beskrivning av resursen med ytterligare detaljer, till exempel hur den har bearbetats eller skapats. CommonMark 0.29-syntax FÅR användas för formaterad text.' },
  'Media type of the asset.': { fi: 'Resurssin mediatyyppi.', sv: 'Resursens medietyp.' },
  'Media type of the asset. See the common media types in the best practice doc for commonly used asset types.': { fi: 'Resurssin mediatyyppi. Yleiset mediatyypit on lueteltu STAC:n parhaiden käytäntöjen ohjeessa.', sv: 'Resursens medietyp. Vanliga medietyper finns i STAC:s dokument om bästa praxis.' },
  'The semantic roles of the asset, similar to the use of `rel` in links.': { fi: 'Resurssin semanttiset roolit, vastaavasti kuin `rel` linkeissä.', sv: 'Resursens semantiska roller, på samma sätt som `rel` i länkar.' },
  'A dictionary of assets that can be found in member Items.': { fi: 'Kokoelman kohteista löytyvät resurssit nimettyinä.', sv: 'En ordlista med resurser som finns i samlingens objekt.' },
};

export const locales = ['fi', 'sv'];

export function applyI18n(node) {
  if (Array.isArray(node)) {
    for (const item of node) applyI18n(item);
    return;
  }
  if (!node || typeof node !== 'object') return;

  const titleTr = typeof node.title === 'string' ? titleMap[node.title.trim()] : undefined;
  const descTr = typeof node.description === 'string' ? descMap[node.description.trim()] : undefined;

  if (titleTr || descTr) {
    const i18n = node['x-i18n'] && typeof node['x-i18n'] === 'object' ? node['x-i18n'] : {};
    for (const locale of locales) {
      const localized = { ...(i18n[locale] ?? {}) };
      if (titleTr) localized.title = titleTr[locale];
      if (descTr) localized.description = descTr[locale];
      if (localized.title || localized.description) i18n[locale] = localized;
    }
    node['x-i18n'] = i18n;
  }

  for (const value of Object.values(node)) applyI18n(value);
}

/**
 * English titles and descriptions without a translation. Titles that only repeat a constant value (`"int8"`) need
 * none.
 */
export function untranslated(node, out = new Set()) {
  if (Array.isArray(node)) {
    for (const item of node) untranslated(item, out);
    return out;
  }
  if (!node || typeof node !== 'object') return out;
  if (typeof node.title === 'string' && !titleMap[node.title.trim()] && !('const' in node && String(node.const) === node.title)) out.add(`title: ${node.title}`);
  if (typeof node.description === 'string' && !descMap[node.description.trim()]) out.add(`description: ${node.description}`);
  for (const [key, value] of Object.entries(node)) {
    if (key !== 'x-i18n' && key !== 'const' && key !== 'enum' && key !== 'examples' && key !== 'default') untranslated(value, out);
  }
  return out;
}

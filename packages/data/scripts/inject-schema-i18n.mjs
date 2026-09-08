import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../src/schemas/stacspec/', import.meta.url));
const check = process.argv.includes('--check');

const titleMap = {
  'STAC Catalog Specification': { fi: 'STAC-katalogin määrittely', sv: 'STAC-katalogspecifikation' },
  'STAC Catalog': { fi: 'STAC-katalogi', sv: 'STAC-katalog' },
  'STAC Collection Specification': { fi: 'STAC-kokoelman määrittely', sv: 'STAC-samlingsspecifikation' },
  'STAC Collection': { fi: 'STAC-kokoelma', sv: 'STAC-samling' },
  'STAC Item': { fi: 'STAC-kohde', sv: 'STAC-objekt' },
  'STAC version': { fi: 'STAC-versio', sv: 'STAC-version' },
  'STAC extensions': { fi: 'STAC-laajennukset', sv: 'STAC-tillägg' },
  'Reference to a JSON Schema': { fi: 'Viittaus JSON-skeemaan', sv: 'Referens till ett JSON-schema' },
  'Type of STAC entity': { fi: 'STAC-entiteetin tyyppi', sv: 'STAC-entitetens typ' },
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
};

const descMap = {
  'This object represents Catalogs in a SpatioTemporal Asset Catalog.': { fi: 'Tämä objekti edustaa katalogeja SpatioTemporal Asset Catalog -rakenteessa.', sv: 'Detta objekt representerar kataloger i en SpatioTemporal Asset Catalog.' },
  'This object represents Collections in a SpatioTemporal Asset Catalog.': { fi: 'Tämä objekti edustaa kokoelmia SpatioTemporal Asset Catalog -rakenteessa.', sv: 'Detta objekt representerar samlingar i en SpatioTemporal Asset Catalog.' },
  'This object represents the metadata for an item in a SpatioTemporal Asset Catalog.': { fi: 'Tämä objekti sisältää SpatioTemporal Asset Catalog -kohteen metatiedot.', sv: 'Detta objekt innehåller metadata för ett objekt i en SpatioTemporal Asset Catalog.' },
  'A human-readable title describing the entity.': { fi: 'Ihmisluettava otsikko, joka kuvaa entiteettiä.', sv: 'En läsbar titel som beskriver entiteten.' },
  'Detailed multi-line description to fully explain the entity.': { fi: 'Yksityiskohtainen monirivinen kuvaus, joka selittää entiteetin kokonaisuudessaan.', sv: 'Detaljerad flerradig beskrivning som fullständigt förklarar entiteten.' },
  'List of keywords describing the entity.': { fi: 'Luettelo entiteettiä kuvaavista avainsanoista.', sv: 'Lista över nyckelord som beskriver entiteten.' },
  'This schema includes all common metadata fields.': { fi: 'Tämä skeema sisältää kaikki yhteiset metatietokentät.', sv: 'Detta schema innehåller alla gemensamma metadatafält.' },
  'Provider item ID': { fi: 'Tuottajan kohdetunniste', sv: 'Leverantörens objekt-ID' },
  'The ID of the STAC Collection this Item references to.': { fi: 'Sen STAC-kokoelman tunniste, johon tämä kohde viittaa.', sv: 'ID för den STAC-samling som detta objekt refererar till.' },
};

const locales = ['fi', 'sv'];

function applyI18n(node) {
  if (Array.isArray(node)) {
    for (const item of node) applyI18n(item);
    return;
  }
  if (!node || typeof node !== 'object') return;

  const titleTr = typeof node.title === 'string' ? titleMap[node.title] : undefined;
  const descTr = typeof node.description === 'string' ? descMap[node.description] : undefined;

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

let changed = 0;
for (const relative of globSync('**/*.json', { cwd: root, exclude: [] }).sort()) {
  const path = join(root, relative);
  const original = readFileSync(path, 'utf8').replace(/^\uFEFF/, '');
  const schema = JSON.parse(original);
  applyI18n(schema);
  if (JSON.stringify(JSON.parse(original)) !== JSON.stringify(schema)) {
    if (!check) writeFileSync(path, JSON.stringify(schema, null, 2) + '\n');
    changed += 1;
  }
}
console.log(check ? 'Schemas requiring translations:' : 'Updated schemas:', changed);
if (check && changed > 0) process.exitCode = 1;

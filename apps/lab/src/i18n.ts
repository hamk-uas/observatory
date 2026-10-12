import { locale, type ExplorerMessageOverrides } from '@observatory/explorer/i18n';
import type { Locale } from './site';

export { formatLocale, locale } from '@observatory/explorer/i18n';

const labMessages = {
  en: {
    siteName: 'Observatory lab', mainNav: 'Main', languageNav: 'Language', languageName: 'English',
    nav: { readme: 'README', api: 'API docs', catalog: 'STAC Browser', viewer: 'Data viewer' },
    readmeSource: 'Rendered from the repository README; links to other files open on GitHub.',
  },
  fi: {
    siteName: 'Observatory lab', mainNav: 'Päävalikko', languageNav: 'Kieli', languageName: 'Suomi',
    nav: { readme: 'README', api: 'API-dokumentaatio', catalog: 'STAC-selain', viewer: 'Datanäkymä' },
    readmeSource: 'Repositorion README englanniksi; linkit muihin tiedostoihin avautuvat GitHubissa.',
  },
  sv: {
    siteName: 'Observatory lab', mainNav: 'Huvudmeny', languageNav: 'Språk', languageName: 'Svenska',
    nav: { readme: 'README', api: 'API-dokumentation', catalog: 'STAC-bläddrare', viewer: 'Datavy' },
    readmeSource: 'Repositoriets README på engelska; länkar till andra filer öppnas på GitHub.',
  },
} satisfies Record<Locale, unknown>;

export const messages = labMessages[locale];
export const languageNames: Record<Locale, string> = { en: labMessages.en.languageName, fi: labMessages.fi.languageName, sv: labMessages.sv.languageName };

/** The lab browses the HIKET STAC catalog until Observatory publishes its own. */
export const catalogMessages: ExplorerMessageOverrides = {
  en: { browser: { description: 'Explore the HIKET STAC catalog, which the lab uses until Observatory publishes its own: inspect metadata, check it against the STAC schemas, and find data to view or download.' } },
  fi: { browser: { description: 'Tutustu HIKET-hankkeen STAC-katalogiin, jota lab käyttää, kunnes Observatoriolla on oma katalogi: tarkastele metatietoja, vertaa niitä STAC-skeemoihin ja etsi dataa tarkasteltavaksi tai ladattavaksi.' } },
  sv: { browser: { description: 'Utforska HIKET-projektets STAC-katalog, som labbet använder tills Observatory publicerar en egen: granska metadata, kontrollera dem mot STAC-schemana och hitta data att visa eller ladda ner.' } },
};
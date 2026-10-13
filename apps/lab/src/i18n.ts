import { locale } from '@observatory/explorer/i18n';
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

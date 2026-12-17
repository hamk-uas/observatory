import { locale } from '@observatory/explorer/i18n';
import { colorThemeLabels } from '@observatory/explorer/theme';
import { uncertaintyFormatLabels } from '@observatory/explorer/uncertainty-format';
import type { Locale } from './site';

export { formatLocale, locale } from '@observatory/explorer/i18n';

const labMessages = {
  en: {
    siteName: '⚗️ Observatory lab', mainNav: 'Main', languageNav: 'Language', languageName: 'English',
    settings: { label: 'Settings', close: 'Close', resetLayout: 'Reset layout' },
    theme: colorThemeLabels.en,
    uncertaintyFormat: uncertaintyFormatLabels.en,
    nav: { bestPractices: 'Best practices', api: 'API docs', catalog: 'STAC Browser', viewer: 'Data viewer', schemaExplorer: 'Schema Explorer' },
    readmeSource: 'Rendered from the repository README; links to other files open on GitHub.',
    bestPracticesSource: 'Rendered from docs/best-practices.md in the repository; links to other files open on GitHub.',
    contents: 'Contents',
  },
  fi: {
    siteName: '⚗️ Observatory lab', mainNav: 'Päävalikko', languageNav: 'Kieli', languageName: 'Suomi',
    settings: { label: 'Asetukset', close: 'Sulje', resetLayout: 'Palauta asettelu' },
    theme: colorThemeLabels.fi,
    uncertaintyFormat: uncertaintyFormatLabels.fi,
    nav: { bestPractices: 'Hyvät käytännöt', api: 'API-dokumentaatio', catalog: 'STAC-selain', viewer: 'Datanäkymä', schemaExplorer: 'Skeemaselain' },
    readmeSource: 'Repositorion README englanniksi; linkit muihin tiedostoihin avautuvat GitHubissa.',
    bestPracticesSource: 'Repositorion tiedosto docs/best-practices.md englanniksi; linkit muihin tiedostoihin avautuvat GitHubissa.',
    contents: 'Sisällys',
  },
  sv: {
    siteName: '⚗️ Observatory lab', mainNav: 'Huvudmeny', languageNav: 'Språk', languageName: 'Svenska',
    settings: { label: 'Inställningar', close: 'Stäng', resetLayout: 'Återställ layout' },
    theme: colorThemeLabels.sv,
    uncertaintyFormat: uncertaintyFormatLabels.sv,
    nav: { bestPractices: 'God praxis', api: 'API-dokumentation', catalog: 'STAC-bläddrare', viewer: 'Datavy', schemaExplorer: 'Schemautforskare' },
    readmeSource: 'Repositoriets README på engelska; länkar till andra filer öppnas på GitHub.',
    bestPracticesSource: 'Repositoriets fil docs/best-practices.md på engelska; länkar till andra filer öppnas på GitHub.',
    contents: 'Innehåll',
  },
} satisfies Record<Locale, unknown>;

export const messages = labMessages[locale];
export const languageNames: Record<Locale, string> = { en: labMessages.en.languageName, fi: labMessages.fi.languageName, sv: labMessages.sv.languageName };

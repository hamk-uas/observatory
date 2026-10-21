import { defaultViewerLabels, type ViewerLabels } from '@observatory/map-viewer/labels';
import type { Locale } from '../i18n';

/** Timeline and chart texts, shared by the generic Data Viewer and the thematic views. */
export const viewerTimeLabels = {
  en: {
    from: 'From', through: 'Through', invalidDate: 'Enter a valid date.',
    aggregation: defaultViewerLabels.aggregation,
    drawing: defaultViewerLabels.drawing,
    chart: defaultViewerLabels.chart,
    mapFrames: defaultViewerLabels.mapFrames,
  },
  fi: {
    from: 'Alkaen', through: 'Asti', invalidDate: 'Anna kelvollinen päivämäärä.',
    drawing: { showColumns: 'Näytä pylväät', showSteppedLine: 'Näytä porrasviiva' },
    aggregation: { title: 'Aika-aggregointi', native: 'Alkuperäinen', previous: 'Edellinen aggregointitaso', next: 'Seuraava aggregointitaso', mean: 'Keskiarvo', sum: 'Summa',
      method: 'Aggregointimenetelmä', hint: 'Ladattujen havaintojen keskiarvo tai summa; vajaat aikavälit käyttävät saatavilla olevia tietoja. Määrät ja ajallinen kattavuus näkyvät osoittamalla tai lataamalla.' },
    chart: { resetZoom: 'Palauta zoomaus', download: 'Tallenna ladatut havainnot', summary: '{heading}, {samples} havaintoa, UTC',
      today: 'Tänään: {date}', mapTime: 'Kartan aika: {date} UTC', outsideRange: '(kaavion aikavälin ulkopuolella)',
      noUnit: 'Yksikköä ei ole ilmoitettu', unknownUnit: 'Tuntematon yksikkö' },
    mapFrames: { previous: 'Edellinen kartan aika-askel', next: 'Seuraava kartan aika-askel', time: 'Kartan aika' },
  },
  sv: {
    from: 'Från', through: 'Till', invalidDate: 'Ange ett giltigt datum.',
    drawing: { showColumns: 'Visa kolumner', showSteppedLine: 'Visa steglinje' },
    aggregation: { title: 'Tidsaggregering', native: 'Ursprunglig', previous: 'Föregående aggregeringsnivå', next: 'Nästa aggregeringsnivå', mean: 'Medelvärde', sum: 'Summa',
      method: 'Aggregeringsmetod', hint: 'Medelvärde eller summa av inlästa observationer; ofullständiga intervall använder tillgängliga data. Antal och tidstäckning visas vid hovring eller nedladdning.' },
    chart: { resetZoom: 'Återställ zoom', download: 'Ladda ner inlästa observationer', summary: '{heading}, {samples} observationer, UTC',
      today: 'I dag: {date}', mapTime: 'Kartans tid: {date} UTC', outsideRange: '(utanför diagrammets tidsintervall)',
      noUnit: 'Enhet inte angiven', unknownUnit: 'Okänd enhet' },
    mapFrames: { previous: 'Föregående tidssteg på kartan', next: 'Nästa tidssteg på kartan', time: 'Kartans tid' },
  },
} satisfies Record<Locale, Pick<ViewerLabels, 'from' | 'through' | 'invalidDate' | 'aggregation' | 'drawing' | 'chart' | 'mapFrames'>>;

import { defaultViewerLabels } from '@observatory/map-viewer/labels';

export const viewerTimeLabels = {
  en: {
    from: 'From', through: 'Through', invalidDate: 'Enter a valid date.',
    aggregation: defaultViewerLabels.aggregation,
  },
  fi: {
    from: 'Alkaen', through: 'Asti', invalidDate: 'Anna kelvollinen päivämäärä.',
    aggregation: { title: 'Aika-aggregointi', native: 'Alkuperäinen', previous: 'Edellinen aggregointitaso', next: 'Seuraava aggregointitaso', mean: 'Keskiarvo', sum: 'Summa',
      method: 'Aggregointimenetelmä', hint: 'Ladattujen havaintojen keskiarvo tai summa; vajaat aikavälit käyttävät saatavilla olevia tietoja. Määrät ja ajallinen kattavuus näkyvät osoittamalla tai lataamalla.' },
  },
  sv: {
    from: 'Från', through: 'Till', invalidDate: 'Ange ett giltigt datum.',
    aggregation: { title: 'Tidsaggregering', native: 'Ursprunglig', previous: 'Föregående aggregeringsnivå', next: 'Nästa aggregeringsnivå', mean: 'Medelvärde', sum: 'Summa',
      method: 'Aggregeringsmetod', hint: 'Medelvärde eller summa av inlästa observationer; ofullständiga intervall använder tillgängliga data. Antal och tidstäckning visas vid hovring eller nedladdning.' },
  },
};

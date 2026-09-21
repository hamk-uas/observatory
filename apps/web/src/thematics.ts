import type { Locale } from './site-config.ts';

export interface Thematic {
  description: Record<Locale, string>;
  featured: boolean;
  id: string;
  image?: string;
  kind?: 'case' | 'observation';
  title: Record<Locale, string>;
}

export const thematics: Thematic[] = [
  {
    description: {
      en: 'Daily carbon dioxide measurements from Finnish observation sites.',
      fi: 'Suomalaisten havaintoasemien päivittäiset hiilidioksidimittaukset.',
      sv: 'Dagliga koldioxidmätningar från finländska observationsplatser.',
    },
    featured: false,
    id: 'in-situ-measurements',
    kind: 'observation',
    title: {
      en: 'In-situ measurements',
      fi: 'In situ -mittaukset',
      sv: 'In situ-mätningar',
    },
  },
  {
    description: {
      en: 'The national carbon balance of land areas in Finland.',
      fi: 'Suomen maa-alueiden kansallinen hiilitase.',
      sv: 'Den nationella kolbalansen för markområden i Finland.',
    },
    featured: true,
    id: 'national-carbon-balance',
    image: '/images/national-land-carbon-balance.jpg',
    title: {
      en: 'National land carbon balance',
      fi: 'Kansallinen maa-alueen hiilitase',
      sv: 'Nationell kolbalans för markområden',
    },
  },
  {
    description: {
      en: 'Carbon fluxes of cultivated peatland fields.',
      fi: 'Viljeltyjen turvepeltojen hiilivirrat.',
      sv: 'Kolflöden från odlade torvåkrar.',
    },
    featured: false,
    id: 'peatland-fields',
    image: '/images/peatland-fields.jpg',
    title: {
      en: 'Peatland fields',
      fi: 'Turvepellot',
      sv: 'Torvåkrar',
    },
  },
  {
    description: {
      en: 'Carbon fluxes of drained and pristine peatland forests.',
      fi: 'Ojitettujen ja luonnontilaisten turvemetsien hiilivirrat.',
      sv: 'Kolflöden från dikade och orörda torvmarksskogar.',
    },
    featured: false,
    id: 'peatland-forests',
    image: '/images/peatland-forests.jpg',
    title: {
      en: 'Peatland forests',
      fi: 'Turvemetsät',
      sv: 'Torvmarksskogar',
    },
  },
  {
    description: {
      en: 'Carbon fluxes of mineral soil croplands.',
      fi: 'Kivennäismaapeltojen hiilivirrat.',
      sv: 'Kolflöden från åkrar på mineraljord.',
    },
    featured: false,
    id: 'mineral-soil-fields',
    image: '/images/mineral-soil-fields.jpg',
    title: {
      en: 'Mineral soil fields',
      fi: 'Kivennäismaapellot',
      sv: 'Mineraljordsåkrar',
    },
  },
  {
    description: {
      en: 'Carbon fluxes of forests on mineral soils.',
      fi: 'Kivennäismaametsien hiilivirrat.',
      sv: 'Kolflöden från skogar på mineraljord.',
    },
    featured: false,
    id: 'mineral-soil-forests',
    image: '/images/mineral-soil-forests.jpg',
    title: {
      en: 'Mineral soil forests',
      fi: 'Kivennäismaametsät',
      sv: 'Mineraljordsskogar',
    },
  },
];

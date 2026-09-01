import type { Locale } from './i18n.ts';

export interface Dataset {
  /** Placeholder card/hero artwork until real imagery is available. */
  accent: string;
  description: Record<Locale, string>;
  featured: boolean;
  id: string;
  title: Record<Locale, string>;
}

export const datasets: Dataset[] = [
  {
    accent: 'linear-gradient(160deg, #2f5d34, #16301a)',
    description: {
      en: 'The national carbon balance of land areas in Finland.',
      fi: 'Suomen maa-alueiden kansallinen hiilitase.',
      sv: 'Den nationella kolbalansen för markområden i Finland.',
    },
    featured: true,
    id: 'national-carbon-balance',
    title: {
      en: 'National land carbon balance',
      fi: 'Kansallinen maa-alueen hiilitase',
      sv: 'Nationell kolbalans för markområden',
    },
  },
  {
    accent: 'linear-gradient(160deg, #a4913f, #57501f)',
    description: {
      en: 'Carbon fluxes of cultivated peatland fields.',
      fi: 'Viljeltyjen turvepeltojen hiilivirrat.',
      sv: 'Kolflöden från odlade torvåkrar.',
    },
    featured: false,
    id: 'peatland-fields',
    title: {
      en: 'Peatland fields',
      fi: 'Turvepellot',
      sv: 'Torvåkrar',
    },
  },
  {
    accent: 'linear-gradient(160deg, #6e8248, #33421f)',
    description: {
      en: 'Carbon fluxes of drained and pristine peatland forests.',
      fi: 'Ojitettujen ja luonnontilaisten turvemetsien hiilivirrat.',
      sv: 'Kolflöden från dikade och orörda torvmarksskogar.',
    },
    featured: false,
    id: 'peatland-forests',
    title: {
      en: 'Peatland forests',
      fi: 'Turvemetsät',
      sv: 'Torvmarksskogar',
    },
  },
  {
    accent: 'linear-gradient(160deg, #8db83f, #47631a)',
    description: {
      en: 'Carbon fluxes of mineral soil croplands.',
      fi: 'Kivennäismaapeltojen hiilivirrat.',
      sv: 'Kolflöden från åkrar på mineraljord.',
    },
    featured: false,
    id: 'mineral-soil-fields',
    title: {
      en: 'Mineral soil fields',
      fi: 'Kivennäismaapellot',
      sv: 'Mineraljordsåkrar',
    },
  },
  {
    accent: 'linear-gradient(160deg, #3d6b45, #1d3a24)',
    description: {
      en: 'Carbon fluxes of forests on mineral soils.',
      fi: 'Kivennäismaametsien hiilivirrat.',
      sv: 'Kolflöden från skogar på mineraljord.',
    },
    featured: false,
    id: 'mineral-soil-forests',
    title: {
      en: 'Mineral soil forests',
      fi: 'Kivennäismaametsät',
      sv: 'Mineraljordsskogar',
    },
  },
];

export function findDataset(id: string): Dataset | undefined {
  return datasets.find((dataset) => dataset.id === id);
}

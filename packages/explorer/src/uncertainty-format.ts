import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import {
  isUncertaintyDisplayFormat,
  UNCERTAINTY_DISPLAY_FORMATS,
  type UncertaintyDisplayFormat,
} from '@observatory/data/number-format';
import type { Locale } from './i18n';

export {
  isUncertaintyDisplayFormat,
  UNCERTAINTY_DISPLAY_FORMATS,
  type UncertaintyDisplayFormat,
};

export type UncertaintyFormatLabels = { readonly label: string } & Readonly<Record<UncertaintyDisplayFormat, string>>;

export const uncertaintyFormatLabels: Readonly<Record<Locale, UncertaintyFormatLabels>> = {
  en: {
    label: 'Uncertainty display',
    separate: 'Separate standard uncertainty',
    parenthetical: 'Compact parenthetical',
    'plus-minus-1sigma': 'Standard ± (1σ)',
    'expanded-2sigma': 'Expanded ± (2σ)',
  },
  fi: {
    label: 'Epävarmuuden esitystapa',
    separate: 'Erillinen keskivirhe',
    parenthetical: 'Tiivis sulkumerkintä',
    'plus-minus-1sigma': 'Keskivirhe ± (1σ)',
    'expanded-2sigma': 'Laajennettu ± (2σ)',
  },
  sv: {
    label: 'Visning av osäkerhet',
    separate: 'Separat standardosäkerhet',
    parenthetical: 'Kompakt parentesform',
    'plus-minus-1sigma': 'Standardosäkerhet ± (1σ)',
    'expanded-2sigma': 'Utvidgad ± (2σ)',
  },
};

export const DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY = 'observatory:uncertainty-format';

export function readStoredUncertaintyFormat(
  storageKey = DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY,
): UncertaintyDisplayFormat {
  if (typeof localStorage === 'undefined') return 'separate';
  try {
    const raw = localStorage.getItem(storageKey);
    if (isUncertaintyDisplayFormat(raw)) return raw;
  } catch {}
  return 'separate';
}

export function persistUncertaintyFormat(
  format: UncertaintyDisplayFormat,
  storageKey = DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY,
): void {
  if (typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(storageKey, format);
  } catch {}
}

/**
 * Reactive {@link UncertaintyDisplayFormat} preference persisted in `localStorage`
 * and synchronized across browser tabs.
 */
export function useUncertaintyFormatPreference(
  storageKey = DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY,
): Ref<UncertaintyDisplayFormat> {
  const format = ref<UncertaintyDisplayFormat>(readStoredUncertaintyFormat(storageKey));

  watch(format, next => {
    persistUncertaintyFormat(next, storageKey);
  });

  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey) return;
    const next = isUncertaintyDisplayFormat(event.newValue) ? event.newValue : 'separate';
    if (format.value !== next) format.value = next;
  };

  onMounted(() => window.addEventListener('storage', onStorage));
  onBeforeUnmount(() => window.removeEventListener('storage', onStorage));

  return format;
}

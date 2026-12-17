import { onBeforeUnmount, onMounted, ref, watch, type Ref } from 'vue';
import {
  applyColorTheme, COLOR_THEMES, isColorTheme, isDocumentDark, observeDarkTheme, useDarkTheme, type ColorTheme,
} from '@observatory/map-viewer/viewer/theme';
import type { Locale } from './i18n';

export {
  applyColorTheme, COLOR_THEMES, isColorTheme, isDocumentDark, observeDarkTheme, useDarkTheme, type ColorTheme,
};

export interface ColorThemeLabels {
  readonly label: string;
  readonly system: string;
  readonly light: string;
  readonly dark: string;
}

export const colorThemeLabels: Readonly<Record<Locale, ColorThemeLabels>> = {
  en: { label: 'Theme', system: 'System', light: 'Light', dark: 'Dark' },
  fi: { label: 'Teema', system: 'Järjestelmä', light: 'Vaalea', dark: 'Tumma' },
  sv: { label: 'Tema', system: 'Systemstandard', light: 'Ljust', dark: 'Mörkt' },
};

export const DEFAULT_THEME_STORAGE_KEY = 'observatory:theme';

export function readStoredColorTheme(storageKey = DEFAULT_THEME_STORAGE_KEY): ColorTheme {
  if (typeof localStorage === 'undefined') return 'system';
  try {
    const raw = localStorage.getItem(storageKey);
    if (isColorTheme(raw)) return raw;
  } catch {}
  return 'system';
}

export function persistColorTheme(theme: ColorTheme, storageKey = DEFAULT_THEME_STORAGE_KEY): void {
  if (typeof localStorage === 'undefined') return;
  try {
    if (theme === 'system') localStorage.removeItem(storageKey);
    else localStorage.setItem(storageKey, theme);
  } catch {}
}

/**
 * Reactive `ColorTheme` preference (`'system' | 'light' | 'dark'`) persisted in `localStorage`,
 * synchronized across tabs, and applied to `document.documentElement.dataset.theme`.
 */
export function useColorTheme(storageKey = DEFAULT_THEME_STORAGE_KEY): Ref<ColorTheme> {
  const initial = readStoredColorTheme(storageKey);
  applyColorTheme(initial);
  const theme = ref<ColorTheme>(initial);

  watch(theme, next => {
    persistColorTheme(next, storageKey);
    applyColorTheme(next);
  });

  const onStorage = (event: StorageEvent) => {
    if (event.key !== storageKey) return;
    const next = isColorTheme(event.newValue) ? event.newValue : 'system';
    if (theme.value !== next) theme.value = next;
    else applyColorTheme(next);
  };

  onMounted(() => window.addEventListener('storage', onStorage));
  onBeforeUnmount(() => window.removeEventListener('storage', onStorage));

  return theme;
}

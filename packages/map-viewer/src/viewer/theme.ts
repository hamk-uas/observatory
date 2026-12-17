import { onBeforeUnmount, readonly, ref, type Ref } from 'vue';

export const COLOR_THEMES = ['system', 'light', 'dark'] as const;
export type ColorTheme = typeof COLOR_THEMES[number];

export function isColorTheme(value: unknown): value is ColorTheme {
  return value === 'system' || value === 'light' || value === 'dark';
}

const listeners = new Set<() => void>();

/**
 * Applies a color theme override (`'light'` or `'dark'`) to `data-theme` on `:root`,
 * or removes `data-theme` when `'system'` is selected so `prefers-color-scheme` governs.
 */
export function applyColorTheme(theme: ColorTheme, root?: HTMLElement | null): void {
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  if (!target) return;
  if (theme === 'system') {
    delete target.dataset.theme;
  } else {
    target.dataset.theme = theme;
  }
  listeners.forEach(notify => notify());
}

/** True when the effective document theme is dark (explicit `data-theme` override or OS `prefers-color-scheme: dark`). */
export function isDocumentDark(root?: HTMLElement | null): boolean {
  const target = root ?? (typeof document !== 'undefined' ? document.documentElement : null);
  const explicit = target?.dataset.theme;
  if (explicit === 'dark') return true;
  if (explicit === 'light') return false;
  return Boolean(typeof window !== 'undefined' && window.matchMedia?.('(prefers-color-scheme: dark)').matches);
}

/**
 * Observes changes to the effective dark-mode state from both OS `prefers-color-scheme` and `<html data-theme>`.
 * Returns a cleanup callback.
 */
export function observeDarkTheme(onChange: (dark: boolean) => void): () => void {
  let current = isDocumentDark();
  const check = () => {
    const next = isDocumentDark();
    if (next !== current) {
      current = next;
      onChange(next);
    }
  };
  listeners.add(check);
  const media = typeof window !== 'undefined' ? window.matchMedia?.('(prefers-color-scheme: dark)') : undefined;
  media?.addEventListener?.('change', check);
  const root = typeof document !== 'undefined' ? document.documentElement : undefined;
  const mutation = root && typeof MutationObserver !== 'undefined'
    ? new MutationObserver(check)
    : undefined;
  mutation?.observe(root!, { attributes: true, attributeFilter: ['data-theme'] });
  return () => {
    listeners.delete(check);
    media?.removeEventListener?.('change', check);
    mutation?.disconnect();
  };
}

/** Reactive boolean ref tracking whether the effective document theme is dark. */
export function useDarkTheme(): Readonly<Ref<boolean>> {
  const dark = ref(isDocumentDark());
  const stop = observeDarkTheme(next => { dark.value = next; });
  onBeforeUnmount(stop);
  return readonly(dark);
}

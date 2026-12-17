import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import type { UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { useDarkTheme } from '@observatory/map-viewer/viewer/theme';
import SiteSettingsMenu from '../src/components/SiteSettingsMenu.vue';
import { applyColorTheme, colorThemeLabels, DEFAULT_THEME_STORAGE_KEY } from '../src/theme';

describe('SiteSettingsMenu and color theme override', () => {
  let systemDark = false;
  const mediaListeners = new Set<() => void>();

  beforeEach(() => {
    systemDark = false;
    mediaListeners.clear();
    localStorage.removeItem(DEFAULT_THEME_STORAGE_KEY);
    applyColorTheme('system');
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? systemDark : false,
      addEventListener: (_type: string, cb: () => void) => mediaListeners.add(cb),
      removeEventListener: (_type: string, cb: () => void) => mediaListeners.delete(cb),
    }));
  });

  afterEach(() => {
    localStorage.removeItem(DEFAULT_THEME_STORAGE_KEY);
    applyColorTheme('system');
    vi.unstubAllGlobals();
  });

  it('switches between system, light, and dark themes, persists selection, syncs across tabs, and updates useDarkTheme', async () => {
    const uncertaintyFormat = ref<UncertaintyDisplayFormat>('separate');
    const wrapper = mount({
      components: { SiteSettingsMenu },
      setup() {
        const dark = useDarkTheme();
        return { dark, uncertaintyFormat, themeLabels: colorThemeLabels.en };
      },
      template: `
        <div>
          <span class="dark-flag">{{ dark ? 'dark' : 'light' }}</span>
          <SiteSettingsMenu
            v-model:uncertainty-format="uncertaintyFormat"
            :labels="{ label: 'Settings', close: 'Close' }"
            language-label="Language"
            :languages="[
              { code: 'en', name: 'English', href: '/en/' },
              { code: 'fi', name: 'Suomi', href: '/fi/' },
              { code: 'sv', name: 'Svenska', href: '/sv/' },
            ]"
            current-locale="en"
            :theme-labels="themeLabels"
            :uncertainty-labels="{
              label: 'Uncertainty format',
              separate: 'Separate',
              parenthetical: 'Parenthetical',
              'plus-minus-1sigma': '1sigma',
              'expanded-2sigma': '2sigma',
            }"
          />
        </div>
      `,
    }, { attachTo: document.body });

    try {
      await flushPromises();
      expect(wrapper.get('.dark-flag').text()).toBe('light');
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(wrapper.get('[data-theme-option="system"]').attributes('aria-checked')).toBe('true');

      // Force dark mode while OS is light.
      await wrapper.get('[data-theme-option="dark"]').trigger('click');
      await flushPromises();
      expect(document.documentElement.dataset.theme).toBe('dark');
      expect(localStorage.getItem(DEFAULT_THEME_STORAGE_KEY)).toBe('dark');
      expect(wrapper.get('.dark-flag').text()).toBe('dark');
      expect(wrapper.get('[data-theme-option="dark"]').attributes('aria-checked')).toBe('true');

      // OS switches to dark; explicit light override forces light mode even when OS is dark.
      systemDark = true;
      mediaListeners.forEach(cb => cb());
      await wrapper.get('[data-theme-option="light"]').trigger('click');
      await flushPromises();
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(localStorage.getItem(DEFAULT_THEME_STORAGE_KEY)).toBe('light');
      expect(wrapper.get('.dark-flag').text()).toBe('light');

      // Keyboard navigation: ArrowLeft from 'light' -> 'system', which follows OS (currently dark).
      await wrapper.get('[data-theme-option="light"]').trigger('keydown', { key: 'ArrowLeft' });
      await flushPromises();
      expect(document.documentElement.dataset.theme).toBeUndefined();
      expect(localStorage.getItem(DEFAULT_THEME_STORAGE_KEY)).toBeNull();
      expect(wrapper.get('.dark-flag').text()).toBe('dark');

      // Cross-tab storage event updates theme live.
      localStorage.setItem(DEFAULT_THEME_STORAGE_KEY, 'light');
      window.dispatchEvent(new StorageEvent('storage', { key: DEFAULT_THEME_STORAGE_KEY, newValue: 'light' }));
      await flushPromises();
      expect(document.documentElement.dataset.theme).toBe('light');
      expect(wrapper.get('.dark-flag').text()).toBe('light');
    } finally {
      wrapper.unmount();
    }
  });
});

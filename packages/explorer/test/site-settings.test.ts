import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { ref } from 'vue';
import type { UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { useDarkTheme } from '@observatory/map-viewer/viewer/theme';
import SiteSettingsMenu from '../src/components/SiteSettingsMenu.vue';
import { applyColorTheme, colorThemeLabels, DEFAULT_THEME_STORAGE_KEY } from '../src/theme';
import { DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY, uncertaintyFormatLabels, useUncertaintyFormatPreference } from '../src/uncertainty-format';

describe('SiteSettingsMenu, color theme override, and uncertainty format preference', () => {
  let systemDark = false;
  const mediaListeners = new Set<() => void>();

  beforeEach(() => {
    systemDark = false;
    mediaListeners.clear();
    localStorage.removeItem(DEFAULT_THEME_STORAGE_KEY);
    localStorage.removeItem(DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY);
    applyColorTheme('system');
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(prefers-color-scheme: dark)' ? systemDark : false,
      addEventListener: (_type: string, cb: () => void) => mediaListeners.add(cb),
      removeEventListener: (_type: string, cb: () => void) => mediaListeners.delete(cb),
    }));
  });

  afterEach(() => {
    localStorage.removeItem(DEFAULT_THEME_STORAGE_KEY);
    localStorage.removeItem(DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY);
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

  it('renders radio buttons with locale-formatted examples for uncertainty formats, persists selection, and syncs across tabs', async () => {
    const wrapper = mount({
      components: { SiteSettingsMenu },
      setup() {
        const uncertaintyFormat = useUncertaintyFormatPreference();
        return { uncertaintyFormat, uncertaintyLabels: uncertaintyFormatLabels.fi };
      },
      template: `
        <div>
          <span class="active-format">{{ uncertaintyFormat }}</span>
          <SiteSettingsMenu
            v-model:uncertainty-format="uncertaintyFormat"
            :labels="{ label: 'Asetukset', close: 'Sulje' }"
            language-label="Kieli"
            :languages="[
              { code: 'en', name: 'English', href: '/en/' },
              { code: 'fi', name: 'Suomi', href: '/fi/' },
              { code: 'sv', name: 'Svenska', href: '/sv/' },
            ]"
            current-locale="fi"
            :uncertainty-labels="uncertaintyLabels"
          />
        </div>
      `,
    }, { attachTo: document.body });

    try {
      await flushPromises();
      expect(wrapper.find('select').exists()).toBe(false);
      const radios = wrapper.findAll<HTMLInputElement>('.uncertainty-option input[type="radio"]');
      expect(radios).toHaveLength(4);
      expect(radios[0]!.element.checked).toBe(true);
      expect(wrapper.get('[data-uncertainty-option="separate"] .uncertainty-option-example').text()).toBe('1,23 (u = 0,12)');
      expect(wrapper.get('[data-uncertainty-option="parenthetical"] .uncertainty-option-example').text()).toBe('1,23(12)');
      expect(wrapper.get('[data-uncertainty-option="plus-minus-1sigma"] .uncertainty-option-example').text()).toBe('1,23 ± 0,12 (1σ)');
      expect(wrapper.get('[data-uncertainty-option="expanded-2sigma"] .uncertainty-option-example').text()).toBe('1,23 ± 0,24 (2σ)');

      // Selecting Option D ('expanded-2sigma') via radio updates model and persists in localStorage.
      await wrapper.get('[data-uncertainty-option="expanded-2sigma"] input').setValue(true);
      await flushPromises();
      expect(wrapper.get('.active-format').text()).toBe('expanded-2sigma');
      expect(localStorage.getItem(DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY)).toBe('expanded-2sigma');

      // Cross-tab storage event updates uncertainty format live.
      localStorage.setItem(DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY, 'plus-minus-1sigma');
      window.dispatchEvent(new StorageEvent('storage', { key: DEFAULT_UNCERTAINTY_FORMAT_STORAGE_KEY, newValue: 'plus-minus-1sigma' }));
      await flushPromises();
      expect(wrapper.get('.active-format').text()).toBe('plus-minus-1sigma');
      expect(wrapper.get<HTMLInputElement>('[data-uncertainty-option="plus-minus-1sigma"] input').element.checked).toBe(true);
    } finally {
      wrapper.unmount();
    }
  });
});

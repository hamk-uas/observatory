<script setup lang="ts">
import { computed, ref } from 'vue';
import { Monitor, Moon, Settings, Sun, X } from '@lucide/vue';
import { UNCERTAINTY_DISPLAY_FORMATS, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { locale } from '../i18n';
import { COLOR_THEMES, colorThemeLabels, DEFAULT_THEME_STORAGE_KEY, useColorTheme, type ColorTheme, type ColorThemeLabels } from '../theme';

export interface SiteLanguageOption {
  readonly code: string;
  readonly name: string;
  readonly href: string;
}

export interface SiteSettingsLabels {
  readonly label: string;
  readonly close: string;
}

export type UncertaintyFormatLabels = { readonly label: string } & Readonly<Record<UncertaintyDisplayFormat, string>>;

const props = withDefaults(defineProps<{
  labels: SiteSettingsLabels;
  languageLabel: string;
  languages: readonly SiteLanguageOption[];
  currentLocale: string;
  themeLabels?: ColorThemeLabels;
  themeStorageKey?: string;
  uncertaintyLabels?: UncertaintyFormatLabels;
}>(), {
  themeStorageKey: DEFAULT_THEME_STORAGE_KEY,
});

const uncertaintyFormat = defineModel<UncertaintyDisplayFormat>('uncertaintyFormat');
const theme = useColorTheme(props.themeStorageKey);
const resolvedThemeLabels = computed(() => props.themeLabels ?? colorThemeLabels[locale]);
const themeGroupRef = ref<HTMLElement | null>(null);

function themeIcon(option: ColorTheme) {
  if (option === 'light') return Sun;
  if (option === 'dark') return Moon;
  return Monitor;
}

function onThemeKeydown(current: ColorTheme, event: KeyboardEvent) {
  const index = COLOR_THEMES.indexOf(current);
  if (index < 0) return;
  let nextIndex = index;
  if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
    nextIndex = (index + 1) % COLOR_THEMES.length;
  } else if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
    nextIndex = (index - 1 + COLOR_THEMES.length) % COLOR_THEMES.length;
  } else if (event.key === 'Home') {
    nextIndex = 0;
  } else if (event.key === 'End') {
    nextIndex = COLOR_THEMES.length - 1;
  } else {
    return;
  }
  event.preventDefault();
  const next = COLOR_THEMES[nextIndex]!;
  theme.value = next;
  themeGroupRef.value?.querySelector<HTMLButtonElement>(`[data-theme-option="${next}"]`)?.focus();
}
</script>

<template>
  <button class="site-settings-button" type="button" popovertarget="site-settings" :title="labels.label" :aria-label="labels.label">
    <Settings :size="18" aria-hidden="true" />
  </button>
  <div id="site-settings" class="settings-panel" popover role="dialog" :aria-label="labels.label">
    <button class="settings-close" type="button" popovertarget="site-settings" popovertargetaction="hide" :title="labels.close" :aria-label="labels.close">
      <X :size="18" aria-hidden="true" />
    </button>
    <h2 class="settings-heading">{{ labels.label }}</h2>
    <div class="settings-section">
      <span id="site-language-label" class="settings-label">{{ languageLabel }}</span>
      <nav class="language-nav" aria-labelledby="site-language-label">
        <a
          v-for="item of languages"
          :key="item.code"
          :href="item.href"
          :lang="item.code"
          :hreflang="item.code"
          :title="item.name"
          :aria-current="item.code === currentLocale ? 'page' : undefined"
        >
          {{ item.name }}
        </a>
      </nav>
    </div>
    <div class="settings-section">
      <span id="site-theme-label" class="settings-label">{{ resolvedThemeLabels.label }}</span>
      <div ref="themeGroupRef" class="theme-switcher" role="radiogroup" aria-labelledby="site-theme-label">
        <button
          v-for="option of COLOR_THEMES"
          :key="option"
          type="button"
          role="radio"
          :data-theme-option="option"
          :aria-checked="theme === option"
          :tabindex="theme === option ? 0 : -1"
          @click="theme = option"
          @keydown="onThemeKeydown(option, $event)"
        >
          <component :is="themeIcon(option)" :size="14" aria-hidden="true" />
          <span>{{ resolvedThemeLabels[option] }}</span>
        </button>
      </div>
    </div>
    <label v-if="uncertaintyLabels && uncertaintyFormat !== undefined" class="settings-section" for="site-uncertainty-format">
      <span class="settings-label">{{ uncertaintyLabels.label }}</span>
      <select id="site-uncertainty-format" v-model="uncertaintyFormat" class="uncertainty-format-select">
        <option v-for="option of UNCERTAINTY_DISPLAY_FORMATS" :key="option" :value="option">{{ uncertaintyLabels[option] }}</option>
      </select>
    </label>
    <slot />
    <div id="viewer-settings-slot" class="viewer-settings-slot"></div>
  </div>
</template>

<style scoped>
.site-settings-button {
  display: grid;
  place-items: center;
  flex: none;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  color: inherit;
  cursor: pointer;
}

.site-settings-button:hover {
  background: rgb(255 255 255 / 12%);
}

.site-settings-button:focus-visible {
  outline: 2px solid #fff;
  outline-offset: 2px;
}

.settings-panel {
  position: fixed;
  inset: 4.5rem 1rem auto auto;
  box-sizing: border-box;
  width: min(23rem, calc(100vw - 2rem));
  margin: 0;
  padding: 1rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface-raised);
  color: var(--text);
  box-shadow: 0 8px 24px rgb(0 0 0 / 25%);
}

.settings-panel:popover-open {
  display: grid;
  gap: 0.85rem;
}

.settings-heading {
  margin: 0;
  padding-right: 2.25rem;
  color: var(--heading);
  font-size: 1rem;
  font-weight: 700;
}

.settings-close {
  position: absolute;
  top: 0.5rem;
  right: 0.5rem;
  display: grid;
  place-items: center;
  width: 2.25rem;
  height: 2.25rem;
  padding: 0;
  border: 0;
  border-radius: 4px;
  background: transparent;
  color: var(--text-muted);
  cursor: pointer;
}

.settings-close:hover {
  color: var(--text);
}

.settings-close:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}

.settings-section {
  display: grid;
  gap: 0.4rem;
}

.settings-label {
  color: var(--text-muted);
  font-size: var(--font-size-label);
  font-weight: 600;
}

.language-nav,
.theme-switcher {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem;
  padding: 0.2rem;
  border: 1px solid var(--border);
  border-radius: var(--radius-pill);
  background: var(--surface);
}

.language-nav a,
.theme-switcher button {
  flex: 1;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 0.35rem;
  text-align: center;
  padding: 0.3rem 0.65rem;
  border: 0;
  border-radius: var(--radius-pill);
  background: transparent;
  color: var(--text-muted);
  font: inherit;
  font-size: 0.82rem;
  font-weight: 600;
  text-decoration: none;
  white-space: nowrap;
  cursor: pointer;
  transition: background 120ms ease, color 120ms ease;
}

.language-nav a:hover,
.theme-switcher button:hover {
  color: var(--text);
}

.language-nav a[aria-current='page'],
.theme-switcher button[aria-checked='true'] {
  color: var(--on-green-deep, #fff);
  background: var(--green-deep);
}

.theme-switcher button:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 1px;
}

@media (prefers-reduced-motion: reduce) {
  .language-nav a,
  .theme-switcher button {
    transition: none;
  }
}

.uncertainty-format-select {
  width: 100%;
  padding: 0.4rem 0.55rem;
  border: 1px solid var(--border);
  border-radius: 6px;
  background: var(--surface);
  color: var(--text);
  font: inherit;
  font-size: 0.85rem;
  cursor: pointer;
}

.uncertainty-format-select:focus-visible {
  outline: 2px solid var(--link);
  outline-offset: 2px;
}

.viewer-settings-slot:empty {
  display: none;
}
</style>

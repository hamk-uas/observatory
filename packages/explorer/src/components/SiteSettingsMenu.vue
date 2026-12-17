<script setup lang="ts">
import { computed, ref, useId } from 'vue';
import { Monitor, Moon, Settings, Sun, X } from '@lucide/vue';
import { formatQuantity, UNCERTAINTY_DISPLAY_FORMATS, type UncertaintyDisplayFormat } from '@observatory/data/number-format';
import { locale } from '../i18n';
import { COLOR_THEMES, colorThemeLabels, DEFAULT_THEME_STORAGE_KEY, useColorTheme, type ColorTheme, type ColorThemeLabels } from '../theme';
import { uncertaintyFormatLabels, type UncertaintyFormatLabels } from '../uncertainty-format';

export type { UncertaintyFormatLabels };

export interface SiteLanguageOption {
  readonly code: string;
  readonly name: string;
  readonly href: string;
}

export interface SiteSettingsLabels {
  readonly label: string;
  readonly close: string;
}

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

const id = useId();
const uncertaintyFormat = defineModel<UncertaintyDisplayFormat>('uncertaintyFormat');
const theme = useColorTheme(props.themeStorageKey);
const resolvedThemeLabels = computed(() => props.themeLabels ?? colorThemeLabels[locale]);
const resolvedUncertaintyLabels = computed(() => props.uncertaintyLabels ?? uncertaintyFormatLabels[locale]);
const themeGroupRef = ref<HTMLElement | null>(null);

function formatUncertaintyExample(option: UncertaintyDisplayFormat): string {
  return formatQuantity(1.23, {
    uncertainty: 0.12,
    locale: props.currentLocale,
    uncertaintyFormat: option,
  }).text;
}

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
    <fieldset v-if="uncertaintyFormat !== undefined" class="settings-section uncertainty-fieldset">
      <legend class="settings-label">{{ resolvedUncertaintyLabels.label }}</legend>
      <div class="uncertainty-options">
        <label
          v-for="option of UNCERTAINTY_DISPLAY_FORMATS"
          :key="option"
          class="uncertainty-option"
          :data-uncertainty-option="option"
        >
          <input
            v-model="uncertaintyFormat"
            type="radio"
            :name="`${id}-uncertainty-format`"
            :value="option"
          />
          <span class="uncertainty-option-title">{{ resolvedUncertaintyLabels[option] }}</span>
          <span class="uncertainty-option-example" aria-hidden="true">{{ formatUncertaintyExample(option) }}</span>
        </label>
      </div>
    </fieldset>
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

.uncertainty-fieldset {
  margin: 0;
  padding: 0;
  border: 0;
  min-width: 0;
}

.uncertainty-fieldset > legend {
  margin-bottom: 0.4rem;
  padding: 0;
}

.uncertainty-options {
  display: grid;
  gap: 0.3rem;
}

.uncertainty-option {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 0.45rem;
  padding: 0.42rem 0.65rem;
  border: 1px solid var(--border);
  border-radius: 8px;
  background: var(--surface);
  color: var(--text);
  font-size: 0.82rem;
  line-height: 1.35;
  cursor: pointer;
  transition: background 120ms ease, border-color 120ms ease;
}

.uncertainty-option:hover {
  border-color: var(--green-border, var(--link));
  background: var(--green-tint, var(--surface-raised));
}

.uncertainty-option:has(input:checked) {
  border-color: var(--green-border, var(--link));
  background: var(--green-selected, var(--surface-raised));
}

.uncertainty-option:has(input:focus-visible) {
  outline: 2px solid var(--link);
  outline-offset: 1px;
}

.uncertainty-option input {
  flex: none;
  width: 0.95rem;
  height: 0.95rem;
  margin: 0;
  accent-color: var(--green, var(--link));
  cursor: pointer;
}

.uncertainty-option input:focus-visible {
  outline: none;
}

.uncertainty-option-title {
  flex: 1 1 8rem;
  min-width: 0;
  font-weight: 600;
}

.uncertainty-option-example {
  flex: none;
  margin-left: auto;
  color: var(--text-muted);
  font-size: 0.76rem;
  font-variant-numeric: tabular-nums;
  white-space: nowrap;
}

.uncertainty-option:has(input:checked) .uncertainty-option-example {
  color: var(--text);
}

@media (prefers-reduced-motion: reduce) {
  .language-nav a,
  .theme-switcher button,
  .uncertainty-option {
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

<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { useRoute, useRouter } from 'vue-router';
import { Copy, Share2, X } from '@lucide/vue';
import { locale } from '../i18n';

/**
 * Site-header actions of the Data viewer and STAC Browser pages: a Share button whose panel offers the current page's
 * link (with its layers or catalog node and registered catalogs) without the tab-pairing `workspace` parameter, and the
 * slot the viewer teleports its edit (pen) toggle into (`FeatureViewerView`'s `edit-target`, `#viewer-edit-slot`).
 * Render it in the header on those routes.
 */
const route = useRoute();
const router = useRouter();
const text = {
  en: { share: 'Share view', link: 'Share link', copy: 'Copy link', copied: 'Link copied', failed: 'Could not copy. Select and copy the link manually.', close: 'Close' },
  fi: { share: 'Jaa näkymä', link: 'Jakolinkki', copy: 'Kopioi linkki', copied: 'Linkki kopioitu', failed: 'Kopiointi epäonnistui. Valitse ja kopioi linkki käsin.', close: 'Sulje' },
  sv: { share: 'Dela vyn', link: 'Delningslänk', copy: 'Kopiera länk', copied: 'Länken kopierad', failed: 'Kunde inte kopiera. Markera och kopiera länken manuellt.', close: 'Stäng' },
}[locale];
const status = ref('');
const shareUrl = computed(() => {
  const url = new URL(router.resolve(route.fullPath).href, window.location.href);
  url.searchParams.delete('workspace');
  url.searchParams.delete('edit');
  return url.href;
});
watch(() => route.fullPath, () => { status.value = ''; });
async function copy() {
  try { await navigator.clipboard.writeText(shareUrl.value); status.value = text.copied; }
  catch { status.value = text.failed; }
}
function select(event: FocusEvent) {
  if (event.target instanceof HTMLInputElement) event.target.select();
}
</script>

<template>
  <div class="viewer-header-actions">
    <span id="viewer-edit-slot" class="viewer-edit-slot"></span>
    <button class="viewer-share-button" type="button" popovertarget="viewer-share" :title="text.share" :aria-label="text.share"><Share2 :size="18" aria-hidden="true" /></button>
    <div id="viewer-share" class="share-panel" popover role="dialog" :aria-label="text.share">
      <button class="share-close" type="button" popovertarget="viewer-share" popovertargetaction="hide" :title="text.close" :aria-label="text.close"><X :size="18" aria-hidden="true" /></button>
      <label for="viewer-share-link">{{ text.link }}</label>
      <div class="share-link-row">
        <input id="viewer-share-link" type="url" :value="shareUrl" readonly autofocus @focus="select" />
        <button class="share-copy" type="button" :title="text.copy" :aria-label="text.copy" @click="copy"><Copy :size="18" aria-hidden="true" /></button>
      </div>
      <p v-if="status" role="status">{{ status }}</p>
    </div>
  </div>
</template>

<style scoped>
.viewer-share-button,
.share-panel button { display: grid; place-items: center; flex: none; width: 2.25rem; height: 2.25rem; padding: 0; border: 1px solid currentColor; border-radius: 4px; background: transparent; color: inherit; cursor: pointer; }
.viewer-share-button { border: 0; border-radius: 50%; }
.viewer-header-actions, .viewer-edit-slot { display: flex; align-items: center; gap: 0.25rem; }
.viewer-share-button:hover { background: rgb(255 255 255 / 12%); }
.share-panel { position: fixed; inset: 4.5rem 1rem auto auto; box-sizing: border-box; width: min(26rem, calc(100vw - 2rem)); margin: 0; padding: 1rem; border: 1px solid var(--border); border-radius: 8px; background: var(--surface-raised); color: var(--text); box-shadow: 0 8px 24px rgb(0 0 0 / 25%); }
.share-panel label { display: block; padding-right: 2.5rem; margin-bottom: 0.75rem; font-weight: 600; }
.share-panel .share-close { position: absolute; top: 0.5rem; right: 0.5rem; border: 0; color: var(--text-muted); }
.share-panel .share-close:hover { color: var(--text); }
.share-panel .share-close:focus-visible { outline: 2px solid var(--link); outline-offset: 2px; }
.share-link-row { display: flex; gap: 0.5rem; }
.share-link-row input { flex: 1; min-width: 0; padding: 0.4rem 0.5rem; border: 1px solid var(--border); border-radius: 4px; background: var(--surface); color: var(--text); font: inherit; font-size: 0.85rem; }
.share-panel p { margin: 0.75rem 0 0; font-size: 0.85rem; overflow-wrap: anywhere; }
</style>

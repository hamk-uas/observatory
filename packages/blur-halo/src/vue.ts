import { defineComponent, h, onBeforeUnmount, ref, toRef, watch, type PropType, type Ref } from 'vue';
import { HALO_ATTRIBUTE } from './fragments';
import { mountBlurHalo, type BlurHalo as BlurHaloHandle, type BlurHaloOptions, type BlurLayerOptions, type ShadeLayerOptions } from './halo';

type MaybeElement = Element | null | undefined;

/**
 * Mounts a blur halo into `host` once it exists and keeps it following `source`.
 */
export function useBlurHalo(source: Ref<MaybeElement>, host: Ref<MaybeElement>, options: BlurHaloOptions | (() => BlurHaloOptions) = {}) {
  let halo: BlurHaloHandle | undefined;
  let mountedIn: Element | undefined;
  let currentOptions = '';
  const readOptions = () => typeof options === 'function' ? options() : options;

  const unmount = () => {
    halo?.destroy();
    halo = undefined;
    mountedIn = undefined;
    currentOptions = '';
  };

  watch([host, source, () => JSON.stringify(readOptions())], ([hostElement, sourceElement, nextOptions]) => {
    if (hostElement !== mountedIn || nextOptions !== currentOptions) {
      unmount();
      if (hostElement) {
        halo = mountBlurHalo(sourceElement ?? null, { ...readOptions(), host: hostElement });
        mountedIn = hostElement;
        currentOptions = nextOptions;
      }
      return;
    }
    halo?.setSource(sourceElement ?? null);
  }, { flush: 'post', immediate: true });

  onBeforeUnmount(unmount);

  return { refresh: () => halo?.refresh() };
}

/**
 * Blurs and shades the backdrop only behind the text and shapes rendered inside `source`.
 * `blur` and `shade` each take their own mask options (`spread`, `feather`, `gain`) plus
 * `radius` / `color`; pass `false` to turn a layer off. Renders a `display: contents` host,
 * so place it inside the positioned stacking context whose backdrop should show through —
 * typically as a sibling before `source`. A halo nested inside another halo's source takes over
 * its subtree, so elements that move independently can carry their own halo with them.
 */
export const BlurHalo = defineComponent({
  name: 'BlurHalo',
  props: {
    source: { type: Object as PropType<Element | null>, default: null },
    blur: { type: [Object, Boolean] as PropType<BlurLayerOptions | false>, default: undefined },
    shade: { type: [Object, Boolean] as PropType<ShadeLayerOptions | false>, default: undefined },
    bleed: Number,
  },
  setup(props) {
    const host = ref<HTMLElement | null>(null);
    useBlurHalo(toRef(props, 'source'), host, () => ({ blur: props.blur, shade: props.shade, bleed: props.bleed }));
    return () => h('span', { ref: host, [HALO_ATTRIBUTE]: 'host', 'aria-hidden': 'true', style: { display: 'contents' } });
  },
});

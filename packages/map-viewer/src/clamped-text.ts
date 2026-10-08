import { ref, watch, type Ref } from 'vue';

const clampClass = 'is-clamped';

/**
 * Clamps long text to `lines`, and reports a clamp as worthwhile only when the hidden text is
 * taller than the toggle that reveals it — otherwise the disclosure costs more room than it saves.
 */
export function useClampedText(text: Ref<string | undefined>, lines = 3) {
  const element = ref<HTMLElement | null>(null);
  const toggle = ref<HTMLElement | null>(null);
  const expanded = ref(false);
  const clamps = ref(false);

  watch(text, () => { expanded.value = false; });
  watch([element, text, expanded], ([node], _previous, onCleanup) => {
    if (!node) {
      clamps.value = false;
      return;
    }
    const measure = () => {
      // Measure clamped in both states so expanding cannot change what the saving looks like.
      const alreadyClamped = node.classList.contains(clampClass);
      node.classList.add(clampClass);
      const clampedHeight = node.clientHeight;
      const hidden = node.scrollHeight - clampedHeight;
      if (!alreadyClamped) node.classList.remove(clampClass);
      clamps.value = hidden > (toggle.value?.offsetHeight || 2 * (clampedHeight / lines)) + 1;
    };
    // A new observer reports the element's size after the next layout, so measuring then avoids forcing a
    // synchronous layout during Vue's update (for example on every region switch).
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    onCleanup(() => observer.disconnect());
  }, { flush: 'post' });

  return { element, toggle, expanded, clamps };
}

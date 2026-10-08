import { afterEach, expect, it, vi } from 'vitest';
import { defineComponent, h, nextTick, ref } from 'vue';
import { mount } from '@vue/test-utils';
import { useClampedText } from '../src/clamped-text';

afterEach(() => vi.unstubAllGlobals());

it('measures clamping after layout via the resize observer, not synchronously during updates', async () => {
  const observers: { callback: () => void; disconnected: boolean }[] = [];
  vi.stubGlobal('ResizeObserver', class {
    entry: { callback: () => void; disconnected: boolean };
    constructor(callback: () => void) { this.entry = { callback, disconnected: false }; observers.push(this.entry); }
    observe() {}
    disconnect() { this.entry.disconnected = true; }
  });
  let reads = 0;
  const text = ref<string | undefined>('First');
  let state!: ReturnType<typeof useClampedText>;
  const wrapper = mount(defineComponent({
    setup() {
      state = useClampedText(text);
      return () => h('p', { ref: state.element }, text.value);
    },
  }));
  const node = wrapper.element as HTMLElement;
  Object.defineProperty(node, 'clientHeight', { get: () => { reads++; return 60; } });
  Object.defineProperty(node, 'scrollHeight', { get: () => { reads++; return node.classList.contains('is-clamped') ? 200 : 60; } });
  try {
    text.value = 'Second, much longer text';
    await nextTick();
    expect(reads).toBe(0);
    expect(state.clamps.value).toBe(false);
    const current = observers.filter(observer => !observer.disconnected);
    expect(current).toHaveLength(1);
    current[0]!.callback();
    expect(reads).toBeGreaterThan(0);
    expect(state.clamps.value).toBe(true);
    expect(node.classList.contains('is-clamped')).toBe(false);
  } finally { wrapper.unmount(); }
});

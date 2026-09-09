import { mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import YearTimeline from '../src/components/YearTimeline.vue';

let onResize: () => void;
beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { onResize = callback; }
    observe() {}
    disconnect() {}
  });
});
afterEach(() => vi.unstubAllGlobals());

it('offers all ten years as January 1 midnight UTC dates', () => {
  const wrapper = mount(YearTimeline, { props: { modelValue: '2024-01-01T00:00:00.000Z' } });
  try {
    const inputs = wrapper.findAll('input');
    expect(inputs.map(input => input.element.value)).toEqual(
      Array.from({ length: 10 }, (_, index) => `${2015 + index}-01-01T00:00:00.000Z`),
    );
    expect(wrapper.findAll('.year-label').map(label => label.text())).toEqual(
      Array.from({ length: 10 }, (_, index) => String(2015 + index)),
    );
    expect(wrapper.find('legend').text()).toBe('Time');
    expect(inputs[9]!.element.checked).toBe(true);
    expect(inputs[9]!.attributes('aria-label')).toContain('UTC');
  } finally { wrapper.unmount(); }
});

it('shares selection across card instances without forwarding arrow keys to the deck', async () => {
  const wrapper = mount(defineComponent({
    components: { YearTimeline },
    setup() { return { selectedDate: ref('2024-01-01T00:00:00.000Z'), deckKeyCount: ref(0) }; },
    template: '<div @keydown="deckKeyCount++"><YearTimeline v-model="selectedDate" /><YearTimeline v-model="selectedDate" /></div>',
  }));
  try {
    const timelines = wrapper.findAllComponents(YearTimeline);
    await timelines[0]!.findAll('input')[8]!.setValue();
    expect(wrapper.vm.selectedDate).toBe('2023-01-01T00:00:00.000Z');
    expect(timelines[1]!.findAll('input')[8]!.element.checked).toBe(true);
    expect(timelines[0]!.find('input').attributes('name')).not.toBe(timelines[1]!.find('input').attributes('name'));
    await timelines[0]!.findAll('input')[8]!.trigger('keydown', { key: 'ArrowLeft' });
    expect(wrapper.vm.deckKeyCount).toBe(0);
  } finally { wrapper.unmount(); }
});

it('steps between years and disables controls at either endpoint', async () => {
  const wrapper = mount(defineComponent({
    components: { YearTimeline },
    setup() { return { selectedDate: ref('2024-01-01T00:00:00.000Z') }; },
    template: '<YearTimeline v-model="selectedDate" />',
  }));
  try {
    expect(wrapper.find('.year-next').attributes('disabled')).toBeDefined();
    await wrapper.find('.year-prev').trigger('click');
    expect(wrapper.vm.selectedDate).toBe('2023-01-01T00:00:00.000Z');
    await wrapper.find('.year-next').trigger('click');
    expect(wrapper.vm.selectedDate).toBe('2024-01-01T00:00:00.000Z');
    await wrapper.find('input').setValue();
    expect(wrapper.find('.year-prev').attributes('disabled')).toBeDefined();
    await wrapper.find('.year-next').trigger('click');
    expect(wrapper.vm.selectedDate).toBe('2016-01-01T00:00:00.000Z');
    expect(wrapper.findAll('input.map-radio')).toHaveLength(10);
    expect(wrapper.findAll('.year-tick')).toHaveLength(0);
  } finally { wrapper.unmount(); }
});

it('keeps the selected year visible after resizing the timeline', () => {
  const wrapper = mount(YearTimeline, { props: { modelValue: '2024-01-01T00:00:00.000Z' } });
  try {
    const scroller = wrapper.find('.timeline-scroll').element;
    const selected = wrapper.find('input:checked').element.parentElement!;
    Object.defineProperty(scroller, 'clientWidth', { value: 200 });
    Object.defineProperty(selected, 'offsetLeft', { value: 400 });
    Object.defineProperty(selected, 'offsetWidth', { value: 44 });
    onResize();
    expect(scroller.scrollLeft).toBe(244);
  } finally { wrapper.unmount(); }
});
import { mount } from '@vue/test-utils';
import { defineComponent, ref } from 'vue';
import { expect, it } from 'vitest';
import YearTimeline from '../src/components/YearTimeline.vue';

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
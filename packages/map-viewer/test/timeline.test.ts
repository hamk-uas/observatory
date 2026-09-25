import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import TimeRangeTimeline from '../src/components/TimeRangeTimeline.vue';

it('uses full data bounds, emits live handle changes and validates keyboard dates without a calendar', async () => {
  const minimum = Date.UTC(2020, 0, 1);
  const maximum = Date.UTC(2027, 0, 1);
  const initial = [minimum, Date.UTC(2020, 3, 1)] as const;
  const wrapper = mount(TimeRangeTimeline, { props: { bounds: [minimum, maximum], modelValue: initial, locale: 'fi-FI' } });
  try {
    const handles = wrapper.findAll('input[type="range"]');
    expect(handles).toHaveLength(2);
    expect(handles[0]!.attributes('min')).toBe(String(minimum));
    expect(handles[1]!.attributes('max')).toBe(String(maximum));
    expect(wrapper.find('input[type="date"]').exists()).toBe(false);
    expect(wrapper.find('button').exists()).toBe(false);
    await handles[0]!.setValue(String(Date.UTC(2020, 1, 1)));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([Date.UTC(2020, 1, 1), initial[1]]);
    const input = wrapper.findAll('input[type="text"]')[0]!;
    const events = wrapper.emitted('update:modelValue')!.length;
    await input.setValue('31.2.2020');
    await input.trigger('blur');
    expect(input.attributes('aria-invalid')).toBe('true');
    expect(wrapper.emitted('update:modelValue')).toHaveLength(events);
    await input.setValue('29.2.2020');
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([Date.UTC(2020, 1, 29), initial[1]]);
    expect(input.attributes('aria-invalid')).toBe('false');
    await handles[0]!.setValue(String(maximum));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([maximum - 86400000, maximum]);
    await handles[1]!.setValue(String(minimum));
    expect(wrapper.emitted('update:modelValue')?.at(-1)?.[0]).toEqual([minimum, minimum + 86400000]);
  } finally { wrapper.unmount(); }
});
import { mount } from '@vue/test-utils';
import { expect, it } from 'vitest';
import LayerInputSelect from '../src/components/LayerInputSelect.vue';

it('renders type/computation icons and supports keyboard selection without leaking Escape to the dialog', async () => {
  const wrapper = mount(LayerInputSelect, { props: { modelValue: 'a', label: 'Raster input', options: [
    { id: 'a', title: 'Original flux', kind: 'raster' }, { id: 'b', title: 'Masked flux', kind: 'raster', computed: true },
  ] } });
  try {
    const button = wrapper.get('[role="combobox"]');
    await button.trigger('keydown', { key: 'ArrowDown' });
    expect(button.attributes('aria-expanded')).toBe('true');
    expect(wrapper.findAll('[role="option"]')[1]!.findAll('svg')).toHaveLength(2);
    await button.trigger('keydown', { key: 'End' });
    await button.trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('update:modelValue')).toEqual([['b']]);
    expect(button.attributes('aria-expanded')).toBe('false');
    await button.trigger('click');
    await button.trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('[role="listbox"]').exists()).toBe(false);
    expect(wrapper.emitted('update:modelValue')).toHaveLength(1);
  } finally { wrapper.unmount(); }
});

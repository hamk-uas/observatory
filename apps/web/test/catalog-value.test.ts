import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import CatalogValue from '../src/components/CatalogValue.vue';

describe('CatalogValue', () => {
  it('renders a uniform array of objects as a table with a union of columns and collapses long ones', async () => {
    const value = Array.from({ length: 10 }, (_, index) => ({ name: `c${index}`, type: 'double', ...(index === 3 ? { unit: 'K' } : {}) }));
    const wrapper = mount(CatalogValue, { props: { value } });
    expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['name', 'type', 'unit']);
    expect(wrapper.findAll('tbody tr')).toHaveLength(8);
    expect(wrapper.find('.value-toggle').text()).toContain('Show all 10');
    await wrapper.find('.value-toggle').trigger('click');
    expect(wrapper.findAll('tbody tr')).toHaveLength(10);
    expect(wrapper.find('.value-toggle').text()).toContain('Show first 8');
  });

  it('renders nested objects as definition lists and scalar arrays inline', () => {
    const wrapper = mount(CatalogValue, { props: { value: { spatial: { bbox: [[20.6, 59.8, 31.5, 70.2]] }, temporal: { interval: [['2020-01-01T00:00:00Z', null]] } } } });
    expect(wrapper.findAll(':scope > .value-entry > dt').map(dt => dt.text())).toEqual(['spatial', 'temporal']);
    expect(wrapper.find('.value-inline-list').text()).toBe('20.6, 59.8, 31.5, 70.2');
    expect(wrapper.text()).toContain('null');
    // A single-item list gets no counter.
    expect(wrapper.find('.value-block-list').classes()).toContain('single');
  });

  it('links http(s) strings, marks empty values, and never renders JSON dumps', () => {
    const wrapper = mount(CatalogValue, { props: { value: ['https://example.com/a', 'https://example.com/b'] } });
    expect(wrapper.findAll('a').map(a => a.attributes('href'))).toEqual(['https://example.com/a', 'https://example.com/b']);
    expect(mount(CatalogValue, { props: { value: '' } }).text()).toBe('∅');
    expect(mount(CatalogValue, { props: { value: [] } }).text()).toBe('[]');
    expect(mount(CatalogValue, { props: { value: { a: [1, { b: 2 }] } } }).text()).not.toContain('{');
  });

  it('does not make executable URLs clickable', () => {
    const wrapper = mount(CatalogValue, { props: { value: 'javascript:alert(1)' } });
    expect(wrapper.find('a').exists()).toBe(false);
  });
});

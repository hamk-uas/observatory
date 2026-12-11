import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import CatalogValue from '../src/components/CatalogValue.vue';

describe('CatalogValue', () => {
  it('groups numeric metadata with thin spaces in proportional sans without rewriting string identifiers or source values', () => {
    const value = [1234567.89, 1000, true, 'EPSG:4326', '2026-09-29'];
    const wrapper = mount(CatalogValue, { props: { value } });
    const scalarNum = mount(CatalogValue, { props: { value: 500000 } });
    try {
      expect(wrapper.text()).toBe('1\u202f234\u202f567.89, 1\u202f000, true, EPSG:4326, 2026-09-29');
      expect(wrapper.findAll('.value-number').map(el => el.text())).toEqual(['1\u202f234\u202f567.89', '1\u202f000']);
      expect(wrapper.findAll('.value-scalar').map(el => el.text())).toEqual(['true']);
      expect(scalarNum.classes()).toContain('value-number');
      expect(scalarNum.classes()).not.toContain('value-scalar');
      expect(value[0]).toBe(1234567.89);
    } finally {
      wrapper.unmount();
      scalarNum.unmount();
    }
  });
  it('renders nested descriptions as CommonMark while retaining literal identifiers and warned values', () => {
    const value = [{ name: '*literal_name*', description: '**Flux** [guide](guide.md)' },
      { name: 'other', description: '*Second* description' }];
    const props = { value, baseHref: 'https://example.com/catalog/collection.json' };
    const wrapper = mount(CatalogValue, { props });
    expect(wrapper.find('td[data-key="name"]').text()).toBe('*literal_name*');
    expect(wrapper.find('td[data-key="name"] em').exists()).toBe(false);
    expect(wrapper.find('td[data-key="description"] strong').text()).toBe('Flux');
    expect(wrapper.find('a').attributes('href')).toBe('https://example.com/catalog/guide.md');
    const raw = mount(CatalogValue, { props: { ...props, allowMarkdown: false } });
    expect(raw.find('strong').exists()).toBe(false);
    expect(raw.text()).toContain('**Flux** [guide](guide.md)');
    const nested = mount(CatalogValue, { props: { value: { variables: { flux: { description: '**Nested**' } } } } });
    expect(nested.find('strong').text()).toBe('Nested');
  });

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

  it.each(['coordinates', 'cards'])('uses zero-based indices for %s before and after expansion', async kind => {
    const value = Array.from({ length: 10 }, (_, index) => kind === 'coordinates'
      ? [[index, 60], [index + 1, 61]]
      : { name: `row${index}`, first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6 });
    const wrapper = mount(CatalogValue, { props: { value } });
    expect(wrapper.attributes('start')).toBe('0');
    const indices = () => wrapper.findAll(':scope > li[data-index]').map(row => row.attributes('data-index'));
    expect(indices()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7']);
    if (kind === 'coordinates') {
      const nested = wrapper.find('li > ol');
      expect(nested.attributes('start')).toBe('0');
      expect(nested.findAll(':scope > li[data-index]').map(row => row.attributes('data-index'))).toEqual(['0', '1']);
    }
    expect(wrapper.find('.value-toggle-row').attributes('data-index')).toBeUndefined();
    await wrapper.find('.value-toggle').trigger('click');
    expect(indices()).toEqual(['0', '1', '2', '3', '4', '5', '6', '7', '8', '9']);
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

  it('reactively updates tables, lists and collapse state when value prop changes', async () => {
    const wrapper = mount(CatalogValue, { props: { value: [{ name: 'band1', unit: 'K' }, { name: 'band2', unit: 'K' }] } });
    expect(wrapper.findAll('tbody tr')).toHaveLength(2);
    expect(wrapper.text()).toContain('band1');
    await wrapper.setProps({ value: [{ name: 'bandA', wavelength: 500 }, { name: 'bandB', wavelength: 600 }, { name: 'bandC', wavelength: 700 }] });
    expect(wrapper.findAll('thead th').map(th => th.text())).toEqual(['name', 'wavelength']);
    expect(wrapper.findAll('tbody tr')).toHaveLength(3);
    expect(wrapper.text()).toContain('bandA');
    expect(wrapper.text()).not.toContain('band1');
  });
});

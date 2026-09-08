import { mount } from '@vue/test-utils';
import { describe, expect, it } from 'vitest';
import { DataFeature, STACFeature } from '@observatory/data';
import { browserHref, createDisplayFields } from '../src/catalog/display-fields';
import CatalogFieldList from '../src/components/CatalogFieldList.vue';

describe('raw metadata rendering', () => {
  it('preserves malformed roles, null assets, and warning paths without rendering crashes', () => {
    const assets = { malformed: { href: 'https://example.com/data.nc', roles: 'data' }, empty: null };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', assets: assets as never,
      validationWarnings: [{ path: '/assets/malformed/roles', message: 'must be array' }, { path: '/assets/empty', message: 'must be object' }] }));
    const display = createDisplayFields('en').toDisplayAssets(feature);
    expect(display[0]!.roles).toEqual([]);
    expect(display[0]!.fields[0]!.value).toBe('data');
    const wrapper = mount(CatalogFieldList, { props: { fields: display.flatMap(asset => asset.fields) } });
    expect(wrapper.text()).toContain('must be array');
    expect(wrapper.text()).toContain('null');
    expect(wrapper.findAll('.field-definition')).toHaveLength(0);
  });

  it('does not make executable or malformed URLs clickable', () => {
    expect(browserHref('javascript:alert(1)', 'https://example.com')).toBeUndefined();
    expect(browserHref('http://[', 'https://example.com')).toBeUndefined();
    expect(browserHref('./data.nc', 'https://example.com/path/item.json')).toBe('https://example.com/path/data.nc');
  });
});
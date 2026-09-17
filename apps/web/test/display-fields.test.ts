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

  it('marks fields that no declared extension defines as non-standard and keeps their raw key', () => {
    const projection = 'https://stac-extensions.github.io/projection/v2.0.0/schema.json';
    const properties = { datetime: '2020-01-01T00:00:00Z', 'proj:code': 'EPSG:3067', dataset: 'co2' };
    const declared = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', stac_extensions: [projection], properties }));
    const undeclared = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', properties }));
    const { toDisplayFields } = createDisplayFields('en');
    const byKey = (feature: DataFeature) => Object.fromEntries(toDisplayFields(feature, properties, 'properties', [], '/properties').map(field => [field.key, field]));

    expect(byKey(declared)['proj:code']).toMatchObject({ label: 'Projection code', standard: true });
    expect(byKey(undeclared)['proj:code']).toMatchObject({ label: 'proj:code', standard: false, description: undefined });
    expect(byKey(declared).dataset).toMatchObject({ label: 'dataset', standard: false });
    expect(byKey(declared).datetime.standard).toBe(true);

    const wrapper = mount(CatalogFieldList, { props: { fields: Object.values(byKey(undeclared)) } });
    expect(wrapper.findAll('.non-standard-badge')).toHaveLength(2);
  });

  it('points undeclared extension fields at the vendored extension that defines them', () => {
    const assets = { data: { href: 'https://example.com/data.nc', roles: ['data'], 'file:size': 545026705, 'zenodo:checksum': 'md5:b26d' } };
    const feature = new DataFeature(new STACFeature({ sourceHref: 'https://example.com/item.json', assets }));
    const [asset] = createDisplayFields('en').toDisplayAssets(feature);
    const byKey = Object.fromEntries(asset!.fields.map(field => [field.key, field]));
    expect(byKey['file:size']!.candidates.map(candidate => candidate.title)).toEqual(['File Info Extension v2.1.0']);
    expect(byKey['zenodo:checksum']!.candidates).toEqual([]);

    const wrapper = mount(CatalogFieldList, { props: { fields: asset!.fields } });
    const hints = wrapper.findAll('.candidate-hint');
    expect(hints).toHaveLength(1);
    expect(hints[0]!.text()).toContain('not declared in stac_extensions');
    expect(hints[0]!.find('a').attributes('href')).toBe('https://stac-extensions.github.io/file/v2.1.0/schema.json');
  });

  it('does not make executable or malformed URLs clickable', () => {
    expect(browserHref('javascript:alert(1)', 'https://example.com')).toBeUndefined();
    expect(browserHref('http://[', 'https://example.com')).toBeUndefined();
    expect(browserHref('./data.nc', 'https://example.com/path/item.json')).toBe('https://example.com/path/data.nc');
  });
});
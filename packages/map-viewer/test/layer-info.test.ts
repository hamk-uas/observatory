import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import { DataCollection, DataFeature, STACCollection, STACFeature } from '@observatory/data';
import { computationGraphNodes, featureRights, layerRights, propagateGraphTechnicalMetadata, rightsFields, type LayerDetails, type LayerTechnicalDetails } from '../src/viewer/layer-info';
import type { ViewerLayer } from '../src/viewer/layers';
import { defaultViewerLabels } from '../src/labels';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import LayerInfoPanel from '../src/components/LayerInfoPanel.vue';
import RightsSources from '../src/components/RightsSources.vue';
import MapDataViewer from '../src/MapDataViewer.vue';
import { createFeatureSource } from '../src/viewer/feature-source';
import { createViewerContext, viewerContextKey } from '../src/viewer/context';
import { createFullscreenStack, fullscreenStackKey } from '../src/viewer/fullscreen-stack';
import { buildLayerDetails } from '../src/viewer/layer-details';

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const layers: ViewerLayer[] = [
  { id: 'a', featureId: 'one', variable: 'Flux' }, { id: 'b', featureId: 'two', variable: 'Area' },
  { id: 'g', geometry: 'builtin(test)' },
  { id: 'm', name: 'Mask', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
  { id: 'p', name: 'Product', compute: { kind: 'multiply', left: 'm', right: 'b' } },
  { id: 's', name: 'Total', compute: { kind: 'sum', input: 'p' } },
];
const details: LayerDetails = {
  a: [{ id: 'one', title: 'Flux source', catalogHref: 'https://viewer.example/catalog/?node=flux', fields: [{ key: 'license', text: 'CC-BY-4.0' }, { key: 'sci:citation', text: 'Flux authors (2020).' }] }],
  b: [{ id: 'two', title: 'Area source', fields: [{ key: 'license', text: 'CC0-1.0' }] }],
  g: [{ id: 'geometry', title: 'Region', fields: [] }],
};
const inputs = [
  { id: 'a', title: 'Flux', kind: 'raster' as const }, { id: 'b', title: 'Area', kind: 'raster' as const }, { id: 'g', title: 'Region', kind: 'geometry' as const },
  { id: 'm', title: 'Mask', kind: 'raster' as const }, { id: 'p', title: 'Product', kind: 'raster' as const }, { id: 's', title: 'Total', kind: 'series' as const },
];
const setup = () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
};
it('allows region changes only in edit mode while retaining layer identity, name, flags and dependencies', async () => {
  const context = createViewerContext({ geometries: { info_regions: { load: () => ({}), selector: { label: 'Region',
    options: [{ value: '01', title: 'Uusimaa' }, { value: '21', title: 'Ahvenanmaa' }] } } } });
  const geometry = { id: 'g', geometry: 'builtin(info_regions,01)', name: 'My region', hidden: true, keepListed: true, hideFootprint: true };
  const mask = { id: 'm', compute: { kind: 'mask' as const, input: 'a', geometry: 'g' } };
  const values: ViewerLayer[] = [layers[0]!, geometry, mask];
  const wrapper = mount(LayerInfoPanel, { props: {
    row: { id: 'g', geometry: true, raster: false, layers: [geometry] }, title: 'My region', layers: values, inputs, details,
    labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer, editable: false,
  }, global: { provide: { [viewerContextKey as symbol]: context } } });
  try {
    expect(wrapper.find('select').exists()).toBe(false);
    await wrapper.setProps({ editable: true });
    await wrapper.get('.builtin-selection select').setValue('21');
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('save')![0]).toEqual([[layers[0], { ...geometry, geometry: 'builtin(info_regions,21)' }, mask]]);
    await wrapper.get('.builtin-selection select').setValue('');
    expect(wrapper.get('[role="alert"]').text()).toBe(defaultViewerLabels.layerInfo.invalid);
    expect(wrapper.get('button[type="submit"]').attributes('disabled')).toBeDefined();
  } finally { wrapper.unmount(); }
});
it('preserves inherited rights, citations, providers, license links and asset-specific overrides', () => {
  const feature = new DataFeature(new STACFeature({ id: 'item', sourceHref: 'https://data.example/item.json',
    links: [{ rel: 'license', href: './terms.html' }], properties: { 'sci:citation': 'Authors (2021).' }, assets: {} }),
    { license: 'CC-BY-4.0', 'sci:doi': '10.1234/example', providers: [{ name: 'Research group', roles: ['producer', 'licensor'], url: 'https://example.org' }] });
  const rights = featureRights(feature, 'https://viewer.example/catalog/?node=item', [
    { key: 'inherited', href: 'data.nc', metadata: feature.effectiveProperties },
    { key: 'restricted', href: 'other.nc', metadata: { ...feature.effectiveProperties, license: 'proprietary', rights: 'Contact the licensor.' } },
  ]);
  expect(rights).toHaveLength(2);
  expect(rights[0]!.fields).toEqual(expect.arrayContaining([
    expect.objectContaining({ key: 'license', text: 'CC-BY-4.0' }),
    expect.objectContaining({ key: 'sci:citation', text: 'Authors (2021).' }),
    expect.objectContaining({ key: 'sci:doi', href: 'https://doi.org/10.1234/example' }),
    expect.objectContaining({ key: 'license', href: 'https://data.example/terms.html' }),
    expect.objectContaining({ key: 'providers', text: expect.stringContaining('licensor') }),
  ]));
  expect(rights[1]!.fields).toContainEqual(expect.objectContaining({ key: 'license', text: 'proprietary' }));
  expect(rightsFields({ links: [{ rel: 'license', href: 'javascript:alert(1)', title: 'Terms' }] })[0]!.href).toBeUndefined();
});

it('labels rights with the titles and descriptions of the schemas the declaring document uses', () => {
  const scientific = 'https://stac-extensions.github.io/scientific/v1.0.0/schema.json';
  const feature = (extensions: string[]) => new DataFeature(new STACFeature({ type: 'Feature', stac_version: '1.1.0', stac_extensions: extensions, id: 'item',
    sourceHref: 'https://data.example/item.json', links: [{ rel: 'license', href: './terms.html' }],
    properties: { 'sci:citation': 'Authors (2021).', license: 'CC-BY-4.0', providers: [{ name: 'Group', roles: ['host'] }] }, assets: {} }));
  const [declared] = featureRights(feature([scientific]));
  const field = (key: string, link = false) => declared!.fields.find(entry => entry.key === key && !!entry.link === link)!;
  expect(field('sci:citation')).toMatchObject({ label: 'Proposed Data Citation', description: expect.stringContaining('citation') });
  expect(field('license').label).toBe('License');
  expect(field('providers').label).toBe('Providers');
  // Link relations are not schema fields, and fields of undeclared extensions stay raw.
  expect(field('license', true).label).toBeUndefined();
  expect(featureRights(feature([]))[0]!.fields.find(entry => entry.key === 'sci:citation')!.label).toBeUndefined();
  expect(featureRights(feature([scientific]), undefined, [], undefined, undefined, 'fi')[0]!.fields.find(entry => entry.key === 'license')!.label).toBe('Lisenssi');

  const wrapper = mount(RightsSources, { props: { sources: [declared!], labels: defaultViewerLabels.layerInfo } });
  try {
    expect(wrapper.findAll('dt').map(term => term.find('summary').exists() ? term.get('summary').text() : term.text())).toEqual(
      expect.arrayContaining(['License', 'Proposed Data Citation', 'Providers', 'license']));
    expect(wrapper.get('.field-description').text()).not.toBe('');
  } finally { wrapper.unmount(); }
});

it('traces all originals through nested/shared graph nodes without combining licenses', () => {
  expect(layerRights(['s', 'p', 'm', 'a'], layers, details).map(source => source.id)).toEqual(['one', 'geometry', 'two']);
});

it('formats source providers as linked names and localized roles, including computational provenance', () => {
  const providers = [
    { name: 'National Land Survey of Finland', roles: ['producer', 'licensor'], url: './provider',
      description: 'Administrative boundaries including water.', attribution: 'NLS 2025' },
    { name: 'Archive', roles: ['host', 'custom-role'] },
  ];
  const fields = rightsFields({ license: 'CC-BY-4.0', providers }, 'https://data.example/item.json');
  const sources = layerRights(['s'], layers, { ...details, g: [{ id: 'geometry', title: 'Region', fields }] });
  const wrapper = mount(RightsSources, { props: { sources, labels: {
    ...defaultViewerLabels.layerInfo, providers: 'Tiedontarjoajat', providerRoles: { producer: 'Tuottaja', licensor: 'Lisenssinantaja' },
  } } });
  try {
    expect(fields.find(field => field.key === 'providers')!.text).toBe(JSON.stringify(providers, null, 2));
    expect(wrapper.text()).toContain('Tiedontarjoajat');
    const entries = wrapper.findAll('.providers > li');
    expect(entries).toHaveLength(2);
    expect(entries[0]!.get('a').text()).toBe('National Land Survey of Finland');
    expect(entries[0]!.get('a').attributes()).toMatchObject({
      href: 'https://data.example/provider', target: '_blank', rel: 'noopener noreferrer',
    });
    expect(entries[0]!.findAll('.provider-roles li').map(role => role.text())).toEqual(['Tuottaja', 'Lisenssinantaja']);
    expect(entries[0]!.text()).toContain('Administrative boundaries including water.');
    expect(entries[0]!.text()).toContain('NLS 2025');
    expect(entries[1]!.find('a').exists()).toBe(false);
    expect(entries[1]!.findAll('.provider-roles li').map(role => role.text())).toEqual(['Host', 'custom-role']);
    expect(wrapper.text()).not.toContain('"name"');
  } finally { wrapper.unmount(); }
});

it('preserves malformed provider metadata and escapes provider text and unsafe URLs', () => {
  const malformed = { name: 'Broken roles', roles: 'producer' };
  const wrapper = mount(RightsSources, { props: {
    labels: defaultViewerLabels.layerInfo,
    sources: [{ id: 'source', title: 'Source', fields: rightsFields({ providers: [
      { name: '<img src=x onerror=alert(1)>', roles: ['<script>'], description: '<script>alert(1)</script>', url: 'javascript:alert(1)' },
      malformed, null, 'Unstructured declaration',
    ] }) }],
  } });
  try {
    expect(wrapper.findAll('.providers > li')).toHaveLength(4);
    expect(wrapper.findAll('a, img, script')).toHaveLength(0);
    expect(wrapper.text()).toContain('<img src=x onerror=alert(1)>');
    expect(wrapper.text()).toContain('javascript:alert(1)');
    expect(wrapper.text()).toContain(JSON.stringify(malformed, null, 2));
    expect(wrapper.text()).toContain('null');
    expect(wrapper.text()).toContain('Unstructured declaration');
    expect(rightsFields({ providers: { name: 'Non-array declaration' } })[0]!.providers).toBeUndefined();
  } finally { wrapper.unmount(); }
});

it('describes area semantics and provenance in view mode and supports changing its grid source', async () => {
  const area: ViewerLayer = { id: 'c', name: 'Cell area', compute: { kind: 'area', input: 'm' } };
  const wrapper = mount(LayerInfoPanel, { props: {
    row: { id: 'c', raster: true, geometry: false, layers: [area] }, title: 'Cell area', layers: [...layers, area], inputs, details,
    labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer, editable: false,
  } });
  try {
    expect(wrapper.get('.expression').text()).toBe('area(mask(Flux, Region))');
    expect(wrapper.text()).toContain(defaultViewerLabels.addLayer.areaHint);
    expect(wrapper.findAll('.source-rights')).toHaveLength(2);
    expect(wrapper.find('form').exists()).toBe(false);
    await wrapper.setProps({ editable: true });
    expect(wrapper.findAll('[role="combobox"]')).toHaveLength(1);
    await wrapper.get('[role="combobox"]').trigger('click');
    await wrapper.get('[role="option"][data-value="b"]').trigger('click');
    expect(wrapper.findAll('.source-rights')).toHaveLength(1);
    await wrapper.get('form').trigger('submit');
    const saved = wrapper.emitted('save')![0]![0] as ViewerLayer[];
    expect(saved.at(-1)).toMatchObject({ id: 'c', compute: { kind: 'area', input: 'b' } });
  } finally { wrapper.unmount(); }
});

it('opens source information in a floating panel, shows catalog links and closes only the panel on Escape', async () => {
  setup();
  const wrapper = mount(ViewerLayers, { attachTo: document.body, props: {
    layers, sources: [], rasters: ['a', 'b', 'm', 'p'], label: 'Layers', removeLabel: 'Remove', details, addLabels: defaultViewerLabels.addLayer,
  } });
  try {
    const button = wrapper.get('[data-layer-id="a"] .layer-info');
    expect(wrapper.get('.selector-heading .add-layer').exists()).toBe(true);
    expect(wrapper.findAll('[data-layer-id="a"] button').map(el => el.classes())).toEqual([
      expect.arrayContaining(['download-layer']),
      expect.arrayContaining(['layer-info']),
      expect.arrayContaining(['remove-layer']),
    ]);
    expect(wrapper.findAll('.layer-computed')).toHaveLength(3);
    for (const icon of wrapper.findAll('.layer-computed')) {
      expect(icon.element.previousSibling?.textContent?.endsWith(' ')).toBe(true);
    }
    await button.trigger('click');
    expect(wrapper.get('.layer-info-panel').classes()).toContain('map-floating-panel');
    expect(wrapper.get('.layer-info-panel').text()).toContain('Flux authors (2020).');
    expect(wrapper.get('.layer-info-panel a').attributes('href')).toBe('https://viewer.example/catalog/?node=flux');
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    expect(wrapper.find('.rights-details').exists()).toBe(false);
    expect(wrapper.find('.layer-info-panel h3').exists()).toBe(false);
    expect(wrapper.get('.source-rights h4').text()).toBe('Flux source');
    expect(wrapper.get('.source-rights').text().match(/CC-BY-4\.0/g)).toHaveLength(1);
    await wrapper.get('.layer-info-panel').trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('.layer-info-panel').exists()).toBe(false);
    expect(wrapper.get('.selector-toggle').attributes('aria-expanded')).toBe('true');
    expect(document.activeElement).toBe(button.element);
    await wrapper.get('.add-layer').trigger('click');
    expect(wrapper.find('.add-layer-panel').exists()).toBe(true);
    await button.trigger('click');
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('edits conversion equivalence without replacing its layer identity or losing source rights', async () => {
  const layer: ViewerLayer = { id: 'c', name: 'Converted', compute: { kind: 'convert', input: 's', fromUnit: 'mol / year', toValue: '4.40095e-11', toUnit: 'Mt / year' } };
  const wrapper = mount(LayerInfoPanel, { props: {
    row: { id: 'c', raster: false, geometry: false, layers: [layer] }, title: 'Converted', layers: [...layers, layer],
    inputs: inputs.map(input => ({ ...input, computed: ['m', 'p', 's'].includes(input.id) })), details,
    labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer, editable: false,
  } });
  try {
    expect(wrapper.get('.expression').text()).toContain('1 mol / year = 4.40095e-11 Mt / year');
    expect(wrapper.findAll('.source-rights')).toHaveLength(3);
    expect(wrapper.find('input').exists()).toBe(false);
    await wrapper.setProps({ editable: true });
    await wrapper.get('[data-conversion="toValue"]').setValue('2');
    await wrapper.get('[data-conversion="toUnit"]').setValue('kg / year');
    await wrapper.get('form').trigger('submit');
    expect((wrapper.emitted('save')![0]![0] as ViewerLayer[]).at(-1)).toMatchObject({
      id: 'c', compute: { kind: 'convert', input: 's', fromUnit: 'mol / year', toValue: '2', toUnit: 'kg / year' },
    });
    await wrapper.get('[data-conversion="toValue"]').setValue('0');
    expect(wrapper.get('[role="alert"]').text()).toContain('positive finite');
    expect(wrapper.get('.save-computation').attributes('disabled')).toBeDefined();
  } finally { wrapper.unmount(); }
});

it('shows the complete computation, previews original rights on input edits, and saves without changing IDs', async () => {
  const wrapper = mount(LayerInfoPanel, { props: {
    row: { id: 's', raster: false, geometry: false, layers: [layers[5]!] }, title: 'Total', layers, inputs, details,
    labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer,
  } });
  try {
    expect(wrapper.get('.expression').text()).toBe('sum(multiply(mask(Flux, Region), Area))');
    expect(wrapper.findAll('.source-rights')).toHaveLength(3);
    await wrapper.get('[role="combobox"]').trigger('click');
    expect(wrapper.findAll('[role="option"]').map(option => option.attributes('data-value'))).not.toContain('s');
    await wrapper.get('[role="option"][data-value="b"]').trigger('click');
    expect(wrapper.findAll('.source-rights')).toHaveLength(1);
    expect(wrapper.get('.source-rights').text()).toContain('Area source');
    expect(wrapper.emitted('save')).toBeUndefined();
    await wrapper.findAll('select')[0]!.setValue('multiply');
    await wrapper.get('.unit-override input').setValue('mol /');
    expect(wrapper.get('[role="alert"]').text()).toContain('Unsupported unit');
    expect(wrapper.get('.save-computation').attributes('disabled')).toBeDefined();
    await wrapper.get('.unit-override input').setValue('kg / m2');
    await wrapper.get('.keep-listed input').setValue(true);
    await wrapper.get('.hide-footprint input').setValue(true);
    await wrapper.get('.hide-label input').setValue(true);
    await wrapper.get('form').trigger('submit');
    const saved = wrapper.emitted('save')![0]![0] as ViewerLayer[];
    expect(saved.at(-1)).toEqual({ id: 's', name: 'Total', unit: 'kg / m2', keepListed: true, hideFootprint: true, hideLabel: true, compute: { kind: 'multiply', left: 'b', right: 'a' } });
    expect(layers.at(-1)).toEqual({ id: 's', name: 'Total', compute: { kind: 'sum', input: 'p' } });
  } finally { wrapper.unmount(); }
});

it.each([
  { id: 'a', raster: true, geometry: false, layers: [layers[0]!] },
  { id: 'g', raster: false, geometry: true, layers: [layers[2]!] },
  { id: 'a', raster: false, geometry: false, layers: [layers[0]!, layers[1]!] },
])('edits listing preferences for each layer in row $id without affecting visibility', async row => {
  const wrapper = mount(LayerInfoPanel, { props: { row, title: 'Source', layers, inputs, details,
    labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer } });
  try {
    expect(wrapper.findAll('.keep-listed input')).toHaveLength(row.layers.length);
    expect(wrapper.findAll('.hide-footprint input')).toHaveLength(row.layers.length);
    expect(wrapper.findAll('.hide-label input')).toHaveLength(row.layers.length);
    expect(wrapper.findAll('.skip-fit input')).toHaveLength(row.layers.length);
    await wrapper.get('.keep-listed input').setValue(true);
    await wrapper.get('.hide-footprint input').setValue(true);
    await wrapper.get('.hide-label input').setValue(true);
    await wrapper.get('.skip-fit input').setValue(true);
    expect(wrapper.emitted('save')).toBeUndefined();
    await wrapper.get('form').trigger('submit');
    const saved = wrapper.emitted<[ViewerLayer[]]>('save')![0]![0];
    expect(saved).toEqual(layers.map(layer => layer.id === row.id ? { ...layer, keepListed: true, hideFootprint: true, hideLabel: true, skipFit: true } : layer));
    await wrapper.setProps({ layers: saved, row: { ...row, layers: saved.filter(layer => row.layers.some(value => value.id === layer.id)) } });
    await wrapper.setProps({ editable: false });
    expect(wrapper.get('.hide-label').text()).toContain(defaultViewerLabels.layerInfo.hideLabel);
    expect(wrapper.get('.skip-fit').text()).toContain(defaultViewerLabels.layerInfo.skipFit!);
    expect(wrapper.find('.hide-label input').exists()).toBe(false);
    expect(wrapper.find('.skip-fit input').exists()).toBe(false);
    await wrapper.setProps({ editable: true });
    await wrapper.get('.keep-listed input').setValue(false);
    await wrapper.get('.hide-footprint input').setValue(false);
    await wrapper.get('.hide-label input').setValue(false);
    await wrapper.get('.skip-fit input').setValue(false);
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted<[ViewerLayer[]]>('save')!.at(-1)![0]).toEqual(layers);
  } finally { wrapper.unmount(); }
});

it('keeps the custom-view title for hidden computations, and restores and emits visibility', async () => {
  setup();
  const definitions: ViewerLayer[] = [
    { id: 'g', geometry: 'builtin(test)', hidden: true },
    { id: 'a', featureId: 'one', variable: 'Flux' },
    { id: 's', compute: { kind: 'sum', input: 'a' }, hidden: true },
  ];
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: definitions }, global: { stubs: { CatalogMap: true } } });
  try {
    await flushPromises();
    expect(wrapper.get('.overlay-top [data-overlay-id="custom-view"] .custom-view strong').text()).toBe('Custom view with user-defined computation');
    expect(wrapper.find('[data-overlay-id="custom-view"] .overlay-grip').exists()).toBe(false);
    expect(wrapper.find('.custom-view .remove-layer').exists()).toBe(false);
    // Opened from a link with computations: the disclaimer starts expanded.
    expect(wrapper.get('.custom-view button').attributes('aria-expanded')).toBe('true');
    expect(wrapper.get('.custom-view-disclaimer').text()).toContain('not endorsed');
    expect(wrapper.get('.custom-view-disclaimer').classes()).toContain('map-control-surface');
    expect(wrapper.get('.custom-view-disclaimer').element.parentElement?.closest('.map-control-surface')).toBeNull();
    expect(wrapper.get('.custom-view-heading').classes()).not.toContain('map-control-surface');
    expect(wrapper.get('.custom-view').classes()).toContain('map-control');
    // The X in the panel's corner closes it and returns focus to the info button.
    const close = wrapper.get('.custom-view-disclaimer .custom-view-close');
    expect(close.classes()).toContain('close-button');
    expect(close.attributes('aria-label')).toBe('Close');
    await close.trigger('click');
    expect(wrapper.find('.custom-view-disclaimer').exists()).toBe(false);
    expect(wrapper.get('.custom-view button').attributes('aria-expanded')).toBe('false');
    await wrapper.get('.custom-view button').trigger('click');
    expect(wrapper.find('.custom-view-disclaimer').exists()).toBe(true);
    await wrapper.get('.custom-view').trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('.custom-view-disclaimer').exists()).toBe(false);
    expect(wrapper.get('.custom-view strong').text()).toBe('Custom view with user-defined computation');
    expect((wrapper.get('[data-layer-id="s"] input').element as HTMLInputElement).checked).toBe(false);
    await wrapper.get('[data-layer-id="s"] input').setValue(true);
    expect(wrapper.emitted('update:layers')?.[0]?.[0]).toEqual(definitions.map(layer => layer.id === 's' ? { id: 's', compute: { kind: 'sum', input: 'a' } } : layer));
    await wrapper.setProps({ layers: definitions.slice(0, 2) });
    expect(wrapper.find('.custom-view').exists()).toBe(false);
    // A computation added within the session shows the notice collapsed.
    await wrapper.setProps({ layers: definitions });
    expect(wrapper.get('.custom-view button').attributes('aria-expanded')).toBe('false');
  } finally { wrapper.unmount(); }
});

it('excludes descendants and prevents edits that invalidate downstream input types', async () => {
  const wrapper = mount(LayerInfoPanel, { props: {
    row: { id: 'm', raster: true, geometry: false, layers: [layers[3]!] }, title: 'Mask', layers, inputs, details,
    labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer,
  } });
  try {
    await wrapper.findAll('[role="combobox"]')[0]!.trigger('click');
    expect(wrapper.findAll('[role="option"]').map(option => option.attributes('data-value'))).toEqual(['a', 'b']);
    await wrapper.findAll('select')[0]!.setValue('sum');
    expect(wrapper.get('[role="alert"]').text()).toContain('Invalid inputs');
    expect(wrapper.get('.save-computation').attributes('disabled')).toBeDefined();
    await wrapper.get('form').trigger('submit');
    expect(wrapper.emitted('save')).toBeUndefined();
  } finally { wrapper.unmount(); }
});

it('wires feature rights and local catalog navigation into the viewer without assuming a license', async () => {
  setup();
  const feature = new DataFeature(new STACFeature({ id: 'rights', sourceHref: 'https://data.example/item.json', properties: { 'sci:citation': 'Authors.' }, assets: {} }));
  const source = createFeatureSource();
  vi.spyOn(source, 'loadViewerFeature').mockResolvedValue(feature);
  const wrapper = mount(MapDataViewer, { props: { source, features: [{ id: 'f', href: feature.href, feature, catalogHref: '/catalog/?node=rights' }],
    layers: [{ id: 'a', featureId: 'f', variable: 'Flux' }] }, global: { stubs: { CatalogMap: true } } });
  try {
    await flushPromises();
    await wrapper.get('.layer-info').trigger('click');
    const panel = wrapper.get('.layer-info-panel');
    expect(panel.text()).toContain('Authors.');
    expect(panel.text()).toContain('No license was supplied.');
    expect(panel.findAll('a').map(link => link.attributes('href'))).toContain(new URL('/catalog/?node=rights', window.location.href).href);
  } finally { wrapper.unmount(); }
});

const smearCollection = (href = 'https://data.example/smear/collection.json') => ({ type: 'Collection', stac_version: '1.1.0', id: 'smear-data', title: 'SMEAR eddy covariance data',
  description: 'Stations', license: 'CC-BY-4.0', providers: [{ name: 'INAR, University of Helsinki', roles: ['producer', 'host'] }],
  extent: { spatial: { bbox: [[20, 60, 30, 70]] }, temporal: { interval: [[null, null]] } }, links: [{ rel: 'self', href }] });
const smearItem = (id: string, properties: Record<string, unknown> = {}) => new DataFeature(new STACFeature({ id, sourceHref: `https://data.example/smear/${id}/${id}.json`,
  links: [{ rel: 'collection', href: '../collection.json' }], properties: { title: `${id} flux`, ...properties }, assets: {} }));

it('cites Collection-level rights an Item does not repeat, under the Collection heading, and counts them for the license notice', async () => {
  const collection = new DataCollection(new STACCollection({ ...smearCollection(), sourceHref: 'https://data.example/smear/collection.json' }));
  const [bare] = featureRights(smearItem('Hyytiala'), 'https://viewer.example/catalog/?node=smear.Hyytiala', [], collection, 'https://viewer.example/catalog/?node=smear');
  expect(bare!.fields).toEqual([]);
  expect(bare!.collection).toMatchObject({ title: 'SMEAR eddy covariance data', href: 'https://data.example/smear/collection.json', catalogHref: 'https://viewer.example/catalog/?node=smear',
    fields: [expect.objectContaining({ key: 'license', text: 'CC-BY-4.0' }), expect.objectContaining({ key: 'providers' })] });
  const [repeating] = featureRights(smearItem('Varrio', { license: 'CC-BY-4.0' }), undefined, [], collection);
  expect(repeating!.collection!.fields.map(field => field.key)).toEqual(['providers']);
  expect(featureRights(smearItem('Other', { license: 'CC-BY-4.0', providers: smearCollection().providers }), undefined, [], collection)[0]!.collection).toBeUndefined();

  const full = mount(RightsSources, { props: { sources: [bare!], labels: { ...defaultViewerLabels.layerInfo, collection: 'Kokoelma' } } });
  try {
    expect(full.get('h5').text()).toBe('Kokoelma: SMEAR eddy covariance data');
    // The Item's links end its own block; the Collection block ends with the Collection's STAC Browser and document links.
    expect(full.findAll('nav').map(nav => nav.findAll('a').map(link => link.attributes('href')))).toEqual([
      ['https://viewer.example/catalog/?node=smear.Hyytiala', 'https://data.example/smear/Hyytiala/Hyytiala.json'],
      ['https://viewer.example/catalog/?node=smear', 'https://data.example/smear/collection.json'],
    ]);
    expect(full.text()).toContain('INAR, University of Helsinki');
    expect(full.text()).not.toContain(defaultViewerLabels.layerInfo.noLicense);
    expect(full.text()).not.toContain(defaultViewerLabels.layerInfo.missing);
    expect(full.text().match(/CC-BY-4\.0/g)).toHaveLength(1);
  } finally { full.unmount(); }
});

it('loads the Collection linked from an Item once and adds its rights to the layer details reactively', async () => {
  const href = 'https://data.example/reactive/collection.json';
  const fetch = vi.fn(async () => new Response(JSON.stringify(smearCollection(href)), { headers: { 'content-type': 'application/json' } }));
  vi.stubGlobal('fetch', fetch);
  const feature = new DataFeature(new STACFeature({ id: 'site', sourceHref: 'https://data.example/reactive/site/site.json',
    links: [{ rel: 'collection', href: '../collection.json' }], properties: { title: 'Site' }, assets: {} }));
  const build = () => buildLayerDetails([{ id: 'a', featureId: 'one', variable: 'NEE' }], [{ id: 'one', href: feature.href, feature }], [], {}).a![0]!;
  expect(build().collection).toBeUndefined();
  await vi.waitFor(() => expect(build().collection?.fields[0]).toMatchObject({ key: 'license', text: 'CC-BY-4.0' }));
  build();
  expect(fetch).toHaveBeenCalledTimes(1);
});
it('links every STAC source to the catalog by path: the source, its Collection when it is the parent node, and Collection members', async () => {
  const href = 'https://data.example/paths/collection.json';
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...smearCollection(href), id: 'paths-collection' }), { headers: { 'content-type': 'application/json' } })));
  const item = new DataFeature(new STACFeature({ id: 'site', sourceHref: 'https://data.example/paths/site/site.json',
    links: [{ rel: 'collection', href: '../collection.json' }], properties: { title: 'Site' }, assets: {} }));
  const link = (path: readonly string[]) => `/catalog/?node=${path.join('.')}`;
  const build = (catalogPath: readonly string[]) => buildLayerDetails([{ id: 'a', featureId: 'one', variable: 'NEE' }],
    [{ id: 'one', href: item.href, feature: item, catalogPath }], [], {}, link).a![0]!;
  expect(build(['in-situ', 'paths-collection', 'site']).catalogHref).toBe(`${window.location.origin}/catalog/?node=in-situ.paths-collection.site`);
  await vi.waitFor(() => expect(build(['in-situ', 'paths-collection', 'site']).collection?.catalogHref)
    .toBe(`${window.location.origin}/catalog/?node=in-situ.paths-collection`));
  // Reached through another parent, the Collection's node is unknown: it keeps its document link only.
  expect(build(['elsewhere', 'site']).collection).toMatchObject({ href, catalogHref: undefined });

  const collection = new DataFeature(new STACFeature({ id: 'stack', sourceHref: 'https://data.example/stack/collection.json', properties: {}, assets: {} }));
  const member = new DataFeature(new STACFeature({ id: 'member-2020', sourceHref: 'https://data.example/stack/member-2020.json',
    links: [{ rel: 'collection', href: './collection.json' }], properties: { license: 'CC0-1.0' }, assets: {} }));
  const sessions = [{ href: collection.href, state: { feature: collection, raster: { groups: [], sourceFeatures: [member], resolveSelection: (value: string) => value } } }];
  const details = buildLayerDetails([{ id: 'a', featureId: 'stack', variable: 'NEE' }], [{ id: 'stack', href: collection.href, catalogPath: ['models', 'stack'] }],
    sessions as never, {}, link).a!;
  expect(details.map(source => [source.id, source.catalogHref])).toEqual([
    [collection.href, `${window.location.origin}/catalog/?node=models.stack`],
    [member.href, `${window.location.origin}/catalog/?node=models.stack.member-2020`],
  ]);
  // A member's Collection is the source itself, so it is not repeated under the member.
  expect(details[1]!.collection).toBeUndefined();
});

it('propagates and displays CRS, array dimensions, and runtime/storage dtypes across layers and computational graphs', async () => {
  const trend: ViewerLayer = { id: 't', name: 'Trend', compute: { kind: 'linear-trend', input: 's' } };
  const areaNode: ViewerLayer = { id: 'ar', name: 'Area', compute: { kind: 'area', input: 'm' } };
  const graph: ViewerLayer[] = [
    layers[0]!,
    layers[2]!,
    layers[3]!,
    areaNode,
    { id: 'p', name: 'Product', compute: { kind: 'multiply', left: 'm', right: 'ar' } },
    layers[5]!,
    trend,
  ];
  const baseTechnical: LayerTechnicalDetails = {
    a: { id: 'a', title: 'Flux', kind: 'raster', crs: 'EPSG:3035', dims: ['time', 'y', 'x'], shape: [12, 1200, 800], dtype: 'float64', storageDtype: 'int16' },
    g: { id: 'g', title: 'Finland', kind: 'geometry', crs: 'EPSG:4326', sourceCrs: 'EPSG:3067' },
  };
  const titles = new Map(graph.map(l => [l.id, 'name' in l && l.name ? l.name : l.id === 'a' ? 'Flux' : 'Finland']));
  const propagated = propagateGraphTechnicalMetadata(graph, baseTechnical, titles, {
    t: { 'viewer:crs': 'EPSG:3035', 'viewer:dims': ['time'], 'viewer:shape': [10], 'viewer:dtype': 'float64' },
  });

  expect(propagated.m).toMatchObject({ crs: 'EPSG:3035', dims: ['time', 'y', 'x'], shape: [12, 1200, 800], dtype: 'float64' });
  expect(propagated.m?.storageDtype).toBeUndefined();
  expect(propagated.ar).toMatchObject({ crs: 'EPSG:3035', dims: ['time', 'y', 'x'], shape: [1, 1200, 800], dtype: 'float64' });
  expect(propagated.p).toMatchObject({ crs: 'EPSG:3035', dims: ['time', 'y', 'x'], shape: [12, 1200, 800], dtype: 'float64' });
  expect(propagated.s).toMatchObject({ crs: 'EPSG:3035', dims: ['time'], shape: [12], dtype: 'float64' });
  expect(propagated.t).toMatchObject({ crs: 'EPSG:3035', dims: ['time'], shape: [10], dtype: 'float64' });
  expect(computationGraphNodes(['t'], graph, propagated).map(n => n.id)).toEqual(['a', 'g', 'm', 'ar', 'p', 's', 't']);

  const sourcePanel = mount(LayerInfoPanel, {
    props: {
      row: { id: 'a', raster: true, geometry: false, layers: [graph[0]!] },
      title: 'Flux', layers: graph, inputs, details, technical: baseTechnical,
      labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer, editable: false,
    },
  });
  try {
    const text = sourcePanel.get('.technical-section').text();
    expect(text).toContain('EPSG:3035');
    expect(text).toContain('time (12), y (1\u202f200), x (800)');
    expect(text).toContain('float64 (stored int16)');
    // Monospace <code> wraps identifiers only, never formatted numeric counts.
    expect(sourcePanel.findAll('.technical-section code').map(el => el.text())).toEqual(['EPSG:3035', 'time', 'y', 'x', 'float64', 'int16']);
  } finally {
    sourcePanel.unmount();
  }

  const computePanel = mount(LayerInfoPanel, {
    props: {
      row: { id: 't', raster: false, geometry: false, layers: [trend] },
      title: 'Trend', layers: graph,
      inputs: [...inputs, { id: 'ar', title: 'Area', kind: 'raster', computed: true }, { id: 't', title: 'Trend', kind: 'series', computed: true }],
      details, technical: baseTechnical,
      computedMetadata: { t: { 'viewer:crs': 'EPSG:3035', 'viewer:dims': ['time'], 'viewer:shape': [10], 'viewer:dtype': 'float64' } },
      labels: defaultViewerLabels.layerInfo, computeLabels: defaultViewerLabels.addLayer, editable: false,
    },
  });
  try {
    expect(computePanel.get('.technical-section').text()).toContain('EPSG:3035');
    expect(computePanel.get('.technical-section').text()).toContain('time (10)');
    const nodeIds = computePanel.findAll('.graph-metadata-list .graph-node-id').map(el => el.text());
    expect(nodeIds).toEqual(['a', 'g', 'm', 'ar', 'p', 's', 't']);
    const nodeItems = computePanel.findAll('.graph-metadata-list li').map(li => li.text());
    expect(nodeItems).toHaveLength(7);
    expect(nodeItems[0]).toContain('a Flux EPSG:3035 · time (12), y (1\u202f200), x (800) · float64 (stored int16)');
    expect(nodeItems[1]).toContain('g Finland EPSG:4326 (source EPSG:3067)');
    expect(nodeItems[3]).toContain('ar Area EPSG:3035 · time (1), y (1\u202f200), x (800) · float64');
    expect(nodeItems[5]).toContain('s');
    expect(nodeItems[5]).toContain('EPSG:3035 · time (12) · float64');
    expect(nodeItems[6]).toContain('t Trend EPSG:3035 · time (10) · float64');
    for (const codeEl of computePanel.findAll('.graph-metadata-list code')) {
      expect(codeEl.text()).not.toContain('\u202f');
      expect(codeEl.text()).not.toMatch(/^\d/);
    }
  } finally {
    computePanel.unmount();
  }
});

it('drags, resizes, and toggles full screen on LayerInfoPanel with Escape restoring window before closing', async () => {
  vi.stubGlobal('innerWidth', 1200);
  vi.stubGlobal('innerHeight', 800);
  const wrapper = mount(LayerInfoPanel, {
    attachTo: document.body,
    props: {
      row: { id: 'a', raster: true, geometry: false, layers: [layers[0]!] },
      title: 'Flux',
      layers,
      inputs,
      details,
      labels: defaultViewerLabels.layerInfo,
      computeLabels: defaultViewerLabels.addLayer,
      editable: false,
    },
  });
  const ptr = (type: string, x: number, y: number, id = 11) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(ev, { pointerType: { value: 'mouse' }, pointerId: { value: id }, isPrimary: { value: true } });
    return ev;
  };
  try {
    await flushPromises();
    const panelEl = wrapper.element as HTMLElement;
    const initialLeft = parseFloat(panelEl.style.left);
    const initialTop = parseFloat(panelEl.style.top);

    // Drag header freely across screen and verify closed-hand grabbing class.
    wrapper.get('.panel-header').element.dispatchEvent(ptr('pointerdown', 300, 100, 11));
    expect(document.documentElement.classList.contains('observatory-grabbing')).toBe(true);
    window.dispatchEvent(ptr('pointermove', 120, 240, 11));
    await flushPromises();
    expect(parseFloat(panelEl.style.left)).toBe(initialLeft - 180);
    expect(parseFloat(panelEl.style.top)).toBe(initialTop + 140);
    window.dispatchEvent(ptr('pointerup', 120, 240, 11));
    expect(document.documentElement.classList.contains('observatory-grabbing')).toBe(false);

    // Resize from bottom-right corner.
    vi.spyOn(panelEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(parseFloat(panelEl.style.left), parseFloat(panelEl.style.top), 432, 300));
    wrapper.get('[data-resize="se"]').element.dispatchEvent(ptr('pointerdown', 500, 400, 12));
    window.dispatchEvent(ptr('pointermove', 620, 480, 12));
    window.dispatchEvent(ptr('pointerup', 620, 480, 12));
    await flushPromises();
    expect(panelEl.style.width).toBe('552px');
    expect(panelEl.style.height).toBe('380px');

    // Toggle full screen: first Escape exits full screen, second Escape closes panel.
    const fsBtn = wrapper.get('.panel-fullscreen');
    expect(fsBtn.attributes('aria-label')).toBe('Full screen');
    await fsBtn.trigger('click');
    expect(wrapper.classes()).toContain('is-fullscreen');
    expect(fsBtn.attributes('aria-label')).toBe('Exit full screen');
    expect(fsBtn.attributes('aria-pressed')).toBe('true');

    await wrapper.trigger('keydown', { key: 'Escape' });
    expect(wrapper.classes()).not.toContain('is-fullscreen');
    expect(wrapper.emitted('close')).toBeUndefined();
    expect(panelEl.style.width).toBe('552px');

    await wrapper.trigger('keydown', { key: 'Escape' });
    expect(wrapper.emitted('close')).toHaveLength(1);
  } finally {
    wrapper.unmount();
  }
});

it('coordinates nested chart and layer-info fullscreen in LIFO order and emits save while fullscreen is still active', async () => {
  setup();
  const TimeSeriesChart = (await import('../src/components/TimeSeriesChart.vue')).default;
  const stack = createFullscreenStack();
  const context = createViewerContext();
  const series = [{ id: 'a', featureId: 'one', variable: 'Flux', source: 'one', order: 0, definition: { name: 'Flux', metadata: { units: 'ppbv' } } }];
  const client = {
    chart: () => ({
      update() {},
      onFrame() {},
      probe: async () => ({ time: 0, series: [] }),
      exportCSV: async () => '',
      dispose() {},
    }),
  };
  let stackDuringSave: readonly string[] | undefined;
  const Host = {
    components: { TimeSeriesChart, LayerInfoPanel },
    data: () => ({ currentLayers: [...layers] }),
    methods: {
      onSave(next: ViewerLayer[], close: () => void) {
        stackDuringSave = [...stack.stack.value];
        this.currentLayers = next;
        close();
      },
    },
    template: `
      <TimeSeriesChart chart-id="flux-chart" :client="client" :variable="series[0].definition" :series="series" :bounds="[0, 10]" :range="[0, 10]" info-label="Layer information">
        <template #info="{ close, chartFullscreen }">
          <LayerInfoPanel fullscreen-id="chart-info:flux-chart:s" :parent-fullscreen="chartFullscreen" :editable="true" :row="computeRow" title="Total" :layers="currentLayers" :inputs="inputs" :details="details" :labels="labels" :compute-labels="computeLabels" @close="close" @save="next => onSave(next, close)" />
        </template>
      </TimeSeriesChart>
    `,
    setup: () => ({
      client,
      series,
      computeRow: { id: 's', geometry: false, raster: false, layers: [layers[5]!] },
      inputs,
      details,
      labels: defaultViewerLabels.layerInfo,
      computeLabels: defaultViewerLabels.addLayer,
    }),
  };
  const wrapper = mount(Host, {
    attachTo: document.body,
    global: { provide: { [viewerContextKey as symbol]: context, [fullscreenStackKey as symbol]: stack } },
  });
  try {
    await flushPromises();
    await wrapper.get('.chart-fullscreen').trigger('click');
    await flushPromises();
    expect(stack.stack.value).toEqual(['series:flux-chart']);
    expect(wrapper.get('.series-chart').classes()).toContain('is-fullscreen');

    await wrapper.get('.legend-info-button').trigger('click');
    await flushPromises();
    await wrapper.get('.panel-fullscreen').trigger('click');
    await flushPromises();
    expect(stack.stack.value).toEqual(['series:flux-chart', 'chart-info:flux-chart:s']);
    expect(wrapper.get('.layer-info-panel').classes()).toContain('is-fullscreen');

    // Unwinding one history step restores LayerInfoPanel to floating while keeping the chart fullscreen.
    stack.restoreFromHistory(['series:flux-chart']);
    await flushPromises();
    expect(wrapper.get('.layer-info-panel').classes()).not.toContain('is-fullscreen');
    expect(wrapper.get('.series-chart').classes()).toContain('is-fullscreen');

    // Re-entering fullscreen on LayerInfoPanel and saving emits `@save` before popping LayerInfoPanel's fullscreen entry.
    await wrapper.get('.panel-fullscreen').trigger('click');
    await flushPromises();
    expect(stack.stack.value).toEqual(['series:flux-chart', 'chart-info:flux-chart:s']);
    await wrapper.get('.layer-info-panel input[type="text"]').setValue('Renamed total');
    await wrapper.get('.layer-info-panel form').trigger('submit');
    await flushPromises();
    expect(stackDuringSave).toEqual(['series:flux-chart', 'chart-info:flux-chart:s']);
    expect(stack.stack.value).toEqual(['series:flux-chart']);
    expect(wrapper.find('.layer-info-panel').exists()).toBe(false);
    expect(wrapper.get('.series-chart').classes()).toContain('is-fullscreen');

    stack.restoreFromHistory([]);
    await flushPromises();
    expect(wrapper.get('.series-chart').classes()).not.toContain('is-fullscreen');
  } finally {
    wrapper.unmount();
  }
});


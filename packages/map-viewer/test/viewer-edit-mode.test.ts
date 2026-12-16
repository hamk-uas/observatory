import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import MapDataViewer from '../src/MapDataViewer.vue';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import LayerInfoPanel from '../src/components/LayerInfoPanel.vue';
import { defaultViewerLabels } from '../src/labels';
import { createViewerContext } from '../src/viewer/context';
import type { ViewerLayer } from '../src/viewer/layers';

const layers: ViewerLayer[] = [
  { id: 'a', featureId: 'f', variable: 'flux', hidden: true },
  { id: 'b', featureId: 'f', variable: 'area' },
  { id: 'g', geometry: 'builtin(edit_mode_test)', hidden: true },
  { id: 's', name: 'Total', compute: { kind: 'sum', input: 'a' }, unit: 'mol' },
];
const context = createViewerContext({ geometries: { edit_mode_test: { load: () => ({ type: 'Polygon', coordinates: [
  [[24, 60], [25, 60], [25, 61], [24, 60]],
] }) } } });
const global = { stubs: { CatalogMap: true }, provide: { [Symbol.for('@observatory/map-viewer/viewer-context')]: context } };

function media(desktop: boolean) {
  vi.stubGlobal('matchMedia', () => ({ matches: desktop, addEventListener() {}, removeEventListener() {} }));
}
beforeEach(() => {
  media(true);
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
});
afterEach(() => vi.unstubAllGlobals());

it('opens shared views read-only with a fixed top-right pen, retaining hidden computation inputs', async () => {
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true }, global });
  try {
    await flushPromises();
    expect(wrapper.get('.overlay-top .align-end [data-overlay-id="edit-layers"] .edit-layers').attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('[data-overlay-id="edit-layers"] .overlay-grip').exists()).toBe(false);
    expect(wrapper.get('.edit-control').classes()).toContain('map-control');
    expect(wrapper.get('.edit-layers').classes()).not.toContain('map-control-surface');
    expect(wrapper.get('.viewer-layers .selector-toggle').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('[data-layer-id="a"]').exists()).toBe(false);
    expect(wrapper.find('[data-layer-id="g"]').exists()).toBe(false);
    expect(wrapper.findAll('.layer-variable').map(line => line.text())).toEqual(['area', 'flux']);
    expect(wrapper.findAll('.add-layer, .remove-layer')).toHaveLength(0);
    expect(wrapper.findAll('.layer-visibility')).toHaveLength(2);
    expect(wrapper.getComponent(ViewerLayers).props('layers')).toEqual(layers);
    await wrapper.get('[data-layer-id="s"]').trigger('keydown', { key: 'ArrowUp' });
    await wrapper.get('[data-layer-id="s"] .layer-info').trigger('click');
    const panel = wrapper.getComponent(LayerInfoPanel);
    expect(panel.get('.expression').text()).toContain('sum(flux)');
    expect(panel.text()).toContain('mol');
    expect(panel.findAll('form, input, select, .save-computation')).toHaveLength(0);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    await wrapper.get('[data-layer-id="b"] .layer-visibility').setValue(false);
    expect(wrapper.getComponent(ViewerLayers).props('hidden')).toEqual(['a', 'g', 'b']);
    expect(wrapper.findAll('.layer-variable').map(line => line.text())).toEqual(['area', 'flux']);
    await wrapper.get('[data-layer-id="b"] .layer-visibility').setValue(true);
    expect(wrapper.getComponent(ViewerLayers).props('hidden')).toEqual(['a', 'g']);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
  } finally { wrapper.unmount(); }
});

it('toggles editing without changing layer visibility or emitting URL updates, and discards open drafts', async () => {
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true }, global });
  try {
    await flushPromises();
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('[data-layer-id="g"]').exists()).toBe(true);
    expect(wrapper.getComponent(ViewerLayers).props('hidden')).toEqual(['a', 'g']);
    expect(wrapper.find('.layer-variable.is-hidden').text()).toBe('flux');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
    expect(wrapper.findAll('.remove-layer').length).toBeGreaterThan(0);
    await wrapper.get('[data-layer-id="s"] .layer-info').trigger('click');
    await wrapper.get('.layer-info-panel .name input').setValue('Unsaved name');
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.find('.layer-info-panel').exists()).toBe(false);
    await wrapper.get('[data-layer-id="s"] .layer-info').trigger('click');
    expect(wrapper.get('.layer-info-panel').text()).not.toContain('Unsaved name');
    expect(wrapper.find('.save-computation').exists()).toBe(false);
    await wrapper.get('.edit-layers').trigger('click');
    await wrapper.get('.add-layer').trigger('click');
    expect(wrapper.find('.add-layer-panel').exists()).toBe(true);
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.find('.add-layer-panel').exists()).toBe(false);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
  } finally { wrapper.unmount(); }
  const reopened = mount(MapDataViewer, { props: { features: [], layers, editControls: true }, global });
  try { await flushPromises(); expect(reopened.get('.edit-layers').attributes('aria-pressed')).toBe('false'); }
  finally { reopened.unmount(); }
});

it('starts empty mobile views expanded and editable, keeping editing enabled as layers arrive', async () => {
  media(false);
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: [], editControls: true }, global });
  try {
    await flushPromises();
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('true');
    expect(wrapper.get('.viewer-layers .selector-toggle').attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
    await wrapper.setProps({ layers });
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('true');
    await wrapper.get('.edit-layers').trigger('click');
    await wrapper.setProps({ layers: [] });
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('true');
  } finally { wrapper.unmount(); }
});

it('keeps viewing visibility temporary, restores saved visibility on editing, and saves only edit-mode changes', async () => {
  const definitions: ViewerLayer[] = [
    { id: 'a', geometry: 'builtin(edit_mode_test)' },
    { id: 'b', geometry: 'builtin(edit_mode_test)', hidden: true },
  ];
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: definitions, editControls: true }, global });
  const visibility = (id: string) => wrapper.get(`[data-layer-id="${id}"] .layer-visibility`);
  const applyVisibility = async (id: string, visible: boolean) => {
    await visibility(id).setValue(visible);
    const next = wrapper.emitted<[ViewerLayer[]]>('update:layers')!.at(-1)![0];
    await wrapper.setProps({ layers: next });
    return next;
  };
  try {
    await flushPromises();
    expect(wrapper.find('[data-layer-id="b"]').exists()).toBe(false);
    await visibility('a').setValue(false);
    expect(visibility('a').element).toHaveProperty('checked', false);
    expect(wrapper.getComponent(ViewerLayers).props('hidden')).toEqual(['b', 'a']);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    await wrapper.get('.edit-layers').trigger('click');
    expect(visibility('a').element).toHaveProperty('checked', true);
    expect(visibility('b').element).toHaveProperty('checked', false);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    await applyVisibility('a', false);
    await applyVisibility('b', true);
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.find('[data-layer-id="a"]').exists()).toBe(false);
    expect(visibility('b').element).toHaveProperty('checked', true);
    const savedCount = wrapper.emitted('update:layers')!.length;
    await visibility('b').setValue(false);
    expect(visibility('b').element).toHaveProperty('checked', false);
    expect(wrapper.find('.add-layer, .remove-layer').exists()).toBe(false);
    expect(wrapper.emitted('update:layers')).toHaveLength(savedCount);
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.findAll('.layer-visibility')).toHaveLength(2);
    expect(visibility('b').element).toHaveProperty('checked', true);
    await applyVisibility('b', false);
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.findAll('.layer-visibility')).toHaveLength(0);
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('false');
    expect(wrapper.getComponent(ViewerLayers).props('layers')).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it('keeps opted-in hidden geometry, data and computed layers listed without making them visible', async () => {
  const definitions: ViewerLayer[] = [
    { id: 'a', featureId: 'f', variable: 'flux', hidden: true, keepListed: true },
    { id: 'g', geometry: 'builtin(edit_mode_test)', hidden: true, keepListed: true },
    { id: 's', compute: { kind: 'sum', input: 'a' }, hidden: true, keepListed: true },
    { id: 'excluded', geometry: 'builtin(edit_mode_test)', hidden: true },
  ];
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: definitions, editControls: true }, global });
  try {
    await flushPromises();
    expect(wrapper.findAll('li[data-layer-id]').map(row => row.attributes('data-layer-id'))).toEqual(['a', 'g', 's']);
    expect(wrapper.findAll('.layer-visibility').every(input => !(input.element as HTMLInputElement).checked)).toBe(true);
    await wrapper.get('[data-layer-id="g"] .layer-visibility').setValue(true);
    expect(wrapper.emitted('update:layers')).toBeUndefined();
    await wrapper.get('[data-layer-id="g"] .layer-info').trigger('click');
    expect(wrapper.get('.layer-info-panel .keep-listed').text()).toBe(defaultViewerLabels.layerInfo.keepListed);
    expect(wrapper.find('.layer-info-panel form').exists()).toBe(false);
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.findAll('.layer-visibility')).toHaveLength(4);
    expect(wrapper.get('[data-layer-id="g"] .layer-visibility').element).toHaveProperty('checked', false);
    await wrapper.get('.edit-layers').trigger('click');
    expect(wrapper.findAll('.layer-visibility')).toHaveLength(3);
  } finally { wrapper.unmount(); }
});

it('keeps a populated mobile layer list collapsed and preserves embedded viewer editing', async () => {
  media(false);
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true }, global });
  try {
    await flushPromises();
    expect(wrapper.get('.viewer-layers .selector-toggle').attributes('aria-expanded')).toBe('false');
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('false');
  } finally { wrapper.unmount(); }
  const embedded = mount(MapDataViewer, { props: { features: [], layers }, global });
  try {
    await flushPromises();
    expect(embedded.find('.edit-layers').exists()).toBe(false);
    expect(embedded.getComponent(ViewerLayers).props('editable')).toBe(true);
  } finally { embedded.unmount(); }
});

it('shows hidden source rights in read-only computed information without edit controls', async () => {
  const wrapper = mount(ViewerLayers, { props: { layers, hidden: ['a', 'g'], editable: false,
    sources: [], label: 'Layers', removeLabel: 'Remove', addLabels: defaultViewerLabels.addLayer,
    details: { a: [{ id: 'original', title: 'Original flux', catalogHref: 'https://example.org/catalog',
      fields: [{ key: 'license', text: 'CC-BY-4.0' }] }] } } });
  try {
    await wrapper.get('[data-layer-id="s"] .layer-info').trigger('click');
    const panel = wrapper.get('.layer-info-panel');
    expect(panel.text()).toContain('CC-BY-4.0');
    expect(panel.get('a').attributes('href')).toBe('https://example.org/catalog');
    expect(panel.find('.save-computation').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});

it('lets an expanded Layers control shrink (its list scrolls) instead of growing the map, but not a collapsed one', async () => {
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true }, global });
  try {
    await flushPromises();
    const item = () => wrapper.get('[data-overlay-id="layers"]');
    expect(wrapper.get('.viewer-layers .selector-toggle').attributes('aria-expanded')).toBe('true');
    expect(item().attributes('data-shrink')).toBeDefined();
    expect((item().element as HTMLElement).style.minHeight).toBe('10rem');
    await wrapper.get('.viewer-layers .selector-toggle').trigger('click');
    expect(item().attributes('data-shrink')).toBeUndefined();
    expect((item().element as HTMLElement).style.minHeight).toBe('');
  } finally { wrapper.unmount(); }
});

it('teleports the edit toggle to an external target (a page header) instead of floating it over the map', async () => {
  const header = document.createElement('div');
  header.id = 'header-edit-slot';
  document.body.append(header);
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true, editTarget: '#header-edit-slot' }, global, attachTo: document.body });
  try {
    await flushPromises();
    expect(wrapper.find('[data-overlay-id="edit-layers"]').exists()).toBe(false);
    const pen = header.querySelector<HTMLButtonElement>('.edit-layers')!;
    expect(pen.getAttribute('aria-pressed')).toBe('false');
    expect(wrapper.findAll('.add-layer')).toHaveLength(0);
    pen.click();
    await flushPromises();
    expect(pen.getAttribute('aria-pressed')).toBe('true');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
  } finally { wrapper.unmount(); header.remove(); }
});

it('switches to edit mode on request, e.g. after the host added layers from its catalog', async () => {
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true }, global });
  try {
    await flushPromises();
    const pen = wrapper.get('[data-overlay-id="edit-layers"] .edit-layers');
    expect(pen.attributes('aria-pressed')).toBe('false');
    (wrapper.vm as unknown as { startEditing(): void }).startEditing();
    await flushPromises();
    expect(pen.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
  } finally { wrapper.unmount(); }
});

it('unlocks computation editing in place from Layer Info and error alerts to fill in a missing spatial correlation assumption', async () => {
  const uncLayers: ViewerLayer[] = [
    {
      id: 'b', featureId: 'f', variable: 'data::CH4_column_volume_mixing_ratio_dry_air',
      uncertainty: [{ variable: 'data::CH4_column_volume_mixing_ratio_dry_air_uncertainty', role: 'standard_error' }],
    },
    { id: 'g', geometry: 'builtin(edit_mode_test)' },
    { id: 'd', name: 'Computed layer 1', compute: { kind: 'mask', input: 'b', geometry: 'g' } },
    { id: 'e', name: 'Computed layer 2', compute: { kind: 'mean', input: 'd' } },
  ];
  const wrapper = mount(MapDataViewer, { props: { features: [], layers: uncLayers, editControls: true }, global });
  try {
    await flushPromises();
    // Starts in read-only viewing mode.
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('false');
    await wrapper.get('[data-layer-id="e"] .layer-info').trigger('click');
    const panel = wrapper.getComponent(LayerInfoPanel);
    expect(panel.text()).toContain('Spatial error correlation: not selected');
    expect(panel.find('[data-spatial-correlation]').exists()).toBe(false);

    // Clicking Edit computation unlocks edit mode in place without closing LayerInfoPanel.
    await panel.get('.edit-computation-button').trigger('click');
    await flushPromises();
    expect(wrapper.get('.edit-layers').attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('.layer-info-panel').exists()).toBe(true);

    const select = wrapper.get<HTMLSelectElement>('.layer-info-panel [data-spatial-correlation]');
    expect(select.element.value).toBe('');
    expect(wrapper.get('.layer-info-panel .save-computation').attributes('disabled')).toBeDefined();

    await select.setValue('independent');
    expect(wrapper.get('.layer-info-panel .save-computation').attributes('disabled')).toBeUndefined();
    await wrapper.get('.layer-info-panel form').trigger('submit');

    const emitted = wrapper.emitted<[ViewerLayer[]]>('update:layers')!.at(-1)![0];
    expect(emitted.find(l => l.id === 'e')).toEqual({
      id: 'e',
      name: 'Computed layer 2',
      compute: { kind: 'mean', input: 'd', spatialCorrelation: 'independent' },
    });
  } finally { wrapper.unmount(); }
});

it('opens populated views directly in edit mode when initialEditing is enabled, and excludes hidden layers on exit', async () => {
  const wrapper = mount(MapDataViewer, { props: { features: [], layers, editControls: true, initialEditing: true }, global });
  try {
    await flushPromises();
    const pen = wrapper.get('[data-overlay-id="edit-layers"] .edit-layers');
    expect(pen.attributes('aria-pressed')).toBe('true');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
    expect(wrapper.find('[data-layer-id="g"]').exists()).toBe(true);
    expect(wrapper.find('.layer-variable.is-hidden').text()).toBe('flux');
    await pen.trigger('click');
    expect(pen.attributes('aria-pressed')).toBe('false');
    expect(wrapper.find('.add-layer').exists()).toBe(false);
    expect(wrapper.find('[data-layer-id="g"]').exists()).toBe(false);
  } finally { wrapper.unmount(); }
});



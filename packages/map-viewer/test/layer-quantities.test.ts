import { expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import ViewerLayers from '../src/components/ViewerLayers.vue';
import { defaultViewerLabels } from '../src/labels';
import { layerVariableName, rasterScaleId, type ViewerLayer } from '../src/viewer/layers';

const layers: ViewerLayer[] = [
  { id: 'a', featureId: 'source', variable: 'yearly::flux' },
  { id: 'b', featureId: 'source', variable: 'area' },
  { id: 'g', geometry: 'builtin(finland)' },
  { id: 'm', name: 'Finland', compute: { kind: 'mask', input: 'a', geometry: 'g' } },
  { id: 'n', name: 'Smaller region', compute: { kind: 'mask', input: 'm', geometry: 'g' } },
  { id: 'p', name: 'Product', compute: { kind: 'multiply', left: 'n', right: 'b' } },
  { id: 's', name: 'Total', compute: { kind: 'sum', input: 'p' } },
];

it('retains variable identities through masks, products and spatial reductions', () => {
  expect(layers.map(layer => layerVariableName(layer, layers))).toEqual([
    'yearly::flux', 'area', '', 'yearly::flux', 'yearly::flux', 'yearly::flux * area', 'yearly::flux * area',
  ]);
  expect(rasterScaleId('n', layers)).toBe('a');
  expect(rasterScaleId('p', layers)).toBe('p');
  expect(rasterScaleId('n', layers.map(layer => layer.id === 'm' ? { ...layer, unit: 'kg' } : layer))).toBe('m');
});

it('hides Add layer when collapsed and separates computed titles from quantity names', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  const wrapper = mount(ViewerLayers, { props: { layers, sources: [], rasters: ['a', 'b', 'm', 'n', 'p'],
    label: 'Layers', removeLabel: 'Remove', addLabels: defaultViewerLabels.addLayer } });
  try {
    expect(wrapper.get('[data-layer-id="m"] strong').text()).toBe('Finland');
    expect(wrapper.get('[data-layer-id="m"] .layer-variable').text()).toBe('yearly::flux');
    expect(wrapper.get('[data-layer-id="s"] .layer-variable').text()).toBe('yearly::flux * area');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
    await wrapper.get('.selector-toggle').trigger('click');
    expect(wrapper.find('.add-layer').exists()).toBe(false);
    await wrapper.get('.selector-toggle').trigger('click');
    expect(wrapper.find('.add-layer').exists()).toBe(true);
  } finally { wrapper.unmount(); vi.unstubAllGlobals(); }
});

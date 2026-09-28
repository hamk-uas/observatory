import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import FeatureViewerView from '../src/views/FeatureViewerView.vue';

const resolveFeature = vi.hoisted(() => vi.fn(async (path: string[]) => ({ id: path.at(-1), href: `https://example.org/${path.at(-1)}.json` })));
vi.mock('../src/viewer/resolve-feature-path', () => ({ createFeaturePathResolver: () => resolveFeature }));
vi.mock('@observatory/map-viewer/MapDataViewer.vue', () => ({ default: { name: 'ViewerStub', props: ['features', 'layers'], template: '<div />' } }));
afterEach(() => resolveFeature.mockClear());

it('keeps aliases stable through ordering, additions, reload-style navigation and catalog back links', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?a=observations.station&b=a.NEE&c=a.CO2');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router] } });
  try {
    await flushPromises();
    const viewer = wrapper.getComponent({ name: 'ViewerStub' });
    expect(viewer.props('features')[0].href).toBe('https://example.org/station.json');
    const original = viewer.props('layers');
    viewer.vm.$emit('update:layers', [...original].reverse());
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/viewer/?a=observations.station&c=a.CO2&b=a.NEE');
    expect(resolveFeature).toHaveBeenCalledTimes(1);
    viewer.vm.$emit('update:layers', [...viewer.props('layers'), { id: 'new-1', featureId: 'a', variable: 'GPP' }]);
    await flushPromises();
    expect(router.currentRoute.value.query.d).toBe('a.GPP');
    await router.push('/viewer/?a=observations.station&b=a.NEE&c=a.CO2');
    await flushPromises();
    expect(viewer.props('layers').map((layer: { id: string }) => layer.id)).toEqual(['b', 'c']);
    viewer.vm.$emit('back', 'a');
    await flushPromises();
    expect(router.currentRoute.value.fullPath).toBe('/catalog/?node=observations/station');
  } finally { wrapper.unmount(); }
});

it('reports invalid alias cycles instead of loading a guessed path', async () => {
  const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/viewer/', component: FeatureViewerView }, { path: '/catalog/', component: { template: '<div />' } }] });
  await router.push('/viewer/?a=b.NEE&b=a.NEE');
  const wrapper = mount(FeatureViewerView, { global: { plugins: [router] } });
  try {
    await flushPromises();
    expect(wrapper.get('[role="alert"]').text()).toContain('must reference a feature');
    expect(resolveFeature).not.toHaveBeenCalled();
  } finally { wrapper.unmount(); }
});
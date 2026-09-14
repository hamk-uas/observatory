import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { thematics } from '../src/thematics';
import { messages } from '../src/i18n';
import DataViewerView from '../src/views/DataViewerView.vue';

vi.mock('../src/components/FinlandMap.vue', () => ({ __esModule: true, default: { template: '<div class="map" />' } }));
vi.mock('../src/viewer/useCarbonBalanceGrid', () => ({
  useCarbonBalanceGrid: () => ({ state: { status: 'ready', error: '', raster: {
    variable: 'CO2_flux_net', units: 'mol m-2 year-1', range: [-20, 20],
    url: 'data:image/png;base64,', extent: [14, 58, 32, 73], projection: 'EPSG:4326',
  } }, datasets: { get: vi.fn(), dispose: vi.fn() } }),
}));
vi.mock('../src/viewer/useAnnualCO2Series', () => ({ useAnnualCO2Series: () => ({ state: { status: 'ready', years: [2015, 2024], values: [56, -10], error: '' }, retry: vi.fn() }) }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([false, true])('uses persistent selectors with desktop=%s', async desktop => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: desktop, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
  const resizeCallbacks: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { resizeCallbacks.push(callback); }
    observe() {}
    disconnect() {}
  });
  const scrollTo = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollTo');
  Object.defineProperty(HTMLElement.prototype, 'scrollTo', { configurable: true, value: vi.fn() });
  const router = createRouter({ history: createMemoryHistory(), routes: [
    { path: '/data/', name: 'data', component: { template: '<div />' } },
    { path: '/data/:thematicId/', name: 'data-viewer', component: DataViewerView },
  ] });
  await router.push('/data/national-carbon-balance/');
  const wrapper = mount(DataViewerView, { global: { plugins: [router] } });
  try {
    await flushPromises();
    const pageScroll = vi.fn();
    vi.stubGlobal('scrollTo', pageScroll);
    const animationFrames: FrameRequestCallback[] = [];
    vi.stubGlobal('requestAnimationFrame', vi.fn((callback: FrameRequestCallback) => { animationFrames.push(callback); return animationFrames.length; }));
    vi.stubGlobal('cancelAnimationFrame', vi.fn());
    const finishAnimation = () => animationFrames.shift()?.(performance.now() + 1000);
    vi.stubGlobal('innerHeight', 900);
    vi.spyOn(document.documentElement, 'scrollHeight', 'get').mockReturnValue(1800);
    vi.stubGlobal('scrollY', 120);
    const chartSection = wrapper.find('.chart-section');
    (chartSection.element as HTMLElement).style.scrollMarginTop = '108px';
    const chartBounds = vi.spyOn(chartSection.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 632, 1000, 700));
    await wrapper.find('.scroll-to-chart').trigger('click');
    if (!desktop) {
      animationFrames.shift()?.(performance.now() + 200);
      expect(pageScroll.mock.lastCall?.[0].top).toBeGreaterThan(120);
      expect(pageScroll.mock.lastCall?.[0].top).toBeLessThan(644);
      finishAnimation();
    }
    expect(pageScroll).toHaveBeenLastCalledWith({ top: 644, behavior: 'instant' });
    chartBounds.mockReturnValue(new DOMRect(0, 108, 1000, 700));
    vi.stubGlobal('scrollY', 644);
    window.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(wrapper.find('.scroll-to-chart').attributes('style')).toContain('display: none');
    expect(wrapper.find('.scroll-to-top').attributes('style')).not.toContain('display: none');
    window.dispatchEvent(new Event('touchstart'));
    await flushPromises();
    expect(wrapper.find('.scroll-to-top').attributes('style')).not.toContain('display: none');
    await wrapper.find('.scroll-to-top').trigger('click');
    finishAnimation();
    expect(pageScroll).toHaveBeenLastCalledWith({ top: 0, behavior: 'instant' });
    for (const position of [300, 900, 0]) {
      vi.stubGlobal('scrollY', position);
      window.dispatchEvent(new Event('scroll'));
      await flushPromises();
      expect(wrapper.find('.scroll-to-chart').attributes('style')?.includes('display: none') ?? false).toBe(position !== 0);
      expect(wrapper.find('.scroll-to-top').attributes('style')?.includes('display: none') ?? false).toBe(position !== 900);
    }
    chartBounds.mockReturnValue(new DOMRect(0, 752, 1000, 700));
    await wrapper.find('.scroll-to-chart').trigger('click');
    finishAnimation();
    vi.stubGlobal('scrollY', 644);
    window.dispatchEvent(new Event('scroll'));
    await flushPromises();
    expect(wrapper.find('.scroll-to-top').attributes('style')).not.toContain('display: none');
    window.dispatchEvent(new Event('touchmove'));
    await flushPromises();
    expect(wrapper.find('.scroll-to-top').attributes('style')).toContain('display: none');
    expect(wrapper.find('.scroll-to-chart').attributes('title')).toBe(messages.chart.showChart);
    expect(wrapper.find('.scroll-to-top').attributes('aria-label')).toBe(messages.chart.backToTop);
    chartBounds.mockRestore();
    const legend = wrapper.find('.color-legend');
    expect(legend.find('figcaption').text()).toBe(`${messages.grid.legendVariable}(mol/m²/a)`);
    expect(legend.text()).not.toContain('2024');
    expect(legend.findAll('.legend-tick').map(tick => tick.text())).toEqual(['20', '10', '0', '-10', '-20']);
    expect(legend.find('.legend-bar').attributes('style')).toContain('linear-gradient(to top');
    expect(legend.find('.legend-clip-above').attributes('style')).toBe('background: rgb(255, 214, 0);');
    expect(legend.find('.legend-clip-below').attributes('style')).toBe('background: rgb(0, 224, 224);');
    expect(wrapper.find('.grid-status').exists()).toBe(false);
    expect(legend.classes()).toContain('map-control');
    const mapBounds = vi.spyOn(wrapper.find('.viewer').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1000, 800));
    const legendBounds = vi.spyOn(legend.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(915, 588, 77, 160));
    const methodBounds = vi.spyOn(wrapper.find('.method-disclosure .selector-toggle').element, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(850, 700, 100, 48));
    const resize = async () => {
      resizeCallbacks.forEach(callback => callback());
      await flushPromises();
    };
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('60px');
    legendBounds.mockReturnValue(new DOMRect(915, 528, 77, 160));
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('60px');
    methodBounds.mockReturnValue(new DOMRect(600, 700, 100, 48));
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('0px');
    mapBounds.mockReturnValue(new DOMRect(0, 0, 1000, 700));
    methodBounds.mockReturnValue(new DOMRect(850, 620, 100, 48));
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('40px');
    methodBounds.mockRestore();
    legendBounds.mockRestore();
    mapBounds.mockRestore();
    const mapElement = wrapper.find('.map').element;
    const thematicToggle = wrapper.find('.panel[aria-current="page"] .thematic-toggle');
    expect(thematicToggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.thematic-content').isVisible()).toBe(false);
    await thematicToggle.trigger('click');
    expect(thematicToggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.thematic-content').attributes('style')).not.toContain('display: none');
    expect(wrapper.find('.thematic-content').text()).toContain('HIKET');
    const timeToggle = wrapper.find('.time-disclosure .selector-toggle');
    const methodToggle = wrapper.find('.method-disclosure .selector-toggle');
    expect(timeToggle.attributes('aria-expanded')).toBe(String(desktop));
    expect(methodToggle.attributes('aria-expanded')).toBe(String(desktop));
    if (desktop) {
      expect(timeToggle.text()).not.toContain('2024');
      expect(methodToggle.text()).not.toContain('National inventory');
      await timeToggle.trigger('click');
      expect(methodToggle.attributes('aria-expanded')).toBe('true');
      await methodToggle.trigger('click');
    }
    expect(timeToggle.text()).toContain('Time');
    expect(timeToggle.text()).toContain('2024');
    expect(methodToggle.text()).toContain('National inventory');
    expect(wrapper.find('.time-disclosure .selector-content').isVisible()).toBe(false);
    await timeToggle.trigger('click');
    expect(timeToggle.attributes('aria-expanded')).toBe('true');
    await wrapper.find('.year-timeline input').setValue();
    expect(wrapper.find('.annual-chart [aria-pressed="true"]').text()).toContain('2015');
    await wrapper.findAll('.annual-chart [role="button"]')[1]!.trigger('click');
    expect(wrapper.find('.year-timeline input:checked').element).toHaveProperty('value', '2024-01-01T00:00:00.000Z');
    await wrapper.findAll('.annual-chart [role="button"]')[0]!.trigger('click');
    expect(timeToggle.text()).not.toContain('2015');
    await methodToggle.trigger('click');
    expect(timeToggle.attributes('aria-expanded')).toBe(String(desktop));
    expect(methodToggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.findAll('.method-selector input')).toHaveLength(4);
    for (const method of ['inventory', 'inverse-modeling', 'ai', 'upscaling']) {
      await wrapper.find(`.method-selector input[value="${method}"]`).setValue();
      expect(wrapper.find('.method-selector input:checked').element).toHaveProperty('value', method);
    }
    expect(methodToggle.text()).not.toContain('Upscaling');
    await wrapper.find('.method-selector input:checked').trigger('keydown', { key: 'Escape' });
    expect(methodToggle.attributes('aria-expanded')).toBe('false');
    expect(methodToggle.text()).toContain('Upscaling');
    expect(wrapper.find('.method-disclosure .selector-content').isVisible()).toBe(false);
    for (const thematic of thematics) {
      await router.push(`/data/${thematic.id}/`);
      await flushPromises();
      expect(wrapper.find('.viewer').classes()).toContain('viewer-workspace');
      expect(wrapper.find('.color-legend').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.annual-chart').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.scroll-to-chart').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.scroll-to-top').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.thematic-content').text()).toContain(thematic.description.en);
      const panel = wrapper.find('.panel[aria-current="page"]');
      expect(panel.find('.panel-title').text()).toContain(thematic.title.en);
      expect(panel.find('.panel-image').attributes('src')).toContain(thematic.image.replace(/^\//, ''));
      expect(panel.find('.ai-watermark').text()).toBe('AI');
      expect(panel.find('.case-chip').exists()).toBe(!thematic.featured);
      expect(wrapper.find('.year-timeline input:checked').element).toHaveProperty('value', '2015-01-01T00:00:00.000Z');
      expect(wrapper.findAll('.map')).toHaveLength(1);
      expect(wrapper.find('.map').element).toBe(mapElement);
      expect(wrapper.findAll('.year-timeline')).toHaveLength(1);
      expect(wrapper.find('.theme-controller .arrow-next').exists()).toBe(true);
      expect(wrapper.findAll('.theme-controller .dot')).toHaveLength(thematics.length);
      expect(wrapper.find('.back-link').exists()).toBe(false);
      expect(panel.find('.panel-title .thematic-toggle').exists()).toBe(true);
      expect(wrapper.find('.theme-card .thematic-content').exists()).toBe(true);
      expect(panel.find('.thematic-toggle').attributes('tabindex')).toBe('0');
      expect(wrapper.find('.method-selector input:checked').element).toHaveProperty('value', 'upscaling');
    }
    expect(wrapper.find('.arrow-next').attributes('disabled')).toBeDefined();
    await wrapper.find('.arrow-prev').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.params.thematicId).toBe(thematics.at(-2)!.id);
    await wrapper.find('.dot').trigger('click');
    await flushPromises();
    expect(router.currentRoute.value.params.thematicId).toBe(thematics[0]!.id);
    expect(wrapper.find('.arrow-prev').attributes('disabled')).toBeDefined();
    await wrapper.find('.strip').trigger('keydown', { key: 'ArrowRight' });
    await flushPromises();
    expect(router.currentRoute.value.params.thematicId).toBe(thematics[1]!.id);
    expect(wrapper.find('.map').element).toBe(mapElement);
    await wrapper.find('.thematic-content').trigger('keydown', { key: 'Escape' });
    expect(thematicToggle.attributes('aria-expanded')).toBe('false');
    expect(wrapper.find('.thematic-content').isVisible()).toBe(false);
  } finally {
    wrapper.unmount();
    if (scrollTo) Object.defineProperty(HTMLElement.prototype, 'scrollTo', scrollTo);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollTo');
  }
});
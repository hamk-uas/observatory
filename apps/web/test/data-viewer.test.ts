import { flushPromises, mount } from '@vue/test-utils';
import { afterEach, expect, it, vi } from 'vitest';
import { createMemoryHistory, createRouter } from 'vue-router';
import { thematics } from '../src/thematics';
import { messages } from '../src/i18n';
import DataViewerView from '../src/views/DataViewerView.vue';

vi.mock('../src/components/FinlandMap.vue', () => ({ __esModule: true, default: { name: 'FinlandMap', props: ['raster', 'padding'], template: '<div class="map" />' } }));
vi.mock('../src/viewer/useCarbonBalanceGrid', () => ({
  useCarbonBalanceGrid: () => ({ state: { status: 'ready', error: '', raster: {
    variable: 'CO2_flux_net', units: 'mol m-2 year-1', range: [-20, 20],
    url: 'data:image/png;base64,', extent: [14, 58, 32, 73], projection: 'EPSG:4326',
  } }, datasets: { get: vi.fn(), dispose: vi.fn() } }),
}));
vi.mock('../src/viewer/useAnnualCO2Series', () => ({ useAnnualCO2Series: () => ({ state: { status: 'ready', years: [2015, 2024], values: [56, -10], error: '' }, retry: vi.fn() }) }));

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  { desktop: false, overlay: false },
  { desktop: true, overlay: false },
  { desktop: true, overlay: true },
])('uses persistent selectors with desktop=$desktop and overlay=$overlay', async ({ desktop, overlay }) => {
  let changeChartLayout: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', vi.fn((query: string) => ({
    matches: query.includes('72rem') ? overlay : desktop,
    addEventListener: vi.fn((_event, callback) => { if (query.includes('72rem')) changeChartLayout = callback; }),
    removeEventListener: vi.fn(),
  })));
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
    expect(wrapper.find('.viewer-layout').classes().includes('chart-overlay')).toBe(overlay);
    expect(wrapper.find('.map-resizer').exists()).toBe(desktop);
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
    // Control tops are placed relative to the legend baseline, which clears the gradient band.
    const baseline = (mapBottom: number) => mapBottom - (overlay ? 0 : 48) - 3.25 * 16;
    const methodBounds = vi.spyOn(wrapper.find('.method-disclosure .selector-toggle').element, 'getBoundingClientRect')
      .mockReturnValue(new DOMRect(850, baseline(800) - 48, 100, 48));
    const resize = async () => {
      resizeCallbacks.forEach(callback => callback());
      await flushPromises();
    };
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('60px');
    legendBounds.mockReturnValue(new DOMRect(915, 528, 77, 160));
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('60px');
    methodBounds.mockReturnValue(new DOMRect(600, baseline(800) - 48, 100, 48));
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('0px');
    mapBounds.mockReturnValue(new DOMRect(0, 0, 1000, 700));
    methodBounds.mockReturnValue(new DOMRect(850, baseline(700) - 28, 100, 48));
    await resize();
    expect((legend.element as HTMLElement).style.bottom).toContain('40px');
    methodBounds.mockRestore();
    legendBounds.mockRestore();
    mapBounds.mockRestore();
    const footer = document.createElement('footer');
    footer.className = 'site-footer';
    document.body.append(footer);
    const footerBounds = vi.spyOn(footer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 1100, 1000, 180));
    const chartBounds = vi.spyOn(wrapper.find('.chart-section').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 800, 1000, 350));
    const viewportHeight = window.innerHeight;
    try {
      vi.stubGlobal('innerHeight', 1400);
      await resize();
      const minimum = () => (wrapper.find('.viewer-layout').element as HTMLElement).style.getPropertyValue('--map-min');
      expect(minimum()).toBe(overlay ? '1220px' : '918px');
      footerBounds.mockReturnValue(new DOMRect(0, 1100, 1000, 240));
      await resize();
      expect(minimum()).toBe(overlay ? '1160px' : '858px');
      vi.stubGlobal('innerHeight', 1500);
      window.dispatchEvent(new Event('resize'));
      await flushPromises();
      expect(minimum()).toBe(overlay ? '1260px' : '958px');
      footerBounds.mockReturnValue(new DOMRect(0, 1100, 1000, 240.375));
      await resize();
      expect(minimum()).toBe(overlay ? '1259.625px' : '957.625px');
    } finally {
      footer.remove();
      footerBounds.mockRestore();
      chartBounds.mockRestore();
      vi.stubGlobal('innerHeight', viewportHeight);
    }
    if (overlay) {
      const bounds = [
        vi.spyOn(wrapper.find('.viewer').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 1440, 840)),
        vi.spyOn(wrapper.find('.chart-section').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(16, 305, 600, 350)),
        vi.spyOn(wrapper.find('.theme-controller').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 68, 424, 156)),
        vi.spyOn(wrapper.find('.selector-grid').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(144, 844, 1152, 48)),
        vi.spyOn(wrapper.find('.time-disclosure').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(600, 844, 60, 48)),
        vi.spyOn(wrapper.find('.method-disclosure').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(700, 844, 180, 48)),
      ];
      await resize();
      const layout = wrapper.find('.viewer-layout');
      expect((layout.element as HTMLElement).style.getPropertyValue('--chart-top')).toBe('245px');
      expect(layout.classes()).not.toContain('selectors-aside');
      expect(wrapper.findComponent({ name: 'FinlandMap' }).props('padding')).toEqual([24, 112, 80, 640]);
      bounds[2]!.mockReturnValue(new DOMRect(8, 68, 424, 600));
      bounds[3]!.mockReturnValue(new DOMRect(144, 752, 1152, 140));
      bounds[4]!.mockReturnValue(new DOMRect(144, 752, 700, 140));
      await resize();
      expect((layout.element as HTMLElement).style.getPropertyValue('--chart-top')).toBe('474px');
      expect(layout.classes()).toContain('selectors-aside');
      expect(wrapper.findComponent({ name: 'FinlandMap' }).props('padding')).toEqual([24, 112, 172, 640]);
      const capture = vi.fn();
      Object.defineProperty(Element.prototype, 'setPointerCapture', { configurable: true, value: capture });
      Object.defineProperty(Element.prototype, 'releasePointerCapture', { configurable: true, value: vi.fn() });
      const resizer = wrapper.find('.map-resizer');
      const drag = async (type: string, clientY: number) => {
        resizer.element.dispatchEvent(new MouseEvent(type, { bubbles: true, cancelable: true, clientY }));
        await flushPromises();
      };
      // The map is 840px tall, so dragging up 200px and then stepping down leaves 672px.
      await drag('pointerdown', 500);
      await drag('pointermove', 300);
      expect((layout.element as HTMLElement).style.getPropertyValue('--map-height')).toBe('640px');
      await drag('pointerup', 300);
      await drag('pointermove', 100);
      expect((layout.element as HTMLElement).style.getPropertyValue('--map-height')).toBe('640px');
      await resizer.trigger('keydown', { key: 'ArrowDown' });
      expect((layout.element as HTMLElement).style.getPropertyValue('--map-height')).toBe('872px');
      expect((layout.element as HTMLElement).style.getPropertyValue('--map-min')).toBe('990px');
      Reflect.deleteProperty(Element.prototype, 'setPointerCapture');
      Reflect.deleteProperty(Element.prototype, 'releasePointerCapture');
      const chartElement = wrapper.find('.annual-chart').element;
      const existingMap = wrapper.find('.map').element;
      changeChartLayout({ matches: false });
      await flushPromises();
      expect(layout.classes()).not.toContain('chart-overlay');
      expect(layout.classes()).not.toContain('selectors-aside');
      expect(wrapper.findComponent({ name: 'FinlandMap' }).props('padding')).toBeUndefined();
      expect((layout.element as HTMLElement).style.getPropertyValue('--section-peek')).toBe('48px');
      changeChartLayout({ matches: true });
      await flushPromises();
      expect(wrapper.find('.annual-chart').element).toBe(chartElement);
      expect(wrapper.find('.map').element).toBe(existingMap);
      bounds.forEach(bound => bound.mockRestore());
    }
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
    expect(timeToggle.attributes('aria-expanded')).toBe('false');
    expect(methodToggle.attributes('aria-expanded')).toBe('false');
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
      expect(wrapper.find('.map-fade').exists()).toBe(thematic.id === 'national-carbon-balance');
      expect(wrapper.find('.section-scroll').exists()).toBe(false);
      expect(wrapper.find('.thematic-content').text()).toContain(thematic.description.en);
      const panel = wrapper.find('.panel[aria-current="page"]');
      expect(panel.find('.panel-title').text()).toContain(thematic.title.en);
      if (thematic.image) expect(panel.find('.panel-image').attributes('src')).toContain(thematic.image.replace(/^\//, ''));
      else expect(panel.find('.panel-image-placeholder').exists()).toBe(true);
      expect(panel.find('.ai-watermark').text()).toBe('AI');
      expect(panel.find('.case-chip').exists()).toBe(!thematic.featured);
      if (thematic.kind === 'observation') expect(panel.find('.case-chip').text()).toBe(messages.observationLabel);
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
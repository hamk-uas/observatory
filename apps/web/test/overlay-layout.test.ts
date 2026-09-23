import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import MapOverlayLayout from '../src/viewer/MapOverlayLayout.vue';
import { allowedOverlayRegions, dropAlignment, findOverlayInsertion, reorderOverlayIds, resolveOverlayCrossAlignment, roiPadding, samePadding, type OverlayCrossAlignment, type OverlayItem, type OverlayNeighbor } from '../src/viewer/overlay-layout';

describe('overlay geometry', () => {
  it('inserts beside neighbors along row and column axes, including wrapped rows', () => {
    const neighbor: OverlayNeighbor = { id: 'method', region: 'bottom', alignment: 'center', bounds: { left: 100, top: 200, width: 80, height: 40 } };
    expect(findOverlayInsertion([neighbor], 105, 220)).toEqual({ id: 'method', after: false });
    expect(findOverlayInsertion([neighbor], 175, 220)).toEqual({ id: 'method', after: true });
    expect(findOverlayInsertion([{ ...neighbor, region: 'right' }], 140, 235)).toEqual({ id: 'method', after: true });
    expect(findOverlayInsertion([neighbor, { ...neighbor, id: 'wrapped', bounds: { left: 100, top: 250, width: 80, height: 40 } }], 105, 270)).toEqual({ id: 'wrapped', after: false });
    expect(findOverlayInsertion([neighbor], 400, 500)).toBeUndefined();
    expect(reorderOverlayIds(['time', 'method', 'legend'], 'time', { id: 'method', after: true })).toEqual(['method', 'time', 'legend']);
    expect(reorderOverlayIds(['time', 'method', 'legend'], 'legend', { id: 'time', after: false })).toEqual(['legend', 'time', 'method']);
  });
  it.each([
    ['top', ['top', 'center', 'bottom']],
    ['bottom', ['top', 'center', 'bottom']],
    ['left', ['left', 'center', 'right']],
    ['right', ['left', 'center', 'right']],
  ] as const)('resolves independent cross-axis preferences in the %s region', (region, alignments) => {
    const item: OverlayItem = { id: 'control', label: 'Control', region: 'top', alignment: 'end' };
    expect(resolveOverlayCrossAlignment(item, region)).toBe('auto');
    alignments.forEach((alignment, index) => {
      const crossAlignment = { [region]: alignment } as OverlayCrossAlignment;
      expect(resolveOverlayCrossAlignment({ ...item, crossAlignment }, region)).toBe(['flex-start', 'center', 'flex-end'][index]);
      expect(resolveOverlayCrossAlignment({ ...item, crossAlignment }, 'charts')).toBe('auto');
    });
  });
  it('reserves border regions for controls and the central chart region for charts', () => {
    expect(allowedOverlayRegions({})).toEqual(['top', 'left', 'right', 'bottom']);
    expect(allowedOverlayRegions({ kind: 'control' })).toEqual(['top', 'left', 'right', 'bottom']);
    expect(allowedOverlayRegions({ kind: 'chart' })).toEqual(['charts']);
  });
  it('derives framing only from the measured ROI, including a scrolled map', () => {
    const map = { left: 10, top: -100, width: 1200, height: 800 };
    expect(roiPadding(map, { left: 510, top: 60, width: 600, height: 500 })).toEqual([160, 100, 140, 500]);
    expect(roiPadding(map, { left: 110, top: 0, width: 900, height: 400 })).toEqual([100, 200, 300, 100]);
  });
  it('ignores hidden geometry and clamps transient out-of-bounds measurements', () => {
    const map = { left: 0, top: 0, width: 100, height: 100 };
    expect(roiPadding(map, { ...map, width: 0 })).toBeUndefined();
    expect(roiPadding(map, { left: -10, top: -10, width: 120, height: 120 })).toEqual([0, 0, 0, 0]);
    const padding = roiPadding(map, { left: 200, top: 200, width: 50, height: 50 })!;
    expect(padding[0]! + padding[2]!).toBeLessThan(100);
    expect(padding[1]! + padding[3]!).toBeLessThan(100);
  });
  it('snaps along each region main axis', () => {
    const bounds = { left: 10, top: 20, width: 300, height: 600 };
    expect(dropAlignment('top', bounds, 20, 600)).toBe('start');
    expect(dropAlignment('bottom', bounds, 160, 20)).toBe('center');
    expect(dropAlignment('right', bounds, 20, 610)).toBe('end');
    expect(dropAlignment('charts', bounds, 310, 320)).toBe('center');
  });
  it('suppresses subpixel refit noise', () => {
    expect(samePadding([1, 2, 3, 4], [1.1, 2, 3, 4])).toBe(true);
    expect(samePadding([1, 2, 3, 4], [1, 2, 4, 4])).toBe(false);
  });
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it.each([
  { kind: 'control', region: 'bottom', wide: true },
  { kind: 'control', region: 'right', wide: true },
  { kind: 'chart', region: 'charts', wide: true },
  { kind: 'chart', region: 'charts', wide: false },
] as const)('reorders $kind siblings in $region with wide=$wide without remounting', async ({ kind, region, wide }) => {
  vi.stubGlobal('matchMedia', () => ({ matches: wide, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const items: OverlayItem[] = ['first', 'second', 'third'].map(id => ({ id, label: id, kind, region, alignment: 'center' }));
  const wrapper = mount(MapOverlayLayout, { attachTo: document.body, props: { items }, slots: {
    first: '<input value="retained" @keydown.stop>', second: '<button>Second</button>', third: '<button>Third</button>',
  } });
  const horizontal = region === 'bottom';
  const order = () => wrapper.findAll('.overlay-item').sort((first, second) => Number((first.element as HTMLElement).style.order) - Number((second.element as HTMLElement).style.order))
    .map(item => item.attributes('data-overlay-id'));
  const drag = async (id: string, after: boolean, cancel: false | 'pointer' | 'escape' = false) => {
    const grip = wrapper.find(`[data-overlay-id="${id}"] .overlay-grip`);
    await grip.trigger('pointerdown');
    grip.element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientX: horizontal ? (after ? 195 : 105) : 140, clientY: horizontal ? 220 : (after ? 235 : 205) }));
    await flushPromises();
    expect(wrapper.find('.overlay-insertion-marker').exists()).toBe(true);
    if (cancel === 'escape') await wrapper.find('input').trigger('keydown', { key: 'Escape' });
    await grip.trigger(cancel === 'pointer' ? 'pointercancel' : 'pointerup');
    await flushPromises();
  };
  try {
    await flushPromises();
    const input = wrapper.find('input').element;
    vi.spyOn(wrapper.find('[data-overlay-id="second"]').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(100, 200, 100, 40));
    expect(order()).toEqual(['first', 'second', 'third']);
    await drag('first', true);
    expect(order()).toEqual(['second', 'first', 'third']);
    await drag('third', false, 'pointer');
    expect(order()).toEqual(['second', 'first', 'third']);
    await drag('third', false, 'escape');
    expect(order()).toEqual(['second', 'first', 'third']);
    await drag('third', false);
    expect(order()).toEqual(['third', 'second', 'first']);
    await wrapper.setProps({ items: [...items, { id: 'later', label: 'Later', kind, region, alignment: 'center' }] });
    await flushPromises();
    expect(order()).toEqual(['third', 'second', 'first', 'later']);
    expect(wrapper.find('input').element).toBe(input);
    expect(wrapper.find('.overlay-insertion-marker').exists()).toBe(false);
    expect(wrapper.findAll(`${wide ? `.overlay-${region}` : '.overlay-below'} .overlay-item`)).toHaveLength(4);
  } finally { wrapper.unmount(); }
});

it.each(['pointerup', 'pointercancel'])('dismisses the floating handle after mouse %s without restoring its focus', async endEvent => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapOverlayLayout, { attachTo: document.body, props: { items: [
    { id: 'time', label: 'Time', region: 'bottom', alignment: 'center' },
  ] }, slots: { time: '<button>Time</button>' } });
  const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  try {
    await flushPromises();
    const grip = wrapper.find('.overlay-grip');
    (grip.element as HTMLElement).focus();
    await flushPromises();
    expect(grip.attributes('data-visible')).toBe('true');
    const focus = vi.spyOn(grip.element as HTMLElement, 'focus');
    await grip.trigger('pointerdown');
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => wrapper.find('[data-drop-region="right"]').element });
    await grip.trigger('pointermove');
    await grip.trigger(endEvent);
    await flushPromises();
    expect(wrapper.find(`.overlay-${endEvent === 'pointerup' ? 'right' : 'bottom'} [data-overlay-id="time"]`).exists()).toBe(true);
    expect(grip.attributes('data-visible')).toBe('false');
    expect(focus).not.toHaveBeenCalled();
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
  } finally {
    wrapper.unmount();
    if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

it.each(['control', 'chart'] as const)('rejects forbidden %s destinations and limits keyboard navigation', async kind => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const forbidden = kind === 'chart' ? 'top' : 'charts';
  const home = kind === 'chart' ? 'charts' : 'top';
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'item', label: 'Item', kind, region: forbidden, alignment: 'center', crossAlignment: { top: 'bottom', right: 'left' } },
  ] }, slots: { item: '<button class="content">Content</button>' } });
  try {
    await flushPromises();
    const content = wrapper.find('.content').element;
    expect(wrapper.find(`.overlay-${home} .content`).element).toBe(content);
    expect(wrapper.find('.overlay-item').attributes('style')).toContain(`align-self: ${kind === 'chart' ? 'auto' : 'flex-end'}`);
    const grip = wrapper.find('.overlay-grip');
    await grip.trigger('keydown', { key: 'Enter' });
    expect(wrapper.findAll('[data-drop-region]').map(region => region.attributes('data-drop-region'))).toEqual(allowedOverlayRegions({ kind }));
    const forbiddenTarget = document.createElement('div');
    forbiddenTarget.dataset.dropRegion = forbidden;
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => forbiddenTarget) });
    await grip.trigger('pointermove');
    expect(wrapper.find('.is-candidate').exists()).toBe(false);
    await grip.trigger('pointerup');
    expect(wrapper.find(`.overlay-${home} .content`).element).toBe(content);
    await grip.trigger('keydown', { key: 'Enter' });
    await grip.trigger('keydown', { key: 'ArrowDown' });
    await grip.trigger('keydown', { key: 'ArrowDown' });
    await grip.trigger('keydown', { key: 'End' });
    await grip.trigger('keydown', { key: 'Enter' });
    expect(wrapper.find(`.overlay-${kind === 'chart' ? 'charts' : 'right'} .align-end .content`).element).toBe(content);
    expect(wrapper.find('.overlay-item').attributes('style')).toContain(`align-self: ${kind === 'chart' ? 'auto' : 'flex-start'}`);
  } finally {
    wrapper.unmount();
    Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

it('keeps touch handles hidden until a hold, preserves taps and scrolling, and cancels pending holds', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'first', label: 'First', region: 'top', alignment: 'start' },
    { id: 'second', label: 'Second', region: 'bottom', alignment: 'center' },
  ] }, slots: { first: '<button class="control">Control</button>', second: '<button>Other</button>' } });
  const pointer = (type: string, clientX = 20) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, clientX, clientY: 30 });
    Object.defineProperties(event, { pointerType: { value: 'touch' }, pointerId: { value: 1 }, isPrimary: { value: true } });
    wrapper.find('.control').element.dispatchEvent(event);
    return event;
  };
  const visible = () => wrapper.findAll('.overlay-grip[data-visible="true"]');
  try {
    await flushPromises();
    expect(visible()).toHaveLength(0);
    expect(pointer('pointerdown').defaultPrevented).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    pointer('pointerup');
    const tap = new MouseEvent('click', { bubbles: true, cancelable: true });
    wrapper.find('.control').element.dispatchEvent(tap);
    expect(tap.defaultPrevented).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(visible()).toHaveLength(0);
    pointer('pointerdown');
    pointer('pointermove', 40);
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    const scroll = new Event('touchmove', { cancelable: true });
    window.dispatchEvent(scroll);
    expect(scroll.defaultPrevented).toBe(false);
    pointer('pointerdown');
    await vi.advanceTimersByTimeAsync(549);
    expect(visible()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(visible()).toHaveLength(1);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(true);
    const drag = new Event('touchmove', { cancelable: true });
    window.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
    pointer('pointerup');
    await flushPromises();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    wrapper.find('.control').element.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(visible()).toHaveLength(0);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    pointer('pointerdown');
    pointer('pointercancel');
    await vi.advanceTimersByTimeAsync(600);
    expect(visible()).toHaveLength(0);
    pointer('pointerdown');
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.emitted('padding')).toBeUndefined();
  } finally { if (wrapper.exists()) wrapper.unmount(); }
});

it('measures resized ROI, docks multiple items without remounting, cancels moves, and stacks charts', async () => {
  let changeWide: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true,
    addEventListener: (_name: string, callback: typeof changeWide) => { if (query.includes('72rem')) changeWide = callback; }, removeEventListener() {} }));
  const callbacks: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { callbacks.push(callback); }
    observe() {} disconnect() {}
  });
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const wrapper = mount(MapOverlayLayout, { props: { resizable: true, items: [
    { id: 'first', label: 'First', region: 'top', alignment: 'start' },
    { id: 'chart', label: 'Chart', region: 'charts', alignment: 'center', kind: 'chart' },
    { id: 'secondChart', label: 'Second chart', region: 'charts', alignment: 'end', kind: 'chart' },
  ] }, slots: { first: '<input value="preserved">', chart: '<div class="chart">Chart</div>', secondChart: '<div class="chart">Second</div>' } });
  const resize = async () => {
    callbacks.forEach(callback => callback());
    frames.splice(0).forEach(callback => callback(0));
    await flushPromises();
  };
  try {
    await flushPromises();
    vi.spyOn(wrapper.find('.viewer').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 60, 1400, 840));
    const roi = vi.spyOn(wrapper.find('.overlay-roi').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(610, 220, 700, 500));
    await resize();
    expect(wrapper.emitted('padding')?.at(-1)).toEqual([[160, 100, 180, 600]]);
    roi.mockReturnValue(new DOMRect(110, 160, 1100, 600));
    await resize();
    expect(wrapper.emitted('padding')?.at(-1)).toEqual([[100, 200, 140, 100]]);
    const footer = document.createElement('footer');
    footer.className = 'site-footer';
    document.body.append(footer);
    const footerBounds = vi.spyOn(footer, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 1200, 1400, 180));
    vi.spyOn(wrapper.find('.overlay-below').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 900, 1400, 350));
    try {
      vi.stubGlobal('innerHeight', 1400);
      await resize();
      expect(wrapper.attributes('style')).toContain('--map-min: 1160px');
      footerBounds.mockReturnValue(new DOMRect(0, 1200, 1400, 240.375));
      vi.stubGlobal('innerHeight', 1500);
      window.dispatchEvent(new Event('resize'));
      await resize();
      expect(wrapper.attributes('style')).toContain('--map-min: 1199.625px');
      changeWide({ matches: false });
      await flushPromises();
      await resize();
      expect(wrapper.attributes('style')).toContain('--map-min: 897.625px');
      changeWide({ matches: true });
      await flushPromises();
    } finally { footer.remove(); }
    const naturalBounds = [
      vi.spyOn(wrapper.find('.overlay-top').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1400, 100)),
      vi.spyOn(wrapper.find('.overlay-bottom').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1400, 90)),
      vi.spyOn(wrapper.find('.overlay-charts .align-center').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 300)),
      vi.spyOn(wrapper.find('.overlay-charts .align-end').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 250)),
    ];
    try {
      vi.stubGlobal('innerHeight', 500);
      Object.defineProperty(wrapper.find('[data-overlay-id="chart"]').element, 'scrollHeight', { configurable: true, value: 9999 });
      await resize();
      expect(wrapper.attributes('style')).toContain('--map-min: 756px');
      naturalBounds[2]!.mockReturnValue(new DOMRect(0, 0, 500, 150));
      await resize();
      expect(wrapper.attributes('style')).toContain('--map-min: 606px');
    } finally {
      naturalBounds.forEach(bounds => bounds.mockRestore());
      vi.stubGlobal('innerHeight', 1500);
    }
    const input = wrapper.find('input').element;
    const grip = wrapper.find('[data-overlay-id="first"] .overlay-grip');
    await grip.trigger('keydown', { key: 'Enter' });
    await grip.trigger('keydown', { key: 'ArrowDown' });
    await grip.trigger('keydown', { key: 'End' });
    await grip.trigger('keydown', { key: 'Enter' });
    expect(wrapper.find('.overlay-left .align-end input').element).toBe(input);
    await grip.trigger('keydown', { key: 'Enter' });
    await grip.trigger('keydown', { key: 'ArrowDown' });
    await grip.trigger('keydown', { key: 'Escape' });
    expect(wrapper.find('.overlay-left input').element).toBe(input);
    await wrapper.setProps({ items: [
      ...wrapper.props('items'), { id: 'later', label: 'Later control', region: 'left', alignment: 'end' },
    ] });
    await flushPromises();
    expect(wrapper.findAll('.overlay-left .align-end .overlay-item')).toHaveLength(2);
    expect(wrapper.find('.overlay-left input').element).toBe(input);
    const charts = wrapper.findAll('.chart').map(chart => chart.element);
    changeWide({ matches: false });
    await flushPromises();
    expect(wrapper.findAll('.overlay-below .chart').map(chart => chart.element)).toEqual(charts);
    changeWide({ matches: true });
    await flushPromises();
    expect(wrapper.findAll('.overlay-charts .chart').map(chart => chart.element)).toEqual(charts);
    const resizer = wrapper.find('.map-resizer');
    resizer.element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientY: 500 }));
    resizer.element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 300 }));
    await flushPromises();
    expect(wrapper.attributes('style')).toContain('--map-height: 640px');
    await resizer.trigger('pointerup');
    await resizer.trigger('keydown', { key: 'ArrowDown' });
    expect(wrapper.attributes('style')).toContain('--map-height: 872px');
  } finally { wrapper.unmount(); }
});
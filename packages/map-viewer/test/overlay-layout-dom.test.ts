import { afterEach, describe, expect, it, vi } from 'vitest';
import { flushPromises, mount } from '@vue/test-utils';
import MapOverlayLayout from '../src/viewer/MapOverlayLayout.vue';
import MapSelector from '../src/components/MapSelector.vue';
import { observeHalo } from '../../blur-halo/src/halo';
import { allowedOverlayRegions, centeredGroupSpacing, chartColumnExtension, columnExtension, dropAlignment, findOverlayInsertion, reorderOverlayIds, resolveOverlayCrossAlignment, roiPadding, samePadding, type OverlayItem, type OverlayNeighbor } from '../src/viewer/overlay-layout';

describe('overlay geometry', () => {
  it('centers side groups on the map rather than the remaining middle row', () => {
    const column = { left: 8, top: 220, width: 120, height: 500 };
    expect(centeredGroupSpacing(column, 100, undefined, undefined, 12, 400)).toEqual([130, 270]);
    expect(centeredGroupSpacing(column, 100, 60, 120, 12, 400)).toEqual([58, 138]);
    expect(centeredGroupSpacing({ ...column, top: -80 }, 100, 60, 120, 12, 100)).toEqual([58, 138]);
  });
  it('clamps side centering to keep clear of the start and end groups', () => {
    const column = { left: 8, top: 220, width: 120, height: 500 };
    expect(centeredGroupSpacing(column, 100, 200, 20, 12, 400)).toEqual([0, 156]);
    expect(centeredGroupSpacing(column, 100, 20, 200, 12, 680)).toEqual([156, 0]);
    expect(centeredGroupSpacing(column, 400, 100, 100, 12, 400)).toEqual([0, 0]);
  });
  it('extends chart columns into the top and bottom rows only where no control overlaps them horizontally', () => {
    const column = { left: 600, width: 500 };
    const middle = { top: 200, height: 500 };
    const board = { top: 70, bottom: 840 };
    const theme = { left: 8, top: 70, width: 420, height: 90 };
    const method = { left: 430, top: 730, width: 500, height: 110 };
    const attribution = { left: 1340, top: 800, width: 36, height: 36 };
    // Nothing above: up to the board's content top; Method below: stop a gap above it.
    expect(chartColumnExtension(column, middle, board, [theme], [method, attribution], 12)).toEqual([130, 18]);
    // Edges that only touch do not collide; empty (hidden) controls are ignored.
    expect(chartColumnExtension(column, middle, board, [{ ...theme, width: 592 }], [{ ...method, left: 1100 }, { left: 700, top: 720, width: 0, height: 0 }], 12)).toEqual([130, 140]);
    // An overlapping control above limits the extension; one reaching into the middle row prevents it.
    expect(chartColumnExtension(column, middle, board, [{ ...theme, width: 600 }], [{ ...method, top: 690 }], 12)).toEqual([28, 0]);
  });
  it('extends a side column by the outer groups that actually enter the top and bottom rows, keeping the other groups clear', () => {
    // A wide Layers group on top and a narrow legend at the bottom; Time overlaps only the Layers' width, the attribution only the legend's.
    const middle = { top: 124, height: 576 };
    const board = { top: 69, bottom: 842 };
    const layers = { extents: [{ left: 993, width: 384 }], height: 367, align: 'start' as const };
    const legend = { extents: [{ left: 1167, width: 210 }], height: 200, align: 'end' as const };
    const pen = { left: 1337, top: 69, width: 40, height: 40 };
    const time = { left: 260, top: 712, width: 768, height: 130 };
    const attribution = { left: 1341, top: 806, width: 36, height: 36 };
    expect(columnExtension([layers, legend], middle, board, [pen], [time, attribution], 12)).toEqual([3, 94]);
    // A short bottom group would let the Layers group itself reach into the bottom row, beside Time.
    expect(columnExtension([layers, { ...legend, height: 40 }], middle, board, [pen], [time, attribution], 12)).toEqual([3, 52]);
    // Without a bottom-aligned group, all items count (the column's width meets Time).
    expect(columnExtension([layers, { ...legend, align: 'center' }], middle, board, [pen], [time, attribution], 12)).toEqual([3, 0]);
    expect(chartColumnExtension({ left: 993, width: 384 }, middle, board, [pen], [time, attribution], 12)).toEqual([3, 0]);
  });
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
    ['top', 'flex-start'],
    ['bottom', 'flex-end'],
    ['left', 'flex-start'],
    ['right', 'flex-end'],
    ['charts', 'auto'],
    ['charts-right', 'auto'],
  ] as const)('aligns the %s region toward its map edge', (region, alignment) => {
    expect(resolveOverlayCrossAlignment(region)).toBe(alignment);
  });
  it('reserves border regions for controls and both sides of the ROI for charts', () => {
    expect(allowedOverlayRegions({})).toEqual(['top', 'left', 'right', 'bottom']);
    expect(allowedOverlayRegions({ kind: 'control' })).toEqual(['top', 'left', 'right', 'bottom']);
    expect(allowedOverlayRegions({ kind: 'chart' })).toEqual(['charts', 'charts-right', 'below']);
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
  it('expands tiny fit areas proportionally until one map dimension reaches fifty percent', () => {
    const map = { left: 10, top: -100, width: 1000, height: 800 };
    const padding = roiPadding(map, { left: 510, top: 200, width: 200, height: 80 })!;
    [240, 150, 360, 350].forEach((value, index) => expect(padding[index]).toBeCloseTo(value));
    expect(map.width - padding[1]! - padding[3]!).toBeCloseTo(500);
    expect(map.height - padding[0]! - padding[2]!).toBeCloseTo(200);
    const tallPadding = roiPadding(map, { left: 460, top: 220, width: 100, height: 160 })!;
    [200, 375, 200, 375].forEach((value, index) => expect(tallPadding[index]).toBeCloseTo(value));
  });
  it('keeps narrow-only and short-only fit areas unchanged, including the threshold', () => {
    const map = { left: 0, top: 0, width: 1000, height: 800 };
    expect(roiPadding(map, { left: 450, top: 200, width: 100, height: 400 })).toEqual([200, 450, 200, 450]);
    expect(roiPadding(map, { left: 200, top: 350, width: 600, height: 100 })).toEqual([350, 200, 350, 200]);
    expect(roiPadding(map, { left: 250, top: 350, width: 500, height: 100 })).toEqual([350, 250, 350, 250]);
  });
  it('keeps enlarged fit areas inside the map at every corner', () => {
    const map = { left: 0, top: 0, width: 1000, height: 800 };
    for (const left of [0, 900]) for (const top of [0, 720]) {
      const padding = roiPadding(map, { left, top, width: 100, height: 80 })!;
      expect(padding.every(value => value >= 0)).toBe(true);
      expect(map.width - padding[1]! - padding[3]!).toBeCloseTo(500);
      expect(map.height - padding[0]! - padding[2]!).toBeCloseTo(400);
    }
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

it('re-observes layout elements after content mutations only when the observed set changes', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const observed: Element[] = [];
  vi.stubGlobal('ResizeObserver', class {
    observe(element: Element) { observed.push(element); }
    disconnect() {}
  });
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', () => {});
  const wrapper = mount(MapOverlayLayout, { props: { items: [{ id: 'chart', label: 'Chart', kind: 'chart', region: 'charts-right', alignment: 'center' }] },
    slots: { chart: '<div class="chart-content"><span>12 samples</span></div>' } });
  try {
    await flushPromises();
    const initial = observed.length;
    const scheduled = frames.length;
    expect(initial).toBeGreaterThan(0);
    // A streaming chart replaces its own content: no re-observation and no extra measurement.
    const content = wrapper.get('.chart-content').element;
    content.replaceChildren(Object.assign(document.createElement('span'), { textContent: '13 samples' }));
    await flushPromises();
    expect(observed.length).toBe(initial);
    expect(frames.length).toBe(scheduled);
    // A new layout element is observed.
    const panel = Object.assign(document.createElement('div'), { className: 'map-floating-panel' });
    content.append(panel);
    await flushPromises();
    expect(observed.length).toBeGreaterThan(initial);
    expect(observed.slice(initial)).toContain(panel);
  } finally { wrapper.unmount(); }
});

it('shows chart scrollbars only for meaningful overflow and removes them when charts fit again', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  let notifyResize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });
  const wrapper = mount(MapOverlayLayout, { props: { items: [{ id: 'chart', label: 'Chart', kind: 'chart', region: 'charts-right', alignment: 'center' }] } });
  try {
    await flushPromises();
    const group = wrapper.get<HTMLElement>('.overlay-charts-right > .align-center').element;
    vi.spyOn(group, 'clientHeight', 'get').mockReturnValue(300);
    const scrollHeight = vi.spyOn(group, 'scrollHeight', 'get');
    for (const [height, scrollbar] of [[300, 'none'], [301, 'none'], [500, 'thin'], [300, 'none']] as const) {
      scrollHeight.mockReturnValue(height);
      notifyResize();
      expect(group.style.getPropertyValue('--chart-scrollbar')).toBe(scrollbar);
    }
  } finally { wrapper.unmount(); }
});

it('releases stale centering space before measuring a growing or shrinking chart group', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  let notifyResize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });
  const wrapper = mount(MapOverlayLayout, { props: { items: [{ id: 'chart', label: 'Chart', kind: 'chart', region: 'charts', alignment: 'center' }] } });
  try {
    await flushPromises();
    const column = wrapper.get<HTMLElement>('.overlay-charts').element;
    const group = wrapper.get<HTMLElement>('.overlay-charts > .align-center').element;
    vi.spyOn(wrapper.get('.viewer-workspace').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 1400, 600));
    vi.spyOn(column, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 600));
    let contentHeight = 400;
    const availableHeight = () => 600 - (parseFloat(column.style.getPropertyValue('--center-leading')) || 0) - (parseFloat(column.style.getPropertyValue('--center-trailing')) || 0);
    vi.spyOn(group, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 500, Math.min(contentHeight, availableHeight())));
    vi.spyOn(group, 'clientHeight', 'get').mockImplementation(() => Math.min(contentHeight, availableHeight()));
    vi.spyOn(group, 'scrollHeight', 'get').mockImplementation(() => contentHeight);
    column.style.setProperty('--center-leading', '200px');
    column.style.setProperty('--center-trailing', '200px');
    notifyResize();
    expect(column.style.getPropertyValue('--center-leading')).toBe('100px');
    expect(column.style.getPropertyValue('--center-trailing')).toBe('100px');
    expect(group.style.getPropertyValue('--chart-scrollbar')).toBe('none');
    contentHeight = 100;
    notifyResize();
    expect(column.style.getPropertyValue('--center-leading')).toBe('250px');
    contentHeight = 800;
    notifyResize();
    expect(column.style.getPropertyValue('--center-leading')).toBe('0px');
    expect(group.style.getPropertyValue('--chart-scrollbar')).toBe('thin');
  } finally { wrapper.unmount(); }
});

it('retains chart layout order when incoming items reorder and appends new charts', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const items: OverlayItem[] = ['first', 'second', 'third'].map(id => ({ id, label: id, kind: 'chart', region: 'charts-right', alignment: 'center' }));
  const wrapper = mount(MapOverlayLayout, { props: { items: items.slice(0, 2) } });
  try {
    await flushPromises();
    await wrapper.setProps({ items: [items[1]!, items[0]!, items[2]!] });
    expect(items.map(item => (wrapper.get(`[data-overlay-id="${item.id}"]`).element as HTMLElement).style.order)).toEqual(['0', '1', '2']);
  } finally { wrapper.unmount(); }
});

it.each([
  ['charts', 'start'], ['charts', 'center'], ['charts', 'end'],
  ['charts-right', 'start'], ['charts-right', 'center'], ['charts-right', 'end'],
] as const)('keeps %s/%s chart stacks from growing the map and on the map, scrolling, when the window is short', async (region, alignment) => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  let notifyResize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('innerHeight', 800);
  const items: OverlayItem[] = ['first', 'second', 'third'].map(id => ({ id, label: id, kind: 'chart', region, alignment }));
  const wrapper = mount(MapOverlayLayout, { props: { items }, slots: { first: '<div>First</div>', second: '<div>Second</div>', third: '<div>Third</div>' } });
  try {
    await flushPromises();
    vi.spyOn(wrapper.get('.viewer-workspace').element, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 100, 1400, window.innerHeight - 100));
    const first = wrapper.get('[data-overlay-id="first"]').element;
    for (const item of wrapper.findAll('.overlay-item')) vi.spyOn(item.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 260));
    vi.spyOn(wrapper.get(`.overlay-${region} > .align-${alignment}`).element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 900));
    notifyResize();
    await flushPromises();
    expect(wrapper.classes()).toContain('chart-overlay');
    expect(parseFloat((wrapper.element as HTMLElement).style.getPropertyValue('--map-min'))).toBeLessThanOrEqual(700);
    expect((wrapper.get(`.overlay-${region} > .align-${alignment}`).element as HTMLElement).style.getPropertyValue('--chart-group-min')).toBe('308px');
    vi.stubGlobal('innerHeight', 400);
    notifyResize();
    await flushPromises();
    // Short windows no longer move charts below the map; the lane shrinks and scrolls instead.
    expect(wrapper.classes()).toContain('chart-overlay');
    expect(wrapper.get(`.overlay-${region} [data-overlay-id="first"]`).element).toBe(first);
    expect(parseFloat((wrapper.get(`.overlay-${region} > .align-${alignment}`).element as HTMLElement).style.getPropertyValue('--chart-group-min'))).toBeLessThan(308);
    vi.stubGlobal('innerHeight', 800);
    await wrapper.setProps({ items: items.slice(0, 1) });
    notifyResize();
    await flushPromises();
    expect(wrapper.get(`.overlay-${region} [data-overlay-id="first"]`).element).toBe(first);
    expect((wrapper.get(`.overlay-${region} > .align-${alignment}`).element as HTMLElement).style.getPropertyValue('--chart-group-min')).toBe('260px');
    await wrapper.setProps({ items });
    vi.stubGlobal('innerHeight', 600);
    notifyResize();
    await flushPromises();
    expect(wrapper.get(`.overlay-${region} [data-overlay-id="first"]`).element).toBe(first);
  } finally { wrapper.unmount(); }
});

let dragPointerSeq = 100;
async function dockItemByDrag(
  wrapper: ReturnType<typeof mount>,
  id: string,
  dropSelector: string,
  alignment: 'start' | 'center' | 'end' = 'center',
  cancel: false | 'pointer' | 'escape' = false,
) {
  const pid = ++dragPointerSeq;
  const hitDesc = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  const offset = alignment === 'start' ? 10 : alignment === 'end' ? 90 : 50;
  const x = 900 + offset;
  const y = 900 + offset;
  const ptr = (type: string, cx: number, cy: number) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: cx, clientY: cy });
    Object.defineProperties(ev, { pointerType: { value: 'mouse' }, pointerId: { value: pid }, isPrimary: { value: true } });
    return ev;
  };
  try {
    const itemEl = wrapper.get(`[data-overlay-id="${id}"]`).element;
    itemEl.dispatchEvent(ptr('pointerdown', 900, 900));
    window.dispatchEvent(ptr('pointermove', 908, 908));
    await flushPromises();
    const targetEl = wrapper.find(dropSelector).exists() ? wrapper.get(dropSelector).element : null;
    if (targetEl) vi.spyOn(targetEl, 'getBoundingClientRect').mockReturnValue(new DOMRect(900, 900, 100, 100));
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => targetEl });
    window.dispatchEvent(ptr('pointermove', x, y));
    await flushPromises();
    if (cancel === 'escape') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    window.dispatchEvent(ptr(cancel === 'pointer' ? 'pointercancel' : 'pointerup', x, y));
    await flushPromises();
  } finally {
    if (hitDesc) Object.defineProperty(document, 'elementFromPoint', hitDesc);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
}

it.each(['charts', 'charts-right'] as const)('shares height across %s groups without forcing split charts below the map', async region => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  let notifyResize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('innerHeight', 800);
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'first', label: 'First', kind: 'chart', region, alignment: 'center' },
    { id: 'second', label: 'Second', kind: 'chart', region, alignment: 'center' },
  ] } });
  try {
    await flushPromises();
    vi.spyOn(wrapper.get('.viewer-workspace').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 100, 1400, 700));
    for (const item of wrapper.findAll('.overlay-item')) vi.spyOn(item.element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 500, 400));
    notifyResize();
    await flushPromises();
    await dockItemByDrag(wrapper, 'second', `[data-drop-region="${region}"]`, 'end');
    notifyResize();
    await flushPromises();
    expect(wrapper.classes()).toContain('chart-overlay');
    expect(wrapper.findAll(`.overlay-${region} .overlay-item`)).toHaveLength(2);
    const minima = ['center', 'end'].map(alignment => parseFloat(wrapper.get<HTMLElement>(`.overlay-${region} > .align-${alignment}`).element.style.getPropertyValue('--chart-group-min')));
    expect(minima).toEqual([342, 342]);
    vi.stubGlobal('innerHeight', 500);
    notifyResize();
    await flushPromises();
    expect(wrapper.classes()).toContain('chart-overlay');
    expect(wrapper.findAll('.overlay-below .overlay-item')).toHaveLength(0);
    vi.stubGlobal('innerHeight', 800);
    notifyResize();
    await flushPromises();
    expect(wrapper.findAll(`.overlay-${region} .overlay-item`)).toHaveLength(2);
  } finally { wrapper.unmount(); }
});

it('retains the source value and floating state when opening and closing a floating selector', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapSelector, { props: { label: 'Source', value: 'Long source title', floating: true }, slots: { default: '<section class="map-floating-panel">Details</section>' } });
  try {
    await wrapper.find('button').trigger('click');
    expect(wrapper.classes()).toContain('has-floating-content');
    expect(wrapper.find('.selector-value').text()).toBe('Long source title');
    expect(wrapper.find('button').attributes('aria-expanded')).toBe('true');
    await wrapper.trigger('keydown', { key: 'Escape' });
    expect(wrapper.classes()).not.toContain('has-floating-content');
    expect(wrapper.find('.selector-value').text()).toBe('Long source title');
  } finally { wrapper.unmount(); }
});

it.each(['top', 'bottom'] as const)('caps floating panels to the visible space at the %s dock without changing map padding', async region => {
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  let notifyResize = () => {};
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { notifyResize = callback; }
    observe() {}
    disconnect() {}
  });
  vi.stubGlobal('innerHeight', 800);
  vi.spyOn(document.documentElement, 'clientWidth', 'get').mockReturnValue(800);
  const wrapper = mount(MapOverlayLayout, {
    props: { items: [{ id: 'source', label: 'Source', region, alignment: 'start' }] },
    slots: { source: '<div class="has-floating-content"><section class="map-floating-panel">Details</section></div>' },
  });
  try {
    await flushPromises();
    const panel = wrapper.find<HTMLElement>('.map-floating-panel');
    let panelHeight = 100;
    let panelLeft = 8;
    vi.spyOn(panel.element, 'getBoundingClientRect').mockImplementation(() => new DOMRect(panelLeft + (parseFloat(panel.element.style.getPropertyValue('--map-floating-shift')) || 0), region === 'top' ? 200 : 700 - panelHeight, 300, panelHeight));
    notifyResize();
    expect(panel.element.style.getPropertyValue('--map-floating-max-height')).toBe(region === 'top' ? '592px' : '692px');
    const paddingEvents = wrapper.emitted('padding')?.length ?? 0;
    panelHeight = 2000;
    notifyResize();
    expect(panel.element.style.getPropertyValue('--map-floating-max-height')).toBe(region === 'top' ? '592px' : '692px');
    expect(wrapper.emitted('padding')?.length ?? 0).toBe(paddingEvents);
    vi.stubGlobal('innerHeight', 600);
    notifyResize();
    expect(panel.element.style.getPropertyValue('--map-floating-max-height')).toBe(region === 'top' ? '392px' : '584px');
    panelLeft = 700;
    notifyResize();
    expect(panel.element.style.getPropertyValue('--map-floating-shift')).toBe('-208px');
    notifyResize();
    expect(panel.element.style.getPropertyValue('--map-floating-shift')).toBe('-208px');
    panelLeft = 8;
    notifyResize();
    expect(panel.element.style.getPropertyValue('--map-floating-shift')).toBe('0px');
  } finally { wrapper.unmount(); }
});

it('refreshes the halo after docking and observes its new ancestors until cleanup', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const root = document.createElement('div');
  const left = document.createElement('div');
  const right = document.createElement('div');
  const source = document.createElement('div');
  const halo = document.createElement('span');
  halo.setAttribute('data-blur-halo', 'host');
  source.append(halo);
  left.append(source);
  root.append(left, right);
  document.body.append(root);
  const refresh = vi.fn();
  const stop = observeHalo(source, source, refresh);
  try {
    right.append(source);
    await flushPromises();
    expect(refresh).toHaveBeenCalledOnce();
    refresh.mockClear();
    right.className = 'align-start';
    await flushPromises();
    expect(refresh).toHaveBeenCalledOnce();
    refresh.mockClear();
    halo.textContent = 'mask update';
    await flushPromises();
    expect(refresh).not.toHaveBeenCalled();
    stop();
    left.append(source);
    await flushPromises();
    expect(refresh).not.toHaveBeenCalled();
  } finally {
    stop();
    root.remove();
  }
});

it.each(['left', 'right', 'charts', 'charts-right'] as const)('measures map-centered spacing for the %s column', async region => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  const callbacks: Array<() => void> = [];
  vi.stubGlobal('ResizeObserver', class {
    constructor(callback: () => void) { callbacks.push(callback); }
    observe() {} disconnect() {}
  });
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.push(callback); return frames.length; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'centered', label: 'Centered', region, alignment: 'center', kind: region.startsWith('charts') ? 'chart' : 'control' },
  ] }, slots: { centered: '<div>Centered content</div>' } });
  try {
    await flushPromises();
    const column = wrapper.get(`.overlay-${region}`).element as HTMLElement;
    const map = vi.spyOn(wrapper.get('.viewer').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 60, 1400, 840));
    const bounds = vi.spyOn(column, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 220, 200, 500));
    vi.spyOn(wrapper.get(`.overlay-${region} > .align-center`).element, 'getBoundingClientRect').mockReturnValue(new DOMRect(8, 420, 200, 100));
    callbacks.forEach(callback => callback());
    frames.splice(0).forEach(callback => callback(0));
    await flushPromises();
    expect(column.style.getPropertyValue('--center-leading')).toBe('210px');
    expect(column.style.getPropertyValue('--center-trailing')).toBe('190px');
    map.mockReturnValue(new DOMRect(0, 60, 1400, 1000));
    bounds.mockReturnValue(new DOMRect(8, 220, 200, 660));
    callbacks.forEach(callback => callback());
    frames.splice(0).forEach(callback => callback(0));
    await flushPromises();
    expect(column.style.getPropertyValue('--center-leading')).toBe('290px');
    expect(column.style.getPropertyValue('--center-trailing')).toBe('270px');
  } finally { wrapper.unmount(); }
});

it.each([
  { kind: 'control', region: 'bottom', wide: true },
  { kind: 'control', region: 'right', wide: true },
  { kind: 'chart', region: 'charts', wide: true },
  { kind: 'chart', region: 'charts-right', wide: true },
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
    const pid = ++dragPointerSeq;
    const ptr = (type: string, x: number, y: number) => {
      const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
      Object.defineProperties(ev, { pointerType: { value: 'mouse' }, pointerId: { value: pid }, isPrimary: { value: true } });
      return ev;
    };
    const itemEl = wrapper.find(`[data-overlay-id="${id}"]`).element;
    itemEl.dispatchEvent(ptr('pointerdown', 0, 0));
    window.dispatchEvent(ptr('pointermove', horizontal ? (after ? 195 : 105) : 140, horizontal ? 220 : (after ? 235 : 205)));
    await flushPromises();
    expect(document.documentElement.classList.contains('observatory-grabbing')).toBe(true);
    expect(wrapper.find('.overlay-insertion-marker').exists()).toBe(true);
    if (cancel === 'escape') await wrapper.find('input').trigger('keydown', { key: 'Escape' });
    window.dispatchEvent(ptr(cancel === 'pointer' ? 'pointercancel' : 'pointerup', 140, 220));
    await flushPromises();
    expect(document.documentElement.classList.contains('observatory-grabbing')).toBe(false);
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

it.each(['pointerup', 'pointercancel'] as const)('maintains closed-hand grabbing cursor while dragging and clears it on %s', async endEvent => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapOverlayLayout, { attachTo: document.body, props: { items: [
    { id: 'time', label: 'Time', region: 'bottom', alignment: 'center' },
  ] }, slots: { time: '<button>Time</button>' } });
  const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  const ptr = (type: string, x: number, y: number) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(ev, { pointerType: { value: 'mouse' }, pointerId: { value: 42 }, isPrimary: { value: true } });
    return ev;
  };
  try {
    await flushPromises();
    expect(wrapper.find('.overlay-grip').exists()).toBe(false);
    wrapper.get('[data-overlay-id="time"] button').element.dispatchEvent(ptr('pointerdown', 10, 10));
    window.dispatchEvent(ptr('pointermove', 20, 20));
    await flushPromises();
    expect(wrapper.classes()).toContain('is-moving');
    expect(document.documentElement.classList.contains('observatory-grabbing')).toBe(true);
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => wrapper.find('[data-drop-region="right"]').element });
    window.dispatchEvent(ptr('pointermove', 30, 30));
    window.dispatchEvent(ptr(endEvent, 30, 30));
    await flushPromises();
    expect(wrapper.find(`.overlay-${endEvent === 'pointerup' ? 'right' : 'bottom'} [data-overlay-id="time"]`).exists()).toBe(true);
    expect(document.documentElement.classList.contains('observatory-grabbing')).toBe(false);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
  } finally {
    wrapper.unmount();
    if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

it.each(['control', 'chart'] as const)('rejects forbidden %s destinations during drag', async kind => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const forbidden = kind === 'chart' ? 'top' : 'charts';
  const home = kind === 'chart' ? 'charts' : 'top';
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'item', label: 'Item', kind, region: forbidden, alignment: 'center' },
  ] }, slots: { item: '<button class="content">Content</button>' } });
  const ptr = (type: string, x: number, y: number, id = 50) => {
    const ev = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(ev, { pointerType: { value: 'mouse' }, pointerId: { value: id }, isPrimary: { value: true } });
    return ev;
  };
  try {
    await flushPromises();
    const content = wrapper.find('.content').element;
    expect(wrapper.find(`.overlay-${home} .content`).element).toBe(content);
    expect(wrapper.find('.overlay-item').attributes('style')).toContain(`align-self: ${kind === 'chart' ? 'auto' : 'flex-start'}`);
    content.dispatchEvent(ptr('pointerdown', 0, 0, 50));
    window.dispatchEvent(ptr('pointermove', 10, 10, 50));
    await flushPromises();
    expect([...new Set(wrapper.findAll('[data-drop-region]').map(region => region.attributes('data-drop-region')))]).toEqual(allowedOverlayRegions({ kind }));
    const forbiddenTarget = document.createElement('div');
    forbiddenTarget.dataset.dropRegion = forbidden;
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: vi.fn(() => forbiddenTarget) });
    window.dispatchEvent(ptr('pointermove', 20, 20, 50));
    await flushPromises();
    expect(wrapper.find('.is-candidate').exists()).toBe(false);
    window.dispatchEvent(ptr('pointerup', 20, 20, 50));
    await flushPromises();
    expect(wrapper.find(`.overlay-${home} .content`).element).toBe(content);
    await dockItemByDrag(wrapper, 'item', kind === 'chart' ? '.overlay-below-drop' : '[data-drop-region="right"]', 'end');
    expect(wrapper.find(kind === 'chart' ? '.overlay-below .content' : '.overlay-right .align-end .content').element).toBe(content);
    expect(wrapper.find('.overlay-item').attributes('style')).toContain(`align-self: ${kind === 'chart' ? 'auto' : 'flex-end'}`);
  } finally {
    wrapper.unmount();
    Reflect.deleteProperty(document, 'elementFromPoint');
  }
});

it('moves charts to either side of the ROI without remounting through responsive stacking', async () => {
  let updateWide: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true,
    addEventListener: (_name: string, callback: typeof updateWide) => { if (query.includes('1070px')) updateWide = callback; }, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'first', label: 'First', region: 'charts', alignment: 'center', kind: 'chart' },
    { id: 'second', label: 'Second', region: 'charts-right', alignment: 'center', kind: 'chart' },
  ] }, slots: { first: '<input value="first">', second: '<input value="second">' } });
  try {
    await flushPromises();
    const inputs = wrapper.findAll('input').map(input => input.element);
    const roi = wrapper.find('.overlay-roi').element;
    expect(wrapper.find('.overlay-charts').element.compareDocumentPosition(roi) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(roi.compareDocumentPosition(wrapper.find('.overlay-charts-right').element) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(wrapper.find('.overlay-charts .align-center input').element).toBe(inputs[0]);
    expect(wrapper.find('.overlay-charts-right .align-center input').element).toBe(inputs[1]);
    await dockItemByDrag(wrapper, 'first', '[data-drop-region="charts-right"]', 'center');
    expect(new Set(wrapper.findAll('.overlay-charts-right .align-center input').map(input => input.element))).toEqual(new Set(inputs));
    await dockItemByDrag(wrapper, 'first', '[data-drop-region="charts"]', 'center');
    expect(wrapper.find('.overlay-charts .align-center input').element).toBe(inputs[0]);
    updateWide({ matches: false });
    await flushPromises();
    expect(new Set(wrapper.findAll('.overlay-below input').map(input => input.element))).toEqual(new Set(inputs));
    updateWide({ matches: true });
    await flushPromises();
    expect(wrapper.find('.overlay-charts-right input').element).toBe(inputs[1]);
    expect(wrapper.find('.overlay-charts input').element).toBe(inputs[0]);
  } finally {
    wrapper.unmount();
  }
});

it('docks charts below the map explicitly and restores overlays without losing chart state', async () => {
  let updateWide: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true,
    addEventListener: (_name: string, callback: typeof updateWide) => { if (query.includes('1070px')) updateWide = callback; }, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const wrapper = mount(MapOverlayLayout, { props: { items: [
    { id: 'chart', label: 'Chart', kind: 'chart', region: 'charts', alignment: 'center', maxWidth: '64rem' },
    { id: 'other', label: 'Other', kind: 'chart', region: 'charts-right', alignment: 'center' },
  ] }, slots: { chart: '<input value="retained">', other: '<button>Other chart</button>' } });
  try {
    await flushPromises();
    const input = wrapper.get('input').element;
    await dockItemByDrag(wrapper, 'chart', '.overlay-below-drop');
    expect(wrapper.get('.overlay-below.has-content input').element).toBe(input);
    expect(wrapper.find('.map-fade').exists()).toBe(true);
    expect(wrapper.find('.overlay-charts-right button').exists()).toBe(true);
    for (const matches of [false, true]) {
      updateWide({ matches });
      await flushPromises();
      expect(wrapper.get('.overlay-below input').element).toBe(input);
    }
    await dockItemByDrag(wrapper, 'chart', '[data-drop-region="charts"]', 'center', 'escape');
    expect(wrapper.get('.overlay-below input').element).toBe(input);
    await dockItemByDrag(wrapper, 'chart', '[data-drop-region="charts-right"]');
    expect(wrapper.get('.overlay-charts-right input').element).toBe(input);
    expect(wrapper.find('.overlay-below.has-content').exists()).toBe(false);
    expect(wrapper.find('.map-fade').exists()).toBe(false);
    await dockItemByDrag(wrapper, 'chart', '.overlay-below-drop');
    expect(wrapper.get('.overlay-below input').element).toBe(input);
    await dockItemByDrag(wrapper, 'chart', '[data-drop-region="charts"]');
    expect(wrapper.get('.overlay-charts input').element).toBe(input);
  } finally {
    wrapper.unmount();
  }
});

it('propagates control minimum widths to row groups through docking and configuration updates', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const items: OverlayItem[] = [
    { id: 'first', label: 'First', region: 'top', alignment: 'start', minWidth: '20rem' },
    { id: 'second', label: 'Second', region: 'top', alignment: 'start', minWidth: '24rem' },
  ];
  const wrapper = mount(MapOverlayLayout, { props: { items }, slots: { first: '<input value="retained">', second: '<button>Second</button>' } });
  const groupMinimum = (selector: string) => (wrapper.get(selector).element as HTMLElement).style.minWidth;
  try {
    await flushPromises();
    const input = wrapper.get('input').element;
    expect(groupMinimum('.overlay-top > .align-start')).toBe('min(100%, 24rem)');
    expect(groupMinimum('[data-overlay-id="first"]')).toBe('min(100%, 20rem)');
    await dockItemByDrag(wrapper, 'first', '[data-drop-region="bottom"]', 'start');
    expect(groupMinimum('.overlay-top > .align-start')).toBe('min(100%, 24rem)');
    expect(groupMinimum('.overlay-bottom > .align-start')).toBe('min(100%, 20rem)');
    expect(wrapper.get('.overlay-bottom input').element).toBe(input);
    await wrapper.setProps({ items: items.map(item => item.id === 'first' ? { ...item, minWidth: '28rem' } : item) });
    expect(groupMinimum('.overlay-bottom > .align-start')).toBe('min(100%, 28rem)');
    await wrapper.setProps({ items: items.map(item => ({ ...item, minWidth: undefined })) });
    expect(groupMinimum('.overlay-top > .align-start')).toBe('');
    expect(groupMinimum('.overlay-bottom > .align-start')).toBe('');
    expect(groupMinimum('[data-overlay-id="first"]')).toBe('');
    expect(wrapper.get('input').element).toBe(input);
  } finally { wrapper.unmount(); }
});

it('applies control-owned maximum sizes to flex items and updates them without remounting', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const items: OverlayItem[] = [
    { id: 'bounded', label: 'Bounded', region: 'bottom', alignment: 'center', grow: true, maxWidth: '48rem', maxHeight: '20rem' },
    { id: 'natural', label: 'Natural', region: 'top', alignment: 'start' },
  ];
  const wrapper = mount(MapOverlayLayout, { props: { items }, slots: { bounded: '<input value="retained">', natural: '<button>Natural</button>' } });
  try {
    await flushPromises();
    const element = wrapper.get('[data-overlay-id="bounded"]').element as HTMLElement;
    const input = element.querySelector('input');
    expect(element.style.maxWidth).toBe('min(100%, 48rem)');
    expect(element.style.maxHeight).toBe('20rem');
    expect((wrapper.get('[data-overlay-id="natural"]').element as HTMLElement).style.maxWidth).toBe('');
    await dockItemByDrag(wrapper, 'bounded', '[data-drop-region="top"]', 'end');
    expect(wrapper.get('.overlay-top > .align-end input').element).toBe(input);
    expect(element.style.maxWidth).toBe('min(100%, 48rem)');
    await wrapper.setProps({ items: items.map(item => item.id === 'bounded' ? { ...item, maxWidth: '32rem', maxHeight: '12rem' } : item) });
    expect(element.style.maxWidth).toBe('min(100%, 32rem)');
    expect(element.style.maxHeight).toBe('12rem');
    await wrapper.setProps({ items: items.map(item => ({ ...item, maxWidth: undefined, maxHeight: undefined })) });
    expect(element.style.maxWidth).toBe('');
    expect(element.style.maxHeight).toBe('');
    expect(element.querySelector('input')).toBe(input);
  } finally { wrapper.unmount(); }
});

it('retains independently configured chart widths when moving below the map', async () => {
  let changeWide: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true,
    addEventListener: (_name: string, callback: typeof changeWide) => { if (query.includes('1070px')) changeWide = callback; }, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const items: OverlayItem[] = [
    { id: 'compact', label: 'Compact', kind: 'chart', region: 'charts', alignment: 'center', maxWidth: '32rem' },
    { id: 'wide', label: 'Wide', kind: 'chart', region: 'charts-right', alignment: 'center', maxWidth: '80rem' },
    { id: 'fluid', label: 'Fluid', kind: 'chart', region: 'charts', alignment: 'end' },
  ];
  const wrapper = mount(MapOverlayLayout, { props: { items }, slots: Object.fromEntries(items.map(item => [item.id, `<input value="${item.id}">`])) });
  try {
    await flushPromises();
    const inputs = items.map(item => wrapper.get(`[data-overlay-id="${item.id}"] input`).element);
    for (const matches of [false, true]) {
      changeWide({ matches });
      await flushPromises();
      for (const [index, item] of items.entries()) {
        const element = wrapper.get(`[data-overlay-id="${item.id}"]`).element as HTMLElement;
        expect(element.style.maxWidth).toBe(item.maxWidth ? `min(100%, ${item.maxWidth})` : '');
        expect(element.querySelector('input')).toBe(inputs[index]);
        expect(element.closest(matches ? `[data-region="${item.region}"]` : '.overlay-below')).not.toBeNull();
      }
    }
  } finally { wrapper.unmount(); }
});

it('starts touch drag after a hold without rendering drag handles, preserves taps and scrolling, and cancels pending holds', async () => {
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
  try {
    await flushPromises();
    expect(wrapper.find('.overlay-grip').exists()).toBe(false);
    expect(pointer('pointerdown').defaultPrevented).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    pointer('pointerup');
    const tap = new MouseEvent('click', { bubbles: true, cancelable: true });
    wrapper.find('.control').element.dispatchEvent(tap);
    expect(tap.defaultPrevented).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    pointer('pointerdown');
    pointer('pointermove', 40);
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    const scroll = new Event('touchmove', { cancelable: true });
    window.dispatchEvent(scroll);
    expect(scroll.defaultPrevented).toBe(false);
    pointer('pointerdown');
    await vi.advanceTimersByTimeAsync(549);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(true);
    const drag = new Event('touchmove', { cancelable: true });
    window.dispatchEvent(drag);
    expect(drag.defaultPrevented).toBe(true);
    pointer('pointerup');
    await flushPromises();
    const click = new MouseEvent('click', { bubbles: true, cancelable: true });
    wrapper.find('.control').element.dispatchEvent(click);
    expect(click.defaultPrevented).toBe(true);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    pointer('pointerdown');
    pointer('pointercancel');
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    pointer('pointerdown');
    wrapper.unmount();
    await vi.advanceTimersByTimeAsync(600);
    expect(wrapper.emitted('padding')).toBeUndefined();
  } finally { if (wrapper.exists()) wrapper.unmount(); }
});

it('measures resized ROI, docks multiple items without remounting, cancels moves, and stacks charts', async () => {
  let changeWide: (event: { matches: boolean }) => void = () => {};
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true,
    addEventListener: (_name: string, callback: typeof changeWide) => { if (query.includes('1070px')) changeWide = callback; }, removeEventListener() {} }));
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
    roi.mockReturnValue(new DOMRect(610, 220, 140, 84));
    await resize();
    const guardedPadding = wrapper.emitted('padding')?.at(-1)?.[0] as number[];
    [0, 380, 420, 320].forEach((value, index) => expect(guardedPadding[index]).toBeCloseTo(value));
    roi.mockReturnValue(new DOMRect(110, 160, 1100, 600));
    await resize();
    expect(wrapper.emitted('padding')?.at(-1)).toEqual([[100, 200, 140, 100]]);
    vi.spyOn(wrapper.find('.overlay-below').element, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 900, 1400, 350));
    vi.stubGlobal('innerHeight', 1400);
    await resize();
    expect(wrapper.attributes('style')).toContain('--map-min: 1308px');
    vi.stubGlobal('innerHeight', 1500.375);
    window.dispatchEvent(new Event('resize'));
    await resize();
    expect(wrapper.attributes('style')).toContain('--map-min: 1408.375px');
    changeWide({ matches: false });
    await flushPromises();
    await resize();
    expect(wrapper.attributes('style')).toContain('--map-min: 1408.375px');
    changeWide({ matches: true });
    await flushPromises();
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
      expect(wrapper.attributes('style')).toContain('--map-min: 408px');
      naturalBounds[2]!.mockReturnValue(new DOMRect(0, 0, 500, 150));
      await resize();
      expect(wrapper.attributes('style')).toContain('--map-min: 408px');
    } finally {
      naturalBounds.forEach(bounds => bounds.mockRestore());
      vi.stubGlobal('innerHeight', 1500);
    }
    const input = wrapper.find('input').element;
    await dockItemByDrag(wrapper, 'first', '[data-drop-region="left"]', 'end');
    expect(wrapper.find('.overlay-left .align-end input').element).toBe(input);
    await dockItemByDrag(wrapper, 'first', '[data-drop-region="right"]', 'start', 'escape');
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

it('drags controls from their titles without drag handles, preserves title clicks, and resets layout to defaults', async () => {
  vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const toggled = vi.fn();
  const wrapper = mount(MapOverlayLayout, {
    attachTo: document.body,
    props: {
      resizable: true,
      items: [
        { id: 'selector', label: 'Layers', region: 'right', alignment: 'start' },
        { id: 'plain', label: 'Attribution', region: 'bottom', alignment: 'end' },
        { id: 'chart', label: 'Flux', region: 'charts', alignment: 'center', kind: 'chart' },
      ],
    },
    slots: {
      selector: { components: { MapSelector }, template: '<MapSelector label="Layers" value="2"><div>Body</div></MapSelector>' },
      plain: { setup: () => ({ toggled }), template: '<button class="plain-btn" type="button" @click="toggled">i</button>' },
      chart: '<div><button class="chart-hdr" data-overlay-drag-handle type="button">Flux</button><div class="chart-body">Plot</div></div>',
    },
  });
  const hitTest = Object.getOwnPropertyDescriptor(document, 'elementFromPoint');
  const mouse = (type: string, x: number, y: number, id = 1) => {
    const event = new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, clientX: x, clientY: y });
    Object.defineProperties(event, { pointerType: { value: 'mouse' }, pointerId: { value: id }, isPrimary: { value: true } });
    return event;
  };
  try {
    await flushPromises();
    const toggle = wrapper.get('.selector-toggle');
    expect(toggle.classes()).toContain('is-draggable');
    expect(wrapper.find('.overlay-grip, .title-grip, .legend-grip').exists()).toBe(false);
    toggle.element.dispatchEvent(mouse('pointerenter', 20, 20));
    await flushPromises();
    expect(wrapper.find('.overlay-grip, .title-grip, .legend-grip').exists()).toBe(false);

    // A short click (< 4px travel) on the title still toggles MapSelector rather than starting a move.
    toggle.element.dispatchEvent(mouse('pointerdown', 20, 20, 2));
    window.dispatchEvent(mouse('pointerup', 21, 21, 2));
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');

    // Dragging (>= 4px travel) from the title moves the control and suppresses the button click.
    toggle.element.dispatchEvent(mouse('pointerdown', 20, 20, 3));
    window.dispatchEvent(mouse('pointermove', 30, 30, 3));
    await flushPromises();
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => wrapper.element.querySelector('[data-drop-region="left"]') });
    window.dispatchEvent(mouse('pointermove', 40, 40, 3));
    window.dispatchEvent(mouse('pointerup', 40, 40, 3));
    await flushPromises();
    await toggle.trigger('click');
    expect(toggle.attributes('aria-expanded')).toBe('true');
    expect(wrapper.find('.overlay-left [data-overlay-id="selector"]').exists()).toBe(true);

    // Dragging from a control's body (outside its title) does not move the control.
    wrapper.get('.chart-body').element.dispatchEvent(mouse('pointerdown', 10, 10, 4));
    window.dispatchEvent(mouse('pointermove', 60, 60, 4));
    await flushPromises();
    expect(wrapper.find('.overlay-drop-surface').exists()).toBe(false);
    window.dispatchEvent(mouse('pointerup', 60, 60, 4));

    // Untitled controls can be clicked (< 4px) or dragged (>= 4px) directly.
    const plainBtn = wrapper.get('.plain-btn');
    plainBtn.element.dispatchEvent(mouse('pointerdown', 10, 10, 5));
    window.dispatchEvent(mouse('pointerup', 10, 10, 5));
    await plainBtn.trigger('click');
    expect(toggled).toHaveBeenCalledOnce();
    Object.defineProperty(document, 'elementFromPoint', { configurable: true, value: () => wrapper.element.querySelector('[data-drop-region="top"]') });
    plainBtn.element.dispatchEvent(mouse('pointerdown', 10, 10, 6));
    window.dispatchEvent(mouse('pointermove', 25, 25, 6));
    await flushPromises();
    window.dispatchEvent(mouse('pointermove', 30, 30, 6));
    window.dispatchEvent(mouse('pointerup', 30, 30, 6));
    await flushPromises();
    expect(wrapper.find('.overlay-top [data-overlay-id="plain"]').exists()).toBe(true);

    // Resize map height and verify resetLayout restores all placements, order, and map height.
    const resizer = wrapper.get('.map-resizer');
    resizer.element.dispatchEvent(new MouseEvent('pointerdown', { bubbles: true, clientY: 500 }));
    resizer.element.dispatchEvent(new MouseEvent('pointermove', { bubbles: true, clientY: 420 }));
    await resizer.trigger('pointerup');
    expect(wrapper.attributes('style')).not.toContain('--map-height: 100svh');

    (wrapper.vm as InstanceType<typeof MapOverlayLayout>).resetLayout();
    await flushPromises();
    expect(wrapper.find('.overlay-right [data-overlay-id="selector"]').exists()).toBe(true);
    expect(wrapper.find('.overlay-bottom [data-overlay-id="plain"]').exists()).toBe(true);
    expect(wrapper.attributes('style')).toContain('--map-height: 100svh');
  } finally {
    wrapper.unmount();
    if (hitTest) Object.defineProperty(document, 'elementFromPoint', hitTest);
    else Reflect.deleteProperty(document, 'elementFromPoint');
  }
});
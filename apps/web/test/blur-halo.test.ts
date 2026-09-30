import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { createHaloLayers, HALO_SOURCE_ATTRIBUTE, mountBlurHalo, observeHalo, renderHalo, resolveBlurHaloOptions } from '../../../packages/blur-halo/src/index';

afterEach(() => { document.body.replaceChildren(); vi.unstubAllGlobals(); });
function stubObservers() {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
}

it('leaves wrappers that only move a nested halo to that halo', async () => {
  stubObservers();
  document.body.innerHTML = '<div id="outer"><span id="label">Label</span><div id="wrapper"><div id="inner"><span>Icon</span></div></div></div>';
  const outer = document.getElementById('outer')!;
  const wrapper = document.getElementById('wrapper')!;
  const inner = document.getElementById('inner')!;
  const nested = mountBlurHalo(inner, { host: wrapper });
  const refresh = vi.fn();
  const stop = observeHalo(outer, null, refresh);
  try {
    expect(inner.hasAttribute(HALO_SOURCE_ATTRIBUTE)).toBe(true);
    wrapper.style.left = '40px';
    inner.querySelector('span')!.textContent = 'Moved';
    await flushPromises();
    expect(refresh).not.toHaveBeenCalled();
    document.getElementById('label')!.textContent = 'Changed';
    await flushPromises();
    expect(refresh).toHaveBeenCalledOnce();
    refresh.mockClear();
    nested.destroy();
    await flushPromises();
    expect(inner.hasAttribute(HALO_SOURCE_ATTRIBUTE)).toBe(false);
    expect(refresh).toHaveBeenCalled();
  } finally { stop(); }
});

it('refreshes when scripts change text-input values without DOM mutations', async () => {
  stubObservers();
  const frames: FrameRequestCallback[] = [];
  vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => frames.push(callback));
  const cancel = vi.fn();
  vi.stubGlobal('cancelAnimationFrame', cancel);
  document.body.innerHTML = '<div id="source"><input type="text" value="2020-01-01"><input type="range"></div>';
  const source = document.getElementById('source')!;
  const input = source.querySelector('input')!;
  const refresh = vi.fn();
  const stop = observeHalo(source, null, refresh);
  const tick = () => frames.splice(0).forEach(callback => callback(0));
  tick();
  expect(refresh).not.toHaveBeenCalled();
  input.value = '2021-01-01';
  tick();
  expect(refresh).toHaveBeenCalledOnce();
  tick();
  expect(refresh).toHaveBeenCalledOnce();
  stop();
  expect(cancel).toHaveBeenCalled();
});

it('only moves the layers when the shapes move unchanged, and rebuilds the masks when they change', () => {
  document.body.innerHTML = '<div id="surface"><div id="source" style="background: transparent; border: 0 none"><span id="dot" style="display: block; background: red"></span></div></div>';
  const surface = document.getElementById('surface')!;
  const dot = document.getElementById('dot')!;
  let dotBox = { left: 10, top: 20, width: 8, height: 8 };
  const rect = (box: { left: number; top: number; width: number; height: number }) => ({ ...box, x: box.left, y: box.top, right: box.left + box.width, bottom: box.top + box.height, toJSON() {} }) as DOMRect;
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) { return rect(this === dot ? dotBox : { left: 0, top: 0, width: 100, height: 100 }); });
  vi.spyOn(Element.prototype, 'getClientRects').mockImplementation(() => [rect(dotBox)] as unknown as DOMRectList);
  const offsetParent = vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(surface);
  const layers = createHaloLayers(resolveBlurHaloOptions());
  surface.prepend(layers.svg, ...layers.layers.map(layer => layer.element));
  const source = document.getElementById('source')!;
  try {
    expect(renderHalo(source, layers, 4)).toBe(true);
    const shape = layers.blur!.group.firstElementChild!;
    expect(shape.tagName).toBe('rect');
    expect(layers.blur!.element.style.left).toBe('6px');
    dotBox = { ...dotBox, left: 40 };
    renderHalo(source, layers, 4);
    expect(layers.blur!.element.style.left).toBe('36px');
    expect(layers.blur!.group.firstElementChild).toBe(shape);
    dotBox = { ...dotBox, width: 12 };
    renderHalo(source, layers, 4);
    expect(layers.blur!.group.firstElementChild).not.toBe(shape);
    expect(layers.blur!.group.firstElementChild!.getAttribute('width')).toBe('12');
  } finally { offsetParent.mockRestore(); vi.restoreAllMocks(); }
});
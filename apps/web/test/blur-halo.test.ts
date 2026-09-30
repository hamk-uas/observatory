import { afterEach, expect, it, vi } from 'vitest';
import { flushPromises } from '@vue/test-utils';
import { HALO_SOURCE_ATTRIBUTE, mountBlurHalo, observeHalo } from '../../../packages/blur-halo/src/index';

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

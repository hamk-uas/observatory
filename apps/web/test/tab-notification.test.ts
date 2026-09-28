import { afterEach, expect, it, vi } from 'vitest';
import { createTabNotification } from '../src/viewer/tab-notification';

afterEach(() => { vi.restoreAllMocks(); document.querySelectorAll('link[rel="icon"]').forEach(icon => icon.remove()); });

it('shows a single dot in an inactive tab and restores the original favicon on focus', () => {
  const original = document.createElement('link');
  original.rel = 'icon';
  original.href = '/original.png';
  original.type = 'image/png';
  document.head.append(original);
  const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(false);
  const notification = createTabNotification();
  notification.notify();
  notification.notify();
  expect(document.querySelectorAll('[data-viewer-notification]')).toHaveLength(1);
  const icon = document.querySelector<HTMLLinkElement>('[data-viewer-notification]')!;
  expect(decodeURIComponent(icon.href)).toContain('<circle');
  visibility.mockReturnValue('visible');
  document.dispatchEvent(new Event('visibilitychange'));
  expect(icon.hasAttribute('data-viewer-notification')).toBe(true);
  focus.mockReturnValue(true);
  window.dispatchEvent(new Event('focus'));
  expect(icon.hasAttribute('data-viewer-notification')).toBe(false);
  expect(icon.href).toBe(original.href);
  expect(icon.type).toBe('image/png');
  notification.dispose();
  expect(document.querySelectorAll('link[rel="icon"]')).toHaveLength(1);
});

it('does not notify the active viewer and removes listeners on disposal', () => {
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  const focus = vi.spyOn(document, 'hasFocus').mockReturnValue(true);
  const notification = createTabNotification();
  notification.notify();
  expect(document.querySelector('[data-viewer-notification]')).toBeNull();
  focus.mockReturnValue(false);
  notification.notify();
  expect(document.querySelector('[data-viewer-notification]')).not.toBeNull();
  notification.dispose();
  window.dispatchEvent(new Event('focus'));
  expect(document.querySelector('[data-viewer-notification]')).toBeNull();
});
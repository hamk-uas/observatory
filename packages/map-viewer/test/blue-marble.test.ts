import { afterEach, beforeEach, expect, it, vi } from 'vitest';

beforeEach(() => vi.resetModules());
afterEach(() => vi.unstubAllGlobals());

it('shares in-flight and completed tiles between maps', async () => {
  const fetcher = vi.fn(async () => new Response('image'));
  vi.stubGlobal('fetch', fetcher);
  const { blueMarbleTile } = await import('../src/components/blue-marble');
  const first = blueMarbleTile('tile');
  expect(blueMarbleTile('tile')).toBe(first);
  const blob = await first;
  expect(await blueMarbleTile('tile')).toBe(blob);
  expect(fetcher).toHaveBeenCalledTimes(1);
});

it('retries failures rather than poisoning the session cache', async () => {
  const fetcher = vi.fn().mockResolvedValueOnce(new Response('', { status: 503 })).mockResolvedValueOnce(new Response('image'));
  vi.stubGlobal('fetch', fetcher);
  const { blueMarbleTile } = await import('../src/components/blue-marble');
  await expect(blueMarbleTile('tile')).rejects.toThrow('503');
  await expect(blueMarbleTile('tile')).resolves.toBeDefined();
  expect(fetcher).toHaveBeenCalledTimes(2);
});

it('bounds the cache and retains recently reused tiles', async () => {
  const fetcher = vi.fn(async () => new Response('image'));
  vi.stubGlobal('fetch', fetcher);
  const { blueMarbleTile } = await import('../src/components/blue-marble');
  for (let index = 0; index < 96; index++) await blueMarbleTile(`tile-${index}`);
  await blueMarbleTile('tile-0');
  await blueMarbleTile('tile-new');
  await blueMarbleTile('tile-0');
  expect(fetcher).toHaveBeenCalledTimes(97);
  await blueMarbleTile('tile-1');
  expect(fetcher).toHaveBeenCalledTimes(98);
});

it('also bounds the cache by downloaded bytes', async () => {
  const fetcher = vi.fn(async () => ({ ok: true, blob: async () => ({ size: 13 * 1024 * 1024 }) }));
  vi.stubGlobal('fetch', fetcher);
  const { blueMarbleTile } = await import('../src/components/blue-marble');
  await blueMarbleTile('first');
  await blueMarbleTile('second');
  await blueMarbleTile('first');
  expect(fetcher).toHaveBeenCalledTimes(3);
});
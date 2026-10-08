import { computationStats, resetComputationStats } from '@observatory/map-viewer/viewer/spatial-computation';

/**
 * Development-only, repeatable performance scenarios (see docs/performance-plan.md). Run from the browser console or
 * Playwright `page.evaluate`, for example `await __observatoryPerf.regionSwitch(['05', '06', '05'])` on the national
 * carbon balance view, or `await __observatoryPerf.mapTimeSteps(6)` on any view with a map time. Apply CPU throttling
 * externally (DevTools or CDP).
 */
type Stats = ReturnType<typeof computationStats>;
interface Measurement { label: string; ms: number; longTasks: number[]; reads: number; kernels: number; kernelMs: number; reductionHits: number; gridHits: number }

const settled = () => !document.querySelector('.series-chart[aria-busy="true"]');
const chartText = () => document.querySelector('.chart-section')?.textContent ?? '';
const samples = () => chartText().match(/(\d+) samples/)?.[1];

/**
 * Resolves with the time at which `ready` first held in a state that then stayed unchanged for 100 ms. Uses DOM
 * mutations and timers rather than animation frames, which background tabs throttle to about one per second.
 */
function waitUntil(ready: () => boolean, timeout = 300_000): Promise<number> {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    let last = '', since = 0;
    const check = () => {
      const now = performance.now();
      const state = ready() ? `${settled()}|${chartText()}` : '';
      if (state !== last) { last = state; since = now; }
      if (state && now - since >= 100) { finish(); resolve(Math.round(since - start)); }
      else if (now - start > timeout) { finish(); reject(new Error('Scenario timed out')); }
    };
    const observer = new MutationObserver(check);
    const timer = setInterval(check, 20);
    const finish = () => { observer.disconnect(); clearInterval(timer); };
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
  });
}

async function measure(label: string, act: () => void, ready: () => boolean): Promise<Measurement> {
  resetComputationStats();
  const longTasks: number[] = [];
  const observer = new PerformanceObserver(list => { for (const entry of list.getEntries()) longTasks.push(Math.round(entry.duration)); });
  observer.observe({ type: 'longtask' });
  try {
    act();
    const ms = await waitUntil(ready);
    const stats: Stats = computationStats();
    return { label, ms, longTasks, reads: stats.sourceReads, kernels: stats.kernels, kernelMs: Math.round(stats.kernelMs),
      reductionHits: stats.reductions.hits, gridHits: stats.grid.hits };
  } finally { observer.disconnect(); }
}

function regionSelect(): HTMLSelectElement {
  const select = document.querySelector<HTMLSelectElement>('select[aria-label="Region"]');
  if (!select) throw new Error('Open the national carbon balance view first.');
  return select;
}

/** Selects each region code in turn and times it until the chart settles with the region's title and samples. */
export async function regionSwitch(codes: readonly string[]): Promise<Measurement[]> {
  const results: Measurement[] = [];
  for (const code of codes) {
    const select = regionSelect();
    const title = [...select.options].find(option => option.value === code)?.text;
    if (!title) throw new Error(`Unknown region code: ${code}`);
    results.push(await measure(`region ${code}`, () => {
      select.value = code;
      select.dispatchEvent(new Event('change', { bubbles: true }));
    }, () => settled() && chartText().includes(title) && !!samples()));
  }
  return results;
}

/** Wheel-zooms the first chart in and back out around its centre, then times until it settles. */
export async function chartZoom(steps = 6): Promise<Measurement> {
  const plot = document.querySelector<SVGElement>('.series-chart svg');
  if (!plot) throw new Error('No chart is shown.');
  const box = plot.getBoundingClientRect();
  const wheel = (deltaY: number) => plot.dispatchEvent(new WheelEvent('wheel', { deltaY, clientX: box.left + box.width / 2, clientY: box.top + box.height / 2, bubbles: true, cancelable: true }));
  const before = samples();
  return measure('chart zoom', () => {
    for (let step = 0; step < steps; step++) wheel(-150);
    for (let step = 0; step < steps; step++) wheel(150);
  }, () => settled() && samples() === before);
}

const mapIdle = () => !document.querySelector('.map-loading');
/**
 * Ready once the map has loaded and then stayed idle for 300 ms (frame preparation and tile loading are separate busy
 * phases with a gap between them); steps that need no loading count as ready after 500 ms. `end()` is when the map was
 * last busy, which is reported as the step's duration.
 */
function mapSettled(changed: () => boolean) {
  const start = performance.now();
  let lastBusy: number | undefined;
  return {
    ready: () => {
      const now = performance.now();
      if (!mapIdle()) lastBusy = now;
      return changed() && mapIdle() && (lastBusy === undefined ? now - start > 500 : now - lastBusy >= 300);
    },
    elapsed: () => Math.round((lastBusy ?? start) - start),
  };
}
function mapTimeHandle(): HTMLInputElement {
  const handle = document.querySelector<HTMLInputElement>('.map-time-handle');
  if (!handle) throw new Error('No map time is shown.');
  return handle;
}

/** Steps the map time forward `steps` times, timing each step until the map stops loading. */
export async function mapTimeSteps(steps = 6): Promise<Measurement[]> {
  const results: Measurement[] = [];
  for (let step = 0; step < steps; step++) {
    const button = document.querySelector<HTMLButtonElement>('button[aria-label="Next map frame"]');
    if (!button || button.disabled) break;
    const before = mapTimeHandle().value;
    const settledMap = mapSettled(() => mapTimeHandle().value !== before);
    const result = await measure(`map step ${step + 1}`, () => button.click(), settledMap.ready);
    results.push({ ...result, ms: settledMap.elapsed() });
  }
  return results;
}

/**
 * Drags the map time across `count` positions of `[start, end]` (Unix ms), one per `intervalMs`, as a scrubbing
 * user would, then times until the map settles. Reads and kernels show how much work went to abandoned times.
 */
export async function mapTimeScrub(start: number, end: number, count = 20, intervalMs = 30): Promise<Measurement> {
  const handle = mapTimeHandle();
  const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  const move = (time: number) => { setValue.call(handle, String(Math.round(time))); handle.dispatchEvent(new Event('input', { bubbles: true })); };
  let moved = 0;
  // The map time snaps to native samples, so completion is the last move having been made, not an exact value.
  const settledMap = mapSettled(() => moved === count);
  const result = await measure(`map scrub ×${count}`, () => {
    for (let index = 0; index < count; index++) setTimeout(() => { move(start + (end - start) * index / Math.max(1, count - 1)); moved++; }, index * intervalMs);
  }, settledMap.ready);
  return { ...result, ms: settledMap.elapsed() };
}

export const observatoryPerf = { regionSwitch, chartZoom, mapTimeSteps, mapTimeScrub, stats: computationStats, resetStats: resetComputationStats };

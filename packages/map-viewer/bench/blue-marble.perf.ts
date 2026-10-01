// @vitest-environment node
// Network benchmark of the Blue Marble basemap reader (zarrita via @observatory/data/zarr) on the live Azure store.
// Run with `pnpm --filter @observatory/map-viewer bench`; BENCH_ITERATIONS sets the iterations, BENCH_TRACE logs requests.
import jpeg from 'jpeg-js';
import { register } from 'ol/proj/proj4';
import proj4 from 'proj4';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

// The app registers ETRS-TM35FIN the same way (catalog/spatial.ts, FinlandMap.vue).
proj4.defs('EPSG:3067', '+proj=utm +zone=35 +ellps=GRS80 +units=m +no_defs +type=crs');
register(proj4);

const itemUrl = 'https://cardsmirror.blob.core.windows.net/blue-marble/stac/blue-marble-ng-200407/blue-marble-ng-200407.json';
const item3067Url = 'https://cardsmirror.blob.core.windows.net/blue-marble/stac/blue-marble-ng-200407-epsg3067/blue-marble-ng-200407-epsg3067.json';
const iterations = Number(process.env.BENCH_ITERATIONS ?? 5);
const concurrency = 6;

interface Tile { zoom: number; column: number; row: number }
const block = (level: number, columns: number[], rows: number[]): Tile[] => rows.flatMap(row => columns.map(column => ({ zoom: 6 - level, column, row })));
// Pyramid level 3 (10800 x 5400): the viewport around Finland and its surroundings, 4 x 3 tiles.
const pan = block(3, [10, 11, 12, 13], [0, 1, 2]);
// Pyramid level 5 (2700 x 1350): a 5 x 2 block of full tiles of the world overview.
const overview = block(5, [0, 1, 2, 3, 4], [0, 1]);
const first = block(3, [11], [1]);
// EPSG:3067 pyramid (9 levels, zoom = 8 - level) at 1024 m: Finland, 2 x 3 tiles.
const finland: Tile[] = [23, 24, 25].flatMap(row => [31, 32].map(column => ({ zoom: 7, column, row })));

const realFetch = globalThis.fetch;
const stats = { requests: 0, bytes: 0 };

async function countingFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = input instanceof Request ? input : undefined;
  const url = request?.url ?? String(input);
  // Codecs load their WebAssembly through fetch(data:...), which is not network traffic.
  if (url.startsWith('data:')) return realFetch(input, init);
  const range = (request?.headers ?? new Headers(init?.headers)).get('range') ?? '';
  stats.requests++;
  if (process.env.BENCH_TRACE) process.stdout.write(`  > ${url.replace(/^.*blue-marble\/?/, '')} ${range}\n`);
  const response = await realFetch(input, init);
  const bytes = new Uint8Array(await response.arrayBuffer());
  stats.bytes += bytes.byteLength;
  return new Response(bytes, { status: response.status, headers: response.headers });
}

beforeAll(() => { globalThis.fetch = countingFetch as typeof fetch; });
afterAll(() => { globalThis.fetch = realFetch; });

const sorted = (values: number[]) => [...values].sort((a, b) => a - b);
const median = (values: number[]) => sorted(values)[Math.floor(values.length / 2)]!;

async function pool<T>(items: T[], worker: (item: T) => Promise<void>) {
  const queue = [...items];
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    for (let item = queue.shift(); item; item = queue.shift()) await worker(item);
  }));
}

/** A fresh module instance, so the memoized pyramid and its byte cache start empty. */
async function openReader(url = itemUrl) {
  vi.resetModules();
  // Node has no native JPEG decoding; jpeg-js (pure JavaScript) stands in, so decode times here are far above a
  // browser's native decoder. Network requests and bytes are unaffected. Import order matters: the same fresh
  // zarr module instance must register the codec that the basemap reader then uses.
  const { setJpegDecoder } = await import('@observatory/data/zarr');
  setJpegDecoder(async (bytes) => jpeg.decode(bytes, { useTArray: true, formatAsRGBA: false }));
  const module = await import('../src/components/blue-marble');
  const pyramid = await module.loadBlueMarble(url);
  return (zoom: number, column: number, row: number) => module.blueMarbleTilePixels(pyramid, zoom, column, row);
}

interface Row { scenario: string; ms: number[]; requests: number; kib: number }
const results: Row[] = [];

async function network(scenario: string, tiles: Tile[], warm: boolean, url = itemUrl) {
  const row: Row = { scenario, ms: [], requests: 0, kib: 0 };
  for (let iteration = 0; iteration < iterations; iteration++) {
    stats.requests = 0; stats.bytes = 0;
    let started = performance.now();
    const tile = await openReader(url);
    if (warm) { await tile(0, 0, 0); stats.requests = 0; stats.bytes = 0; started = performance.now(); }
    await pool(tiles, async ({ zoom, column, row }) => { await tile(zoom, column, row); });
    row.ms.push(performance.now() - started);
    row.requests = stats.requests; row.kib = stats.bytes / 1024;
  }
  results.push(row);
}

it('decodes the live store to the reference pixels', async () => {
  const tile = await openReader();
  // The lossless pyramid decoded to these values; the lossy JPEG chunks (quality 90) stay within a few levels.
  const expected = [195, 199, 202, 255, 162, 169, 177, 255];
  const decoded = Array.from((await tile(3, 9, 1)).slice(0, 8));
  decoded.forEach((value, index) => expect(Math.abs(value - expected[index]!)).toBeLessThanOrEqual(index % 4 === 3 ? 0 : 12));
});

it('cold start to the first tile (STAC Item, store metadata, shard index and chunk)', async () => {
  await network('cold start: first tile', first, false);
});

it('pans over 12 tiles at pyramid level 3 with warm metadata', async () => {
  await network('pan: 12 tiles, level 3', pan, true);
});

it('loads a 10 tile world overview at pyramid level 5 with warm metadata', async () => {
  await network('overview: 10 tiles, level 5', overview, true);
});

it('decodes Finland from the EPSG:3067 pyramid', async () => {
  const tile = await openReader(item3067Url);
  const pixels = await tile(7, 31, 24);
  let opaque = 0;
  for (let index = 3; index < pixels.length; index += 4) if (pixels[index]) opaque++;
  // JPEG can decode a few very dark pixels to exact (0, 0, 0), which reads as no data.
  expect(opaque).toBeGreaterThan(512 * 512 - 64);
});

it('loads Finland at 1 km from the EPSG:3067 pyramid with warm metadata', async () => {
  await network('Finland: 6 tiles, EPSG:3067', finland, true, item3067Url);
});

it('reuses cached chunks for a repeated view', async () => {
  const tile = await openReader();
  await pool(pan, async ({ zoom, column, row }) => { await tile(zoom, column, row); });
  stats.requests = 0;
  await pool(pan, async ({ zoom, column, row }) => { await tile(zoom, column, row); });
  expect(stats.requests).toBe(0);
});

afterAll(() => {
  const lines = [`\nBlue Marble reader benchmark, ${iterations} iterations, median [min..max]\n`];
  for (const row of results) {
    const values = sorted(row.ms);
    lines.push(`  ${row.scenario.padEnd(30)} ${median(row.ms).toFixed(1).padStart(8)} ms  [${values[0]!.toFixed(1)}..${values.at(-1)!.toFixed(1)}]  ${String(row.requests).padStart(3)} requests  ${row.kib.toFixed(0).padStart(6)} KiB`);
  }
  process.stdout.write(lines.join('\n') + '\n');
});

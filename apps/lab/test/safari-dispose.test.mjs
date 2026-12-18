import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { build, loadConfigFromFile } from 'vite';
import {
  buildTestNetCDF4Bytes,
  extractBuiltJsModules,
  runBuiltWebsiteInSafariRealm,
  verifyProductionBundleForSafari,
} from '@observatory/explorer/tooling/safari-dispose-harness.mjs';

const labRoot = fileURLToPath(new URL('..', import.meta.url));
const h5wasmNodeUrl = new URL('../../../packages/data/node_modules/h5wasm/dist/node/hdf5_hl.js', import.meta.url);

function stripStaticPagesPlugin(plugins) {
  return (plugins ?? []).flatMap(plugin => {
    if (!plugin) return [];
    if (Array.isArray(plugin)) return [stripStaticPagesPlugin(plugin)];
    if (typeof plugin === 'object' && 'name' in plugin && plugin.name === 'observatory-static-pages') return [];
    return [plugin];
  });
}

test('catches untranspiled using syntax and premature Symbol.dispose evaluation in bundle checks', () => {
  const polyfillChunk = {
    fileName: 'assets/polyfill-1.js',
    code: 'Symbol.for("Symbol.dispose"); class AsyncDisposableStack {} class SuppressedError extends Error {}',
    imports: [],
    dynamicImports: [],
    isEntry: false,
  };

  assert.throws(() => verifyProductionBundleForSafari([
    {
      ...polyfillChunk,
      isEntry: true,
      code: `${polyfillChunk.code}\nfunction demo() { using resource = acquire(); return resource; }`,
    },
    { ...polyfillChunk, fileName: 'assets/series.worker-1.js' },
  ]), /Untranspiled ES2025 'using'/);

  assert.throws(() => verifyProductionBundleForSafari([
    {
      fileName: 'assets/jax-before-polyfill.js',
      code: 'class Tracer { [Symbol.dispose]() {} }',
      imports: [],
      dynamicImports: [],
      isEntry: false,
    },
    {
      fileName: 'assets/index-1.js',
      code: 'console.log("boot");',
      imports: ['assets/jax-before-polyfill.js', 'assets/polyfill-1.js'],
      dynamicImports: [],
      isEntry: true,
    },
    polyfillChunk,
    { ...polyfillChunk, fileName: 'assets/series.worker-1.js' },
  ]), /reads Symbol\.dispose before dispose-polyfill/);

  assert.throws(() => verifyProductionBundleForSafari([
    { ...polyfillChunk, fileName: 'assets/index-1.js', isEntry: true },
    {
      fileName: 'assets/broken.worker-1.js',
      code: 'class Tracer { [Symbol.dispose]() {} }',
      imports: [],
      dynamicImports: [],
      isEntry: false,
    },
  ]), /Symbol\.dispose before dispose-polyfill/);
});

test('runtime Safari realm guard catches premature Symbol.dispose reads and passes when dispose-polyfill runs first', async () => {
  const { execFileSync } = await import('node:child_process');
  const harnessHref = new URL('../../../packages/explorer/tooling/safari-dispose-harness.mjs', import.meta.url).href;
  const polyfillHref = new URL('../../../packages/data/dist/dispose-polyfill.js', import.meta.url).href;

  // Case 1: A library reads Symbol.dispose BEFORE dispose-polyfill runs -> must fail assertClean()!
  const brokenOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        const { installSafariNoDisposeRealm } = await import(${JSON.stringify(harnessHref)});
        const guard = installSafariNoDisposeRealm('broken-test');
        // Simulate jax-js / h5wasm reading Symbol.dispose at module load before the polyfill:
        const premature = Symbol.dispose;
        await import(${JSON.stringify(polyfillHref)});
        try {
          guard.assertClean();
          console.log('UNEXPECTED_PASS', String(premature));
        } catch (err) {
          console.log('CAUGHT_PREMATURE:' + err.message.split('\\n')[0]);
        }
      `,
    ],
    { encoding: 'utf8' },
  );
  assert.match(brokenOut, /CAUGHT_PREMATURE:Symbol\.dispose was read before dispose-polyfill in broken-test/);

  // Case 2: dispose-polyfill runs FIRST, then libraries read Symbol.dispose freely -> must pass assertClean()!
  const validOut = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `
        const { installSafariNoDisposeRealm } = await import(${JSON.stringify(harnessHref)});
        const guard = installSafariNoDisposeRealm('valid-test');
        await import(${JSON.stringify(polyfillHref)});
        const obj = { [Symbol.dispose]() {} };
        const stack = new DisposableStack();
        stack.use(obj);
        stack[Symbol.dispose]();
        guard.assertClean();
        console.log('VALID_SAFARI_REALM_OK');
      `,
    ],
    { encoding: 'utf8' },
  );
  assert.match(validOut, /VALID_SAFARI_REALM_OK/);
});

test('builds and runs the Observatory lab website and all Web Workers without native Symbol.dispose (Safari)', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'observatory-lab-safari-'));
  const distDir = join(tempRoot, 'dist');
  try {
    const loaded = await loadConfigFromFile(
      { command: 'build', mode: 'production' },
      resolve(labRoot, 'vite.config.ts'),
    );
    assert.ok(loaded);

    const buildOutput = await build({
      ...loaded.config,
      root: labRoot,
      configFile: false,
      logLevel: 'silent',
      plugins: stripStaticPagesPlugin(loaded.config.plugins),
      build: {
        ...loaded.config.build,
        outDir: distDir,
        emptyOutDir: true,
        copyPublicDir: false,
        sourcemap: false,
      },
    });

    const jsChunks = extractBuiltJsModules(buildOutput);

    // 1. Static bundle graph verification across main entry, lazy chunks, and all worker bundles.
    const staticReport = verifyProductionBundleForSafari(jsChunks);
    assert.ok(staticReport.verifiedRoots.some(f => f.includes('netcdf.worker-')));
    assert.ok(staticReport.verifiedRoots.some(f => f.includes('dlm.worker-')));
    assert.ok(staticReport.verifiedRoots.some(f => f.includes('series.worker-')));
    assert.ok(staticReport.verifiedRoots.some(f => f.includes('embedded-metadata.worker-')));

    // 2. End-to-end runtime execution of the built website + workers in fresh Safari-like realms without Symbol.dispose.
    const h5 = await import(h5wasmNodeUrl.href);
    await h5.ready;
    const years = [2022, 2023, 2024];
    const ncFiles = await Promise.all(
      years.map((_, yearIndex) => buildTestNetCDF4Bytes({ h5, scratchDir: tempRoot, variableName: 'flux', years, yearIndex })),
    );

    const catalogJson = JSON.stringify({
      stac_version: '1.1.0',
      type: 'Catalog',
      id: 'safari-mock-catalog',
      title: 'Safari Mock Catalog',
      description: 'Offline STAC catalog for Safari Symbol.dispose regression testing.',
      links: [
        { rel: 'root', href: './catalog.json', type: 'application/json' },
        { rel: 'self', href: './catalog.json', type: 'application/json' },
        { rel: 'item', href: './flux-item.json', type: 'application/geo+json', title: 'Flux Item' },
      ],
    });

    const itemJson = JSON.stringify({
      stac_version: '1.1.0',
      type: 'Feature',
      id: 'flux-item',
      geometry: {
        type: 'Polygon',
        coordinates: [[[24, 60], [26, 60], [26, 62], [24, 62], [24, 60]]],
      },
      bbox: [24, 60, 26, 62],
      properties: {
        title: 'Safari NetCDF4 Flux',
        datetime: null,
        start_datetime: '2022-01-01T00:00:00Z',
        end_datetime: '2024-12-31T23:59:59Z',
        'cube:dimensions': {
          time: { type: 'temporal', extent: ['2022-01-01T00:00:00Z', '2024-12-31T23:59:59Z'] },
          lat: { type: 'spatial', axis: 'y', extent: [60, 62], reference_system: 4326 },
          lon: { type: 'spatial', axis: 'x', extent: [24, 26], reference_system: 4326 },
        },
        'cube:variables': {
          flux: { dimensions: ['time', 'lat', 'lon'], type: 'data', unit: 'mol m-2 year-1', description: 'Annual CO2 flux' },
        },
      },
      links: [
        { rel: 'root', href: './catalog.json', type: 'application/json' },
        { rel: 'parent', href: './catalog.json', type: 'application/json' },
        { rel: 'self', href: './flux-item.json', type: 'application/geo+json' },
      ],
      assets: Object.fromEntries(years.map(year => [
        `${year}-yearly`,
        {
          href: `https://mock.safari.test/${year}.nc`,
          type: 'application/netcdf',
          roles: ['data'],
          start_datetime: `${year}-01-01T00:00:00Z`,
          end_datetime: `${year}-12-31T23:59:59Z`,
        },
      ])),
    });

    const query = new URLSearchParams({
      'stac.mock': 'https://mock.safari.test/catalog.json',
      a: 'mock.flux-item',
      b: 'a.yearly%3A%3Aflux',
      c: 'sum(b).Regional%20sum',
      d: 'linear-trend(c).Linear%20trend',
    });

    const runtimeResult = await runBuiltWebsiteInSafariRealm({
      cwd: labRoot,
      distDir,
      initialPath: `/viewer/?${query.toString()}`,
      mockFiles: {
        'https://mock.safari.test/catalog.json': { contentType: 'application/json', body: catalogJson },
        'https://mock.safari.test/flux-item.json': { contentType: 'application/geo+json', body: itemJson },
        ...Object.fromEntries(years.map((year, idx) => [
          `https://mock.safari.test/${year}.nc`,
          { contentType: 'application/netcdf', body: ncFiles[idx] },
        ])),
      },
      scenarioCode: `
        // Wait for raster legend + chart curves (both jax-js spatial sum AND dlm-js linear trend!) to render.
        await waitFor(() => document.querySelector('.raster-legend'), 'raster legend in viewer', 15_000);
        await waitFor(() => {
          const paths = document.querySelectorAll('.series-chart svg path.series, .series-chart svg rect.series-column');
          return paths.length >= 2 ? paths.length : false;
        }, 'spatial sum and DLM linear-trend curves in viewer', 15_000);

        // Also exercise the standalone embedded-metadata worker against the NetCDF4 asset in a Safari-stripped worker realm.
        const embeddedWorkerUrl = await findAssetUrl('embedded-metadata.worker-');
        const embeddedNodes = await new Promise((resolve, reject) => {
          const worker = new SafariModuleWorker(embeddedWorkerUrl, { type: 'module', name: 'embedded-metadata' });
          worker.addEventListener('message', event => {
            if (event.data?.error) { worker.terminate(); reject(new Error(event.data.error)); }
            else {
              worker.verifySafariClean().then(() => {
                worker.terminate();
                resolve(event.data?.value?.nodes?.length ?? 0);
              }, reject);
            }
          });
          worker.addEventListener('error', err => { worker.terminate(); reject(err.error || new Error(err.message)); });
          worker.postMessage({ href: 'https://mock.safari.test/2024.nc' });
        });
        if (!(embeddedNodes > 0)) throw new Error('Expected embedded NetCDF metadata nodes');

        // Navigate across the other Lab pages (Catalog, Best practices, Home) and verify DOM rendering.
        await clickLink('a.site-nav-link[href="/catalog/"]');
        await waitFor(() => document.querySelector('#app')?.textContent?.includes('Safari Mock Catalog') || document.querySelector('.catalog-browser, main h1'), 'STAC catalog page', 10_000);

        await clickLink('a.site-nav-link[href="/best-practices/"]');
        await waitFor(() => document.querySelector('.markdown-page h1'), 'Best practices markdown page', 10_000);

        await clickLink('a.brand[href="/"]');
        const homeHeading = await waitFor(() => document.querySelector('.markdown-page h1')?.textContent?.trim(), 'Home README page', 10_000);

        return { embeddedNodes, homeHeading };
      `,
    });

    assert.equal(runtimeResult.ok, true);
    assert.ok(runtimeResult.scenarioResult.embeddedNodes > 0);
    assert.ok(runtimeResult.scenarioResult.homeHeading);
    assert.ok(runtimeResult.spawnedWorkerNames.some(n => n.includes('netcdf')));
    assert.ok(runtimeResult.spawnedWorkerNames.some(n => n.includes('series')));
    assert.ok(runtimeResult.spawnedWorkerNames.some(n => n.includes('dlm')));
    assert.ok(runtimeResult.spawnedWorkerNames.includes('embedded-metadata'));
  } finally {
    await rm(tempRoot, { recursive: true, force: true });
  }
});

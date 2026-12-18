/**
 * Regression harness ensuring built Observatory websites (main-thread bundles, lazy route chunks, and Web Workers)
 * work in Safari / WebKit environments that lack native Explicit Resource Management (`Symbol.dispose`,
 * `Symbol.asyncDispose`, `DisposableStack`, `AsyncDisposableStack`, `SuppressedError`, `Float16Array`).
 *
 * Provides two complementary checks:
 * 1. `verifyProductionBundleForSafari(chunks)` — static ESM evaluation-order and syntax check over Rollup/Rolldown
 *    `OutputChunk`s, catching untranspiled `using` syntax or chunking changes that evaluate `Symbol.dispose` consumers
 *    ahead of `dispose-polyfill`.
 * 2. `runBuiltWebsiteInSafariRealm(options)` — executes the actual built `index.html` entry bundle and its Web Workers
 *    inside fresh Node + `jsdom` + `worker_threads` realms with `Symbol.dispose` stripped and a getter trap that fails
 *    immediately if any module reads `Symbol.dispose` or `Symbol.asyncDispose` before `dispose-polyfill` defines them.
 */
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const THIS_FILE = fileURLToPath(import.meta.url);

/**
 * Replaces comments and string/template literals with spaces (preserving newlines) in a single O(N) Buffer pass so
 * static checks inspect executable JS tokens in <5 ms even on 4+ MB Emscripten chunks.
 */
export function stripStringsAndComments(code) {
  const buf = Buffer.from(code, 'utf8');
  const len = buf.length;
  const SPACE = 0x20;
  const NL = 0x0a;
  const SLASH = 0x2f;
  const STAR = 0x2a;
  const DQUOTE = 0x22;
  const SQUOTE = 0x27;
  const BTICK = 0x60;
  const BSLASH = 0x5c;
  const DOLLAR = 0x24;
  const LBRACE = 0x7b;
  const RBRACE = 0x7d;

  let i = 0;
  while (i < len) {
    const ch = buf[i];
    const next = buf[i + 1];
    if (ch === SLASH && next === SLASH) {
      buf[i] = SPACE;
      buf[i + 1] = SPACE;
      i += 2;
      while (i < len && buf[i] !== NL) { buf[i] = SPACE; i++; }
      continue;
    }
    if (ch === SLASH && next === STAR) {
      buf[i] = SPACE;
      buf[i + 1] = SPACE;
      i += 2;
      while (i < len && !(buf[i] === STAR && buf[i + 1] === SLASH)) {
        if (buf[i] !== NL) buf[i] = SPACE;
        i++;
      }
      if (i < len) { buf[i] = SPACE; buf[i + 1] = SPACE; i += 2; }
      continue;
    }
    if (ch === DQUOTE || ch === SQUOTE) {
      const quote = ch;
      buf[i] = SPACE;
      i++;
      while (i < len && buf[i] !== quote) {
        if (buf[i] === BSLASH) {
          buf[i] = SPACE;
          if (i + 1 < len && buf[i + 1] !== NL) buf[i + 1] = SPACE;
          i += 2;
          continue;
        }
        if (buf[i] !== NL) buf[i] = SPACE;
        i++;
      }
      if (i < len) { buf[i] = SPACE; i++; }
      continue;
    }
    if (ch === BTICK) {
      buf[i] = SPACE;
      i++;
      while (i < len && buf[i] !== BTICK) {
        if (buf[i] === BSLASH) {
          buf[i] = SPACE;
          if (i + 1 < len && buf[i + 1] !== NL) buf[i + 1] = SPACE;
          i += 2;
          continue;
        }
        if (buf[i] === DOLLAR && buf[i + 1] === LBRACE) {
          buf[i] = SPACE;
          buf[i + 1] = SPACE;
          i += 2;
          let depth = 1;
          while (i < len && depth > 0) {
            if (buf[i] === LBRACE) depth++;
            else if (buf[i] === RBRACE) {
              depth--;
              if (depth === 0) buf[i] = SPACE;
            }
            i++;
          }
          continue;
        }
        if (buf[i] !== NL) buf[i] = SPACE;
        i++;
      }
      if (i < len) { buf[i] = SPACE; i++; }
      continue;
    }
    i++;
  }
  return buf.toString('utf8');
}

/** True when a built chunk contains the `dispose-polyfill` module body. */
function chunkDefinesDisposePolyfill(chunk) {
  return (
    chunk.code.includes('AsyncDisposableStack') &&
    chunk.code.includes('SuppressedError') &&
    (chunk.code.includes('Symbol.dispose') || chunk.code.includes('dispose'))
  );
}

function hasUntranspiledUsingDeclaration(stripped) {
  if (!stripped.includes('using')) return false;
  const re = /\busing[ \t]+([A-Za-z_$][\w$]*)[ \t]*=/g;
  let m;
  while ((m = re.exec(stripped)) !== null) {
    // Walk backwards past whitespace before `using` (and optional `await`) to verify statement-start context.
    let p = m.index - 1;
    while (p >= 0 && (stripped[p] === ' ' || stripped[p] === '\t' || stripped[p] === '\r' || stripped[p] === '\n')) p--;
    if (p >= 4 && stripped.slice(p - 4, p + 1) === 'await') {
      const beforeAwait = p - 5;
      if (beforeAwait < 0 || !/[\w$.]/.test(stripped[beforeAwait])) {
        p = beforeAwait;
        while (p >= 0 && (stripped[p] === ' ' || stripped[p] === '\t' || stripped[p] === '\r' || stripped[p] === '\n')) p--;
      }
    }
    if (p < 0 || stripped[p] === ';' || stripped[p] === '{' || stripped[p] === '}' || stripped[p] === ')') {
      return true;
    }
  }
  return false;
}

/**
 * True when a chunk touches `Symbol.dispose` / `Symbol.asyncDispose` at top-level module evaluation time
 * (for example `[Symbol.dispose]()` class methods in `jax-js-nonconsuming`) while NOT itself starting with the polyfill.
 */
function chunkUsesSymbolDisposeWithoutLeadingPolyfill(chunk, getStripped) {
  if (!chunk.code.includes('Symbol.dispose') && !chunk.code.includes('Symbol.asyncDispose')) return false;
  if (!chunkDefinesDisposePolyfill(chunk) && /^\s*async\s+function\b/.test(chunk.code)) {
    // Emscripten's `hdf5_hl` wraps its entire body inside `async function e(e={}){ ... }`, so importing the chunk does
    // not read `Symbol.dispose` until `h5.ready` runs (after the caller has already executed `dispose-polyfill`).
    return false;
  }
  const stripped = getStripped(chunk);
  const firstUse = stripped.search(/\bSymbol[ \t\r\n]*\.[ \t\r\n]*(?:asyncDispose|dispose)\b/);
  if (firstUse < 0) return false;
  if (!chunkDefinesDisposePolyfill(chunk)) return true;
  const polyfillDef = chunk.code.indexOf('Symbol.for');
  return polyfillDef < 0 || firstUse < polyfillDef;
}

/** Post-order DFS matching ECMAScript static module graph evaluation (`InnerModuleEvaluation`). */
function staticEvaluationOrder(entryFileName, byFile) {
  const visited = new Set();
  const order = [];
  const visit = fileName => {
    if (visited.has(fileName)) return;
    visited.add(fileName);
    const chunk = byFile.get(fileName);
    if (!chunk) return;
    for (const dep of chunk.imports ?? []) visit(dep);
    order.push(fileName);
  };
  visit(entryFileName);
  return order;
}

function resolveRelativeChunkPath(fromFileName, relSpecifier) {
  const dir = fromFileName.includes('/') ? fromFileName.slice(0, fromFileName.lastIndexOf('/') + 1) : '';
  const parts = (dir + relSpecifier).split('/');
  const resolved = [];
  for (const part of parts) {
    if (!part || part === '.') continue;
    if (part === '..') resolved.pop();
    else resolved.push(part);
  }
  return resolved.join('/');
}

function parseJsRelativeImports(fileName, code) {
  const staticImports = [];
  const dynamicImports = [];
  const staticRe = /\bimport\s*(?:[^"'``;]*?\bfrom\s*)?["'`]((?:\.\.?\/)[^"'`$]+\.js)["'`]/g;
  const dynamicRe = /\bimport\s*\(\s*["'`]((?:\.\.?\/)[^"'`$]+\.js)["'`]\s*\)/g;
  let m;
  while ((m = staticRe.exec(code)) !== null) {
    staticImports.push(resolveRelativeChunkPath(fileName, m[1]));
  }
  while ((m = dynamicRe.exec(code)) !== null) {
    dynamicImports.push(resolveRelativeChunkPath(fileName, m[1]));
  }
  return { staticImports, dynamicImports };
}

/**
 * Extracts all emitted JS modules (both main Rollup/Rolldown `OutputChunk`s and Vite worker-subbuild `.js` `OutputAsset`s)
 * from a `vite.build()` return value into normalized `{ fileName, code, imports, dynamicImports, isEntry }` records.
 */
export function extractBuiltJsModules(buildOutput) {
  const bundles = Array.isArray(buildOutput) ? buildOutput : [buildOutput];
  const items = bundles.flatMap(bundle => ('output' in bundle ? bundle.output : []));
  const modules = [];
  for (const item of items) {
    if (item.type === 'chunk') {
      modules.push({
        fileName: item.fileName,
        code: item.code,
        imports: [...(item.imports ?? [])],
        dynamicImports: [...(item.dynamicImports ?? [])],
        isEntry: Boolean(item.isEntry),
      });
    } else if (item.type === 'asset' && item.fileName.endsWith('.js')) {
      const code = typeof item.source === 'string' ? item.source : Buffer.from(item.source).toString('utf8');
      const { staticImports, dynamicImports } = parseJsRelativeImports(item.fileName, code);
      modules.push({
        fileName: item.fileName,
        code,
        imports: staticImports,
        dynamicImports,
        isEntry: false,
      });
    }
  }
  return modules;
}

/**
 * Statically verifies a production Vite/Rolldown bundle (`OutputChunk[]`) for Safari Explicit Resource Management safety:
 * - No untranspiled `using` / `await using` declarations in any emitted chunk.
 * - Every HTML entry chunk and every Web Worker entry chunk evaluates `dispose-polyfill` before any module in its
 *   static import graph reads `Symbol.dispose` / `Symbol.asyncDispose`.
 * - Every dynamically imported chunk that reads `Symbol.dispose` either evaluates `dispose-polyfill` in its own static
 *   import graph or is only dynamically imported by chunks whose static import graph already evaluated `dispose-polyfill`.
 */
export function verifyProductionBundleForSafari(chunks) {
  const byFile = new Map(chunks.map(chunk => [chunk.fileName, chunk]));
  if (!byFile.size) throw new Error('Expected non-empty production JS chunks.');

  const strippedCache = new Map();
  const getStripped = chunk => {
    let s = strippedCache.get(chunk.fileName);
    if (s === undefined) {
      s = stripStringsAndComments(chunk.code);
      strippedCache.set(chunk.fileName, s);
    }
    return s;
  };

  // 1. Ensure no raw untranspiled ES2025 `using x = ...` or `await using x = ...` leaked into production JS.
  for (const chunk of chunks) {
    if (!chunk.code.includes('using')) continue;
    if (hasUntranspiledUsingDeclaration(getStripped(chunk))) {
      throw new Error(`Untranspiled ES2025 'using' declaration found in production chunk ${chunk.fileName}`);
    }
  }

  // 2. Check static evaluation order of every root entry and every standalone Web Worker bundle.
  const roots = chunks.filter(c => c.isEntry || /\.worker-[^/]+\.js$/.test(c.fileName));
  if (!roots.some(c => c.isEntry)) throw new Error('No main entry chunk found in Vite build output.');
  const workerRoots = roots.filter(c => /\.worker-[^/]+\.js$/.test(c.fileName));
  if (!workerRoots.length) throw new Error('Expected Web Worker chunks in Vite build output.');

  const polyfillReadyRoots = new Set();
  for (const root of roots) {
    const order = staticEvaluationOrder(root.fileName, byFile);
    let polyfilled = false;
    for (const fileName of order) {
      const chunk = byFile.get(fileName);
      if (!chunk) continue;
      if (chunkUsesSymbolDisposeWithoutLeadingPolyfill(chunk, getStripped) && !polyfilled) {
        throw new Error(
          `Safari regression in ${root.fileName}: chunk ${fileName} reads Symbol.dispose before dispose-polyfill evaluates (order: ${order.join(' -> ')})`,
        );
      }
      if (chunkDefinesDisposePolyfill(chunk)) polyfilled = true;
    }
    if (!polyfilled) {
      throw new Error(`Entry/worker chunk ${root.fileName} does not include dispose-polyfill in its static import graph.`);
    }
    polyfillReadyRoots.add(root.fileName);
  }

  // 3. Check dynamically imported chunks (e.g. lazy routes, `backend-*.js`, `dlm-*.js`, `hdf5_hl-*.js`).
  const dynamicImporters = new Map();
  for (const chunk of chunks) {
    for (const target of chunk.dynamicImports ?? []) {
      let set = dynamicImporters.get(target);
      if (!set) dynamicImporters.set(target, set = new Set());
      set.add(chunk.fileName);
    }
  }

  const hasPolyfillInStaticTree = fileName =>
    staticEvaluationOrder(fileName, byFile).some(dep => {
      const c = byFile.get(dep);
      return c && chunkDefinesDisposePolyfill(c);
    });

  for (const chunk of chunks) {
    if (!chunk.code.includes('Symbol.dispose') && !chunk.code.includes('Symbol.asyncDispose')) continue;
    const order = staticEvaluationOrder(chunk.fileName, byFile);
    let polyfilled = false;
    let needsImporterPolyfill = false;
    for (const fileName of order) {
      const c = byFile.get(fileName);
      if (!c) continue;
      if (chunkUsesSymbolDisposeWithoutLeadingPolyfill(c, getStripped) && !polyfilled) {
        needsImporterPolyfill = true;
        break;
      }
      if (chunkDefinesDisposePolyfill(c)) polyfilled = true;
    }
    if (!polyfilled) needsImporterPolyfill = true;
    if (needsImporterPolyfill) {
      const importers = [...(dynamicImporters.get(chunk.fileName) ?? [])];
      if (!importers.length || !importers.every(imp => hasPolyfillInStaticTree(imp))) {
        throw new Error(
          `Dynamic chunk ${chunk.fileName} uses Symbol.dispose without guaranteed prior polyfill (importers: ${importers.join(', ') || 'none'})`,
        );
      }
    }
  }

  return {
    totalChunks: chunks.length,
    verifiedRoots: [...polyfillReadyRoots],
  };
}

/**
 * Installs a Safari-like global realm without native `Symbol.dispose`, `Symbol.asyncDispose`, `DisposableStack`,
 * `AsyncDisposableStack`, `SuppressedError`, or `Float16Array`, guarded by getter/defineProperty traps that record any
 * read of `Symbol.dispose` or `Symbol.asyncDispose` occurring *before* `dispose-polyfill` defines them.
 */
export function installSafariNoDisposeRealm(realmLabel) {
  const OrigSymbol = globalThis.Symbol;
  const origDefineProperty = Object.defineProperty;
  const origReflectDefineProperty = Reflect.defineProperty;

  const pendingUndefinedReads = { dispose: [], asyncDispose: [] };
  const prematureReads = { dispose: [], asyncDispose: [] };
  const defined = { dispose: false, asyncDispose: false };

  const SafariSymbol = function Symbol(description) {
    return OrigSymbol(description);
  };
  for (const key of Reflect.ownKeys(OrigSymbol)) {
    if (key === 'dispose' || key === 'asyncDispose' || key === 'length' || key === 'name' || key === 'prototype') continue;
    const desc = Object.getOwnPropertyDescriptor(OrigSymbol, key);
    if (desc) origDefineProperty(SafariSymbol, key, desc);
  }
  origDefineProperty(SafariSymbol, 'prototype', {
    value: OrigSymbol.prototype,
    writable: false,
    enumerable: false,
    configurable: false,
  });

  const recordDefinition = key => {
    if (defined[key]) return;
    defined[key] = true;
    // `ensureSymbol` in `dispose-polyfill` performs exactly one `symbols[name]` check right before defining it.
    // Any earlier reads in `pendingUndefinedReads[key]` came from code that evaluated BEFORE the polyfill!
    if (pendingUndefinedReads[key].length > 1) {
      prematureReads[key].push(...pendingUndefinedReads[key].slice(0, -1));
    }
    pendingUndefinedReads[key].length = 0;
  };

  for (const key of /** @type {const} */ (['dispose', 'asyncDispose'])) {
    origDefineProperty(SafariSymbol, key, {
      configurable: true,
      enumerable: false,
      get() {
        pendingUndefinedReads[key].push(new Error(`[${realmLabel}] Premature Symbol.${key} read before polyfill`).stack ?? realmLabel);
        return undefined;
      },
      set(value) {
        recordDefinition(key);
        origDefineProperty(SafariSymbol, key, {
          value,
          writable: false,
          enumerable: false,
          configurable: true,
        });
      },
    });
  }

  Object.defineProperty = function defineProperty(target, property, attributes) {
    if (
      target === SafariSymbol &&
      (property === 'dispose' || property === 'asyncDispose') &&
      attributes &&
      'value' in attributes &&
      typeof attributes.value === 'symbol'
    ) {
      recordDefinition(property);
    }
    return origDefineProperty(target, property, attributes);
  };

  Reflect.defineProperty = function defineProperty(target, property, attributes) {
    if (
      target === SafariSymbol &&
      (property === 'dispose' || property === 'asyncDispose') &&
      attributes &&
      'value' in attributes &&
      typeof attributes.value === 'symbol'
    ) {
      recordDefinition(property);
    }
    return origReflectDefineProperty(target, property, attributes);
  };

  globalThis.Symbol = SafariSymbol;
  globalThis.crossOriginIsolated = false;
  delete globalThis.DisposableStack;
  delete globalThis.AsyncDisposableStack;
  delete globalThis.SuppressedError;
  delete globalThis.Float16Array;

  return {
    assertClean() {
      for (const key of /** @type {const} */ (['dispose', 'asyncDispose'])) {
        if (!defined[key] && pendingUndefinedReads[key].length > 0) {
          prematureReads[key].push(...pendingUndefinedReads[key]);
          pendingUndefinedReads[key].length = 0;
        }
        if (prematureReads[key].length > 0) {
          throw new Error(`Symbol.${key} was read before dispose-polyfill in ${realmLabel}:\n${prematureReads[key][0]}`);
        }
        if (typeof globalThis.Symbol[key] !== 'symbol') {
          throw new Error(`Symbol.${key} was not polyfilled in ${realmLabel}`);
        }
      }
      for (const ctor of ['DisposableStack', 'AsyncDisposableStack', 'SuppressedError']) {
        if (typeof globalThis[ctor] !== 'function') {
          throw new Error(`${ctor} was not polyfilled in ${realmLabel}`);
        }
      }
    },
  };
}

/**
 * Builds a compact NetCDF4 (HDF5) file with `time`, `lat`, `lon` dimension scales for realistic offline worker tests.
 */
export async function buildTestNetCDF4Bytes({
  h5,
  scratchDir,
  variableName = 'flux',
  units = 'mol m-2 year-1',
  years = [2023, 2024, 2025],
  yearIndex = 0,
  extraAttributes = {},
}) {
  const { mkdtemp, readFile: readFsFile, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(scratchDir, 'safari-nc-'));
  try {
    const filePath = join(dir, 'sample.nc');
    const file = new h5.File(filePath, 'w');
    const year = years[yearIndex] ?? 2024;
    const daysSince1970 = (Date.UTC(year, 0, 1) - Date.UTC(1970, 0, 1)) / 86_400_000;
    const lats = [60.5, 61.5];
    const lons = [24.5, 25.5, 26.5];
    const values = new Float32Array([
      -1.5 - yearIndex * 0.2,
      -2.0 - yearIndex * 0.2,
      -1.2 - yearIndex * 0.2,
      -1.0 - yearIndex * 0.2,
      -2.5 - yearIndex * 0.2,
      -1.8 - yearIndex * 0.2,
    ]);

    const attachScale = (ds, name, dimid) => {
      ds.create_attribute('CLASS', 'DIMENSION_SCALE');
      ds.create_attribute('NAME', name);
      ds.create_attribute('_Netcdf4Dimid', new Int32Array([dimid]), [], '<i');
    };

    let nextDimId = 0;
    if (years.length > 0) {
      const daysEnd = (Date.UTC(year + 1, 0, 1) - Date.UTC(1970, 0, 1)) / 86_400_000;
      file.create_dataset({ name: 'time', data: [daysSince1970], dtype: '<d' });
      const t = file.get('time');
      attachScale(t, 'time', nextDimId++);
      t.create_attribute('standard_name', 'time');
      t.create_attribute('axis', 'T');
      t.create_attribute('bounds', 'time_bnds');
      t.create_attribute('units', 'days since 1970-01-01 00:00:00');
      t.create_attribute('calendar', 'proleptic_gregorian');

      file.create_dataset({ name: 'bnds', data: [0, 1], dtype: '<d' });
      attachScale(file.get('bnds'), 'bnds', nextDimId++);

      file.create_dataset({ name: 'time_bnds', data: new Float64Array([daysSince1970, daysEnd]), shape: [1, 2], dtype: '<d' });
      file.get('time_bnds').create_attribute('_Netcdf4Coordinates', new Int32Array([0, 1]), [2], '<i');
    }

    const latDimId = nextDimId++;
    file.create_dataset({ name: 'lat', data: lats, dtype: '<d' });
    const lat = file.get('lat');
    attachScale(lat, 'lat', latDimId);
    lat.create_attribute('standard_name', 'latitude');
    lat.create_attribute('units', 'degrees_N');
    lat.create_attribute('axis', 'Y');

    const lonDimId = nextDimId++;
    file.create_dataset({ name: 'lon', data: lons, dtype: '<d' });
    const lon = file.get('lon');
    attachScale(lon, 'lon', lonDimId);
    lon.create_attribute('standard_name', 'longitude');
    lon.create_attribute('units', 'degrees_E');
    lon.create_attribute('axis', 'X');

    const shape = years.length > 0 ? [1, 2, 3] : [2, 3];
    const chunks = years.length > 0 ? [1, 2, 3] : [2, 3];
    const varDimIds = years.length > 0 ? [0, latDimId, lonDimId] : [latDimId, lonDimId];
    file.create_dataset({ name: variableName, data: values, shape, chunks, dtype: '<f' });
    const v = file.get(variableName);
    v.create_attribute('units', units);
    v.create_attribute('crs', 'EPSG:4326');
    v.create_attribute('_Netcdf4Coordinates', new Int32Array(varDimIds), [shape.length], '<i');
    for (const [k, val] of Object.entries(extraAttributes)) {
      v.create_attribute(k, val);
    }
    file.create_attribute('Conventions', 'CF-1.8');
    file.close();
    return new Uint8Array(await readFsFile(filePath));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Runs a child Node process that boots the built website (`distDir/index.html`) in a Safari-simulated `jsdom` +
 * `worker_threads` environment without native `Symbol.dispose`, navigates through `scenarioScript`, exercises the
 * built Web Workers, and verifies zero errors and zero premature `Symbol.dispose` reads.
 */
export async function runBuiltWebsiteInSafariRealm({
  cwd,
  distDir,
  siteOrigin = 'https://safari.test',
  initialPath = '/',
  mockFiles = {},
  scenarioCode = '',
  timeoutMs = 90_000,
}) {
  const indexHtml = await readFile(resolve(distDir, 'index.html'), 'utf8');
  const scriptMatch = indexHtml.match(/<script[^>]+type="module"[^>]+src="([^"]+)"/i)
    ?? indexHtml.match(/<script[^>]+src="([^"]+)"[^>]+type="module"/i);
  if (!scriptMatch) throw new Error(`No <script type="module" src="..."> found in ${distDir}/index.html`);
  const entryRel = scriptMatch[1].replace(/^\.\//, '');
  const entryPath = resolve(distDir, entryRel);

  const payload = {
    harnessUrl: pathToFileURL(THIS_FILE).href,
    cwd,
    distDir,
    entryUrl: pathToFileURL(entryPath).href,
    siteOrigin,
    initialPath,
    mockFiles: Object.fromEntries(
      Object.entries(mockFiles).map(([url, spec]) => [
        url,
        {
          contentType: spec.contentType,
          base64: Buffer.from(
            typeof spec.body === 'string' ? Buffer.from(spec.body, 'utf8') : spec.body,
          ).toString('base64'),
        },
      ]),
    ),
    scenarioCode,
  };

  const runnerSource = `
    import { readFileSync, existsSync, readdirSync } from 'node:fs';
    import { resolve as resolvePath, extname } from 'node:path';
    import { fileURLToPath, pathToFileURL } from 'node:url';
    import { Worker as NodeWorker } from 'node:worker_threads';

    const config = JSON.parse(process.env.SAFARI_TEST_PAYLOAD);
    const { installSafariNoDisposeRealm } = await import(config.harnessUrl);

    // 1. Strip Symbol.dispose / DisposableStack / SuppressedError BEFORE any DOM or app code loads!
    const safariGuard = installSafariNoDisposeRealm('main-thread');

    const { JSDOM } = await import('jsdom');
    const html = readFileSync(resolvePath(config.distDir, 'index.html'), 'utf8');
    const dom = new JSDOM(html, {
      url: config.siteOrigin + config.initialPath,
      pretendToBeVisual: true,
    });
    // GitHub Pages and Azure Static Web Apps serve without COOP/COEP headers, so SharedArrayBuffer is unavailable in Safari.
    delete globalThis.SharedArrayBuffer;
    delete dom.window.SharedArrayBuffer;

    const { window } = dom;
    for (const key of [
      'window', 'self', 'document', 'location', 'history', 'navigator',
      'HTMLElement', 'HTMLInputElement', 'HTMLSelectElement', 'HTMLButtonElement', 'HTMLCanvasElement',
      'SVGElement', 'Element', 'Node', 'Event', 'CustomEvent', 'MouseEvent', 'KeyboardEvent', 'PopStateEvent',
      'MutationObserver', 'DOMParser', 'XMLSerializer', 'getComputedStyle', 'requestAnimationFrame', 'cancelAnimationFrame',
    ]) {
      if (key in window && !(key in globalThis)) {
        Object.defineProperty(globalThis, key, { value: window[key], configurable: true, writable: true });
      }
    }
    globalThis.window = window;
    globalThis.document = window.document;
    globalThis.location = window.location;
    globalThis.history = window.history;
    Object.defineProperty(globalThis, 'navigator', { value: window.navigator, configurable: true });

    // Non-zero layout geometry so responsive overlays and TimeSeriesChart render real SVG frames.
    window.innerWidth = 1280;
    window.innerHeight = 800;
    const defaultRect = () => ({
      x: 0, y: 0, left: 0, top: 0, right: 640, bottom: 320, width: 640, height: 320, toJSON() { return this; },
    });
    window.Element.prototype.getBoundingClientRect = defaultRect;
    Object.defineProperty(window.HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(window.HTMLElement.prototype, 'clientHeight', { configurable: true, get: () => 320 });
    Object.defineProperty(window.HTMLElement.prototype, 'offsetWidth', { configurable: true, get: () => 640 });
    Object.defineProperty(window.HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => 320 });
    window.scrollTo = function scrollTo() {};
    window.Element.prototype.scrollIntoView ??= function scrollIntoView() {};
    window.HTMLElement.prototype.scrollTo ??= function scrollTo() {};
    window.HTMLElement.prototype.showPopover ??= function showPopover() {};
    window.HTMLElement.prototype.hidePopover ??= function hidePopover() {};

    // Vite's __vitePreload appends <link rel="stylesheet"> to document.head and awaits its 'load' event before
    // resolving dynamic route/component imports; fire 'load' asynchronously in jsdom.
    const origHeadAppendChild = window.document.head.appendChild.bind(window.document.head);
    window.document.head.appendChild = function appendChild(node) {
      const res = origHeadAppendChild(node);
      if (node?.tagName === 'LINK' && node.rel === 'stylesheet') {
        queueMicrotask(() => node.dispatchEvent(new window.Event('load')));
      }
      return res;
    };

    // Minimal 2D canvas stub so BlurHalo / OpenLayers controls do not fail in jsdom.
    const ctx2d = {
      canvas: { width: 640, height: 320 },
      clearRect() {}, fillRect() {}, strokeRect() {}, beginPath() {}, closePath() {}, moveTo() {}, lineTo() {},
      arc() {}, stroke() {}, fill() {}, save() {}, restore() {}, scale() {}, translate() {}, rotate() {},
      setTransform() {}, resetTransform() {}, transform() {}, clip() {}, drawImage() {},
      measureText: text => ({ width: String(text).length * 7 }),
      fillText() {}, strokeText() {},
      getImageData: (_x, _y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
      putImageData() {},
      createImageData: (w, h) => ({ data: new Uint8ClampedArray(Math.max(1, w * h * 4)), width: w, height: h }),
      createLinearGradient: () => ({ addColorStop() {} }),
      setLineDash() {}, getLineDash: () => [],
    };
    window.HTMLCanvasElement.prototype.getContext = function getContext(kind) {
      return kind === '2d' ? { ...ctx2d, canvas: this } : null;
    };

    const matchMediaImpl = query => ({
      matches: query.includes('min-width'),
      media: query,
      onchange: null,
      addListener() {},
      removeListener() {},
      addEventListener() {},
      removeEventListener() {},
      dispatchEvent: () => false,
    });
    window.matchMedia = matchMediaImpl;
    globalThis.matchMedia = matchMediaImpl;
    globalThis.CSS = window.CSS = { supports: () => true, escape: s => String(s) };

    globalThis.ResizeObserver = window.ResizeObserver = class ResizeObserver {
      constructor(cb) { this._cb = cb; this._seen = new WeakSet(); }
      observe(el) {
        if (this._seen.has(el)) return;
        this._seen.add(el);
        setTimeout(() => {
          if (!this._seen.has(el)) return;
          try { this._cb([{ target: el, contentRect: defaultRect() }], this); } catch {}
        }, 0);
      }
      unobserve(el) { this._seen.delete(el); }
      disconnect() { this._seen = new WeakSet(); }
    };
    globalThis.IntersectionObserver = window.IntersectionObserver = class IntersectionObserver {
      constructor(cb) { this._cb = cb; }
      observe() {}
      unobserve() {}
      disconnect() {}
    };

    const mimeByExt = {
      '.json': 'application/json',
      '.md': 'text/markdown',
      '.gz': 'application/octet-stream',
      '.wasm': 'application/wasm',
      '.svg': 'image/svg+xml',
      '.js': 'text/javascript',
      '.css': 'text/css',
    };

    const mockBytes = new Map(
      Object.entries(config.mockFiles).map(([url, entry]) => [
        url,
        { bytes: Uint8Array.from(Buffer.from(entry.base64, 'base64')), contentType: entry.contentType },
      ]),
    );

    function resolveResource(rawInput) {
      const href = typeof rawInput === 'string'
        ? new URL(rawInput, window.location.href).href
        : rawInput instanceof URL ? rawInput.href : new URL(rawInput.url, window.location.href).href;
      const mocked = mockBytes.get(href);
      if (mocked) return mocked;
      const parsed = new URL(href);
      if (parsed.origin === config.siteOrigin) {
        let rel = decodeURIComponent(parsed.pathname).replace(/^\\/+/, '');
        for (const base of [config.distDir, resolvePath(config.cwd, 'public')]) {
          const candidate = resolvePath(base, rel);
          if (existsSync(candidate)) {
            return {
              bytes: new Uint8Array(readFileSync(candidate)),
              contentType: mimeByExt[extname(candidate)] ?? 'application/octet-stream',
            };
          }
        }
      }
      if (parsed.protocol === 'file:') {
        const filePath = fileURLToPath(parsed);
        if (existsSync(filePath)) {
          return {
            bytes: new Uint8Array(readFileSync(filePath)),
            contentType: mimeByExt[extname(filePath)] ?? 'application/octet-stream',
          };
        }
      }
      return undefined;
    }

    const origFetch = globalThis.fetch;
    async function mockFetch(input, init) {
      init?.signal?.throwIfAborted?.();
      const rawHref = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (rawHref.startsWith('data:')) return origFetch(input, init);
      const found = resolveResource(input);
      if (!found) {
        return new Response('Not found', { status: 404, statusText: 'Not Found' });
      }
      const rangeHeader = new Headers(init?.headers).get('Range') ?? new Headers(init?.headers).get('range');
      if (rangeHeader) {
        const m = /^bytes=(\\d+)-(\\d*)$/.exec(rangeHeader);
        if (m) {
          const start = Number(m[1]);
          const end = m[2] ? Math.min(found.bytes.byteLength - 1, Number(m[2])) : found.bytes.byteLength - 1;
          const slice = found.bytes.slice(start, end + 1);
          return new Response(slice, {
            status: 206,
            headers: {
              'Content-Type': found.contentType,
              'Content-Length': String(slice.byteLength),
              'Content-Range': \`bytes \${start}-\${end}/\${found.bytes.byteLength}\`,
              'Accept-Ranges': 'bytes',
              'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
            },
          });
        }
      }
      return new Response(found.bytes.slice(), {
        status: 200,
        headers: {
          'Content-Type': found.contentType,
          'Content-Length': String(found.bytes.byteLength),
          'Accept-Ranges': 'bytes',
          'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
        },
      });
    }
    globalThis.fetch = window.fetch = mockFetch;

    // Track every spawned Web Worker and run each inside a fresh Safari-stripped worker_threads realm!
    const workerBootstrapCode = \`
      import { parentPort, workerData } from 'node:worker_threads';
      import { readFileSync, existsSync } from 'node:fs';
      import { resolve as resolvePath, extname } from 'node:path';
      import { fileURLToPath } from 'node:url';

      const { installSafariNoDisposeRealm } = await import(workerData.harnessUrl);
      const guard = installSafariNoDisposeRealm('worker:' + workerData.name);
      delete globalThis.SharedArrayBuffer;

      const mockBytes = new Map(
        Object.entries(workerData.mockFiles).map(([url, entry]) => [
          url,
          { bytes: Uint8Array.from(Buffer.from(entry.base64, 'base64')), contentType: entry.contentType },
        ]),
      );
      const mimeByExt = { '.json': 'application/json', '.gz': 'application/octet-stream', '.wasm': 'application/wasm' };

      function resolveResource(rawInput) {
        const href = typeof rawInput === 'string'
          ? new URL(rawInput, workerData.siteOrigin + '/').href
          : rawInput instanceof URL ? rawInput.href : new URL(rawInput.url, workerData.siteOrigin + '/').href;
        const mocked = mockBytes.get(href);
        if (mocked) return mocked;
        const parsed = new URL(href);
        if (parsed.origin === workerData.siteOrigin) {
          const candidate = resolvePath(workerData.distDir, decodeURIComponent(parsed.pathname).replace(/^\\\\/+/, ''));
          if (existsSync(candidate)) {
            return { bytes: new Uint8Array(readFileSync(candidate)), contentType: mimeByExt[extname(candidate)] ?? 'application/octet-stream' };
          }
        }
        if (parsed.protocol === 'file:') {
          const p = fileURLToPath(parsed);
          if (existsSync(p)) return { bytes: new Uint8Array(readFileSync(p)), contentType: mimeByExt[extname(p)] ?? 'application/octet-stream' };
        }
        return undefined;
      }

      globalThis.WorkerGlobalScope = class WorkerGlobalScope {};
      globalThis.self = globalThis;
      globalThis.location = new URL(workerData.scriptUrl);

      const origWorkerFetch = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        init?.signal?.throwIfAborted?.();
        const rawHref = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (rawHref.startsWith('data:')) return origWorkerFetch(input, init);
        const found = resolveResource(input);
        if (!found) return new Response('Not found', { status: 404 });
        const rangeHeader = new Headers(init?.headers).get('Range') ?? new Headers(init?.headers).get('range');
        if (rangeHeader) {
          const m = /^bytes=(\\\\d+)-(\\\\d*)$/.exec(rangeHeader);
          if (m) {
            const start = Number(m[1]);
            const end = m[2] ? Math.min(found.bytes.byteLength - 1, Number(m[2])) : found.bytes.byteLength - 1;
            const slice = found.bytes.slice(start, end + 1);
            return new Response(slice, {
              status: 206,
              headers: {
                'Content-Type': found.contentType,
                'Content-Length': String(slice.byteLength),
                'Content-Range': \\\`bytes \\\${start}-\\\${end}/\\\${found.bytes.byteLength}\\\`,
                'Accept-Ranges': 'bytes',
                'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
              },
            });
          }
        }
        return new Response(found.bytes.slice(), {
          status: 200,
          headers: {
            'Content-Type': found.contentType,
            'Content-Length': String(found.bytes.byteLength),
            'Accept-Ranges': 'bytes',
            'Last-Modified': 'Wed, 01 Jan 2025 00:00:00 GMT',
          },
        });
      };

      // Synchronous byte-range XMLHttpRequest for h5wasm's lazy HDF5 virtual file inside netcdf.worker / embedded-metadata.worker.
      globalThis.XMLHttpRequest = class XMLHttpRequest {
        constructor() {
          this._headers = new Map();
          this.status = 0;
          this.response = null;
          this.responseType = '';
          this._respHeaders = new Map();
        }
        open(method, url) { this._method = method; this._url = url; }
        setRequestHeader(k, v) { this._headers.set(k.toLowerCase(), v); }
        getResponseHeader(k) { return this._respHeaders.get(k.toLowerCase()) ?? null; }
        send() {
          const found = resolveResource(this._url);
          if (!found) { this.status = 404; return; }
          this._respHeaders.set('last-modified', 'Wed, 01 Jan 2025 00:00:00 GMT');
          const range = this._headers.get('range');
          if (range) {
            const m = /^bytes=(\\\\d+)-(\\\\d*)$/.exec(range);
            if (m) {
              const start = Number(m[1]);
              const end = m[2] ? Math.min(found.bytes.byteLength - 1, Number(m[2])) : found.bytes.byteLength - 1;
              const slice = found.bytes.slice(start, end + 1);
              this.status = 206;
              this._respHeaders.set('content-length', String(slice.byteLength));
              this.response = this.responseType === 'arraybuffer' ? slice.buffer.slice(slice.byteOffset, slice.byteOffset + slice.byteLength) : slice;
              return;
            }
          }
          this.status = 200;
          this._respHeaders.set('content-length', String(found.bytes.byteLength));
          this.response = this.responseType === 'arraybuffer'
            ? found.bytes.buffer.slice(found.bytes.byteOffset, found.bytes.byteOffset + found.bytes.byteLength)
            : found.bytes;
        }
      };

      const listeners = new Set();
      let ready = false;
      const queued = [];

      globalThis.addEventListener = (type, fn) => {
        if (type === 'message') listeners.add(fn);
      };
      globalThis.removeEventListener = (type, fn) => {
        if (type === 'message') listeners.delete(fn);
      };
      globalThis.postMessage = (data, transfer) => {
        parentPort.postMessage({ __kind: 'message', data }, Array.isArray(transfer) ? transfer : undefined);
      };

      const dispatchWorkerMessage = data => {
        const event = { data };
        if (typeof globalThis.onmessage === 'function') globalThis.onmessage(event);
        for (const fn of [...listeners]) fn(event);
      };

      parentPort.on('message', envelope => {
        if (envelope?.__kind === 'check-safari') {
          try {
            guard.assertClean();
            parentPort.postMessage({ __kind: 'safari-ok', name: workerData.name });
          } catch (err) {
            parentPort.postMessage({ __kind: 'safari-error', message: err instanceof Error ? err.stack || err.message : String(err) });
          }
          return;
        }
        if (!ready) {
          queued.push(envelope.data);
          return;
        }
        dispatchWorkerMessage(envelope.data);
      });

      await import(workerData.scriptUrl);
      guard.assertClean();
      ready = true;
      while (queued.length) {
        dispatchWorkerMessage(queued.shift());
      }
    \`;

    const activeWorkers = new Set();
    const spawnedWorkerNames = [];
    const workerErrors = [];

    class SafariModuleWorker {
      constructor(scriptUrl, options = {}) {
        const resolvedUrl = scriptUrl instanceof URL ? scriptUrl.href : new URL(String(scriptUrl), config.entryUrl).href;
        const shortName = options.name || resolvedUrl.split('/').pop() || 'worker';
        this._name = shortName;
        spawnedWorkerNames.push(shortName);
        this._msgListeners = new Set();
        this._errListeners = new Set();
        this.onmessage = null;
        this.onerror = null;
        this._terminated = false;
        this._nodeWorker = new NodeWorker(
          new URL('data:text/javascript;base64,' + Buffer.from(workerBootstrapCode, 'utf8').toString('base64')),
          {
            workerData: {
              harnessUrl: config.harnessUrl,
              distDir: config.distDir,
              siteOrigin: config.siteOrigin,
              mockFiles: config.mockFiles,
              scriptUrl: resolvedUrl,
              name: shortName,
            },
          },
        );
        activeWorkers.add(this);
        this._safariResolvers = [];
        this._nodeWorker.on('message', msg => {
          if (msg?.__kind === 'safari-ok') {
            for (const r of this._safariResolvers.splice(0)) r.resolve(msg.name);
            return;
          }
          if (msg?.__kind === 'safari-error') {
            const err = new Error(msg.message);
            workerErrors.push(err.message);
            for (const r of this._safariResolvers.splice(0)) r.reject(err);
            return;
          }
          if (msg?.__kind === 'message') {
            const event = { data: msg.data };
            if (typeof this.onmessage === 'function') this.onmessage(event);
            for (const fn of [...this._msgListeners]) fn(event);
          }
        });
        this._nodeWorker.on('error', err => {
          workerErrors.push(err instanceof Error ? err.stack || err.message : String(err));
          const event = { message: err.message, error: err };
          if (typeof this.onerror === 'function') this.onerror(event);
          for (const fn of [...this._errListeners]) fn(event);
        });
      }
      addEventListener(type, fn) {
        if (type === 'message') this._msgListeners.add(fn);
        else if (type === 'error') this._errListeners.add(fn);
      }
      removeEventListener(type, fn) {
        if (type === 'message') this._msgListeners.delete(fn);
        else if (type === 'error') this._errListeners.delete(fn);
      }
      postMessage(data, transfer) {
        if (this._terminated) return;
        this._nodeWorker.postMessage({ __kind: 'user', data }, Array.isArray(transfer) ? transfer : undefined);
      }
      verifySafariClean() {
        if (this._terminated) return Promise.resolve(this._name);
        return new Promise((resolve, reject) => {
          this._safariResolvers.push({ resolve, reject });
          this._nodeWorker.postMessage({ __kind: 'check-safari' });
        });
      }
      terminate() {
        if (this._terminated) return;
        this._terminated = true;
        activeWorkers.delete(this);
        void this._nodeWorker.terminate();
      }
    }
    globalThis.Worker = window.Worker = SafariModuleWorker;

    const runtimeErrors = [];
    process.on('unhandledRejection', reason => {
      runtimeErrors.push('UnhandledRejection: ' + (reason instanceof Error ? reason.stack || reason.message : String(reason)));
    });
    process.on('uncaughtException', err => {
      runtimeErrors.push('UncaughtException: ' + (err.stack || err.message));
    });

    async function waitFor(predicate, label, timeout = 25_000) {
      const start = Date.now();
      while (Date.now() - start < timeout) {
        if (workerErrors.length) throw new Error('Worker error while waiting for ' + label + ':\\n' + workerErrors.join('\\n'));
        if (runtimeErrors.length) throw new Error('Runtime error while waiting for ' + label + ':\\n' + runtimeErrors.join('\\n'));
        const val = await predicate();
        if (val) return val;
        await new Promise(r => setTimeout(r, 25));
      }
      const alerts = [...document.querySelectorAll('[role="alert"]')].map(el => el.textContent?.trim()).filter(Boolean);
      const chartHtml = document.querySelector('.chart-section, .series-chart')?.innerHTML?.slice(0, 600) ?? '<no-chart>';
      throw new Error(
        'Timed out waiting for ' + label
        + (alerts.length ? '. Alerts: ' + JSON.stringify(alerts) : '')
        + '. Workers: ' + JSON.stringify(spawnedWorkerNames)
        + '. ChartHTML: ' + chartHtml
        + '. Current #app text: ' + (document.querySelector('#app')?.textContent?.slice(0, 350) ?? '<empty>'),
      );
    }

    async function clickLink(selector) {
      const el = await waitFor(() => document.querySelector(selector), 'link ' + selector);
      el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
    }

    async function findAssetUrl(prefix) {
      const assetsDir = resolvePath(config.distDir, 'assets');
      const found = readdirSync(assetsDir).find(f => f.startsWith(prefix) && f.endsWith('.js'));
      if (!found) throw new Error('Missing built asset matching ' + prefix);
      return pathToFileURL(resolvePath(assetsDir, found)).href;
    }

    try {
      // 2. Import the actual built website entry bundle!
      await import(config.entryUrl);
      safariGuard.assertClean();

      // 3. Run app-specific end-to-end assertions (routes, charts, workers, embedded metadata, DLM).
      const scenarioFn = new Function(
        'ctx',
        'return (async ({ window, document, waitFor, clickLink, findAssetUrl, SafariModuleWorker, spawnedWorkerNames }) => {\\n' + config.scenarioCode + '\\n})(ctx);',
      );
      const scenarioResult = await scenarioFn({
        window,
        document,
        waitFor,
        clickLink,
        findAssetUrl,
        SafariModuleWorker,
        spawnedWorkerNames,
      });

      // 4. Verify Safari polyfill integrity across main thread and every live worker thread!
      safariGuard.assertClean();
      for (const w of [...activeWorkers]) {
        await w.verifySafariClean();
      }
      if (workerErrors.length) throw new Error('Worker errors:\\n' + workerErrors.join('\\n'));
      if (runtimeErrors.length) throw new Error('Runtime errors:\\n' + runtimeErrors.join('\\n'));

      console.log('__SAFARI_RESULT__' + JSON.stringify({
        ok: true,
        spawnedWorkerNames,
        scenarioResult,
      }));
    } catch (err) {
      console.error(err instanceof Error ? err.stack || err.message : String(err));
      process.exitCode = 1;
    } finally {
      await Promise.all([...activeWorkers].map(w => {
        const p = w._nodeWorker.terminate();
        w._terminated = true;
        return p;
      }));
      activeWorkers.clear();
      dom.window.close();
    }
    process.exit(process.exitCode ?? 0);
  `;

  const { stdout, stderr } = await execFileAsync(
    process.execPath,
    ['--input-type=module', '-e', runnerSource],
    {
      cwd,
      timeout: timeoutMs,
      maxBuffer: 16 * 1024 * 1024,
      env: { ...process.env, SAFARI_TEST_PAYLOAD: JSON.stringify(payload) },
    },
  );

  const marker = '__SAFARI_RESULT__';
  const idx = stdout.lastIndexOf(marker);
  if (idx < 0) {
    throw new Error(`Safari website runner exited without result.\nSTDOUT:\n${stdout}\nSTDERR:\n${stderr}`);
  }
  const line = stdout.slice(idx + marker.length).trim().split(/\r?\n/)[0];
  return JSON.parse(line);
}

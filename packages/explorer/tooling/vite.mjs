// Vite helpers shared by Observatory web apps (static multilingual pages, API docs, workspace source aliases).
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

export { serveApiDocs } from './api-docs.mjs';

/**
 * Emits an index.html per locale and per route so history-mode deep links resolve as plain static files (no hash
 * URLs, no server rewrites needed). `routeDirs` are route directories without slashes (`catalog`, `data/x`).
 */
export function staticPages({ routeDirs, locales }) {
  let outDir = '';
  return {
    apply: 'build',
    name: 'observatory-static-pages',
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    async writeBundle() {
      const indexHtml = await readFile(resolve(outDir, 'index.html'), 'utf8');
      const pages = routeDirs.map(dir => ({ dir, lang: 'en' }));
      for (const locale of locales) {
        pages.push({ dir: locale, lang: locale });
        for (const dir of routeDirs) pages.push({ dir: `${locale}/${dir}`, lang: locale });
      }
      for (const { dir, lang } of pages) {
        const depth = dir.split('/').length;
        const targetPath = resolve(outDir, dir, 'index.html');
        await mkdir(dirname(targetPath), { recursive: true });
        await writeFile(targetPath, indexHtml.replace('<html lang="en">', `<html lang="${lang}">`)
          .replaceAll('./assets/', `${'../'.repeat(depth)}assets/`), 'utf8');
      }
    },
  };
}

/** Aliases resolving workspace packages to their sources during development, so dist builds are not required. */
export function workspaceSourceAliases(packagesDir) {
  const at = path => resolve(packagesDir, path);
  return [
    { find: /^@observatory\/map-viewer\/markdown$/, replacement: at('map-viewer/src/markdown.ts') },
    { find: /^@observatory\/blur-halo\/vue$/, replacement: at('blur-halo/src/vue.ts') },
    { find: /^@observatory\/blur-halo$/, replacement: at('blur-halo/src/index.ts') },
    { find: /^@observatory\/data\/dispose-polyfill$/, replacement: at('data/src/dispose-polyfill.ts') },
    { find: /^@observatory\/data\/metadata$/, replacement: at('data/src/metadata.ts') },
    { find: /^@observatory\/data\/csv$/, replacement: at('data/src/csv.ts') },
    { find: /^@observatory\/data\/zarr$/, replacement: at('data/src/zarr.ts') },
    { find: /^@observatory\/data\/temporal$/, replacement: at('data/src/temporal.ts') },
    { find: /^@observatory\/data\/computation$/, replacement: at('data/src/computation.ts') },
    { find: /^@observatory\/data\/dlm$/, replacement: at('data/src/dlm.ts') },
    { find: /^@observatory\/data\/uncertainty$/, replacement: at('data/src/uncertainty.ts') },
    { find: /^@observatory\/data\/units$/, replacement: at('data/src/units.ts') },
    { find: /^@observatory\/data\/utils$/, replacement: at('data/src/utils.ts') },
    { find: /^@observatory\/data\/ndarray$/, replacement: at('data/src/ndarray/index.ts') },
    { find: /^@observatory\/data$/, replacement: at('data/src/index.ts') },
  ];
}

// Vite helpers shared by Observatory web apps (static multilingual pages, API docs, dev proxies for data hosts).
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

/**
 * Development proxies for data hosts without CORS. Paituli's Funet mirror serves the Luke carbon-stock GeoTIFFs;
 * `resolveViewerHref` maps their URLs to `/paituli-data/` in development (production uses the direct URLs).
 */
export const dataHostProxies = {
  '/paituli-data/': {
    target: 'https://www.nic.funet.fi',
    changeOrigin: true,
    rewrite: path => path.replace(/^\/paituli-data/, ''),
  },
};

/** Aliases resolving workspace packages to their sources during development, so dist builds are not required. */
export function workspaceSourceAliases(packagesDir) {
  const at = path => resolve(packagesDir, path);
  return [
    { find: /^@observatory\/map-viewer\/markdown$/, replacement: at('map-viewer/src/markdown.ts') },
    { find: /^@observatory\/blur-halo\/vue$/, replacement: at('blur-halo/src/vue.ts') },
    { find: /^@observatory\/blur-halo$/, replacement: at('blur-halo/src/index.ts') },
    { find: /^@observatory\/data\/metadata$/, replacement: at('data/src/metadata.ts') },
    { find: /^@observatory\/data\/csv$/, replacement: at('data/src/csv.ts') },
    { find: /^@observatory\/data\/zarr$/, replacement: at('data/src/zarr.ts') },
    { find: /^@observatory\/data\/ndarray$/, replacement: at('data/src/ndarray/index.ts') },
    { find: /^@observatory\/data$/, replacement: at('data/src/index.ts') },
  ];
}

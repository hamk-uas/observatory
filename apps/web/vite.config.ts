import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';

import { thematics } from './src/thematics.ts';
import { serveApiDocs } from './tooling/api-docs.mjs';
import { locales, staticRouteDirs } from './src/site-config.ts';

const routeDirs = staticRouteDirs(thematics.map(thematic => thematic.id));

// Emits an index.html per locale and per route so history-mode deep links
// resolve as plain static files (no hash URLs, no server rewrites needed).
function staticPages() {
  let outDir = '';

  return {
    apply: 'build' as const,
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    name: 'static-pages',
    async writeBundle() {
      const indexHtml = await readFile(resolve(outDir, 'index.html'), 'utf8');

      const pages = routeDirs.map((dir) => ({ dir, lang: 'en' }));

      for (const locale of locales) {
        pages.push({ dir: locale, lang: locale });

        for (const dir of routeDirs) {
          pages.push({ dir: `${locale}/${dir}`, lang: locale });
        }
      }

      for (const { dir, lang } of pages) {
        const depth = dir.split('/').length;
        const targetPath = resolve(outDir, dir, 'index.html');

        await mkdir(dirname(targetPath), { recursive: true });
        await writeFile(
          targetPath,
          indexHtml
            .replace('<html lang="en">', `<html lang="${lang}">`)
            .replaceAll('./assets/', `${'../'.repeat(depth)}assets/`),
          'utf8',
        );
      }
    },
  };
}

// Relative base so assets resolve whether Pages serves at the domain root or a /repo/ subpath.
export default defineConfig({
  base: './',
  server: {
    proxy: {
      '/paituli-data/': {
        target: 'https://www.nic.funet.fi',
        changeOrigin: true,
        rewrite: path => path.replace(/^\/paituli-data/, ''),
      },
    },
  },
  plugins: [vue(), staticPages(), serveApiDocs()],
  resolve: {
    // Point workspace packages directly at source during dev so dist builds are not required.
    alias: [
      { find: /^@observatory\/map-viewer\/markdown$/, replacement: resolve(import.meta.dirname, '../../packages/map-viewer/src/markdown.ts') },
      { find: /^@observatory\/blur-halo\/vue$/, replacement: resolve(import.meta.dirname, '../../packages/blur-halo/src/vue.ts') },
      { find: /^@observatory\/blur-halo$/, replacement: resolve(import.meta.dirname, '../../packages/blur-halo/src/index.ts') },
      { find: /^@observatory\/data\/metadata$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/metadata.ts') },
      { find: /^@observatory\/data\/csv$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/csv.ts') },
      { find: /^@observatory\/data\/zarr$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/zarr.ts') },
      { find: /^@observatory\/data\/ndarray$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/ndarray/index.ts') },
      { find: /^@observatory\/data$/, replacement: resolve(import.meta.dirname, '../../packages/data/src/index.ts') },
    ],
  },
  worker: { format: 'es' },
});

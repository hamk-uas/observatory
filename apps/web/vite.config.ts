import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { comlink } from 'vite-plugin-comlink';

import { datasets } from './src/datasets.ts';

const localePaths = ['en', 'fi', 'sv'] as const;
const routeDirs = [
  'data',
  'project',
  'news',
  'modelling',
  'research',
  ...datasets.map((dataset) => `data/${dataset.id}`),
];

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

      for (const locale of localePaths) {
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
function serveApiDocs() {
  const mime: Record<string, string> = {
    '.css': 'text/css',
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript',
    '.json': 'application/json',
    '.png': 'image/png',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.woff2': 'font/woff2',
  };

  return {
    name: 'serve-api-docs',
    configureServer(server: import('vite').ViteDevServer) {
      // Must run before Vite's HTML middleware to serve TypeDoc's own index.html files.
      server.middlewares.use(async (req, res, next) => {
        const url = (req.url ?? '/').split('?')[0];
        if (!url.startsWith('/api/')) return next();

        const filePath = resolve(
          server.config.publicDir,
          (url.endsWith('/') ? `${url}index.html` : url).slice(1),
        );

        try {
          const content = await readFile(filePath);
          const ext = filePath.slice(filePath.lastIndexOf('.'));
          res.setHeader('Content-Type', mime[ext] ?? 'application/octet-stream');
          res.end(content);
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [comlink(), vue(), staticPages(), serveApiDocs()],
  resolve: {
    // Point workspace packages directly at source during dev so dist builds are not required.
    alias: [
      { find: '@observatory/stac', replacement: resolve(import.meta.dirname, '../../packages/stac/src/index.ts') },
      { find: '@observatory/dataloader', replacement: resolve(import.meta.dirname, '../../packages/dataloader/src/index.ts') },
    ],
  },
  worker: {
    plugins: () => [comlink()],
  },
});

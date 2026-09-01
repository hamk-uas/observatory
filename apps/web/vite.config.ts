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
export default defineConfig({
  base: './',
  plugins: [comlink(), vue(), staticPages()],
  worker: {
    plugins: () => [comlink()],
  },
});

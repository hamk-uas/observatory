import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { defineConfig } from 'vite';
import vue from '@vitejs/plugin-vue';
import { comlink } from 'vite-plugin-comlink';

const localePaths = ['en', 'fi', 'sv'] as const;

function localeAliases() {
  let outDir = '';

  return {
    apply: 'build' as const,
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir);
    },
    name: 'locale-aliases',
    async writeBundle() {
      const indexPath = resolve(outDir, 'index.html');
      const indexHtml = await readFile(indexPath, 'utf8');

      for (const locale of localePaths) {
        const targetPath = resolve(outDir, locale, 'index.html');

        await mkdir(dirname(targetPath), { recursive: true });
        await writeFile(
          targetPath,
          indexHtml
            .replace('<html lang="en">', `<html lang="${locale}">`)
            .replaceAll('./assets/', '../assets/'),
          'utf8',
        );
      }
    },
  };
}

// Relative base so assets resolve whether Pages serves at the domain root or a /repo/ subpath.
export default defineConfig({
  base: './',
  plugins: [comlink(), vue(), localeAliases()],
  worker: {
    plugins: () => [comlink()],
  },
});

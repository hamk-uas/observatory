// @vitest-environment node
import { expect, it } from 'vitest';
import { build } from 'vite';
import { fileURLToPath } from 'node:url';

it('retains the standard backdrop filter in production map-control CSS', async () => {
  const result = await build({
    configFile: false,
    logLevel: 'silent',
    build: {
      write: false,
      rolldownOptions: { input: fileURLToPath(new URL('../src/components/map-controls.css', import.meta.url)) },
    },
  });
  const bundles = Array.isArray(result) ? result : [result];
  const css = bundles.flatMap(bundle => 'output' in bundle ? bundle.output : [])
    .filter(output => output.type === 'asset' && output.fileName.endsWith('.css'))
    .map(output => output.source.toString()).join('\n');
  const surface = css.match(/\.map-control-surface,[^{]+\{([^}]+)\}/)?.[1];
  expect(surface).toMatch(/(?:^|;)backdrop-filter:blur\(16px\)(?:;|$)/);
});

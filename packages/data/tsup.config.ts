import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', metadata: 'src/schema-metadata.ts' },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
});
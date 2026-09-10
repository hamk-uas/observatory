import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', metadata: 'src/schema-metadata.ts', ndarray: 'src/ndarray/index.ts' },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
});
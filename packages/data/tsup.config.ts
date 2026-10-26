import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', metadata: 'src/metadata.ts', embedded: 'src/embedded.ts', csv: 'src/csv.ts', xlsx: 'src/xlsx.ts', temporal: 'src/temporal.ts', computation: 'src/computation.ts', ndarray: 'src/ndarray/index.ts', zarr: 'src/zarr.ts', units: 'src/units.ts', utils: 'src/utils.ts' },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
});
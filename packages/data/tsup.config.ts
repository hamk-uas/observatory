import { defineConfig } from 'tsup';

export default defineConfig({
  entry: { index: 'src/index.ts', metadata: 'src/metadata.ts', embedded: 'src/embedded.ts', csv: 'src/csv.ts', xlsx: 'src/xlsx.ts', temporal: 'src/temporal.ts', computation: 'src/computation.ts', dlm: 'src/dlm.ts', uncertainty: 'src/uncertainty.ts', ndarray: 'src/ndarray/index.ts', zarr: 'src/zarr.ts', units: 'src/units.ts', 'number-format': 'src/number-format.ts', utils: 'src/utils.ts' },
  format: ['esm'],
  dts: true,
  sourcemap: true,
  clean: true,
  // stac-schema-explorer's readers are TypeScript source with extensionless imports; compile them in so that `dist` also
  // runs in Node. Their h5wasm, netcdfjs and geotiff imports stay external, shared with the data loaders.
  noExternal: ['stac-schema-explorer'],
});
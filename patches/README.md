# Patches

## `ol@10.10.0.patch`

Caches linked WebGL programs per context and shader sources in `createProgram` (`ol/webgl/Canvas.js`). OpenLayers
reprojects data tiles with WebGL on canvases taken from a pool, and 10.10.0 (like 10.11.0) compiled and linked the
same two programs again for every reprojected target tile (four shader compiles and two links per tile, never deleted).
Only `ol/reproj/glreproj.js` uses this function, and it sets every uniform and attribute before drawing, so reusing a
program on the context that linked it renders the same pixels (verified pixel-identical on the hourly JSBACH map).
Measured on a desktop GPU with an hourly map step: 180 compiles and 90 links per 10 steps → 0, about 40 ms less main
thread per newly shown frame; shader compilation is typically far slower on mobile GPUs. Remove the patch once
OpenLayers caches reprojection programs itself (the patch applies only to the matching version).

## `zarrita@0.7.5.patch`

Adds support for the `index_location` option of the Zarr v3 `sharding_indexed` codec
(https://zarr-specs.readthedocs.io/en/latest/v3/codecs/sharding-indexed/). zarrita 0.7.5 always reads the shard
index from the end of the shard with a suffix range, so stores written with `index_location: "start"` fail to
decode. Azure Blob Storage ignores suffix ranges, which is why the Blue Marble pyramid keeps its index at the
start.

With `index_location: "start"` the index is read with `{ offset: 0, length: <index size> }`. `"end"` (the default
when the option is absent) behaves as before, and any other value throws `InvalidMetadataError`.

The patch applies to every consumer of zarrita in the workspace, including `ol/source/GeoZarr`. It changes both
`src/` and the compiled `dist/` that is actually loaded. Tests: `packages/data/test/zarr.unit.test.mjs`, which also cover the `jpeg` and `lpcodec` codecs registered by `@observatory/data/zarr` (not part of the patch). The Blue
Marble basemap reads through it (`@observatory/data/zarr`); `pnpm --filter @observatory/map-viewer bench` measures that
reader against the live store.

Remove the patch, and the exact `zarrita` version pin in `packages/data/package.json`, once zarrita releases
`index_location` support (the patch applies only to the matching version).

# observatory

A TypeScript monorepo for working with [STAC](https://stacspec.org/) (SpatioTemporal Asset Catalog) data.

## Packages

- **[`@observatory/data`](packages/data)** — pure STAC document objects plus a separate lazy data hierarchy that can walk catalogs, collections, and items.
- **[`@observatory/web`](apps/web)** — a Vue 3 + Vite web app that currently serves as a demo for HIKET data visualization and may be repurposed in the future.

## Requirements

- Node.js `>= 22`
- [pnpm](https://pnpm.io/)

## Getting started

```sh
pnpm install
pnpm build
```

## Scripts

Run from the repository root:

| Script           | Description                                     |
| ---------------- | ----------------------------------------------- |
| `pnpm build`     | Build all packages.                             |
| `pnpm build:web` | Build the data package and the current web app. |
| `pnpm dev`       | Start the current web app dev server (Vite).    |
| `pnpm typecheck` | Type-check without emitting.                    |
| `pnpm test`      | Build and run the offline library and web regression tests. |

The `@observatory/data` package also exposes `pnpm --filter @observatory/data test:live`, which runs integration tests against a live remote STAC catalog and therefore requires network access.

## Usage

```ts
import { buildDataFrom, DataCatalog } from '@observatory/data';

const component = await buildDataFrom('https://example.com/catalog.json');

if (component instanceof DataCatalog) {
  for (const child of component.childNodes) {
    // Child links are lazy: the network request happens on first get().
    const resolved = await child.get();
    console.log(resolved.id, resolved.type);
  }
}
```

### N-dimensional array data

`@observatory/data/ndarray` loads NetCDF4 (HDF5) files fully into memory as labelled arrays whose buffers are jax-js `np.Array`s on the wasm device, so later elementwise ops, reductions and trend analysis can run on them directly. Decoding uses [h5wasm](https://github.com/usnistgov/h5wasm); CF `_FillValue`/`missing_value` become `NaN` and `scale_factor`/`add_offset` are applied. Dispose datasets when done to free wasm memory.

```ts
import { resolveS3Href } from '@observatory/data';
import { gridGeometry, loadNetCDF, selectDisplayVariable } from '@observatory/data/ndarray';

const dataset = await loadNetCDF(resolveS3Href(asset.href, 'https://lake.fmi.fi'));
try {
  const flux = selectDisplayVariable(dataset)!;            // e.g. CO2_flux_net, dims [time, lat, lon]
  const { extent, flipY } = gridGeometry(flux);             // cell-edge extent in coordinate units
  const values = await flux.toTypedArray();                 // row-major Float32Array with NaN fill
} finally {
  dataset.dispose();
}
```

Chunked loading and Zarr v3 are planned; the `NdDataset`/`NdDataArray` shapes are designed so those can be added without API changes.

`loadGeoTIFF` decodes single-band GeoTIFFs (via [geotiff.js](https://github.com/geotiffjs/geotiff.js)) into the same shapes, and `createDataArray`/`createDataset` build datasets from typed arrays. `alignGrid`, `co2MassRaster` and `sumMasked` run on jax-js: they re-orient one grid onto another by coordinates (flipping north-up rasters against ascending-latitude NetCDF grids), convert an areal flux (mol m⁻² a⁻¹) to mass per cell (Mt a⁻¹) with a cell-area raster, and reduce a masked grid over its spatial dimensions with NaN treated as 0.

### Out-of-STAC and synthetic data

The data hierarchy is not limited to fetched STAC documents. `DataItemNode.local()` wraps a data file (e.g. a GeoTIFF) as an item with a single `data` asset, `DataItemNode.synthetic()` wraps a computed product, and `DataCatalog.local()` groups such items; `addItemNode()` appends items to any catalog or collection. Each node reports its `origin` (`'stac' | 'local' | 'synthetic'`), and local/synthetic nodes cache their array data behind `data()` until `disposeData()`.

## Demo web app

The [`apps/web`](apps/web) package is a Vue 3 + Vite app that currently acts as a HIKET data-visualization demo built on the monorepo's modules. Routes are loaded on demand so the landing page does not initialize STAC validation. The TROPOMI diagnostic example lives under `src/debug` and shares its loading state across dataset panels. This role may change in the future.

The national carbon balance view renders the JSBACH-HIMMELI yearly net CO₂ flux grid for the selected timeline year as an OpenLayers tile layer (`src/viewer`). The STAC item's `s3://` asset hrefs are rewritten to `https://lake.fmi.fi/...`; h5wasm, geotiff.js and jax-js are only downloaded when that view is opened. Opening it also loads the grid-cell-area and Finland/region mask GeoTIFFs from `public/data/` into a local `DataCatalog` alongside the STAC item, and computes the annual net CO₂ mass flux over Finland for every timeline year (flux × cell area × molar mass, summed over the Finland mask) as a synthetic catalog item. The series is currently written to the browser console.

The build emits localized entry points at `/`, `/en/`, `/fi/`, and `/sv/`, plus a static `index.html` for every in-app route (e.g. `/fi/data/peatland-forests/`), so history-mode URLs (no `#`) deep-link on static hosting without server rewrites. The app selects its language from the current pathname, so those URLs share the same JavaScript application code.

```sh
pnpm dev            # start the dev server at http://localhost:5173
pnpm build:web      # produce a production build in apps/web/dist
```

## Library contracts

- `component.stac.raw` preserves document fields for inspection. Typed `links` and `assets` expose only structurally checked entries; unresolvable URLs are omitted from navigation and reported as warnings. Missing schema-required fields still reject the document.
- Relative links and assets resolve against the final HTTP response URL, including redirects.
- Both catalogs and collections expose lazy `childNodes` and `itemNodes`. Concurrent `get()` calls share a promise, and failed loads can be retried.
- `properties` retains prototype-based inherited lookup for compatibility. `ownProperties` exposes local metadata; `effectiveProperties` materializes inherited metadata as an enumerable, serializable record. `materializeProperties()` is also available directly.
- Metadata-only consumers can import from `@observatory/data/metadata` without importing Ajv. Validators initialize on the first validation request.

## Maintenance

Run `pnpm --filter @observatory/data schemas:generate` after updating vendored schemas or their translation map. Paths resolve relative to the scripts, not the working directory. `schemas:check` verifies translations and the generated registry without writing files.

`@hamk-uas/jax-js-nonconsuming` is installed from a vendored tarball in `packages/data/vendor/`; see the README there for why the GitHub tag cannot be installed directly on Windows yet and how to switch back.

The shared web route/locale manifest drives both routing and static page generation. Runtime public-image links use the deployment base, including repository-subpath hosting. Catalog URLs encode link occurrences losslessly; legacy slash-separated ID bookmarks remain supported. Prefetching is limited to the first 12 children with at most four concurrent loads and does not block rendering the selected node.

Web tests cover navigation races, retry, disposal, malformed metadata rendering, deployment URLs, partner labels, and docs path containment. The deployment workflow runs offline tests and typechecks before publishing.

## Deploying the demo to GitHub Pages

The current web demo is deployed by the [`Deploy demo to GitHub Pages`](.github/workflows/deploy-pages.yml) workflow, which builds `apps/web` and publishes `apps/web/dist` on every push to `main`.

The Vite `base` is set to `./` (relative) in [apps/web/vite.config.ts](apps/web/vite.config.ts) so assets resolve whether Pages serves the site at the domain root (e.g. `https://<name>.pages.github.io/`) or under a `/<repo>/` subpath. No change is needed if you rename the repository.

One-time setup you need to do in GitHub:

1. Push this repository to GitHub with the default branch named `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` (or run the workflow manually from the **Actions** tab via **Run workflow**).

After the workflow finishes, the site URL appears in the workflow run's **deploy** job and under **Settings → Pages**.

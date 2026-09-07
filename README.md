# observatory

A TypeScript monorepo for working with [STAC](https://stacspec.org/) (SpatioTemporal Asset Catalog) data.

## Packages

- **[`@observatory/data`](packages/data)** — pure STAC document objects plus a separate lazy data hierarchy that can walk catalogs, collections, and items.
- **[`@observatory/web`](apps/web)** — a Vue 3 + Vite web app (Naive UI, Comlink web workers) that currently serves as a demo for HIKET data visualization and may be repurposed in the future.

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
| `pnpm test`      | Build and run the mocked (offline) unit tests.  |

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

## Demo web app

The [`apps/web`](apps/web) package is a Vue 3 + Vite app that currently acts as a HIKET data-visualization demo built on the monorepo's modules. It uses [Naive UI](https://www.naiveui.com/) for components and [Comlink](https://github.com/GoogleChromeLabs/comlink) (via [`vite-plugin-comlink`](https://github.com/mathe42/vite-plugin-comlink)) to run computation in web workers off the main thread. This role may change in the future.

The build emits localized entry points at `/`, `/en/`, `/fi/`, and `/sv/`, plus a static `index.html` for every in-app route (e.g. `/fi/data/peatland-forests/`), so history-mode URLs (no `#`) deep-link on static hosting without server rewrites. The app selects its language from the current pathname, so those URLs share the same JavaScript application code.

```sh
pnpm dev            # start the dev server at http://localhost:5173
pnpm build:web      # produce a production build in apps/web/dist
```

## Deploying the demo to GitHub Pages

The current web demo is deployed by the [`Deploy demo to GitHub Pages`](.github/workflows/deploy-pages.yml) workflow, which builds `apps/web` and publishes `apps/web/dist` on every push to `main`.

The Vite `base` is set to `./` (relative) in [apps/web/vite.config.ts](apps/web/vite.config.ts) so assets resolve whether Pages serves the site at the domain root (e.g. `https://<name>.pages.github.io/`) or under a `/<repo>/` subpath. No change is needed if you rename the repository.

One-time setup you need to do in GitHub:

1. Push this repository to GitHub with the default branch named `main`.
2. In the repository, open **Settings → Pages**.
3. Under **Build and deployment → Source**, select **GitHub Actions**.
4. Push to `main` (or run the workflow manually from the **Actions** tab via **Run workflow**).

After the workflow finishes, the site URL appears in the workflow run's **deploy** job and under **Settings → Pages**.

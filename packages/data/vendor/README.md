# Vendored jax-js-nonconsuming

`hamk-uas-jax-js-nonconsuming-0.12.14.tgz` is `pnpm pack` of
https://github.com/hamk-uas/jax-js-nonconsuming/tree/v0.12.14 built with one change to
`tsdown.config.mjs`: `external()` returns `false` for absolute ids (`isAbsolute(id)`).

Installing the tag directly (`github:hamk-uas/jax-js-nonconsuming#v0.12.14`) breaks on
Windows because rolldown passes resolved `C:\...` ids to `external()`, which then emits
`./pprint.ts`-style imports and an absolute pnpm temp path for the oxc `using` helper.
Once that is fixed upstream, replace this tarball with the git dependency again
(`"@hamk-uas/jax-js-nonconsuming": "github:hamk-uas/jax-js-nonconsuming#vX.Y.Z"`) and add the
pnpm `allowBuilds` entry for it in `pnpm-workspace.yaml` (pnpm keys git dependencies by resolved
tarball URL, so use the key it suggests on the first install).

Known upstream issues worked around in `src/ndarray/backend.ts`: jax-js 0.12 tests
`instanceof Float16Array` unguarded, which throws on Node 22 and browsers without `Float16Array`.

# Vendored dlm-js

`dlm-js-0.1.0.tgz` is `pnpm pack` of https://github.com/hamk-uas/dlm-js (`8da17d52885743aa9656e288d9f1d307de8b60eb`)
built against the vendored `@hamk-uas/jax-js-nonconsuming` tarball with two packaging adjustments so downstream
workspaces share one WASM runtime without git-building `jax-js-nonconsuming` on Windows:

1. `vite.config.ts` externalizes `/^@hamk-uas\/jax-js-nonconsuming(\/|$)/` (both the root package and `/optax`).
2. `package.json` declares `"peerDependencies": { "@hamk-uas/jax-js-nonconsuming": ">=0.11.0" }` instead of a git
   dependency on `#v0.11.0`, and omits `prepare` / `prepublishOnly` hooks.

Once `dlm-js` is published to npm (and `jax-js-nonconsuming` installs cleanly on Windows), replace
`"file:vendor/dlm-js-0.1.0.tgz"` in `packages/data/package.json` with the published semver range.

# Vendored lpcodec-wasm

`lpcodec-wasm-0.5.0.tgz` is the unmodified `v0.5.0` release tarball from
https://github.com/OlliNiemitalo/LPCodec/releases/tag/v0.5.0
(`sha256: 70136795693bcf7ceda678f0ec95653ad786051d1751c15a7b36bb9d8bc589c1`), vendored because
`lpcodec-wasm` is not yet published on the npm registry.

Once `lpcodec-wasm` is published to npm, replace `"file:vendor/lpcodec-wasm-0.5.0.tgz"` in
`packages/data/package.json` with the published semver range.



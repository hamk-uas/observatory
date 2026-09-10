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

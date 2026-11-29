# Vite 8 migration assessment

## Scope and state

This assessment uses the isolated worktree `D:/worktrees/tuari_react_hono/t3-fda16603-90dbbdab8f8a1ead`, branch `t3/fda16603`, based at `2e73cc79e820fcb9c78d06a698124b6459b5f9a0`. The worktree was clean at start. Verification mode is affected-local / CI-final. Review tier is elevated integration risk: a major bundler change affects generated assets, dynamic imports, dev-server behavior, and Tauri packaging.

This is a migration assessment, not an executed upgrade. The package and lockfile changes needed to install Vite 8 are not authorized in this lane. No Vite configuration or dependency files were changed. `apps/web/vite.config.ts` still configures Vite 7 with Rollup-compatible options.

## Current package state

`apps/web/package.json` declares Vite `7.3.7`, `@vitejs/plugin-react-swc` `^4.2.3`, `@tailwindcss/vite` `^4.2.1`, and Tailwind CSS `^4.2.1`. The lockfile resolves Vite `7.3.7`, plugin-react-swc `4.2.3`, Tailwind Vite `4.2.1`, Tailwind CSS `4.2.1`, and Vitest `5.1.0`.

The locked plugin peers do not admit Vite 8:

- `@vitejs/plugin-react-swc@4.2.3` accepts Vite `^4 || ^5 || ^6 || ^7`.
- `@tailwindcss/vite@4.2.1` accepts Vite `^5.2.0 || ^6 || ^7`.
- `vitest@5.1.0` already accepts Vite `^6.4.0 || ^7.0.0 || ^8.0.0`. No Vitest version change is currently indicated.

Candidate minimum direct-package set for the parent to vet and authorize:

| Package | Candidate version | Reason |
| --- | --- | --- |
| `vite` | `8.3.8` | Parent's registry review prefers this mature official Vite release over `8.4.0`, which was only days old at review time. Its Node engine range includes Node 22.14. |
| `@vitejs/plugin-react-swc` | `4.3.0` | First queried stable version whose Vite peer range includes `^8`; it preserves the existing SWC plugin. |
| `@tailwindcss/vite` | `4.2.2` | First queried stable version whose Vite peer range includes `^8`. It depends on matching Tailwind `4.2.2` packages. |
| `tailwindcss` | `4.2.2` | Align the direct Tailwind package with the selected Vite plugin's exact `4.2.2` dependencies. |

These are candidates, not authorization to fetch or install. The parent must vet each candidate and the complete resolved transitive bundle before authorizing the frozen-lockfile dependency step. The existing ranges in `apps/web/package.json` allow these compatible versions, but the lock currently pins the older releases. No package manifest or lockfile was edited.

## Migration facts from official documentation

Sources read:

- Vite, [Migration from v7](https://vite.dev/guide/migration), saved by the parent at `D:/worktrees/tuari_react_hono/manager-615-ordinary-st-c43701784023efd9/.scratch/reviews/vite8/migration.html`.
- Rolldown, [Manual Code Splitting](https://rolldown.rs/in-depth/manual-code-splitting).
- Vite 7, [Rolldown Integration](https://v7.vite.dev/guide/rolldown), linked from the Vite migration guide.

Vite 8 replaces Rollup and esbuild with Rolldown and Oxc-based tooling. The migration guide says object-form `output.manualChunks` is no longer supported and function-form `output.manualChunks` is deprecated. `build.rollupOptions` is deprecated in favor of `build.rolldownOptions`. Vite's migration guide points chunk grouping to Rolldown's `output.codeSplitting.groups`.

Rolldown's manual splitting documentation describes groups as selectors that can capture dependencies recursively. It also notes that manual groups can introduce circular imports and that Rolldown may emit a `runtime.js` chunk to preserve initialization order. Therefore, mechanically translating the existing `manualChunks` function to groups is not enough. A production build must check the actual chunks and ensure lazy routes remain lazy.

The linked Vite 7 Rolldown preview guide predates Vite 8 and demonstrates `output.advancedChunks`. Do not copy that preview API into the Vite 8 config. Vite 8's migration guide points to `output.codeSplitting`, and the current Rolldown manual-splitting page documents `codeSplitting.groups`.

The Vite 8 migration guide also updates the default `baseline-widely-available` browser target. This repository does not explicitly set `build.target`. The target change must be reviewed against the web and Tauri runtime requirements before accepting Vite's new default.

## Existing behavior to preserve

`apps/web/vite.config.ts` is the Vite config interface for the web app and is merged into `apps/web/vite.connected-exact.config.ts`. The migration should leave these contracts intact:

- Vendor grouping by package root and the current named chunks (`vendor-react`, `vendor-tanstack`, `vendor-i18next`, `vendor-zod`, `vendor-fuse`, `vendor-orpc`, `vendor-auth`, and `vendor-ui`). The current function also normalizes Windows separators and avoids grouping unrecognized packages.
- Build-time Arabic font preload injection. `apps/web/src/web-hygiene/prod-html.test.ts` builds the real app and checks the emitted preload URL against the hashed CSS font asset.
- Loopback-only dev and preview listeners with `strictPort: true` and the `WEB_PORT` contract.
- Dynamic route splitting and actual module loading, rather than a text-only config assertion.
- The connected-exact config's `mergeConfig` behavior and workspace contract alias.
- `apps/desktop/src-tauri/tauri.conf.json`'s `frontendDist: ../../web/dist` and build commands. The packaged frontend must contain all referenced JS, CSS, route chunks, and fonts.
- Vitest 5.1.0 compatibility. Its current Vite peer range includes Vite 8, but its tests must run with the exact Vite instance selected by the updated lock.

Architecture: no module, seam, or interface changed in this assessment. If the later migration only replaces bundler options in the existing config, record `architecture: no seam moved` in the completed migration design. Keep any architecture review scoped to changed config behavior and direct callers.

## Proof required after dependency authorization

1. In Node 22.14, run the focused web config and production-HTML tests with the approved Vite and plugin versions. Confirm the actual emitted vendor chunks by building a real app entry, and verify dynamic routes still load as separate output chunks.
2. Run focused dev-server checks for HMR, host binding, and strict-port collision behavior. Exercise both the base config and connected-exact merged config.
3. Build the web app and inspect emitted JS, CSS, route chunks, and Arabic WOFF2. Confirm the static preload points at the same font referenced by emitted CSS.
4. Check the generated `apps/web/dist` tree against the Tauri `frontendDist` path and existing packaging configuration. Do not build a Tauri installer unless a concrete gap requires it and the parent authorizes the heavy run.
5. Run affected lint, typecheck, and Vitest checks. Full suite and production build remain CI-final unless a named CI gap or migration uncertainty justifies a queued local heavy run.

No tests were run for the Vite 8 migration because this worktree still has the Vite 7.3.7 lock and the parent has not authorized dependency changes. Existing test behavior is documented above; it is not evidence of Vite 8 compatibility.

## Applied lessons

- Applied `testing/phantom-test-failures-after-dependency-bumps-stale-node-modules-per-checkout-worktree`: after the parent authorizes a lockfile update, verify the installed package versions in this specific worktree before trusting test results.
- Applied `testing/cap-the-test-worker-pool-the-default-takes-the-whole-machine`: keep Vitest's configured two-worker cap when testing the migration.
- Applied `desktop/tauri-s-resource-dir-carries-the-prefix-and-node-cannot-use-it-as-the-main-script`: leave desktop runtime and Tauri path behavior out of scope; validate frontend output at the existing packaging path rather than changing the Tauri app.
- No repeated Vite-migration lesson candidate emerged from this assessment.

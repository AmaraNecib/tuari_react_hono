# Vite 8 migration assessment

## Scope and state

This work uses the isolated worktree `D:/worktrees/tuari_react_hono/t3-fda16603-90dbbdab8f8a1ead`, branch `t3/fda16603`, based at `2e73cc79e820fcb9c78d06a698124b6459b5f9a0`. The worktree was clean at initial assessment. The parent then merged `origin/develop` at `6e1936d20a39aae8b1b49bd764849808492f4928` and changed the web manifest and lockfile. Verification mode is focused-local / CI-final-pending. Review tier is elevated integration risk: a major bundler change affects generated assets, dynamic imports, dev-server behavior, and Tauri packaging.

The parent completed transitive vetting and installed the frozen Vite 8 lockfile. This lane has not changed `apps/web/package.json` or `pnpm-lock.yaml`. The config migration and output assertions passed the focused build, dev-server, and type checks recorded below.

## Preserved emitted-syntax baseline

The first independent review identified that leaving Vite 8's new default target implicit could raise the browser/WebView syntax floor. The parent inspected the installed Vite 7.3.7 constant and pinned its exact targets: Chrome 107, Edge 107, Firefox 104 and Safari 16. This preserves the prior compiler target; it does not declare new browser support or prove all application APIs work on those versions. The affected production HTML/chunk/font tests passed again with this target through the heavy-work queue. No installer certification is claimed.

## Current package state

The parent's current `apps/web/package.json` pins Vite `8.3.8`, `@vitejs/plugin-react-swc` `4.3.0`, `@tailwindcss/vite` `4.2.2`, and Tailwind CSS `4.2.2`. The generated lock resolves those versions with Vitest `5.1.0`.

Before the pin update, the lock resolved Vite `7.3.7`, plugin-react-swc `4.2.3`, and Tailwind Vite/Tailwind CSS `4.2.1`. Their peers excluded Vite 8. Vitest `5.1.0` already accepts Vite `^6.4.0 || ^7.0.0 || ^8.0.0`, so its version did not change.

The parent vetted the four direct versions and the full resolved transitive set, including Rolldown `1.2.19`, which Vite resolves through its `~1.2.18` range.

The lock's `tinyglobby`/`fdir` peer pair is partly pre-existing: the base lock already contains `tinyglobby@0.2.17` with `fdir@6.5.0(picomatch@4.0.7)` and the `fdir` peer snapshot. The new Vite importer moves from `tinyglobby@0.2.15` and `picomatch@4.0.4` to `tinyglobby@0.2.17` and `picomatch@4.0.7`. Do not treat the pair's pre-existence as proof that the Vite importer's change is harmless.

Parent-vetted direct package set:

| Package | Candidate version | Reason |
| --- | --- | --- |
| `vite` | `8.3.8` | Parent's registry review prefers this mature official Vite release over `8.4.0`, which was only days old at review time. Its Node engine range includes Node 22.14. |
| `@vitejs/plugin-react-swc` | `4.3.0` | First queried stable version whose Vite peer range includes `^8`; it preserves the existing SWC plugin. |
| `@tailwindcss/vite` | `4.2.2` | First queried stable version whose Vite peer range includes `^8`. It depends on matching Tailwind `4.2.2` packages. |
| `tailwindcss` | `4.2.2` | Align the direct Tailwind package with the selected Vite plugin's exact `4.2.2` dependencies. |

The parent owns the exact package pins and generated lockfile. The parent completed the transitive review and installed the frozen lockfile with pnpm `12.23.0` under Node `22.14.0` (native ABI `127`). The first install attempt timed out after 180 seconds on registry requests; the preserved retry completed in two seconds with all 716 packages reused and no downloads. `prepare` ran Husky only. The install log also reports that `agent-browser` and `impeccable` require Node 24; do not run those tools under Node 22.

The install logs are `C:/Users/sensei57/AppData/Local/Temp/vite8-parent-install.log` and `C:/Users/sensei57/AppData/Local/Temp/vite8-parent-install-retry.log`. The parent recorded the package review in `C:/Users/sensei57/AppData/Local/Temp/vite8-transitive-vet.json`.

The parent reviewed 69 newly resolved packages. OSV and deps.dev returned no advisories for the queried versions, and the GitHub advisory checks for Rolldown, Lightning CSS, PostCSS, source-map-js, and the direct packages found none. No new package name or unestablished lookalike entered the lock.

Three resolved packages lack registry build attestations: `lightningcss@1.32.0` and `1.33.0` from the official Parcel repository, `source-map-js@1.2.4`, and `@tybys/wasm-util@0.10.5`. The vet records one maintainer and substantial weekly downloads for each. The parent accepted these residuals for this requested toolchain update. `@emnapi` 2 beta packages belong to an optional WASM branch, have attestations, and are not direct runtime dependencies of the web app.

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

`apps/web/vite.config.ts` configures the web app and is merged into `apps/web/vite.connected-exact.config.ts`. The migration retains these contracts:

- Vendor grouping by package root and the current named chunks (`vendor-react`, `vendor-tanstack`, `vendor-i18next`, `vendor-zod`, `vendor-fuse`, `vendor-orpc`, `vendor-auth`, and `vendor-ui`). The current function also normalizes Windows separators and avoids grouping unrecognized packages.
- Build-time Arabic font preload injection. `apps/web/src/web-hygiene/prod-html.test.ts` builds the real app and checks the emitted preload URL against the hashed CSS font asset.
- Loopback-only dev and preview listeners with `strictPort: true` and the `WEB_PORT` contract.
- Dynamic route splitting and actual module loading, rather than a text-only config assertion.
- The connected-exact config's `mergeConfig` behavior and workspace contract alias.
- `apps/desktop/src-tauri/tauri.conf.json`'s `frontendDist: ../../web/dist` and build commands. The packaged frontend must contain all referenced JS, CSS, route chunks, and fonts.
- Vitest 5.1.0 compatibility. Its current Vite peer range includes Vite 8, but its tests must run with the exact Vite instance selected by the updated lock.

Architecture: no module, seam, or application interface moved. Changes are limited to bundler configuration, the Vitest config path expression recommended by Vite's native-loader warning, the emitted-output regression test, and the lock-version expectations. Record `architecture: no seam moved`; scope architecture review to these config behaviors and their direct callers.

## Verification results

All commands below used Node `22.14.0` and native ABI `127`. Vite resolved to `8.3.8`, Rolldown to `1.2.19`, plugin-react-swc to `4.3.0`, and Vitest to `5.1.0`.

1. **Production HTML and chunk graph.** `pnpm --filter @tuari/web exec vitest run src/web-hygiene/prod-html.test.ts --reporter=verbose` passed 2/2 tests. The real Vite build emitted all eight named vendor groups, kept `home-view.tsx` and `inventory-exact-page.tsx` behind dynamic imports, and preserved the static Arabic font preload against emitted CSS. The focused Vitest run took 2.32 seconds. Log: `D:/worktrees/tuari_react_hono/t3-fda16603-90dbbdab8f8a1ead/.scratch/reviews/vite8/prod-html-20261130-002026.log`.

   The first assertion incorrectly required `inventory-exact-page.tsx` itself to be marked as a dynamic entry. Rolldown emits it as a chunk reached through a dynamic import edge instead. The test now checks the emitted chunk graph and passes. Vitest initially warned that `vitest.config.ts` used `__dirname` with the future native config loader. Replacing it with `import.meta.dirname` removed the warning; the passing rerun had no warning.

2. **Dev server.** The focused probe ran against both `vite.config.ts` and `vite.connected-exact.config.ts`. Both served `/` with HTTP 200 from `127.0.0.1`, completed the HMR WebSocket handshake and an update after a source change, and rejected a port collision. The probe took 675 ms for base HMR and 228 ms for connected-exact HMR. Log: `D:/worktrees/tuari_react_hono/t3-fda16603-90dbbdab8f8a1ead/.scratch/reviews/vite8/dev-server-20261130-001623.log`.

3. **Tauri frontend output.** `pnpm --filter @tuari/web run build` passed, including `tsc --noEmit`. The build took 1.48 seconds and emitted 68 JavaScript chunks. A post-build check found eight referenced assets on disk, verified the Arabic preload against its CSS font file, and resolved Tauri's `frontendDist` to the generated `apps/web/dist` directory. Log: `D:/worktrees/tuari_react_hono/t3-fda16603-90dbbdab8f8a1ead/.scratch/reviews/vite8/web-build-20261130-001819.log`. No Tauri installer was built.

4. **Type, lint, and dependency checks.** Direct TypeScript checking passed with exit 0 in 61.1 seconds. ESLint passed for `vite.config.ts`, `vitest.config.ts`, and `src/web-hygiene/prod-html.test.ts` with exit 0 in 4.8 seconds. The dependency-security tests passed 6/6 and dependency-audit tests passed 16/16. Logs are in `.scratch/reviews/vite8/` with the `web-tsc-direct`, `web-eslint-direct`, `dependency-security`, and `dependency-audit` prefixes. `git diff --check` passed.

   The first web typecheck ran before `packages/contracts/dist` existed and before the package-root helper rejected an undefined path segment. It failed with missing `@tuari/contracts` declarations and `TS2345` at `vite.config.ts`. The production test's setup built contracts, the helper now guards that path, and the later typechecks passed. Preserved failure log: `.scratch/reviews/vite8/web-typecheck-initial-failure.log`.

The full web test suite, browser navigation tests, CI checks, and Tauri packaging were not run. The route check proves emitted dynamic import edges, not a browser navigation through every route. CI acceptance remains pending; this lane did not run a full suite, browser suite, Tauri build, or installer.

## Test-audit follow-up at `d7d62144e467ffe00e71ceca518e571f2e21e7bb`

Added a resolved-config regression test in `apps/web/src/web-hygiene/prod-html.test.ts`. It pins Vite's build target to `chrome107`, `edge107`, `firefox104`, and `safari16`. The focused Vitest command passed 1 test with 2 skipped in 6.79 seconds. Log: `.scratch/reviews/vite8/target-test-20261130-014222.log`.

Added one production-preview Playwright case in `tests/e2e/vite8-production-lazy-route.spec.ts`, isolated by `tests/browser/vite8-production.config.ts`. It builds the app and checks the emitted graph, then opens the app in the installed Edge channel. The test starts the real managed API entry against a unique synthetic SQLite database and uses the existing sign-in/bootstrap helper. It does not mock API routes or bypass authentication. The test confirms that the inventory chunk is absent from requests before navigation, returns HTTP 200 after navigating through the real `دليل العناصر` link, and renders the inventory heading. It checks uncaught page errors and HTTP error responses. It filters the known oRPC `AbortError` logged when route teardown cancels stale dashboard queries, and fulfills the browser's implicit `/favicon.ico` request with 204 because the app has no favicon.

The single browser case passed in 119.7 seconds under Node `22.14.0`, using the existing Edge installation. The output records `target=chrome107,edge107,firefox104,safari16`, route chunk `assets/inventory-exact-page-z-H_EKHG.js`, no initial request, and navigation response 200. Log: `.scratch/reviews/vite8/production-route-smoke-20261130-014256.log`. A post-run check confirmed ports 18437 and 18438 were free and no managed API or smoke processes remained.

The focused target test, web TypeScript check, `git diff --check`, and direct ESLint run passed. The direct ESLint run covered the changed Vitest test, browser spec, browser config, and Vite configs. An earlier ESLint invocation from the web package ignored the two root-level browser files because they are outside that package's base path; the root-invoked ESLint command with `apps/web/eslint.config.mjs` checked them instead. The TypeScript check took 342.9 seconds. Logs: `.scratch/reviews/vite8/vite8-final-web-tsc-20261130-014618.log` and `.scratch/reviews/vite8/vite8-final-eslint-20261130-014618.log`.

The smoke needed several corrections before it passed: use the app's Arabic link label, match Vite's complete emitted filename instead of prefixing `assets/` twice, and distinguish expected query cancellation from uncaught browser errors. Failed-run logs remain in `.scratch/reviews/vite8/`. The smoke builds production output, but it does not replace CI, the full web/browser suites, Tauri packaging, or the three independent review lenses. Those gates remain open.

## CI regression follow-up

The viewer build failure was a missing subpath alias. Automatic JSX injects `react/jsx-runtime`; the standalone builder resolved `react` and the React DOM entries from `apps/web`, but Rolldown could not resolve that subpath from the repository-root build. Added an exact alias using the already-installed `apps/web` runtime. The new `tests/viewer-dashboard.test.mjs` case calls the real builder and checks its output. On Node `22.14.0`, it failed on the original tree with Rolldown's unresolved-import error, then passed with the existing model cases: 6/6, 13.5 seconds. Logs: `.scratch/reviews/vite8/viewer-dashboard-red-confirmed-20261130-082212.log` and `.scratch/reviews/vite8/viewer-dashboard-committed-scope-20261130-083658.log`.

The CI route smoke used the default `playwright.config.ts`, whose base URL is the Vite dev server on port 3000. Its sign-in helper calls `page.goto("/")`; the production fixture is served on port 18437, but the spec had only checked that `baseURL` existed. The browser therefore left the production-preview contract and failed to find the phone field. Set a spec-local base URL to the fixture's port and assert both the configured and live page origins. The lazy-chunk response matcher now also requires the production origin. Under the default CI Playwright config, the focused case passed on Node `22.14.0` in 84.5 seconds: initial route chunk absent, navigation response 200, inventory heading visible. Log: `.scratch/reviews/vite8/production-route-default-config-20261130-085601.log`. The isolated production config also passed in 166.4 seconds: `.scratch/reviews/vite8/production-route-smoke-20261130-085159.log`.

Two earlier smoke attempts timed out during setup: one at the 120-second hook limit while Vite was transforming under concurrent heavy work, and one at the existing 90-second synthetic-API readiness limit. I did not raise either timeout. A fork-level probe using the same `tsx` loader and readiness contract passed in 26.4 seconds; its owned database was removed. The subsequent default-config production case passed. Logs: `.scratch/reviews/vite8/production-route-smoke-20261130-082416.log` and `.scratch/reviews/vite8/production-route-smoke-20261130-084244.log`.

The full `tests/telemetry-viewer.test.mjs` file is not valid Windows proof here: all 9 tests stop on the existing `Unsafe input replacement` inode check in `scripts/viewer/pipeline.mjs`. The focused dashboard suite exercises the fixed builder and passes. No full suite or new dependency was run. The earlier migration review lenses remain complete; this delta needs only the parent's review.

## Applied lessons

- Applied `testing/phantom-test-failures-after-dependency-bumps-stale-node-modules-per-checkout-worktree`: after the parent authorizes a lockfile update, verify the installed package versions in this specific worktree before trusting test results.
- Applied `testing/cap-the-test-worker-pool-the-default-takes-the-whole-machine`: keep Vitest's configured two-worker cap when testing the migration.
- Applied `desktop/tauri-s-resource-dir-carries-the-prefix-and-node-cannot-use-it-as-the-main-script`: leave desktop runtime and Tauri path behavior out of scope; validate frontend output at the existing packaging path rather than changing the Tauri app.
- No repeated Vite-migration lesson candidate emerged from this assessment.

## CI spec registration correction

Head 77c22d73 passed the viewer check but failed the existing E2E-map anti-rot assertion: the new production-route spec had no registration. Register it under the existing cross-cutting always_specs collection, alongside other boot/build smoke tests. This adds coverage to affected E2E runs; it changes no selector algorithm, fail-closed fallback, area gate, required check, workflow or branch protection. Documentation-only skips remain skips. The selector test now explicitly asserts that this spec joins affected runs.

Explicit Node 22.14.0 red proof: 27 passed, one anti-rot failure. Green proof: 28/28 passed in 2.09 seconds. Logs: C:/Users/sensei57/AppData/Local/Temp/vite8-selection-red.log and vite8-selection-green.log. Bounded delta review and new-head CI remain required.

## Hosted production-smoke corrections

The hosted review identified two valid P2s at 77c22d73: the smoke overwrote normal web dist with its temporary API URL, and the default Playwright config's 30-second hook budget could expire before the 90-second API startup plus frontend build. The spec now builds and previews the same unique OS-temporary output directory, removes only that owned directory during cleanup, and restores environment values in finally blocks. The beforeAll hook declares its own 180-second setup budget; browser assertions and production origin/lazy-chunk checks are unchanged.

Parent ran the one targeted Chromium case with the default Playwright config through heavy_run on explicit Node 22.14.0: 1 passed in 1.5 minutes. Build took 9.69 seconds; route chunk was absent initially, fetched with HTTP 200 after navigation, and the route rendered. The normal apps/web/dist file/hash manifest was identical before and after. Log and manifests: C:/Users/sensei57/AppData/Local/Temp/vite8-temp-output-default-proof-02.log and its .before-dist.txt/.after-dist.txt companions. The first attempt failed before browser setup because the ambient pnpm executable tried bootstrapping its own platform package; no grant/package change was made. The successful attempt used a process-local shim invoking the already-installed pnpm12.23.0 entrypoint with Node22. No ambient runtime changed. Root-level direct ESLint could not find a config for this E2E spec; no lint pass is claimed for that command. Independent bounded review and current-head CI remain required.

Bounded review accepted the two hosted corrections but found a P3 setup-failure leak: environment mutations occurred before the guarded block. Moved every environment mutation inside the existing try/finally cleanup scope. Early database-directory or temporary-directory allocation failures now occur before any environment change. This is a control-flow-only correction; the successful happy-path browser proof remains bounded to its recorded source. No browser rerun was done merely to refresh a report. A fresh read-only delta check remains required before publication.

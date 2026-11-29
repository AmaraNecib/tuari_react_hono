# pnpm 12.23.0 alignment

## Scope and authority

Owner-requested package-manager alignment in `D:/worktrees/tuari_react_hono/t3-3200abd0-e59288a8997eabf5`, branch `t3/3200abd0`, based on `2e73cc79e820fcb9c78d06a698124b6459b5f9a0`. Verification mode: `focused-local / CI-final-pending`, following the repository workflow. The owner authorized pnpm alignment to `12.23.0`; this does not authorize changing Node, native ABI, CI selectors, gates, or build permissions.

Changed scope is the root `packageManager` pin, workspace build-script approval policy, and regression coverage for those settings and existing workflow selectors. The lockfile includes pnpm 12's generated leading package-manager resolution document; the application dependency document remains unchanged. `pnpm/action-setup@v4` continues to inherit the root pin. Node 22 and frozen installs stay as configured.

## Build approval meaning

`allowBuilds` is pnpm's replacement for `onlyBuiltDependencies`. The two `true` entries preserve the existing approvals for `better-sqlite3` and `prisma`. pnpm 12's default `strictDepBuilds: true` treats unlisted packages as unapproved and fails an install if their build scripts are reached. `better-sqlite3-multiple-ciphers` remains unlisted so its shipped Windows prebuild is used instead of triggering `node-gyp` compilation. No additional package receives build permission.

## Migration facts checked against pnpm docs

The official [v10 migration guide](https://pnpm.io/migration) says the v10-to-v11 migration also applies when moving directly to v12. It replaces `onlyBuiltDependencies` and related controls with `allowBuilds: { package: true | false }`. The official [v11 migration guide](https://pnpm.io/migration-v11) says v12 reads the same lockfile, workspace file, and store as v11. It also says a pinned pnpm 12 treats unrecognized workspace settings as errors. The official [build settings reference](https://pnpm.io/settings/build) says unlisted builds are denied by default, with `strictDepBuilds` enabled by default.

These config and source assertions protect the intended policy and workflow shape. They do not prove that pnpm 12 executed an install, that native lifecycle behavior is correct, or that the Windows SQLCipher prebuild loads. Those checks require the parent-supplied vetted pnpm 12.23.0 binary and current-head CI.

## Verification and review

Focused regression: `node --test tests/workflow-policy.test.mjs`. It checks the exact version pin, exact approved package set, absence of the SQLCipher package from approvals, setup-action version inheritance, Node 22, and frozen installs. These are textual/configuration checks, not proof of native execution. Run `git diff --check` and inspect the final diff. Preserve the generated package-manager boot document without application dependency resolution changes.

This touches dependency build-script approval, an elevated security risk. It requires the repository's three distinct initial review lenses: `debate`, `test-audit`, then `code-review`. The worker does not dispatch reviewers. No interface or seam moved, so architecture review is not applicable.

## Clean CI corrections

Clean CI exposed pnpm 12's strict handling of unlisted build scripts. Explicit `false` decisions retain the prior denial of SWC, agent-browser, the three locked esbuild versions, msw and puppeteer; only better-sqlite3 and prisma remain allowed. Unknown scripts still fail closed. The policy guard rejects annotated/unreadable entries and duplicate keys, with regression cases for an inline-comment approval.

pnpm 12 filters advisory details at `--audit-level high` while retaining all severity totals. The CLI now requests `--audit-level info` so every advisory identity is available; the adapter still applies the existing high/critical acceptance policy. Both report shapes require full severity-count reconciliation. Missing lower-severity details fail closed rather than hiding a downgraded exception. Existing exact-exception severity, expiry, malformed-report and native-exit checks remain. A real pnpm 12 full report returned 17 low/moderate findings with exit 1, accepted with all identities visible. No acceptance threshold or exception expiry changes.

## Remaining verification

The parent ran installed pnpm 12.23.0 and confirmed the exact `allowBuilds` map. A frozen install with `--ignore-scripts` completed in 25.2 seconds after an earlier network timeout. This proves dependency installation with scripts disabled, not ordinary lifecycle behavior or native readiness. The generated boot document records the package manager itself; application dependency resolutions are unchanged. Node 22 ordinary install behavior and Windows SQLCipher/prebuild checks remain required. Unapproved packages reported by pnpm remain unapproved; do not add grants merely to make the install pass.

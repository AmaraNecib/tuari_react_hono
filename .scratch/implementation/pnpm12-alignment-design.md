# pnpm 12.23.0 alignment

## Scope and authority

Owner-requested package-manager alignment in `D:/worktrees/tuari_react_hono/t3-3200abd0-e59288a8997eabf5`, branch `t3/3200abd0`, based on `2e73cc79e820fcb9c78d06a698124b6459b5f9a0`. Verification mode: `focused-local / CI-final-pending`, following the repository workflow. The owner authorized pnpm alignment to `12.23.0`; this does not authorize changing Node, native ABI, CI selectors, gates, or build permissions.

Changed scope is the root `packageManager` pin, workspace build-script approval policy, and regression coverage for those settings and existing workflow selectors. The lockfile stays untouched. `pnpm/action-setup@v4` continues to inherit the root pin. Node 22 and frozen installs stay as configured.

## Build approval meaning

`allowBuilds` is pnpm's replacement for `onlyBuiltDependencies`. The two `true` entries preserve the existing approvals for `better-sqlite3` and `prisma`. pnpm 12's default `strictDepBuilds: true` treats unlisted packages as unapproved and fails an install if their build scripts are reached. `better-sqlite3-multiple-ciphers` remains unlisted so its shipped Windows prebuild is used instead of triggering `node-gyp` compilation. No additional package receives build permission.

## Migration facts checked against pnpm docs

The official [v10 migration guide](https://pnpm.io/migration) says the v10-to-v11 migration also applies when moving directly to v12. It replaces `onlyBuiltDependencies` and related controls with `allowBuilds: { package: true | false }`. The official [v11 migration guide](https://pnpm.io/migration-v11) says v12 reads the same lockfile, workspace file, and store as v11. It also says a pinned pnpm 12 treats unrecognized workspace settings as errors. The official [build settings reference](https://pnpm.io/settings/build) says unlisted builds are denied by default, with `strictDepBuilds` enabled by default.

These config and source assertions protect the intended policy and workflow shape. They do not prove that pnpm 12 executed an install, that native lifecycle behavior is correct, or that the Windows SQLCipher prebuild loads. Those checks require the parent-supplied vetted pnpm 12.23.0 binary and current-head CI.

## Verification and review

Focused regression: `node --test tests/workflow-policy.test.mjs`. It checks the exact version pin, exact approved package set, absence of the SQLCipher package from approvals, setup-action version inheritance, Node 22, and frozen installs. These are textual/configuration checks, not proof of native execution. Run `git diff --check` and inspect the final diff. Keep `pnpm-lock.yaml` unchanged.

This touches dependency build-script approval, an elevated security risk. It requires the repository's three distinct initial review lenses: `debate`, `test-audit`, then `code-review`. The worker does not dispatch reviewers. No interface or seam moved, so architecture review is not applicable.

## Remaining verification

Actual pnpm 12.23.0 version/config validation, frozen install, and Windows SQLCipher/native prebuild behavior remain unverified until the parent supplies the vetted binary and CI runs. Do not claim full migration validation before those checks pass.

# PR #685 hosted financial-fixture corrections

**Base:** `662c6b25e026639a10e54e41ccae70396ab258b1`  
**Worktree:** `D:/worktrees/tuari_react_hono/t3-362fcaa2-19f0824a8fa4dae7`  
**Tier:** High-assurance, focused-local / CI-final-enforced  
**Scope:** Test fixtures and assertions only; no production behavior change.

## Findings

The pagination test seeds purchase rows with `paidAmountDzd: "0.00"` and the full total remaining, although its expected scenario is a previously fully paid, no-debt purchase. The test must seed the full amount paid, zero remaining, and assert the purchase history's `paymentStatus`, total, paid amount and remaining amount independently of the outbound sale assertion.

The selected HTTP tests create directories beneath the Windows-shaped string `D:/temp/tuari-selected-attachments`. On Linux this is a relative path, and the tests leave fixture directories behind. Create each fixture beneath the platform temporary directory, register it immediately, close roots before removing owned fixture directories, and retain cleanup in `finally`.

## Implementation boundary

Writable files are `apps/api/src/modules/inventory/inventory-exact.service.test.ts`, `apps/api/src/app/selected-http.integration.test.ts`, and this design note. No source module, dependency, build, full suite, browser, publication or merge changes are in scope. Applied wisdom: `testing/sqlcipher-native-binding-may-be-unbuilt-in-a-worktree-pin-the-databasekey-wiring-not-real-encryption.md`; keyed-mode failure is reported as an environment blocker, not worked around by compilation, download, key stripping or timeout changes. Excluded: contract-schema fixture lesson, because these native repository fixtures do not cross a contracts schema seam.

## Proof and handoff

The original financial-fixture assertion failed in both plain and keyed modes with the expected mismatch: received unpaid/full-remaining values instead of paid/zero-remaining. Corrected focused tests passed. Selected HTTP tests passed and left no `tuari-selected-attachments-http-*` directories under the platform temp root. No production code changed.

## Evidence

Base: `662c6b25e026639a10e54e41ccae70396ab258b1`. Node: `v22.14.0`, explicit executable `C:/Users/sensei57/AppData/Local/nvm/v22.14.0/node.exe`. Logs are ignored under `.scratch/reviews/v1-hosted-financial-fixtures/`.

- Expected red: `node node_modules/vitest/vitest.mjs run --config apps/api/vitest.config.ts apps/api/src/modules/inventory/inventory-exact.service.test.ts -t 'pages native candidates before display hydration'`; native exit 1; 2 failed, 69 skipped, 29.17 s. Both modes showed `UNPAID`, paid `0.00`, remaining `92233720368547758.07` against expected `PAID` and zero remaining. Log: `attempt-1/expected-red-node22.log`.
- Corrected inventory case: same command; native exit 0; 2 passed, 69 skipped, 43.65 s. Log: `attempt-2/inventory-green.log`.
- Selected HTTP integration file: `node node_modules/vitest/vitest.mjs run --config apps/api/vitest.config.ts apps/api/src/app/selected-http.integration.test.ts`; native exit 0; 7 passed, 71.05 s. Log: `attempt-2/selected-http.log`.
- Focused ESLint: `node apps/api/node_modules/eslint/bin/eslint.js --config apps/api/eslint.config.mjs apps/api/src/modules/inventory/inventory-exact.service.test.ts apps/api/src/app/selected-http.integration.test.ts`; native exit 0, 20 s. Log: `attempt-2/eslint-focused.log`.
- API typecheck: `node node_modules/typescript/bin/tsc --noEmit -p apps/api/tsconfig.json`; native exit 0, 153 s. Log: `attempt-2/typecheck.log`.
- `git diff --check` exited 0. A platform-temp inspection after the selected HTTP run found no remaining owned fixture directories.

Preserved failed setup attempts: ambient `node` was unavailable (exit 127, `attempt-1/expected-red.log`); initial ESLint invocation omitted the API flat-config path (exit 2, `attempt-2/eslint-api.log`). These do not count as proof. No keyed native-binding failure occurred. Committed-head proof and the parent-owned fresh combined-delta review remain pending.

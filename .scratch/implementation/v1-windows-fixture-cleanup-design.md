# Windows fixture cleanup retries

## Scope and base

- Worktree: `D:/worktrees/tuari_react_hono/t3-2d565df1-e80ca697b9ceb5dd`
- Original source base: `d67a25f527de7d9ea8bc9aca23a380c5c6f3e374`; final develop base: `5d8cb09ec6c99cf07aa6eb86e62755206fcd5a06`; branch `fix/desktop-build-recovery-at-d67`
- Mode: `focused-local / CI-final-enforced`
- Tier: High-assurance test-harness reliability. Reported failure mode: Windows can briefly keep a test-owned SQLite fixture busy after its handle closes.
- Reported hosted PR #691 finding: `apps/api/src/app/selected-http.integration.test.ts` removes SQLite fixture directories without bounded retries, leaving a Windows transient-busy failure after database close unhandled. The exact hosted wording was not present in the lane brief; this is a scope summary, not a quote.

## Domain and design

`roots` owns open dependency/database handles. `fixtureDirectories` registers temporary directories created by this test file. Cleanup must keep the current order: close registered roots, remove only registered fixture directories, then restore stubbed environment variables. The edit adds the same bounded `rmSync` retry options already used by `factory.encryption.test.ts`: `maxRetries: 5`, `retryDelay: 100`. Failure after those retries must still propagate. No helper, adapter, or interface is needed; no seam moves.

## Proof and limits

The existing integration file is the affected behavior proof. No full API suite or build. A transient Windows lock was not reproduced in the baseline. The first baseline attempt through `pnpm` exited 1 before useful cleanup coverage: pnpm reported an unexpected virtual-store location and the test runner loaded a Node ABI 127 `better-sqlite3` binary under ABI 147. Its log is `.scratch/reviews/v1-windows-fixture-cleanup/attempt-1-baseline/vitest.log`. The second baseline used Node 22.14.0 directly and passed 7/7 tests in 92 seconds; log: `.scratch/reviews/v1-windows-fixture-cleanup/attempt-2-baseline/vitest.log`.

After the edit, the focused file passed 7/7 tests in 69 seconds under Node 22.14.0. ESLint on `src/app/selected-http.integration.test.ts` and `tsc -p tsconfig.json --noEmit` from `apps/api` both exited 0. Logs are under `.scratch/reviews/v1-windows-fixture-cleanup/attempt-3-precommit` and `attempt-4-precommit`. A mock that throws `EBUSY` would test a hand-built failure rather than Node's Windows deletion behavior. Do not invent that failure. The source diff shows `maxRetries: 5` and `retryDelay: 100`; actual lock retry remains unproven.

The matching cleanup in `apps/api/src/infrastructure/database/factory.encryption.test.ts` is the precedent. Applied wisdom: close the better-sqlite3 root before deleting its directory. Keep fixture ownership and env-finally ordering unchanged.

## Review and completion

Commit this design note with the one-line cleanup change. The parent owns one fresh combined-delta review and carries forward unchanged review conclusions. Local integration with the exact fetched develop SHA is parent-authorized; do not push, update PRs, merge a PR, or release.

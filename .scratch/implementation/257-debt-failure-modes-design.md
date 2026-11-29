# Debt-ledger failure-mode tests

## Scope and authority

Issue #257 is unblocked by the normally reviewed reporting-policy merge #654 at `542a91fc9a1b5feac18106beaa47584e3a336f28`. The parent reconciled and verified the replacement #252, #253 and #255 criteria before closing those prerequisites. Coverage is an overall reported indicator, not a percentage gate. Required behavior tests, CI acceptance, protection and review remain unchanged.

Source tree is `D:/worktrees/tuari_react_hono/t3-125f9886-62bd51419f9918fe`, branch `test/257-debt-failure-modes`, base `542a91fc9a1b5feac18106beaa47584e3a336f28`. Verification mode is focused-local / CI-final-enforced. Debt behavior is High-assurance and requires three distinct initial parent-owned review lenses. This is a test-only slice; no production finance, adapter, schema, published contract or historical-data semantics change. #232 remains separate and #175 is deferred.

## Public seams and remaining detection gaps

The agreed seams are the public `ExactFinanceService` and `ManualSettlementService` operations and their observable account/history results. The older assertion-body map at `baaca20e` was refreshed against the current named tests. Existing tests already cover exact-zero settlement, overpayment refusal, selective void cascades and several transaction failures. Keep those proofs instead of duplicating their scenarios for coverage counts.

The concrete residuals are the empty history and full lifecycle state sequence, the account's `SETTLED` to `OPEN` transition after settlement reversal, and the complete account/entry/receipt state at an existing injected second-posting failure.

## Test design

1. Add five table-driven cases using the existing in-memory public service fixture. Each row supplies independent literal expected balances, account status, posting amounts, running balances and entry status. The rows cover empty history, opening, payment, void cascade and settlement reversal. A full void leaves the account at zero while retaining the historical amounts and running balances on voided audit rows.
2. Strengthen the existing correction/settlement parity case across memory, plain SQLite and keyed SQLite. Assert zero and `SETTLED` after settlement, then `9.00` and `OPEN` after reversing that settlement, then `7.00` and `OPEN` after reversing the correction.
3. Reuse the manual-settlement fixture's complete snapshot at the existing second-posting failure. Compare accounts, entries, settlement/reversal records and both receipt tables before and after. Add literal unchanged opening-entry and account-state expectations for both directions. The existing retry/replay and overpayment cases remain intact.

Expected results come from the stated examples, not a helper that recomputes production math. Existing repository fault injection supplies a real mid-transaction failure. No adapter transaction-mechanics expansion or invalid persisted fixture is introduced.

## Verification performed before commit

The worker's first lifecycle run passed all five selected rows in 2.36 seconds under Node 22.14.0. The other five tests in that file were filtered by the name selector; they were not newly disabled or added as skips. Targeted ESLint and `tsc --noEmit` reached success before a later chained prose command failed because Node 22 did not load its `.ts` entrypoint without a loader. A separate Node 22 `--experimental-strip-types` prose check passed. Actual completed command records are preserved under `.scratch/reviews/257-debt-01/recovered-worker-activity/`; these valid commands were not replayed to recreate logs.

Plain SQLite's local Node 22 binding was missing. The first armed repair attempt never executed because the child transport failed before turn startup. Its observer saw queued state only and expired. A fresh-context attempt also failed before executing commands. After confirming no owned process or competing writer, the parent cancelled that continuation and directly took over the same preserved tree. No replacement checkout or writer was created.

The one actual API-scoped plain SQLite rebuild then passed with native/wrapper/tool exits 0, independently observed within its admission-inclusive deadline. Both local plain and official cipher prebuild smokes returned the literal value 1 under Node 22. The cipher package was never rebuilt. Existing dependency installation and contracts compilation were reused, not repeated.

One grouped affected run selected only `exact-finance.parity.test.ts` and `manual-settlement.service.test.ts`. Both files passed, 43 tests with no skips or failures, in 18.20 seconds. Native/wrapper/tool exits were all 0. Independent observation covered queue, live start, native end and actual tool return; all 19 pinned inputs stayed unchanged. Total time including admission was 36.784 seconds within the 300-second budget. Logs and automatic receipts are in `.scratch/reviews/257-debt-01/execution/integration-debt-542a91fc-01/`. No full API suite or coverage measurement ran locally.

This expands tests around behavior that already passed, rather than fixing a discovered production bug. The initial lifecycle test run was green; it is not relabeled as red-first execution. A later targeted mutation deliberately kept a reversed settlement account `SETTLED` while its restored balance remained `7.00`. The new reopening row failed at its public account-status assertion, with mutation child exit 1. The control restored production source byte-for-byte to SHA-256 `8c928c13e6a95ace6b13f69a14bbaf03b5aa123892fad1627659cc0c13e9d3ab`. That supplies negative discrimination, not a repaired historical TDD sequence. The earlier valid lifecycle green remains the restoration proof; it was not repeated merely for another report.

## Commit and completion boundaries

Commit only the three existing test files and this design. Keep review reports, raw activity, native repair output and generated artifacts ignored and local. Source identity must carry the exact tested inputs to the committed head; final design prose differs openly from the earlier execution manifest.

Independent reviews and current-head hosted CI/verdict are separate lifecycle gates. Full API execution belongs in CI, and no percentage target justifies extra local work. Publication and issue closure belong to the parent after the required gates, not to the worker or this design note.

Applied lessons are deterministic fault injection and literal transaction invariants. No production interface or domain vocabulary changed. Architecture: no seam moved.

# Exact history denominator growth

## Pin

- Worktree: `D:/worktrees/tuari_react_hono/t3-13725eaf-40dd242e7b939546`
- Base: `5511a208234943ebf657d7e0d1b20f0193cf7bf1`
- Starting head: `7ded0af596b84147623bfb89df44fc7f472f9fa5`
- Finding: valid material history can exceed the 256-digit intermediate denominator limit although its rounded money total is small.
- Tier: elevated money-contract risk. Source operands and one-final-rounding policy are unchanged.
- Verification: affected local proof; CI remains the final acceptance gate.

## Diagnosis and design

`sumExactLineHistory` combines each source fraction into one reduced rational. Distinct prime source quantities add independent factors to the common denominator. A Python `Fraction` reproduction of 100 agreed-total sources at quantities 101 through 691 gives `3440.86`; the reduced result has a 254-digit denominator and a 259-digit numerator. The old implementation rejects the combined history even though each source line is valid.

The function now accumulates conservative lower and upper bounds at 128 decimal places of a minor unit. Matching rounded bounds prove the exact rounded result. When they straddle a rounding boundary, the function uses exact arithmetic. That fallback sorts by denominator and combines matching denominators first, so direct in/out reversals cancel before unrelated factors grow the common denominator. It retains the existing 256-digit checks. Per-line validation, persisted int64 bounds, document limits and writer limits are unchanged.

A follow-up regression exposed a second reachable failure in the initial fixed-scale version: 102 valid reciprocal sources, their signed reversals and a half-minor-unit line reached an exact tie, but the fallback accumulated all positive denominators before their reversals and hit the 256-digit cap. Grouping equal denominators fixes that case. A separate telescoping history with distinct denominators also verifies exact cancellation at the same half-unit boundary.

The fallback still has a 256-digit cap. A history whose interval remains ambiguous and whose distinct denominators cannot be reduced enough by exact accumulation may still hit that resource limit. The tests cover the reported 100-prime history and two constructed tie/cancellation cases; they do not prove acceptance for every possible finite iterable.

Vocabulary: an agreed total remains authoritative; a transfer values only its selected quantity against that source. `sumExactLineHistory` remains the read-only aggregation interface. Its implementation changes; no module interface or seam moved. Keeping this shared module avoids duplicating exact arithmetic and rounding rules in inventory contribution and project-cost callers.

## Changed files

- `packages/contracts/src/exact-money.ts`
- `packages/contracts/src/exact-money-history.test.ts`
- `apps/api/src/modules/project-cost/adapters/sqlite-exact-project-cost.repository.test.ts`
- `.scratch/implementation/exact-history-design.md`

## Verification

Runtime: explicit `C:/Users/sensei57/AppData/Local/nvm/v22.14.0/node.exe`, Node `22.14.0`, ABI `127`. The installed `better-sqlite3` binding loaded under that runtime. No install, package-manager `exec`, global `nvm use`, package change or native compilation was run. The parent-provided frozen-install logs are `C:/Users/sensei57/AppData/Local/Temp/exact-history-frozen-install.log` and `exact-history-prebuild.log`.

- Red on the base production file: `vitest run src/exact-money-history.test.ts`; 1 failed, 1 passed. The new 100-prime case failed with `Exact calculation resource limit exceeded`. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-red-contract-7ded0af5.log`.
- Red on the first fixed-scale implementation: `vitest run src/exact-money-history.test.ts`; the constructed 102-denominator tie failed with the same resource-limit error. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-near-tie-red-102-7ded0af5.log`.
- Contracts regression after denominator grouping: 4 passed, 0 failed, 2.62 seconds. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-green-contract-verified-7ded0af5.log`.
- SQLite project-cost integration: 2 passed, 0 failed, 5.46 seconds. It exercises `getProjectContribution` and `ProjectCostService` on the selected schema. The fixture creates 100 agreed-total entries in one group and inserts the 100 transfer rows in a single transaction. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-green-project-cost-fixture-fixed-7ded0af5.log`.
- Inventory contribution cases: 7 passed, 61 skipped by the focused name pattern, 9.07 seconds. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-green-inventory-selected-7ded0af5.log`.
- Contracts typecheck: `tsc --noEmit -p packages/contracts/tsconfig.json`, exit 0. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-typecheck-contracts-verified-7ded0af5.log`.
- API changed-file typecheck: direct `tsc --noEmit` of the SQLite project-cost integration test with strict, ES2022 and Bundler options, exit 0. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-typecheck-api-focused-final2-7ded0af5.log`.
- ESLint on all three changed source/test files with `apps/api/eslint.config.mjs`, exit 0. Log: `C:/Users/sensei57/AppData/Local/Temp/exact-history-eslint-verified-7ded0af5.log`.

An API-wide `tsc --noEmit -p apps/api/tsconfig.json` attempt exceeded the 180-second tool timeout and produced no diagnostics. Its empty log is preserved at `C:/Users/sensei57/AppData/Local/Temp/exact-history-typecheck-api-7ded0af5.log`; the focused changed-file typecheck passed. An earlier integration attempt timed out while the fixture performed 200 service writes; the fixture was replaced with one group insert plus one movement transaction, then the integration passed. Failed logs remain in Temp and were not overwritten.

Wisdom search for `sumExactLineHistory`, denominator growth, resource limits and project contribution returned no matching lesson. The only hit concerned concurrent wisdom edits and does not apply. Architecture: no seam moved.
